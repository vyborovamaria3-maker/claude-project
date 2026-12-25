import { randomUUID } from "node:crypto";
import { NotificationOutboxState, NotificationStatus, NotificationType, SubscriptionStatus,
  type Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { deliverTelegramMessage } from "./telegram.service";
import { paidSubscriptionStatuses } from "./entitlement";

const MAX_ATTEMPTS = 8;
const LEASE_MS = 60_000;
type MaintenanceType = "RENEWAL_REMINDER" | "SUBSCRIPTION_EXPIRED";

export function notificationKey(subscriptionId: string, endsAt: Date, type: MaintenanceType) {
  return JSON.stringify([subscriptionId, endsAt.toISOString(), type]);
}

export function notificationStillRelevant(input: {
  type: MaintenanceType; endsAt: Date; currentEndsAt: Date | null;
  status: SubscriptionStatus; reminderSentAt: Date | null;
}, now: Date) {
  if (input.currentEndsAt?.getTime() !== input.endsAt.getTime()) return false;
  if (input.type === "RENEWAL_REMINDER") {
    return input.status === SubscriptionStatus.ACTIVE && !input.reminderSentAt && input.endsAt > now;
  }
  return input.status === SubscriptionStatus.EXPIRED && input.endsAt <= now;
}

export function retryDelayMs(attempts: number) {
  return Math.min(60 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));
}

export async function enqueueSubscriptionNotification(tx: Prisma.TransactionClient, input: {
  subscriptionId: string; endsAt: Date; type: MaintenanceType; message: string;
}) {
  const id = notificationKey(input.subscriptionId, input.endsAt, input.type);
  // A unique event per subscription period/type; duplicates do not reset attempts.
  await tx.notificationOutbox.createMany({ data: [{ id, ...input }], skipDuplicates: true });
}

export async function expireSubscriptionAndEnqueue(input: {
  subscriptionId: string; endsAt: Date; message: string;
}) {
  if (input.endsAt > new Date()) return false;
  return prisma.$transaction(async tx => {
    const claimed = await tx.subscription.updateMany({
      where: { id: input.subscriptionId, status: { in: paidSubscriptionStatuses }, endsAt: input.endsAt },
      data: { status: "EXPIRED" },
    });
    if (claimed.count !== 1) return false;
    await enqueueSubscriptionNotification(tx, { ...input, type: "SUBSCRIPTION_EXPIRED" });
    return true;
  });
}

export async function drainSubscriptionNotifications(limit = 50) {
  const now = new Date();
  // A worker can crash after claiming its last attempt. Keep that event visible
  // for manual review rather than leave it permanently in SENDING.
  await prisma.notificationOutbox.updateMany({
    where: { state: "SENDING", leaseUntil: { lte: now }, attempts: { gte: MAX_ATTEMPTS } },
    data: { state: "DEAD", finishedAt: now, leaseToken: null, leaseUntil: null,
      lastError: "Delivery outcome unknown after final lease expired" },
  });
  const eligible: Prisma.NotificationOutboxWhereInput = {
    attempts: { lt: MAX_ATTEMPTS },
    OR: [
      { state: "PENDING", nextAttemptAt: { lte: now } },
      { state: "SENDING", leaseUntil: { lte: now } },
    ],
  };
  const rows = await prisma.notificationOutbox.findMany({
    where: eligible, orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
    take: Math.min(100, Math.max(1, limit)), select: { id: true },
  });
  for (const row of rows) {
    const leaseToken = randomUUID();
    const claimedAt = new Date();
    const claimed = await prisma.notificationOutbox.updateMany({
      where: { id: row.id, ...eligible },
      data: { state: "SENDING", leaseToken, leaseUntil: new Date(claimedAt.getTime() + LEASE_MS),
        attempts: { increment: 1 } },
    });
    if (claimed.count !== 1) continue;
    const event = await prisma.notificationOutbox.findUnique({
      where: { id: row.id },
      include: { subscription: { include: { user: { select: { id: true, telegramId: true } } } } },
    });
    if (!event || event.leaseToken !== leaseToken) continue;
    const sub = event.subscription;
    const type = event.type;
    const relevant = (type === "RENEWAL_REMINDER" || type === "SUBSCRIPTION_EXPIRED") &&
      notificationStillRelevant({
        type, endsAt: event.endsAt, currentEndsAt: sub.endsAt,
        status: sub.status, reminderSentAt: sub.reminderSentAt,
      }, new Date());
    // Do not hold a database transaction open over Telegram HTTP.
    const delivered = relevant ? await deliverTelegramMessage(sub.user.telegramId, event.message) : false;
    const finished = new Date();
    const state: NotificationOutboxState = !relevant ? "SKIPPED" : delivered ? "SENT" :
      event.attempts >= MAX_ATTEMPTS ? "DEAD" : "PENDING";
    // State and audit log commit together; an expired lease cannot overwrite a newer claim.
    await prisma.$transaction(async tx => {
      const result = await tx.notificationOutbox.updateMany({
        where: { id: event.id, state: "SENDING", leaseToken },
        data: {
          state, leaseToken: null, leaseUntil: null,
          lastError: relevant && !delivered ? "Telegram delivery failed or outcome unknown" : null,
          finishedAt: state === "PENDING" ? null : finished,
          nextAttemptAt: state === "PENDING" ?
            new Date(finished.getTime() + retryDelayMs(event.attempts)) : finished,
        },
      });
      if (result.count !== 1) return;
      await tx.notificationLog.create({
        data: {
          userId: sub.user.id, telegramChatId: sub.user.telegramId, message: event.message,
          type, status: !relevant ? NotificationStatus.SKIPPED :
            delivered ? NotificationStatus.SENT : NotificationStatus.FAILED,
          error: relevant && !delivered ? "Telegram delivery failed or outcome unknown" : null,
        },
      });
      if (delivered && type === NotificationType.RENEWAL_REMINDER) {
        await tx.subscription.updateMany({
          where: { id: sub.id, status: "ACTIVE", endsAt: event.endsAt, reminderSentAt: null },
          data: { reminderSentAt: finished },
        });
      }
    });
  }
}

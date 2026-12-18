import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { NotificationType, PaymentStatus, SubscriptionStatus } from "@prisma/client";
import { redis } from "../lib/redis";
import { prisma } from "../lib/prisma";
import { drainSubscriptionNotifications, enqueueSubscriptionNotification } from "../services/notification-outbox";
import { processKeysetBatches } from "./batch";

const bullConnection = redis as unknown as ConnectionOptions;
export const maintenanceQueue = new Queue("maintenance", { connection: bullConnection });

export async function scheduleRecurringJobs() {
  await maintenanceQueue.upsertJobScheduler("subscription-maintenance", { every: 60 * 60 * 1000 }, {
    name: "subscription-maintenance", data: {}
  });
  await maintenanceQueue.upsertJobScheduler("notification-delivery", { every: 60_000 }, {
    name: "notification-delivery", data: {}
  });
  await maintenanceQueue.upsertJobScheduler("payment-expiration", { every: 10 * 60 * 1000 }, {
    name: "payment-expiration", data: {}
  });
}

export function startMaintenanceWorker() {
  return new Worker("maintenance", async (job) => {
    if (job.name === "subscription-maintenance") {
      await sendRenewalReminders();
      await expireSubscriptions();
    }
    if (job.name === "payment-expiration") await expirePaymentIntents();
    if (job.name === "notification-delivery") await drainSubscriptionNotifications();
  }, { connection: bullConnection });
}

async function sendRenewalReminders() {
  const now = new Date();
  const inThreeDays = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
  await processKeysetBatches(
    (afterId, take) => prisma.subscription.findMany({
      where: {
        status: SubscriptionStatus.ACTIVE,
        reminderSentAt: null,
        endsAt: { gt: now, lte: inThreeDays },
        ...(afterId ? { id: { gt: afterId } } : {})
      },
      orderBy: { id: "asc" }, take,
      select: {
        id: true, endsAt: true,
        plan: { select: { name: true } }
      }
    }),
    async (subscription) => {
      if (!subscription.endsAt) return;
      await enqueueSubscriptionNotification(prisma, {
        subscriptionId: subscription.id, endsAt: subscription.endsAt,
        message: `Your ${subscription.plan.name} subscription ends on ${subscription.endsAt.toISOString().slice(0, 10)}. Open the app to renew.`,
        type: NotificationType.RENEWAL_REMINDER,
      });
    }
  );
}

async function expireSubscriptions() {
  const now = new Date();
  await processKeysetBatches(
    (afterId, take) => prisma.subscription.findMany({
      where: {
        status: SubscriptionStatus.ACTIVE,
        endsAt: { lt: now },
        ...(afterId ? { id: { gt: afterId } } : {})
      },
      orderBy: { id: "asc" }, take,
      select: {
        id: true, endsAt: true,
        plan: { select: { name: true } }
      }
    }),
    async (subscription) => {
      const endsAt = subscription.endsAt;
      if (!endsAt) return;
      await prisma.$transaction(async tx => {
        const claimed = await tx.subscription.updateMany({
          where: { id: subscription.id, status: SubscriptionStatus.ACTIVE, endsAt },
          data: { status: SubscriptionStatus.EXPIRED }
        });
        if (claimed.count !== 1) return;
        await enqueueSubscriptionNotification(tx, {
          subscriptionId: subscription.id, endsAt,
          message: `Your ${subscription.plan.name} subscription has expired. Premium access is now locked until renewal.`,
          type: NotificationType.SUBSCRIPTION_EXPIRED,
        });
      });
    }
  );
}

async function expirePaymentIntents() {
  await prisma.paymentTransaction.updateMany({
    where: { status: PaymentStatus.PENDING, expiresAt: { lt: new Date() } },
    data: { status: PaymentStatus.EXPIRED, failureReason: "Payment intent expired" }
  });
}

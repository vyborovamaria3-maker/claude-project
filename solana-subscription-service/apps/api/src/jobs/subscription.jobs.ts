import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { NotificationType, PaymentStatus, SubscriptionStatus } from "@prisma/client";
import { redis } from "../lib/redis";
import { prisma } from "../lib/prisma";
import { sendTelegramMessage } from "../services/telegram.service";
import { processKeysetBatches } from "./batch";

const bullConnection = redis as unknown as ConnectionOptions;
export const maintenanceQueue = new Queue("maintenance", { connection: bullConnection });

export async function scheduleRecurringJobs() {
  await maintenanceQueue.upsertJobScheduler("subscription-maintenance", { every: 60 * 60 * 1000 }, {
    name: "subscription-maintenance", data: {}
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
        user: { select: { id: true, telegramId: true } },
        plan: { select: { name: true } }
      }
    }),
    async (subscription) => {
      const delivered = await sendTelegramMessage(
        subscription.user,
        `Your ${subscription.plan.name} subscription ends on ${subscription.endsAt?.toISOString().slice(0, 10)}. Open the app to renew.`,
        NotificationType.RENEWAL_REMINDER
      );
      // Keep failed reminders eligible for the next maintenance cycle.
      if (!delivered) return;
      await prisma.subscription.updateMany({
        where: { id: subscription.id, status: SubscriptionStatus.ACTIVE, reminderSentAt: null },
        data: { reminderSentAt: new Date() }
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
        id: true,
        user: { select: { id: true, telegramId: true } },
        plan: { select: { name: true } }
      }
    }),
    async (subscription) => {
      const claimed = await prisma.subscription.updateMany({
        where: { id: subscription.id, status: SubscriptionStatus.ACTIVE, endsAt: { lt: now } },
        data: { status: SubscriptionStatus.EXPIRED }
      });
      if (claimed.count !== 1) return;
      await sendTelegramMessage(
        subscription.user,
        `Your ${subscription.plan.name} subscription has expired. Premium access is now locked until renewal.`,
        NotificationType.SUBSCRIPTION_EXPIRED
      );
    }
  );
}

async function expirePaymentIntents() {
  await prisma.paymentTransaction.updateMany({
    where: { status: PaymentStatus.PENDING, expiresAt: { lt: new Date() } },
    data: { status: PaymentStatus.EXPIRED, failureReason: "Payment intent expired" }
  });
}

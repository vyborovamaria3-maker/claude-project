import { afterAll, describe, expect, it, vi } from "vitest";
import { randomInt } from "node:crypto";
import { prisma } from "../src/lib/prisma";
import { deliverTelegramMessage } from "../src/services/telegram.service";
import {
  drainSubscriptionNotifications, enqueueSubscriptionNotification,
  expireSubscriptionAndEnqueue, notificationKey,
} from "../src/services/notification-outbox";

vi.mock("../src/services/telegram.service", () => ({
  deliverTelegramMessage: vi.fn(),
}));

const enabled = process.env.GITHUB_ACTIONS === "true" &&
  process.env.OUTBOX_PG_REHEARSAL === "1" &&
  process.env.DATABASE_URL === "postgresql://outbox_ci:ci-outbox-fixture@127.0.0.1:55439/outbox_ci";

describe.skipIf(!enabled)("disposable PostgreSQL notification outbox", () => {
  let fixtureUserId: string | undefined;
  afterAll(async () => {
    try {
      if (fixtureUserId) await prisma.user.deleteMany({ where: { id: fixtureUserId } });
    } finally { await prisma.$disconnect(); }
  });

  it("atomically records expiry, retries failures, fences duplicate claims and retains terminal records", async () => {
    const plan = await prisma.subscriptionPlan.upsert({
      where: { id: "BASIC" }, update: {},
      create: { id: "BASIC", name: "Fixture", description: "Fixture",
        monthlySol: 1, yearlySol: 10, features: [] },
    });
    const user = await prisma.user.create({ data: { telegramId: String(9_000_000_000_000 + randomInt(1_000_000)) } });
    fixtureUserId = user.id;
    const endsAt = new Date(Date.now() - 60_000);
    const subscription = await prisma.subscription.create({
      data: { userId: user.id, planId: plan.id, status: "ACTIVE", endsAt },
    });
    const input = { subscriptionId: subscription.id, endsAt, message: "Fixture expired" };
    const key = notificationKey(subscription.id, endsAt, "SUBSCRIPTION_EXPIRED");
    // Real database rollback: neither the status update nor outbox row survives.
    await expect(prisma.$transaction(async tx => {
      await tx.subscription.update({ where: { id: subscription.id }, data: { status: "EXPIRED" } });
      await enqueueSubscriptionNotification(tx, { ...input, type: "SUBSCRIPTION_EXPIRED" });
      throw new Error("fixture rollback");
    })).rejects.toThrow("fixture rollback");
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } })).status)
      .toBe("ACTIVE");
    expect(await prisma.notificationOutbox.count({ where: { id: key } })).toBe(0);

    const results = await Promise.all([
      expireSubscriptionAndEnqueue(input), expireSubscriptionAndEnqueue(input),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await prisma.notificationOutbox.count({ where: { id: key } })).toBe(1);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } })).status)
      .toBe("EXPIRED");

    vi.mocked(deliverTelegramMessage).mockResolvedValueOnce(false).mockResolvedValue(true);
    await drainSubscriptionNotifications();
    expect(await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: key } }))
      .toMatchObject({ state: "PENDING", attempts: 1, finishedAt: null });
    await prisma.notificationOutbox.update({
      where: { id: key }, data: { nextAttemptAt: new Date(Date.now() - 1_000) },
    });
    await Promise.all([drainSubscriptionNotifications(), drainSubscriptionNotifications()]);
    expect(await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: key } }))
      .toMatchObject({ state: "SENT", attempts: 2, leaseToken: null });
    expect(deliverTelegramMessage).toHaveBeenCalledTimes(2);
    expect(await prisma.notificationLog.count({ where: { userId: user.id, status: "SENT" } }))
      .toBe(1);

    // A reminder for a different period is not sent.
    const oldPeriod = new Date(Date.now() + 60_000);
    const staleKey = notificationKey(subscription.id, oldPeriod, "RENEWAL_REMINDER");
    await enqueueSubscriptionNotification(prisma, {
      subscriptionId: subscription.id, endsAt: oldPeriod,
      type: "RENEWAL_REMINDER", message: "Obsolete reminder",
    });
    await drainSubscriptionNotifications();
    expect(await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: staleKey } }))
      .toMatchObject({ state: "SKIPPED" });
    expect(deliverTelegramMessage).toHaveBeenCalledTimes(2);

    // A crash during the final claimed attempt must not leave SENDING forever.
    const deadPeriod = new Date(Date.now() - 120_000);
    const deadKey = notificationKey(subscription.id, deadPeriod, "SUBSCRIPTION_EXPIRED");
    await enqueueSubscriptionNotification(prisma, {
      subscriptionId: subscription.id, endsAt: deadPeriod,
      type: "SUBSCRIPTION_EXPIRED", message: "Uncertain delivery",
    });
    await prisma.notificationOutbox.update({ where: { id: deadKey }, data: {
      state: "SENDING", attempts: 8, leaseUntil: new Date(Date.now() - 1_000),
      leaseToken: "abandoned-fixture",
    } });
    await drainSubscriptionNotifications();
    expect(await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: deadKey } }))
      .toMatchObject({ state: "DEAD", attempts: 8, leaseToken: null });
    expect(deliverTelegramMessage).toHaveBeenCalledTimes(2);

    // A worker whose lease expires while Telegram is in flight must not
    // overwrite the newer worker's terminal result or duplicate its audit row.
    const slowEndsAt = new Date(Date.now() - 180_000);
    const slowSubscription = await prisma.subscription.create({
      data: { userId: user.id, planId: plan.id, status: "ACTIVE", endsAt: slowEndsAt },
    });
    const slowInput = {
      subscriptionId: slowSubscription.id,
      endsAt: slowEndsAt,
      message: "Lease race fixture",
    };
    expect(await expireSubscriptionAndEnqueue(slowInput)).toBe(true);
    const slowKey = notificationKey(slowSubscription.id, slowEndsAt, "SUBSCRIPTION_EXPIRED");
    let releaseFirstDelivery!: (delivered: boolean) => void;
    let markFirstDeliveryStarted!: () => void;
    const firstDelivery = new Promise<boolean>(resolve => { releaseFirstDelivery = resolve; });
    const firstDeliveryStarted = new Promise<void>(resolve => { markFirstDeliveryStarted = resolve; });
    vi.mocked(deliverTelegramMessage)
      .mockImplementationOnce(async () => {
        markFirstDeliveryStarted();
        return firstDelivery;
      })
      .mockResolvedValueOnce(true);

    const staleWorker = drainSubscriptionNotifications();
    await firstDeliveryStarted;
    await prisma.notificationOutbox.update({
      where: { id: slowKey },
      data: { leaseUntil: new Date(Date.now() - 1_000) },
    });

    await drainSubscriptionNotifications();
    expect(await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: slowKey } }))
      .toMatchObject({ state: "SENT", attempts: 2, leaseToken: null });
    releaseFirstDelivery(false);
    await staleWorker;

    expect(await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: slowKey } }))
      .toMatchObject({ state: "SENT", attempts: 2, leaseToken: null });
    expect(await prisma.notificationLog.count({
      where: { userId: user.id, message: "Lease race fixture", status: "SENT" },
    })).toBe(1);
    expect(deliverTelegramMessage).toHaveBeenCalledTimes(4);

    // Canceled paid periods expire through the same atomic outbox path.
    const canceledEnd = new Date(Date.now() - 240_000);
    const canceled = await prisma.subscription.create({
      data: { userId: user.id, planId: plan.id, status: "CANCELED", endsAt: canceledEnd },
    });
    const canceledInput = { subscriptionId: canceled.id, endsAt: canceledEnd, message: "Canceled expiry fixture" };
    expect(await expireSubscriptionAndEnqueue(canceledInput)).toBe(true);
    expect(await expireSubscriptionAndEnqueue(canceledInput)).toBe(false);
    expect(await prisma.notificationOutbox.count({ where: { subscriptionId: canceled.id } })).toBe(1);

    // A renewal after the scan fences the old expiry snapshot.
    const futureEnd = new Date(Date.now() + 86_400_000);
    await prisma.subscription.update({ where: { id: canceled.id }, data: { status: "ACTIVE", endsAt: futureEnd } });
    expect(await expireSubscriptionAndEnqueue(canceledInput)).toBe(false);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: canceled.id } })).status).toBe("ACTIVE");

  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(), expire: vi.fn(),
  run: null as null | ((job: { name: string }) => Promise<void>),
}));
vi.mock("../src/lib/prisma", () => ({ prisma: {
  subscription: { findMany: mocks.findMany },
} }));
vi.mock("../src/lib/redis", () => ({ redis: {} }));
vi.mock("../src/services/notification-outbox", () => ({
  expireSubscriptionAndEnqueue: mocks.expire,
  enqueueSubscriptionNotification: vi.fn(), drainSubscriptionNotifications: vi.fn(),
}));
vi.mock("bullmq", () => ({
  Queue: class {},
  Worker: class {
    constructor(_name: string, handler: typeof mocks.run) { mocks.run = handler; }
  },
}));

import { startMaintenanceWorker } from "../src/jobs/subscription.jobs";

beforeEach(() => {
  vi.clearAllMocks();
  startMaintenanceWorker();
});

describe("subscription expiry worker", () => {
  const row = { id: "fixture-paid", status: "CANCELED", endsAt: new Date(0),
    user: { id: "fixture-user", telegramId: "123456" }, plan: { name: "Premium" } };

  it("expires canceled paid periods at the boundary without renewal reminders", async () => {
    mocks.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row]);
    mocks.expire.mockResolvedValue(true);
    await mocks.run!({ name: "subscription-maintenance" });
    expect(mocks.expire).toHaveBeenCalledTimes(1);
    expect(mocks.expire.mock.calls[0]?.[0]).toMatchObject({ subscriptionId: row.id, endsAt: row.endsAt });
    const criteria = mocks.findMany.mock.calls[1]?.[0].where;
    expect(criteria.status.in).toContain("CANCELED");
    expect(criteria.endsAt.lte).toBeInstanceOf(Date);
  });

  it("delegates stale-period fencing to the transactional outbox helper", async () => {
    mocks.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row]);
    mocks.expire.mockResolvedValue(false);
    await mocks.run!({ name: "subscription-maintenance" });
    expect(mocks.expire).toHaveBeenCalledTimes(1);
    expect(mocks.expire.mock.calls[0]?.[0].endsAt).toEqual(row.endsAt);
  });
});

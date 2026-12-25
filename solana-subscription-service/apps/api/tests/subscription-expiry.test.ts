import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(), updateMany: vi.fn(), send: vi.fn(),
  run: null as null | ((job: { name: string }) => Promise<void>),
}));
vi.mock("../src/lib/prisma", () => ({ prisma: {
  subscription: { findMany: mocks.findMany, updateMany: mocks.updateMany },
} }));
vi.mock("../src/lib/redis", () => ({ redis: {} }));
vi.mock("../src/services/telegram.service", () => ({ sendTelegramMessage: mocks.send }));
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
    mocks.updateMany.mockResolvedValue({ count: 1 });
    await mocks.run!({ name: "subscription-maintenance" });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0]?.[2]).toBe("SUBSCRIPTION_EXPIRED");
    const criteria = mocks.findMany.mock.calls[1]?.[0].where;
    expect(criteria.status.in).toContain("CANCELED");
    expect(criteria.endsAt.lte).toBeInstanceOf(Date);
  });

  it("does not revoke a period renewed after the expiry scan or send a false expiry notification", async () => {
    mocks.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row]);
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await mocks.run!({ name: "subscription-maintenance" });
    expect(mocks.updateMany.mock.calls[0]?.[0].where.endsAt.lte).toBeInstanceOf(Date);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ transaction: vi.fn(), update: vi.fn(), enqueue: vi.fn() }));
vi.mock("../src/lib/prisma", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("../src/services/telegram.service", () => ({ deliverTelegramMessage: vi.fn() }));

import { expireSubscriptionAndEnqueue } from "../src/services/notification-outbox";

const oldEnd = new Date(Date.now() - 60_000);
const input = { subscriptionId: "fixture-paid", endsAt: oldEnd, message: "Fixture expiry" };
let row: { status: string; endsAt: Date };

beforeEach(() => {
  vi.clearAllMocks();
  row = { status: "CANCELED", endsAt: oldEnd };
  mocks.transaction.mockImplementation(async (run) => run({
    subscription: { updateMany: mocks.update }, notificationOutbox: { createMany: mocks.enqueue },
  }));
  mocks.update.mockImplementation(async ({ where, data }) => {
    if (!where.status.in.includes(row.status) || row.endsAt.getTime() !== where.endsAt.getTime()) return { count: 0 };
    row.status = data.status;
    return { count: 1 };
  });
  mocks.enqueue.mockResolvedValue({ count: 1 });
});

describe("transactional notification expiry", () => {
  it("retires a canceled paid period and enqueues once across retries", async () => {
    expect(await expireSubscriptionAndEnqueue(input)).toBe(true);
    expect(await expireSubscriptionAndEnqueue(input)).toBe(false);
    expect(row.status).toBe("EXPIRED");
    expect(mocks.enqueue).toHaveBeenCalledTimes(1);
  });

  it("rejects a stale expiry snapshot after renewal", async () => {
    row = { status: "ACTIVE", endsAt: new Date(Date.now() + 86_400_000) };
    expect(await expireSubscriptionAndEnqueue(input)).toBe(false);
    expect(row.status).toBe("ACTIVE");
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("does not expire an unpaid row or an unexpired snapshot", async () => {
    row.status = "PENDING_PAYMENT";
    expect(await expireSubscriptionAndEnqueue(input)).toBe(false);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    mocks.transaction.mockClear();
    expect(await expireSubscriptionAndEnqueue({ ...input, endsAt: new Date(Date.now() + 86_400_000) })).toBe(false);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

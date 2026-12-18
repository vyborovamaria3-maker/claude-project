import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/prisma", () => ({
  prisma: { notificationLog: { create: vi.fn().mockResolvedValue({}) } },
}));

for (const [key, value] of Object.entries({
  WEB_ORIGIN: "http://localhost:3000",
  API_PUBLIC_URL: "http://localhost:4000",
  WEB_PUBLIC_URL: "http://localhost:3000",
  DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "a".repeat(64),
  JWT_REFRESH_SECRET: "b".repeat(64),
  TELEGRAM_BOT_TOKEN: "123456:ABC",
  TELEGRAM_BOT_USERNAME: "SolSubBot",
  TELEGRAM_WEBHOOK_SECRET: "webhook-secret-123",
  TELEGRAM_WEBAPP_URL: "http://localhost:3000",
  RPC_ENDPOINT: "https://api.devnet.solana.com",
  TREASURY_WALLET: "11111111111111111111111111111111",
  TREASURY_USDC_TOKEN_ACCOUNT: "11111111111111111111111111111111",
  USDC_MINT: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
})) vi.stubEnv(key, value);

describe("Telegram notification delivery result", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns true and records SENT after a successful Telegram response", async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ ok: true }) } as Response);
    const { sendTelegramMessage } = await import("../src/services/telegram.service");
    const { prisma } = await import("../src/lib/prisma");
    await expect(sendTelegramMessage(
      { id: "user-1", telegramId: "123" } as never,
      "Renewal reminder",
      "RENEWAL_REMINDER" as never,
    )).resolves.toBe(true);
    expect(prisma.notificationLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "SENT", userId: "user-1" }),
    }));
  });

  it("returns false and records FAILED when Telegram rejects the send", async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false, text: async () => "rate limited" } as Response);
    const { sendTelegramMessage } = await import("../src/services/telegram.service");
    const { prisma } = await import("../src/lib/prisma");
    await expect(sendTelegramMessage(
      { id: "user-1", telegramId: "123" } as never,
      "Renewal reminder",
      "RENEWAL_REMINDER" as never,
    )).resolves.toBe(false);
    expect(prisma.notificationLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "FAILED", userId: "user-1" }),
    }));
  });
});


describe("maintenance notification identity and retry policy", () => {
  it("deduplicates only identical period/type events and skips obsolete reminders", async () => {
    const { notificationKey, notificationStillRelevant, retryDelayMs } =
      await import("../src/services/notification-outbox");
    const endsAt = new Date("2026-12-20T00:00:00Z");
    const now = new Date("2026-12-18T00:00:00Z");
    const input = {
      type: "RENEWAL_REMINDER" as const, endsAt, currentEndsAt: endsAt,
      status: "ACTIVE" as const, reminderSentAt: null,
    };
    expect(notificationKey("sub", endsAt, "RENEWAL_REMINDER"))
      .not.toBe(notificationKey("sub", endsAt, "SUBSCRIPTION_EXPIRED"));
    expect(notificationStillRelevant(input, now)).toBe(true);
    expect(notificationStillRelevant({ ...input, currentEndsAt: now }, now)).toBe(false);
    expect(notificationStillRelevant({ ...input, reminderSentAt: now }, now)).toBe(false);
    expect(notificationStillRelevant(input, endsAt)).toBe(false);
    expect(retryDelayMs(1)).toBe(30_000);
    expect(retryDelayMs(8)).toBeLessThanOrEqual(3_600_000);
  });

  it("does not report a successful provider delivery as failed when audit logging fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }));
    const { prisma } = await import("../src/lib/prisma");
    const { sendTelegramMessage } = await import("../src/services/telegram.service");
    vi.mocked(prisma.notificationLog.create).mockRejectedValueOnce(new Error("database down"));
    try {
      await expect(sendTelegramMessage(
        { id: "user-1", telegramId: "123" }, "Reminder", "RENEWAL_REMINDER",
      )).resolves.toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

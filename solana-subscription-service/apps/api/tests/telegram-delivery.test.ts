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
    vi.unstubAllEnvs();
  });

  it("returns true and records SENT after a successful Telegram response", async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: true } as Response);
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

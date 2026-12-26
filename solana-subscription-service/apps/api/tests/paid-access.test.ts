import type { Server } from "node:http";
import express from "express";
import cookieParser from "cookie-parser";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SubscriptionStatus } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  subscription: { findFirst: vi.fn(), updateMany: vi.fn() },
  wallet: { findFirst: vi.fn() }
}));
vi.mock("../src/lib/prisma", () => ({ prisma: mocks }));
vi.mock("../src/lib/redis", () => ({ redis: {} }));
vi.mock("../src/services/subscription.service", () => ({ confirmPayment: vi.fn() }));

for (const [key, value] of Object.entries({
  WEB_ORIGIN: "http://localhost:3000", API_PUBLIC_URL: "http://localhost:4000",
  WEB_PUBLIC_URL: "http://localhost:3000", DATABASE_URL: "postgresql://test:test@localhost:5432/test",
  REDIS_URL: "redis://localhost:6379", JWT_ACCESS_SECRET: "a".repeat(64),
  JWT_REFRESH_SECRET: "b".repeat(64), TELEGRAM_BOT_TOKEN: "123456:ABC",
  TELEGRAM_BOT_USERNAME: "SolSubBot", TELEGRAM_WEBHOOK_SECRET: "fixture-webhook-secret",
  TELEGRAM_WEBAPP_URL: "http://localhost:3000", RPC_ENDPOINT: "https://api.devnet.solana.com",
  TREASURY_WALLET: "11111111111111111111111111111111",
  TREASURY_USDC_TOKEN_ACCOUNT: "11111111111111111111111111111111",
  USDC_MINT: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  PAYMENT_CONFIRMATION_COMMITMENT: "finalized"
})) vi.stubEnv(key, value);

type Row = { id: string; userId: string; status: SubscriptionStatus; endsAt: Date | null; plan: { name: string } };
const now = new Date("2026-12-26T10:00:00Z");
const paidThrough = new Date("2027-01-26T10:00:00Z");
let rows: Row[];
let server: Server;
let base: string;
let token: string;
let issueToken: (userId: string, telegramId: string) => string;
const realFetch = globalThis.fetch;

function matches(row: Row, where: any) {
  return row.userId === where.userId &&
    (typeof where.status === "string" ? row.status === where.status : where.status.in.includes(row.status)) &&
    row.endsAt !== null && row.endsAt > where.endsAt.gt;
}

beforeAll(async () => {
  const [{ default: premium }, { default: webhooks }, { errorHandler }, { signAccessToken }] = await Promise.all([
    import("../src/routes/premium.routes"), import("../src/routes/webhook.routes"),
    import("../src/middleware/error-handler"), import("../src/security/tokens")
  ]);
  issueToken = signAccessToken;
  const app = express();
  app.use(express.json(), cookieParser());
  app.use("/premium", premium);
  app.use("/webhooks", webhooks);
  app.use(errorHandler);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  token = issueToken("user-1", "123456");
  rows = [{ id: "paid-1", userId: "user-1", status: SubscriptionStatus.ACTIVE,
    endsAt: new Date(paidThrough), plan: { name: "Premium" } }];
  mocks.user.findUnique.mockResolvedValue({ id: "user-1", telegramId: "123456" });
  mocks.subscription.findFirst.mockImplementation(async ({ where }) => rows.find((row) => matches(row, where)) ?? null);
  mocks.subscription.updateMany.mockImplementation(async ({ where, data }) => {
    const matching = rows.filter((row) => matches(row, where));
    matching.forEach((row) => Object.assign(row, data));
    return { count: matching.length };
  });
  mocks.wallet.findFirst.mockResolvedValue({ publicKey: "fixture-wallet" });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.telegram.org/")) return new Response('{"ok":true}');
    if (!url.startsWith(base + "/")) throw new Error("External requests forbidden in paid-access tests");
    return realFetch(input, init);
  });
});

function readPremium(cookie = token) {
  return fetch(`${base}/premium/wallet-analytics`, { headers: cookie ? { cookie: `access_token=${cookie}` } : {} });
}
function cancel(secret = "fixture-webhook-secret") {
  return fetch(`${base}/webhooks/telegram`, {
    method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify({ message: { text: "/cancel", chat: { id: 123456 }, from: { id: 123456 } } })
  });
}

describe("paid-through cancellation and analytics honesty", () => {
  it("retains paid access after cancellation and repeated cancellation", async () => {
    expect((await cancel()).status).toBe(200);
    expect(rows[0]?.status).toBe(SubscriptionStatus.CANCELED);
    expect((await cancel()).status).toBe(200);
    expect(rows[0]?.endsAt).toEqual(paidThrough);
    const response = await readPremium();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ wallet: "fixture-wallet", availability: "unavailable",
      balanceSol: null, transactions: null, riskFlags: null });
    expect(JSON.stringify(body)).not.toContain("demo-");
    expect(JSON.stringify(body)).not.toContain("No suspicious drains");
  });

  it("does not cancel unpaid, expired or other-user subscriptions", async () => {
    rows.push(
      { ...rows[0]!, id: "pending", status: SubscriptionStatus.PENDING_PAYMENT },
      { ...rows[0]!, id: "expired", endsAt: new Date(now) },
      { ...rows[0]!, id: "other-user", userId: "user-2" }
    );
    expect((await cancel()).status).toBe(200);
    expect(rows.map((row) => row.status)).toEqual([
      SubscriptionStatus.CANCELED, SubscriptionStatus.PENDING_PAYMENT,
      SubscriptionStatus.ACTIVE, SubscriptionStatus.ACTIVE
    ]);
  });

  it.each([
    [SubscriptionStatus.CANCELED, new Date(now), "user-1"],
    [SubscriptionStatus.ACTIVE, new Date(now.getTime() - 1), "user-1"],
    [SubscriptionStatus.PENDING_PAYMENT, paidThrough, "user-1"],
    [SubscriptionStatus.CANCELED, null, "user-1"],
    [SubscriptionStatus.CANCELED, paidThrough, "user-2"]
  ])("rejects non-entitled rows (%s, %s, %s)", async (status, endsAt, userId) => {
    rows[0] = { ...rows[0]!, status, endsAt, userId };
    expect((await readPremium()).status).toBe(402);
  });

  it("rejects missing and invalid credentials and an invalid webhook secret", async () => {
    expect((await readPremium("")).status).toBe(401);
    expect((await readPremium("invalid-token")).status).toBe(401);
    expect((await cancel("wrong-secret")).status).toBe(401);
    expect(rows[0]?.status).toBe(SubscriptionStatus.ACTIVE);
  });
});

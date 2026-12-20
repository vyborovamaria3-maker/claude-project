import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:3000";
const PASSWORD = "P".repeat(32);

async function openMiniApp(browser) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("https://telegram.org/js/telegram-web-app.js", route => route.fulfill({
    status: 200,
    contentType: "application/javascript",
    body: "",
  }));
  await context.addInitScript(() => {
    window.Telegram = {
      WebApp: {
        initData: "ci-mock-telegram-init-data",
        initDataUnsafe: { user: { id: 424242, first_name: "CI Trader" } },
        ready() {},
        expand() {},
        setHeaderColor() {},
        setBackgroundColor() {},
        openLink() {},
        HapticFeedback: {
          impactOccurred() {},
          notificationOccurred() {},
        },
      },
    };
  });
  const page = await context.newPage();
  await page.route("**/api/miniapp/config", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      monthlyPriceSol: "0.1",
      monthlyPriceUsdt: "10",
      freeDemoEnabled: false,
      demoDays: 7,
      recipientConfigured: true,
    }),
  }));
  return { context, page };
}

async function createPendingCheckout(page) {
  await page.getByPlaceholder("Логин").fill("ci_trader");
  await page.getByRole("button", { name: "Оплатить 0.1 SOL" }).click();
  await page.getByText("0.1 SOL", { exact: true }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Открыть в кошельке" }).waitFor({ state: "visible" });
  assert.equal(await page.locator('input[aria-label="Password"]').inputValue(), "",
    "A password must never be shown before payment verification");
}

async function testPendingThenPaid(browser) {
  const { context, page } = await openMiniApp(browser);
  let verifyCalls = 0;
  try {
    await page.route("**/api/miniapp/create-invoice", route => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        payload: "ci-payload-paid",
        mode: "PAYMENT",
        currency: "SOL",
        displayAmount: "0.1",
        paymentUrl: "solana:11111111111111111111111111111111?amount=0.1",
      }),
    }));
    await page.route("**/api/miniapp/verify-payment", async route => {
      verifyCalls += 1;
      if (verifyCalls === 1) {
        await route.fulfill({
          status: 202,
          contentType: "application/json",
          body: JSON.stringify({ status: "pending" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          status: "paid",
          payload: "ci-payload-paid",
          login: "ci_trader",
          password: PASSWORD,
          subscriptionExpiresAt: "2030-01-01T00:00:00.000Z",
          paymentSignature: "ci-verified-signature",
        }),
      });
    });

    await page.goto(BASE_URL + "/miniapp", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Оплатить 0.1 SOL" }).waitFor({ state: "visible" });
    await createPendingCheckout(page);

    await page.getByRole("button", { name: "Я оплатил — проверить" }).click();
    await page.getByText("Транзакция пока не подтверждена. Продолжаем проверку…")
      .waitFor({ state: "visible" });
    assert.equal(await page.locator('input[aria-label="Password"]').inputValue(), "",
      "Pending verification must not disclose credentials");

    await page.getByRole("button", { name: "Я оплатил — проверить" }).click();
    await page.getByRole("button", { name: "Перейти на сайт POTAPoff" })
      .waitFor({ state: "visible" });
    assert.equal(await page.locator('input[aria-label="Password"]').inputValue(), PASSWORD,
      "Credentials must appear only after a verified paid response");
    assert.equal(await page.getByPlaceholder("Логин").inputValue(), "ci_trader");
    assert.equal(verifyCalls, 2, "The flow should perform one pending and one paid verification");
  } finally {
    await context.close();
  }
}

async function testClosedCheckout(browser) {
  const { context, page } = await openMiniApp(browser);
  try {
    await page.route("**/api/miniapp/create-invoice", route => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        payload: "ci-payload-closed",
        mode: "PAYMENT",
        currency: "SOL",
        displayAmount: "0.1",
        paymentUrl: "solana:11111111111111111111111111111111?amount=0.1",
      }),
    }));
    await page.route("**/api/miniapp/verify-payment", route => route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        status: "checkout_closed",
        error: "This checkout is closed. If you already sent funds, do not pay again.",
      }),
    }));

    await page.goto(BASE_URL + "/miniapp", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Оплатить 0.1 SOL" }).waitFor({ state: "visible" });
    await createPendingCheckout(page);
    await page.getByRole("button", { name: "Я оплатил — проверить" }).click();

    await page.getByText("Платёжный заказ закрыт. Требуется проверка.")
      .waitFor({ state: "visible" });
    await page.getByText(/не оплачивайте повторно/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Открыть в кошельке" }).waitFor({ state: "hidden" });
    assert.equal(await page.locator('input[aria-label="Password"]').inputValue(), "",
      "Closed checkout must never disclose credentials");
  } finally {
    await context.close();
  }
}


async function testLatePaymentRequiresReconciliation(browser) {
  const { context, page } = await openMiniApp(browser);
  try {
    await page.route("**/api/miniapp/create-invoice", route => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        payload: "ci-payload-late-payment",
        mode: "PAYMENT",
        currency: "SOL",
        displayAmount: "0.1",
        paymentUrl: "solana:11111111111111111111111111111111?amount=0.1",
      }),
    }));
    await page.route("**/api/miniapp/verify-payment", route => route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        status: "reconciliation_required",
        error: "Payment found for a closed checkout. Do not pay again.",
        paymentSignature: "ci-late-payment-signature",
      }),
    }));

    await page.goto(BASE_URL + "/miniapp", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Оплатить 0.1 SOL" }).waitFor({ state: "visible" });
    await createPendingCheckout(page);
    await page.getByRole("button", { name: "Я оплатил — проверить" }).click();

    await page.getByText("Платёжный заказ закрыт. Требуется проверка.")
      .waitFor({ state: "visible" });
    await page.getByText(/ci-late-payment-signature/).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Открыть в кошельке" }).waitFor({ state: "hidden" });
    assert.equal(await page.locator('input[aria-label="Password"]').inputValue(), "",
      "A late payment requiring reconciliation must never disclose credentials");
  } finally {
    await context.close();
  }
}

async function testDelayedVerificationIsSerialized(browser) {
  const { context, page } = await openMiniApp(browser);
  let verifyCalls = 0;
  let releaseFirstResponse;
  let notifyFirstRequest;
  let notifyFirstResponse;
  const firstResponseGate = new Promise(resolve => { releaseFirstResponse = resolve; });
  const firstRequestSeen = new Promise(resolve => { notifyFirstRequest = resolve; });
  const firstResponseSent = new Promise(resolve => { notifyFirstResponse = resolve; });
  try {
    await page.clock.install({ time: Date.now() });
    await page.route("**/api/miniapp/create-invoice", route => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        payload: "ci-payload-slow-verify",
        mode: "PAYMENT",
        currency: "SOL",
        displayAmount: "0.1",
        paymentUrl: "solana:11111111111111111111111111111111?amount=0.1",
      }),
    }));
    await page.route("**/api/miniapp/verify-payment", async route => {
      verifyCalls += 1;
      if (verifyCalls === 1) {
        notifyFirstRequest();
        await firstResponseGate;
      }
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({ status: "pending" }),
      });
      if (verifyCalls === 1) notifyFirstResponse();
    });

    await page.goto(BASE_URL + "/miniapp", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Оплатить 0.1 SOL" }).waitFor({ state: "visible" });
    await createPendingCheckout(page);

    await page.clock.fastForward(4_000);
    await Promise.race([
      firstRequestSeen,
      new Promise((_, reject) => setTimeout(() => reject(new Error("Automatic payment verification did not start")), 10_000)),
    ]);

    // Keep the first RPC verification pending while two more polling intervals elapse.
    await page.clock.runFor(8_000);
    assert.equal(verifyCalls, 1,
      "Automatic polling must not overlap a delayed verification request");

    releaseFirstResponse();
    await Promise.race([
      firstResponseSent,
      new Promise((_, reject) => setTimeout(() => reject(new Error("Delayed verification did not finish")), 10_000)),
    ]);
    assert.equal(await page.locator('input[aria-label="Password"]').inputValue(), "",
      "A delayed pending verification must not disclose credentials");
  } finally {
    releaseFirstResponse?.();
    await context.close();
  }
}

const browser = await chromium.launch({ headless: true });
try {
  await testPendingThenPaid(browser);
  await testClosedCheckout(browser);
  await testLatePaymentRequiresReconciliation(browser);
  await testDelayedVerificationIsSerialized(browser);
  console.log("Mini App checkout browser regression passed");
} finally {
  await browser.close();
}

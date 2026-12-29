import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../solana-launcher/package.json", import.meta.url));
const { chromium } = require("playwright");
const staticFile = name => readFile(new URL("../app/static/" + name, import.meta.url), "utf8");
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const id = "1d059ed5-91c0-4bfc-a729-bc1a8b7c081b";
  await page.route("**/*", route => route.abort());
  await page.setContent('<style>.hidden{display:none}</style><div id="content"></div><div id="loginView"><form id="loginForm"></form></div><div id="appView"></div><div id="adminIdentity"></div><div id="toast"></div><div id="loginError"></div><button id="logoutButton"></button><nav id="navigation"><button data-view="users">Users</button></nav><button id="refreshButton"></button><div id="systemClock"></div><div id="viewTitle"></div><template id="loadingTemplate"><p>Loading</p></template>');
  await page.evaluate(id => {
    window.fixture = { active: true, generation: 0, requests: [], ready: false };
    window.fetch = async (path, opts = {}) => {
      const fixture = window.fixture;
      const reply = (body, status = 200) => new Response(JSON.stringify(body), {
        status, headers: { "content-type": "application/json" }
      });
      if (path === "/api/me") return reply({ username: "fixture" });
      if (path === "/api/overview") return reply({ sources: [], logs: [] });
      if (path === "/api/users/access-capability") return reply({ configured: true });
      if (path.startsWith("/api/users?")) return reply({ total: 3, rows: [
        { id, source_id: "potapoff", table: "users", login: "fixture", active: fixture.active,
          telegram_username: "@VerifiedHandle", telegram_username_state: "verified",
          access_control: { id, active: fixture.active, generation: fixture.generation } },
        { id, source_id: "telegram-test", table: "users", login: "external", active: true,
          telegram_username: "@SpoofedFixture", telegram_username_state: "test_fixture",
          access_control: { id, active: true, generation: 0 } },
        { id: "c4f83e1d-745c-466f-aaba-ee8aa2e4a626", source_id: "potapoff", table: "users",
          login: "generic_login", telegram_username: "@SpoofedStore", telegram_username_state: "unverified" }
      ] });
      if (path === "/api/security/reauth") {
        assertFixture(JSON.parse(opts.body).password === "fixture-pass");
        fixture.ready = true;
        return reply({});
      }
      if (path === "/api/users/potapoff/users/" + id + "/access" && opts.method === "PUT") {
        if (!fixture.ready) return reply({ code: "reauth_required", detail: "confirm" }, 428);
        fixture.ready = false;
        const body = JSON.parse(opts.body);
        assertFixture(body.expected_active === fixture.active && body.expected_generation === fixture.generation);
        fixture.requests.push(body);
        fixture.active = body.active;
        fixture.generation++;
        return reply({ changed: true });
      }
      throw new Error("Unexpected fixture request");
    };
    function assertFixture(ok) { if (!ok) throw new Error("Invalid action"); }
  }, id);
  await page.addScriptTag({ content: await staticFile("security-ui-v7.js") });
  await page.addScriptTag({ content: await staticFile("app.js") });
  await page.getByText("Состояние баз", { exact: true }).waitFor();
  await page.getByText("Users", { exact: true }).click();
  const disable = page.getByRole("button", { name: "Отключить", exact: true });
  await disable.waitFor();
  assert.equal(await page.locator("button[data-access-index]").count(), 1);
  assert.equal(await page.getByText("Только просмотр").count(), 2);
  assert.equal(await page.getByRole("columnheader", { name: "Telegram @username" }).count(), 1);
  assert.equal(await page.getByText("@VerifiedHandle", { exact: true }).count(), 1);
  assert.equal(await page.getByText("TEST fixture", { exact: true }).count(), 1);
  assert.equal(await page.getByText("Не подтверждён", { exact: true }).count(), 1);
  assert.equal(await page.getByText("@SpoofedFixture", { exact: true }).count(), 0);
  assert.equal(await page.getByText("@SpoofedStore", { exact: true }).count(), 0);
  page.once("dialog", dialog => dialog.dismiss());
  await disable.click();
  assert.equal(await page.evaluate(() => window.fixture.requests.length), 0);
  page.once("dialog", dialog => dialog.accept());
  await disable.click();
  const gate = page.locator("#adminReauthModal");
  await gate.waitFor();
  await gate.locator("[data-sec-cancel]").click();
  await disable.waitFor();
  assert.equal(await page.evaluate(() => window.fixture.requests.length), 0);
  async function change(button) {
    page.once("dialog", dialog => dialog.accept());
    await button.click();
    await gate.waitFor();
    await gate.locator("#adminSecurityPassword").fill("fixture-pass");
    await gate.locator("#adminSecurityCode").fill("123456");
    await gate.locator("[data-sec-submit]").click();
  }
  await change(disable);
  const restore = page.getByRole("button", { name: "Восстановить", exact: true });
  await restore.waitFor();
  await change(restore);
  await disable.waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixture.requests), [
    { active: false, expected_active: true, expected_generation: 0 },
    { active: true, expected_active: false, expected_generation: 1 }
  ]);
  console.log("Browser UI: canonical-only controls, cancellation, reauth challenge, disable, restore");
} finally {
  await browser.close();
}

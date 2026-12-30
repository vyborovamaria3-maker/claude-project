import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../solana-launcher/package.json", import.meta.url));
const { chromium } = require("playwright");
const staticFile = name => readFile(new URL("../app/static/" + name, import.meta.url), "utf8");
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const uid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const oid = "ffffffff-eeee-4ddd-8ccc-bbbbbbbbbbbb";
  const legacyUid = "22222222-3333-4444-8555-666666666666";
  await page.route("**/*", route => route.abort());
  await page.setContent('<style>.hidden{display:none}</style><div id="content"></div><div id="loginView"><form id="loginForm"></form></div><div id="appView"></div><div id="adminIdentity"></div><div id="toast"></div><div id="loginError"></div><button id="logoutButton"></button><nav id="navigation"><button data-view="users">Users</button></nav><button id="refreshButton"></button><div id="systemClock"></div><div id="viewTitle"></div><template id="loadingTemplate"><p>Loading</p></template>');
  await page.evaluate(({uid, oid, legacyUid}) => {
    window.fixture = { requests: [], ready: false, deleted: false };
    Object.defineProperty(window.crypto, "randomUUID", {value: () => oid});
    window.fetch = async (path, opts = {}) => {
      const fixture = window.fixture;
      const reply = (body, status = 200) => new Response(JSON.stringify(body), {
        status, headers: { "content-type": "application/json" }
      });
      if (path === "/api/me") return reply({ username: "fixture" });
      if (path === "/api/overview") return reply({ sources: [], logs: [] });
      if (path === "/api/users/access-capability" || path === "/api/users/test-hard-delete-capability") return reply({ configured: true });
      if (path.startsWith("/api/users?")) return reply({ total: fixture.deleted ? 2 : 3, rows: [
        ...(!fixture.deleted ? [{id:uid, source_id:"potapoff", table:"users", login:"fixture", active:false,
          telegram_username_state:"test_missing", access_control:{id:uid,active:false,generation:1}}] : []),
        {id:uid,source_id:"telegram-test",table:"users",login:"foreign",active:false,
          telegram_username_state:"test_fixture",access_control:{id:uid,active:false,generation:1}},
        {id:legacyUid.replaceAll("-",""),source_id:"telegram-test",table:"users",login:"legacy",active:true,telegram_username_state:"test_missing"},
        {id:"11111111-2222-4333-8444-555555555555",source_id:"potapoff",table:"users",login:"protected",active:false}
      ]});
      if (path.endsWith("/test-hard-delete-eligibility")) return reply({eligible:true});
      if (path === "/api/security/reauth") {
        if (JSON.parse(opts.body).password !== "fixture-pass") throw new Error("Wrong synthetic password");
        fixture.ready = true; return reply({});
      }
      if (path === "/api/users/potapoff/users/" + uid + "/test-hard-delete" && opts.method === "POST") {
        if (!fixture.ready) return reply({code:"reauth_required",detail:"confirm"},428);
        fixture.ready = false; fixture.requests.push({path,body:JSON.parse(opts.body)});
        return reply({operation_id:oid,status:"pending"},202);
      }
      if (path === "/api/users/test-hard-delete-operations/" + oid) return reply({operation_id:oid,status:"core_deleted",revoked_generation:1});
      if (path === "/api/users/test-hard-delete-operations/" + oid + "/reconcile" && opts.method === "POST") {
        if (!fixture.ready) return reply({code:"reauth_required",detail:"confirm"},428);
        fixture.ready = false;fixture.requests.push({path,body:JSON.parse(opts.body)});fixture.deleted = true;
        return reply({operation_id:oid,status:"completed"});
      }
      throw new Error("Unexpected fixture request");
    };
  }, {uid,oid,legacyUid});
  await page.addScriptTag({content:await staticFile("security-ui-v7.js")});
  await page.addScriptTag({content:await staticFile("app.js")});
  await page.getByText("Состояние баз", {exact:true}).waitFor();
  await page.getByText("Users", {exact:true}).click();
  const hard = page.getByRole("button",{name:"Удалить полностью (TEST)",exact:true});
  await hard.waitFor();
  assert.equal(await page.locator("button[data-hard-delete-index]").count(),2);
  const legacyButton = page.getByRole("button",{name:"Удалить TEST-only",exact:true});
  await legacyButton.waitFor();
  assert.deepEqual((await page.locator("thead th").allTextContents()).slice(0,4),
    ["Доступ","Логин","Telegram @username","Статус"]);
  const clickDialog = async (button, answer) => {
    const handled = new Promise((resolve, reject) => page.once("dialog", async d => {
      try { if (answer === null) await d.dismiss(); else await d.accept(answer); resolve(); }
      catch (error) { reject(error); }
    }));
    await Promise.all([handled, button.click()]);
  };
  const legacyCancel = await legacyButton.elementHandle();
  await clickDialog(legacyButton, null);
  await page.waitForFunction(node => !node.isConnected, legacyCancel);
  await hard.waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.requests.length),0);
  const cancelled = await hard.elementHandle();
  await clickDialog(hard, null);
  await page.waitForFunction(node => !node.isConnected, cancelled);
  await hard.waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.requests.length),0);
  const invalid = await hard.elementHandle();
  await clickDialog(hard, "wrong");
  await page.waitForFunction(node => !node.isConnected, invalid);
  await hard.waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.requests.length),0);
  const gate=page.locator("#adminReauthModal");
  const unconfirmed = await hard.elementHandle();
  await clickDialog(hard, uid);
  await gate.waitFor();await gate.locator("[data-sec-cancel]").click();
  await page.waitForFunction(node => !node.isConnected, unconfirmed);
  await hard.waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.requests.length),0);
  const confirmed = await hard.elementHandle();
  await clickDialog(hard, uid);
  await gate.waitFor();
  await gate.locator("#adminSecurityPassword").fill("fixture-pass");
  await gate.locator("#adminSecurityCode").fill("123456");
  await gate.locator("[data-sec-submit]").click();
  await page.waitForFunction(node => !node.isConnected, confirmed);
  await hard.waitFor();
  assert.deepEqual(await page.evaluate(()=>window.fixture.requests), [{
    path:"/api/users/potapoff/users/"+uid+"/test-hard-delete",
    body:{operation_id:oid,confirm_user_id:uid,expected_generation:1}
  }]);
  const field=page.locator("#testDeleteOperationId");await field.fill(oid);
  await page.getByRole("button",{name:"Проверить операцию"}).click();
  await page.getByText("Core удалён", {exact:false}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.requests.length),1);
  await clickDialog(page.getByRole("button",{name:"Сверить и продолжить TEST"}), oid);
  await gate.waitFor();
  await gate.locator("#adminSecurityPassword").fill("fixture-pass");
  await gate.locator("#adminSecurityCode").fill("123456");
  await gate.locator("[data-sec-submit]").click();
  await hard.waitFor({state:"detached"});
  assert.deepEqual(await page.evaluate(()=>window.fixture.requests[1]), {
    path:"/api/users/test-hard-delete-operations/"+oid+"/reconcile",
    body:{confirm_operation_id:oid}
  });
  assert.equal(await page.evaluate(()=>window.fixture.requests.length),2);
  console.log("Actual Chromium UI: canonical TEST-only hard delete; typed UUID; MFA/reauth; pending/status/reconcile; no automatic replay");
} finally {
  await browser.close();
}


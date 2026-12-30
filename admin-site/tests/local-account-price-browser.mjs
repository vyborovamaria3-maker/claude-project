import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.ADMIN_BROWSER_PLAYWRIGHT || "playwright");
const staticFile = name => readFile(new URL("../app/static/" + name, import.meta.url), "utf8");
const options = {headless:true};
if (process.env.ADMIN_BROWSER_EXECUTABLE) options.executablePath=process.env.ADMIN_BROWSER_EXECUTABLE;
const browser = await chromium.launch(options);
try {
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:"reduce"});
  const ordinary="11111111-2222-4333-8444-555555555555";
  const test="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const legacy="22222222-3333-4444-8555-666666666666";
  const operation="ffffffff-eeee-4ddd-8ccc-bbbbbbbbbbbb", legacyOperation="eeeeeeee-1111-4aaa-8ccc-bbbbbbbbbbbb";
  await page.route("**/*",route=>route.abort());
  await page.setContent('<style>.hidden{display:none}</style><div id="content"></div><div id="loginView"><form id="loginForm"></form></div><div id="appView"></div><div id="adminIdentity"></div><div id="toast"></div><div id="loginError"></div><button id="logoutButton"></button><nav id="navigation"><button data-view="users">Users</button><button id="subscriptionNav">Subscription</button></nav><button id="refreshButton"></button><div id="systemClock"></div><div id="viewTitle"></div><template id="loadingTemplate"><p>Loading</p></template>');
  await page.addStyleTag({content:await staticFile("styles.css")});
  await page.evaluate(({ordinary,test,legacy,operation,legacyOperation})=>{
    window.fixture={writes:[],active:true,generation:0,testDeleted:false,legacyDeleted:false,price:{monthly_price_sol:"0",monthly_price_usdt:"0",revision:0,scope:"test-website-prices",network:"solana",live_payments_enabled:false,session_only:true}};
    const f=window.fixture;
    let uuids=[operation,legacyOperation]; Object.defineProperty(window.crypto,"randomUUID",{value:()=>uuids.shift()});
    window.prompt=()=>{throw new Error("Manual UUID prompt forbidden in local mode")};
    window.confirm=()=>{throw new Error("Native confirmation forbidden in local mode")};
    window.fetch=async(path,opt={})=>{
      const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
      if(path==="/api/me")return response({username:"fixture"});
      if(path==="/api/overview")return response({sources:[],logs:[]});
      if(path==="/api/login/options")return response({remember_me_available:true});
      if(path==="/api/users/access-capability"||path==="/api/users/test-hard-delete-capability")return response({configured:true,session_only:true});
      if(path.startsWith("/api/users?"))return response({total:4,rows:[
        {id:ordinary,source_id:"potapoff",table:"users",login:"ordinary",active:f.active,access_control:{id:ordinary,active:f.active,generation:f.generation}},
        ...(!f.testDeleted?[{id:test,source_id:"potapoff",table:"users",login:"verified-test",active:false,access_control:{id:test,active:false,generation:1}}]:[]),
        ...(!f.legacyDeleted?[{id:legacy.replaceAll("-",""),source_id:"telegram-test",table:"users",login:"legacy-test",active:true}]:[]),
        {id:"12345678-2222-4333-8444-555555555555",source_id:"potapoff",table:"users",login:"protected"}
      ]});
      if(path==="/api/users/potapoff/users/"+ordinary+"/access"&&opt.method==="PUT"){
        const b=JSON.parse(opt.body);if(b.confirm_user_id!==ordinary||b.expected_active!==f.active||b.expected_generation!==f.generation)throw Error("Wrong selected access target");
        f.writes.push({path,body:b});f.active=b.active;f.generation++;return response({changed:true});
      }
      if(path.endsWith("/test-hard-delete-eligibility"))return response({eligible:true});
      if(path==="/api/users/potapoff/users/"+test+"/test-hard-delete"&&opt.method==="POST"){
        const b=JSON.parse(opt.body);if(b.confirm_user_id!==test||b.expected_generation!==1||b.operation_id!==operation)throw Error("Wrong selected TEST target");
        f.writes.push({path,body:b});return response({operation_id:operation,status:"pending"},202);
      }
      if(path==="/api/users/telegram-test/users/"+legacy+"/test-hard-delete"&&opt.method==="POST"){
        const b=JSON.parse(opt.body);if(b.confirm_user_id!==legacy||b.expected_generation!==0||b.operation_id!==legacyOperation)throw Error("Wrong selected legacy TEST target");
        f.writes.push({path,body:b});f.legacyDeleted=true;return response({operation_id:legacyOperation,status:"completed"});
      }
      if(path==="/api/users/test-hard-delete-operations/"+operation+"/reconcile"&&opt.method==="POST"){
        const b=JSON.parse(opt.body);if(b.confirm_operation_id!==operation)throw Error("Wrong reconciliation target");
        f.writes.push({path,body:b});f.testDeleted=true;return response({operation_id:operation,status:"completed"});
      }
      if(path==="/api/subscription-settings/telegram-test")return response({scope:"telegram-test-only",payments_enabled:false,enabled:false,revision:0});
      if(path==="/api/subscription-settings/telegram-test/prices"){
        if(opt.method==="PUT"){const b=JSON.parse(opt.body);if(b.confirm_revision!==f.price.revision||b.expected_revision!==f.price.revision)throw Error("Wrong confirmed revision");
          f.writes.push({path,body:b});f.price={...f.price,monthly_price_sol:b.monthly_price_sol,monthly_price_usdt:b.monthly_price_usdt,revision:f.price.revision+1};}
        return response(f.price);
      }
      if(path==="/api/security/reauth")throw Error("Redundant reauthentication in local fixture");
      throw Error("Unexpected route "+path);
    };
  },{ordinary,test,legacy,operation,legacyOperation});
  await page.addScriptTag({content:await staticFile("security-ui-v7.js")});
  await page.addScriptTag({content:await staticFile("app.js")});
  await page.addScriptTag({content:await staticFile("subscription-ui.js")});
  await page.getByText("Состояние баз",{exact:true}).waitFor();
  await page.getByText("Users",{exact:true}).click();
  const dialog=page.locator("#accountActionDialog");
  const count=()=>page.evaluate(()=>window.fixture.writes.length);
  const disable=page.getByRole("button",{name:"Отключить",exact:true});
  await disable.click();await dialog.waitFor();
  assert((await dialog.innerText()).includes(ordinary));assert((await dialog.innerText()).includes("ordinary"));
  await dialog.getByRole("button",{name:"Отмена"}).click();await dialog.waitFor({state:"detached"});
  assert.equal(await count(),0);
  await disable.click();await dialog.getByRole("button",{name:"Подтвердить"}).click();
  const restore=page.getByRole("row").filter({hasText:"ordinary"}).getByRole("button",{name:"Восстановить",exact:true});await restore.waitFor();
  assert.equal(await count(),1);await restore.click();await dialog.waitFor();
  assert((await dialog.innerText()).includes(ordinary));await dialog.getByRole("button",{name:"Подтвердить"}).click();
  await page.waitForFunction(()=>window.fixture.writes.length===2);
  // This canonical TEST row is already disabled; select explicitly by row login.
  await page.getByRole("row").filter({hasText:"verified-test"}).getByRole("button",{name:"Удалить полностью (TEST)"}).click();
  await dialog.waitFor();assert((await dialog.innerText()).includes(test));assert((await dialog.innerText()).includes("необратимо")||(await dialog.innerText()).includes("Необратимо"));
  await dialog.getByRole("button",{name:"Отмена"}).click();await dialog.waitFor({state:"detached"});assert.equal(await count(),2);
  await page.getByRole("row").filter({hasText:"verified-test"}).getByRole("button",{name:"Удалить полностью (TEST)"}).click();
  await dialog.getByRole("button",{name:"Подтвердить"}).click();
  await page.waitForFunction(()=>window.fixture.writes.length===3);
  await page.locator("#testDeleteOperationId").fill(operation);
  await page.getByRole("button",{name:"Сверить и продолжить TEST"}).click();
  await dialog.waitFor();assert((await dialog.innerText()).includes(operation));
  await dialog.getByRole("button",{name:"Подтвердить"}).click();
  await dialog.waitFor({state:"detached"});
  await page.getByRole("row").filter({hasText:"verified-test"}).waitFor({state:"detached"});
  assert.equal(await count(),4);
  await page.getByRole("row").filter({hasText:"legacy-test"}).getByRole("button",{name:"Удалить TEST-only"}).click();
  await dialog.waitFor();assert((await dialog.innerText()).includes(legacy));await dialog.getByRole("button",{name:"Подтвердить"}).click();
  await dialog.waitFor({state:"detached"});
  await page.getByRole("row").filter({hasText:"legacy-test"}).waitFor({state:"detached"});
  assert.equal(await count(),5);
  await page.getByText("Subscription",{exact:true}).click();
  await page.locator("#localMonthlySOL").fill("0.123456789");await page.locator("#localMonthlyUSDT").fill("19.000001");
  await page.getByRole("button",{name:"Сохранить цены"}).click();await dialog.waitFor();
  assert((await dialog.innerText()).includes("0 → 0.123456789"));assert((await dialog.innerText()).includes("0 → 19.000001"));
  await dialog.getByRole("button",{name:"Отмена"}).click();await dialog.waitFor({state:"detached"});assert.equal(await count(),5);
  await page.getByRole("button",{name:"Сохранить цены"}).click();await dialog.getByRole("button",{name:"Подтвердить"}).click();
  await page.waitForFunction(()=>window.fixture.writes.length===6);
  const writes=await page.evaluate(()=>window.fixture.writes);
  assert.deepEqual(writes.at(-1).body,{monthly_price_sol:"0.123456789",monthly_price_usdt:"19.000001",expected_revision:0,confirm_revision:0});
  assert.equal(await page.locator("#adminReauthModal").count(),0);
  console.log("PASS Chromium: explicit identity/revision modal, Cancel no writes, canonical account + TEST reconcile + exact two-currency price, no duplicate password/MFA");
}finally{await browser.close()}

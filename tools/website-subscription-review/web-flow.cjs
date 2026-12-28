// Integrates the real React screen, Next BFF and canonical FastAPI/auth/database on a local no-network bridge.
const fs=require("node:fs"),path=require("node:path"),Module=require("node:module"),assert=require("node:assert/strict");
const readline=require("node:readline"),{spawn}=require("node:child_process"),crypto=require("node:crypto");
const real=process.env.EXISTING_LAUNCHER||path.resolve(__dirname,"../../solana-launcher");const mod=n=>require(require.resolve(n,{paths:[real]}));
const ts=mod("typescript"),{JSDOM}=mod("jsdom");
const base=path.resolve(__dirname,"../../solana-launcher"),origin="https://localhost:28443",api="/api/v1/web-subscriptions";
const dom=new JSDOM('<div id="root"></div>',{url:origin+"/subscription",pretendToBeVisual:true});
const w=dom.window;
for(const k of ["window","document","HTMLElement","HTMLInputElement","Event","MouseEvent","sessionStorage","location","navigator","MutationObserver","Node"]){
 const v=k==="window"?w:w[k];Object.defineProperty(global,k,{configurable:true,value:v,writable:true});
}
const React=mod("react"),ReactDOM=mod("react-dom/client"),{act}=React;
const fireEvent={change(node,{target}){Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,"value").set.call(node,target.value);node.dispatchEvent(new w.Event("input",{bubbles:true}));},click(node){node.click();}};
async function waitFor(fn,{timeout}){const start=Date.now(); for(;;){try{return fn()}catch(e){if(Date.now()-start>timeout)throw Error(e.message+" | UI: "+document.body.textContent.slice(-550));} await act(async()=>{await new Promise(r=>setTimeout(r,20))});}}
global.IS_REACT_ACT_ENVIRONMENT=true;
function compile(rel,extras={}){
 const f=path.join(base,rel),s=fs.readFileSync(f,"utf8");
 const r=ts.transpileModule(s,{fileName:f,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
 assert.deepEqual((r.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).map(d=>d.code),[]);
 const m=new Module(f);m.paths=Module._nodeModulePaths(real);
 m.require=(id)=>extras[id]||mod(id);m._compile(r.outputText,f);return m.exports;
}
const v=compile("lib/web-subscription-view.ts"),proxy=compile("lib/web-subscription-proxy.ts").forwardWebSubscription;
const handlers=compile("app/api/v1/web-subscriptions/[...action]/route.ts",{"@/lib/web-subscription-proxy":{forwardWebSubscription:(req,parts)=>proxy(req,parts,transport)}});
const panel=compile("app/subscription/WebsiteSubscription.tsx",{"@/lib/web-subscription-view":v}).default;
const page=compile("app/subscription/page.tsx",{"./WebsiteSubscription":{default:panel,__esModule:true},"next/navigation":{notFound(){throw Error("NotFound")}}});
process.env.POTAPOFF_WEB_SUBSCRIPTION_ENABLED="1";process.env.POTAPOFF_WEB_SUBSCRIPTION_ORIGIN=origin;
process.env.POTAPOFF_WEB_SUBSCRIPTION_BACKEND_URL="http://fixture.invalid";
const child=spawn("python",["-u",path.join(__dirname,"bridge.py")],{windowsHide:true,stdio:["pipe","pipe","inherit"]});
const exit=new Promise((res,rej)=>{child.on("exit",c=>c===0?res():rej(Error("Fixture code "+c)));child.on("error",rej)});
const rl=readline.createInterface({input:child.stdout}),reader=rl[Symbol.asyncIterator]();
const next=async()=>{const v=await reader.next();if(v.done)throw Error("Unexpected bridge disconnect");return JSON.parse(v.value)};
let lane=Promise.resolve(),cookie="";
const bridge=(op)=>{const job=lane.then(async()=>{child.stdin.write(JSON.stringify(op)+"\n");return next()});lane=job.catch(()=>{});return job;};
const transport=async(url,op)=>{
 assert.equal(url.origin,"http://fixture.invalid");const o=await bridge({path:url.pathname,method:op.method,headers:op.headers,body:op.body});
 return new Response(JSON.stringify(o.body),{status:o.status,headers:o.headers});
};
const net=async(url,op={})=>{
 const u=new URL(String(url),origin);assert.equal(u.origin,origin);assert(u.pathname.startsWith(api+"/"));
 const parts=u.pathname.slice(api.length+1).split("/");
 const headers=new Headers(op.headers||{});if(cookie)headers.set("cookie",cookie+"; unrelated=must_not_forward");
 headers.set("origin",origin);headers.set("sec-fetch-site","same-origin");headers.set("host","localhost:28443");
 const method=op.method||"GET"; const r=await handlers[method](new Request(u,{method,headers,...(op.body?{body:op.body}:{})}),{params:Promise.resolve({action:parts})});
 if(r.headers.has("set-cookie"))cookie=r.headers.get("set-cookie").split(";")[0];return r;
};
global.fetch=net;const text=()=>document.body.textContent;
const has=fragment=>waitFor(()=>assert(text().includes(fragment),fragment),{timeout:10000});
const button=fragment=>Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes(fragment));
const click=btn=>act(async()=>{assert(btn?.tagName==="BUTTON"&&!btn.disabled);fireEvent.click(btn)});
let root;
async function mount(){
 if(root){await act(async()=>root.unmount());document.querySelector("#root").replaceChildren()}
 root=ReactDOM.createRoot(document.querySelector("#root"));await act(async()=>root.render(React.createElement(page.default)));
}
async function run(){
 const creds=await next();assert(creds.fixture_ready);
 process.env.NEXT_PUBLIC_WEB_SUBSCRIPTION_LINK="1";
 const Entry=compile("components/WebsiteSubscriptionEntry.tsx",{"next/link":{__esModule:true,default:({prefetch,children,...props})=>React.createElement("a",props,children)}}).default;
 for(const source of ["components/LoginPage.tsx","app/settings/page.tsx"])assert(fs.readFileSync(path.join(base,source),"utf8").includes("<WebsiteSubscriptionEntry"),source);
 root=ReactDOM.createRoot(document.querySelector("#root"));await act(async()=>root.render(React.createElement(Entry,{renew:true})));
 assert.equal(document.querySelector('a').getAttribute("href"),"/subscription");
 await mount();await has("Вход для продления");
 await act(async()=>{
  fireEvent.change(document.querySelector('input[autocomplete="username"]'),{target:{value:creds.login}});
  fireEvent.change(document.querySelector('input[type="password"]'),{target:{value:creds.password}});
 });
 await click(button("Войти для продления"));await has("0.123456789 SOL");
 assert(text().includes("19.500001 USDT")&&text().includes("Тестовая касса."));
 for(const [cur,price,days] of [["SOL","0.123456789",30],["USDT","19.500001",60]]){
  await click(button(price+" "+cur));await has("Счёт: "+price+" "+cur);
  assert(!document.querySelector('a[href^="solana:"]'));
  const stored=JSON.parse(sessionStorage.getItem("potapoff.website.subscription-order.v1"));
  assert(v.ID.test(stored.id));
  if(cur==="USDT"){
    const cfg=await bridge({op:"preference",sol:"0.15",usdt:"22.000002"});assert(cfg.ready);
    sessionStorage.clear(); // simulate closing a device: recover canonical owner pending order by server id
    await mount();await has("Счёт: 19.500001 USDT");
  }
  await click(button("Проверить оплату"));await has("Подтверждённый перевод пока не найден");
  await bridge({op:"fixture_transfer",id:stored.id});
  await click(button("Проверить оплату"));await has("Тестовая оплата подтверждена");
  const duplicate=await net(api+"/orders/"+stored.id+"/verify",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
  assert.equal(duplicate.status,cur==="SOL"?200:429); // 6th manual verify per minute is correctly rate-limited
  const check=await bridge({op:"entitlement"});assert.equal(check.days,days);assert.equal(check.credentials_unchanged,true);
  await click(button("К тарифам"));await has("Выберите валюту");
 }
 await has("22.000002 USDT");
 // Check the external entrypoint remains unavailable before explicit enablement.
 process.env.POTAPOFF_WEB_SUBSCRIPTION_ENABLED="0";assert.throws(()=>page.default(),/NotFound/);
 assert.equal((await net(api+"/settings")).status,404);
 console.log("PASS: actual Settings/sign-in → React subscription screen → scoped renewal login → Next BFF → canonical FastAPI/session → isolated shared tariff store and User DB; SOL +30d, USDT +30d, stale order price kept, reload/verify idempotent, password and profile preserved. No wallet link, real payment or external request.");
}
(async()=>{try{await run()}finally{if(root)await act(async()=>root.unmount());dom.window.close();child.stdin.end(JSON.stringify({op:"quit"})+"\n");await exit;rl.close()}})().catch(e=>{console.error(e.message);process.exitCode=1;});

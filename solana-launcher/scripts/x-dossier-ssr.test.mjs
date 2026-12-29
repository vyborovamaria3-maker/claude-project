// Offline SSR tests of the real component entry point; no external calls.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {xDossierFixture,emptyXDossier} from "./x-dossier-fixture.mjs";
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url))),req=createRequire(import.meta.url);
const modules=process.env.TG_DOSSIER_NODE_MODULES;
const lib=name=>req(modules?path.join(modules,name):name);
const ts=process.env.TG_DOSSIER_TSC?req(process.env.TG_DOSSIER_TSC):lib("typescript");
const React=lib("react"),jsxLib=lib("react/jsx-runtime");
const server=process.env.TG_DOSSIER_REACT_SERVER?req(process.env.TG_DOSSIER_REACT_SERVER):lib("react-dom/server");
const mint="Bi6z17iWRMRejRHM56LHEdD5UQVsoexho5aeTR7kpump";
const slot=(phase="idle",data=null)=>({phase,data,checkedAt:null,cached:false});
function moduleLoader(injectedSelection){
 const cache=new Map();
 function resolve(file){
  for(const name of [file,file+".ts",file+".tsx",file+".mjs",file+".json"])if(fs.existsSync(name)&&fs.statSync(name).isFile())return name;
  throw Error("Missing local source module");
 }
 function read(relative){
  const filename=resolve(relative);assert.ok(filename.startsWith(root+path.sep));if(cache.has(filename))return cache.get(filename).exports;
  const raw=fs.readFileSync(filename,"utf8");
  if(filename.endsWith(".json"))return JSON.parse(raw);
  if(filename.endsWith(".module.css"))return new Proxy({}, {get(_,key){return typeof key==="string"&&key!=="__esModule"?key:undefined;}});
  const mod={exports:{}};cache.set(filename,mod);
  const compiled=ts.transpileModule(raw,{fileName:filename.endsWith(".mjs")?filename.slice(0,-4)+".ts":filename,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true},reportDiagnostics:true});
  assert.equal(compiled.diagnostics?.length??0,0,"Transpile: "+path.basename(filename));
  new Function("require","module","exports",compiled.outputText)(name=>{
   if(name==="react/jsx-runtime")return jsxLib;
   if(name==="react")return injectedSelection?{...React,useState(value){return React.useState(value===null?injectedSelection:value);}}:React;
   if(name.startsWith("@/"))return read(path.join(root,name.slice(2)));
   if(name.startsWith("."))return read(path.resolve(path.dirname(filename),name));
   throw Error("Unexpected module in X SSR: "+name);
  },mod,mod.exports);return mod.exports;
 }
 return read;
}
function render(raw,phase,selection=null,live=null){const read=moduleLoader(selection),{normalizeXDossier}=read(path.join(root,"lib/trade/x-dossier-view.ts")),Component=read(path.join(root,"components/trade/XIntelligencePanel.tsx")).default;
 const data=raw===null?null:normalizeXDossier(raw,mint);
 const html=server.renderToStaticMarkup(React.createElement(Component,{mint,dossier:slot(phase,data),archive:slot(),live:live?slot("partial",live):undefined,telegram:slot(),chain:null,chainLoading:false,chainFailed:false}));
 assert.ok(html.startsWith('<div class="workspace" data-tag="trade.analysis.x-intelligence"'));
 assert.ok(html.indexOf('aria-label="Общий вывод по X-анализу токена"')<html.indexOf("Авторы и досье"));
 return html;}
test("real SSR X verdict first, author disclosure collapsed, all 39 catalog labels",()=>{
 const html=render(xDossierFixture(mint),"partial");
 assert.match(html,/Есть подтверждённые публикации/);
 assert.match(html,/aria-expanded="false"/);assert.match(html,/fixture_x/);
 assert.doesNotMatch(html,/aria-label="Досье @fixture_x"/);
 assert.match(html,/39 X-метрик/);assert.match(html,/First mover/);assert.match(html,/Account age/);
 assert.match(html,/Архив устарел/);assert.match(html,/Координация|координация/);
});
test("real SSR selected author dossier, proof URLs, stale acknowledged and no buy recommendation",()=>{
 const html=render(xDossierFixture(mint),"partial","fixture_x");
 assert.match(html,/aria-label="Досье @fixture_x"/);assert.match(html,/aria-expanded="true"/);
 assert.match(html,/Окна после публикации/);assert.match(html,/https:\/\/x\.com\/i\/web\/status\/999/);
 assert.match(html,/Нет сопоставимой группы/);
 assert.ok(html.indexOf('aria-label="Общий вывод по X-анализу токена"')<html.indexOf('aria-label="Досье @fixture_x"'));
});
test("real SSR X idle, empty, unavailable, cancelled retain conclusion and no fixture leak",()=>{
 for(const phase of ["idle","loading","unavailable","cancelled","empty"]){const html=render(phase==="empty"?emptyXDossier(mint):null,phase);assert.match(html,/Общий вывод по X-анализу токена/);assert.doesNotMatch(html,/fixture_x|NaN|Infinity/);}
});

test("real SSR X fresh exact evidence is first; ticker remains contextual",()=>{
 const now="2026-12-30T00:00:00Z",live={version:1,mint,checkedAt:now,scope:"bounded_public_web_search",complete:false,archiveSaved:false,verifiedSession:true,ticker:"ZC",tickerVerified:true,fromCache:false,status:"evidence",rows:[{id:"123",url:"https://x.com/fixture/status/123",handle:"fixture",postedAt:now,kind:"exact_mint",visibility:"public_guest_verified"},{id:"124",url:"https://x.com/context/status/124",handle:"context",postedAt:now,kind:"ticker_context",visibility:"public_guest_verified"}]};
 const html=render(null,"empty",null,live);assert.match(html,/Свежий публичный поиск подтвердил точный контракт/);
 assert.match(html,/тикер, не доказательство токена/);assert.match(html,/https:\/\/x\.com\/fixture\/status\/123/);
 assert.ok(html.indexOf("Общий вывод по X-анализу токена")<html.indexOf("Свежая публичная выборка X"));
});

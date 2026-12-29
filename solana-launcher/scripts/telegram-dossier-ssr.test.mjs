// Offline SSR tests of the real component entry point; no external calls.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {telegramDossierFixture,emptyTelegramDossier} from "./telegram-dossier-fixture.mjs";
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
  const compiled=ts.transpileModule(raw,{fileName:filename,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true},reportDiagnostics:true});
  assert.equal(compiled.diagnostics?.length??0,0,"Transpile: "+path.basename(filename));
  new Function("require","module","exports",compiled.outputText)(name=>{
   if(name==="react/jsx-runtime")return jsxLib;
   if(name==="react")return injectedSelection?{...React,useState(value){return React.useState(value===null?injectedSelection:value);}}:React;
   if(name.startsWith("@/"))return read(path.join(root,name.slice(2)));
   if(name.startsWith("."))return read(path.resolve(path.dirname(filename),name));
   throw Error("Unexpected module in Telegram SSR: "+name);
  },mod,mod.exports);return mod.exports;
 }
 return read;
}
function render(raw,phase,selection=null){
 const read=moduleLoader(selection);
 const {normalizeTelegramDossier}=read(path.join(root,"lib/trade/telegram-dossier-view.ts"));
 const Component=read(path.join(root,"components/trade/TelegramArchivePanel.tsx")).default;
 const data=raw===null?null:normalizeTelegramDossier(raw,mint);
 const html=server.renderToStaticMarkup(React.createElement(Component,{mint,dossier:slot(phase,data),archive:slot(),live:slot(),twitter:slot(),chain:null,chainLoading:false,chainFailed:false}));
 assert.ok(html.startsWith('<div class="workspace" data-tag="trade.analysis.telegram-archive"'));
 const verdict=html.indexOf('data-tag="trade.analysis.telegram-verdict"');
 assert.ok(verdict>0&&verdict<html.indexOf("Профили каналов")||verdict>0&&verdict<html.indexOf("Каналы текущего токена"));
 return html;
}
test("real SSR verdict first, channel cards collapsed, fixture evidence no invented score",()=>{
 const html=render(telegramDossierFixture(mint),"partial");
 assert.match(html,/Есть наблюдаемый явный колл/);
 assert.match(html,/aria-expanded="false"/);
 assert.doesNotMatch(html,/data-tag="trade.analysis.telegram-dossier-expanded"/);
 assert.match(html,/fixture_alpha/);
 assert.match(html,/Не весь Telegram/);
 assert.match(html,/data-tag="trade.analysis.telegram-feature-table"/);
 assert.doesNotMatch(html,/data-tag="trade.analysis.telegram-feature-table" open/);
});
test("real SSR selected state: history and evidence beneath persistent verdict; missing metrics unknown",()=>{
 // Inject the selected handle as the test-only initial hook state; actual
 // keyboard/button expansion is separately covered by search-bar E2E.
 const html=render(telegramDossierFixture(mint),"partial","@fixture_alpha");
 assert.match(html,/data-tag="trade.analysis.telegram-dossier-expanded"/);assert.match(html,/aria-expanded="true"/);
 assert.match(html,/Поведение цены после колла/);assert.match(html,/Медиана 24ч/);assert.match(html,/История уникальных коллов/);
 assert.match(html,/https:\/\/t\.me\/fixture_alpha\/99/);
 assert.ok(html.indexOf("trade.analysis.telegram-verdict")<html.indexOf("trade.analysis.telegram-dossier-expanded"));
 assert.match(html,/Нет сопоставимой группы/);
});
test("real SSR handles unavailable, empty, loading, cancelled sources with no crash or synthetic scores",()=>{
 for(const phase of ["idle","loading","unavailable","cancelled","empty"]){const html=render(phase==="empty"?emptyTelegramDossier(mint):null,phase);
   assert.match(html,/trade.analysis.telegram-verdict/);assert.match(html,/выборка не означает отсутствия интереса/);
   assert.doesNotMatch(html,/fixture_alpha|NaN|Infinity|Положительная доходность/);
 }
});

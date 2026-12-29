import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
const root=path.dirname(fileURLToPath(import.meta.url)),req=createRequire(import.meta.url),ts=req(process.env.TG_REGRESSION_TSC||"typescript"),site=path.resolve(root,"..");
const read=f=>fs.readFileSync(path.join(site,f),"utf8");
const route=read("app/api/trade/telegram-public-query/route.ts"),ui=read("components/trade/TelegramLivePublicPanel.tsx"),archive=read("components/trade/TelegramArchivePanel.tsx");
test("Telegram live source route compiles and permits explicit POST only",()=>{for(const [f,s] of [["route.ts",route],["TelegramLivePublicPanel.tsx",ui],["TelegramArchivePanel.tsx",archive]]){const c=ts.transpileModule(s,{fileName:f,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020},reportDiagnostics:true});assert.equal(c.diagnostics.length,0)}assert.match(route,/export async function POST/);assert.doesNotMatch(route,/export async function GET/)});
test("Telegram bridge POST requires same origin and auth forwarding; no retries",()=>{assert.match(route,/same_origin_required/);assert.match(route,/requireProdAuth\(request,true\)/);assert.match(route,/Authorization:auth/);assert.match(route,/getBackendBaseUrl\(\)/);assert.doesNotMatch(route,/forwardedSubscriberHeaders|backendBaseCandidates/);assert.match(route,/redirect:\"error\"/);assert.doesNotMatch(route,/for\s*\(.*base/) });
test("live public read requires explicit unified Analyze action; panels never fetch independently",()=>{
 const page=read("app/trade/analysis/page.tsx"),loaders=read("lib/trade/unified-source-loaders.ts"),coord=read("lib/trade/unified-source-coordinator.ts");
 assert.match(page,/if \(explicit\) sourceCoordinator\.start\(m,requestId,refresh\)/);
 assert.match(page,/onSearch=\{\(value\)=>void runAnalysis\(value,false,true\)\}/);
 assert.match(loaders,/telegram-public-query\?mint=.*"POST"/);
 assert.doesNotMatch(ui,/fetch\(|useEffect|onClick/);
 assert.doesNotMatch(archive,/fetch\(|readTelegramArchive/);
 assert.match(archive,/TelegramLivePublicPanel/);assert.match(coord,/controller\.abort\(\)/);
});
test("public query never claims whole-network coverage or a saved archive",()=>{
 const loaders=read("lib/trade/unified-source-loaders.ts");
 assert.match(loaders,/v\.full_telegram_coverage!==false/);assert.match(loaders,/v\.archive_saved!==false/);
 assert.match(loaders,/publicPostUrl/);assert.match(loaders,/v\.sources\.length>4/);assert.match(loaders,/v\.rows\.length>20/);
 assert.match(ui,/Не весь Telegram/);
});

const fs=require("node:fs"),path=require("node:path");
const real=path.resolve(process.env.EXISTING_LAUNCHER||"solana-launcher"),root=path.resolve(__dirname,"../../solana-launcher");
const ts=require(require.resolve("typescript",{paths:[real]}));
const options={strict:true,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,
 moduleResolution:ts.ModuleResolutionKind.Bundler,esModuleInterop:true,skipLibCheck:true,noEmit:true,types:["node","react","react-dom"],
 typeRoots:[path.join(real,"node_modules/@types")],baseUrl:root,allowSyntheticDefaultImports:true,
 paths:{"@/*":["*"],"react":[path.join(real,"node_modules/@types/react/index.d.ts")],
 "react/jsx-runtime":[path.join(real,"node_modules/@types/react/jsx-runtime.d.ts")],
 "next/*":[path.join(real,"node_modules/next/*")]},lib:["lib.es2022.d.ts","lib.dom.d.ts","lib.dom.iterable.d.ts"]};
const files=["app/api/v1/web-subscriptions/[...action]/route.ts","app/subscription/WebsiteSubscription.tsx",
 "app/subscription/page.tsx","components/WebsiteSubscriptionEntry.tsx","lib/web-subscription-proxy.ts","lib/web-subscription-view.ts"].map(f=>path.join(root,f));
const prog=ts.createProgram(files,options);
const errors=ts.getPreEmitDiagnostics(prog).filter(e=>e.category===ts.DiagnosticCategory.Error);
if(errors.length){console.error(errors.map(e=>(e.file?path.relative(root,e.file.fileName)+":":"")+ts.flattenDiagnosticMessageText(e.messageText," ")).slice(0,8).join("\n"));process.exitCode=1}
else console.log("PASS: strict TypeScript for website/BFF under installed project types; no Next build");

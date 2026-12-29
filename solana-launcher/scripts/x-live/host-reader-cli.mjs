import {createRequire} from "node:module";
import {lstat} from "node:fs/promises";
import path from "node:path";
import {readPublicX,validMint} from "./public-reader.mjs";


try{
 let input="";
 for await(const chunk of process.stdin){input+=chunk;if(input.length>200)throw Error("oversize");}
 const {mint,ticker:proof}=JSON.parse(input);if(!validMint(mint))throw Error("invalid_mint");
 const storageState=process.env.X_PUBLIC_STORAGE_STATE;
 const modulePath=process.env.X_PUBLIC_PLAYWRIGHT_MODULE;
 const executablePath=process.env.X_PUBLIC_BROWSER_PATH;
 if(![storageState,modulePath,executablePath].every(x=>typeof x==="string"&&path.isAbsolute(x)))throw Error("not_configured");
 const st=await lstat(storageState);
 if(!st.isFile()||st.isSymbolicLink()||st.size>262144)throw Error("invalid_session_path");
 const require=createRequire(import.meta.url),{chromium}=require(modulePath);
 const ticker=proof&&typeof proof.symbol==="string"&&/^[A-Z0-9]{2,12}$/.test(proof.symbol)&&Number.isSafeInteger(proof.observedAt)&&proof.observedAt<=Date.now()&&Date.now()-proof.observedAt<=60000?proof.symbol:null;
 const report=await readPublicX({mint,ticker,storageState,chromium,executablePath,proxyServer:process.env.X_PUBLIC_PROXY||undefined});
 process.stdout.write(JSON.stringify(report));
}catch{process.exitCode=2;process.stdout.write(JSON.stringify({error:"public_x_unavailable"}));}

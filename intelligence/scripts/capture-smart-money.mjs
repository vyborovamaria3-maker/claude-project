import {appendFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {localWalletReport,parseWalletArgs} from "./wallet-report.mjs";

// Record actual completion time. Never assign a historical timestamp.
export function walletSnapshot(report){
  const now=Date.now();
  const generated=Date.parse(report.generatedAt);
  const start=report.window.start*1000;
  if(!Number.isSafeInteger(start) || start<=0 || !Number.isFinite(generated) || generated>now || generated<start+300000 ||
     now>=start+360000 || report.window.anchor!=="stored_creation" ||
     report.window.launchTimeConflict!==false || !report.window.earlyElapsed)
    throw Error("outside_snapshot_window");
  const {tokenId,window,creator,smartMoney}=report;
  const snapshot={tokenId,window,creator:{address:creator.address},
    smartMoney:{policy:smartMoney.policy,status:smartMoney.status,score:smartMoney.score},
    generatedAt:new Date(now).toISOString()};
  return snapshot;
}

export function capture(report,file){
  appendFileSync(file,JSON.stringify(walletSnapshot(report))+"\n",{mode:0o600});
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    if(process.argv.length!==4)throw Error("invalid_arguments");
    const options=parseWalletArgs(["--mint",process.argv[2]]);
    capture(localWalletReport(options),process.argv[3]);
  }catch(e){
    console.error(e.message==="outside_snapshot_window"?e.message:"snapshot_write_failed");
    process.exitCode=1;
  }
}


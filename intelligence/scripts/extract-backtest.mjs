import {unifiedRating,ratingTable} from "./unified-rating.mjs";
import {riskTable} from "./manipulation-risk.mjs";
import {launchReview} from "./launch-review.mjs";
import {rankDevelopers,observeEarly} from "./developer-ranking.mjs";
import {inspectLaunches,rpcCoverage} from "./extract-rpc.mjs";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {isSolanaPublicKey,isSolanaSignature} from "@claude-project/contracts";
import {isWalletCreator} from "../dist/wallet-research.js";

const sol="So11111111111111111111111111111111111111112";
const lines=s=>s.split(/\r?\n/).filter(l=>l.trim()).map(l=>JSON.parse(l));
const positive=n=>Number.isSafeInteger(n) && n>0;
const UINT64_MAX=(1n<<64n)-1n;
const MAX_SAMPLE_WINDOWS=6;

export function parseSampleStarts(value){
  const raw=String(value??"");
  const parts=raw.split(",");
  if(!raw || parts.length>MAX_SAMPLE_WINDOWS)throw Error(parts.length>MAX_SAMPLE_WINDOWS?"too_many_sample_windows":"invalid_sample_starts");
  const starts=parts.map(part=>{
    const item=part.trim();
    if(!/^\d+$/.test(item))throw Error("invalid_sample_start");
    const n=Number(item);
    if(!positive(n))throw Error("invalid_sample_start");
    return n;
  });
  for(let i=1;i<starts.length;i++){
    if(starts[i]<=starts[i-1])throw Error("sample_starts_must_be_ascending");
    if(starts[i]<starts[i-1]+3600)throw Error("overlapping_sample_windows");
  }
  return starts;
}

function unixSeconds(value){
  const n=typeof value==="string" && /^\d+$/.test(value)?Number(value):value;
  return positive(n)?n:null;
}

// ClickHouse may serialize UInt64 values as JSON numbers or decimal strings.
// Keep amounts exact until the final price ratio is calculated.
export function positiveRawInteger(value){
  let n;
  if(typeof value==="bigint")n=value;
  else if(typeof value==="number" && Number.isSafeInteger(value))n=BigInt(value);
  else if(typeof value==="string" && /^\d+$/.test(value))n=BigInt(value);
  else return null;
  return n>0n && n<=UINT64_MAX?n:null;
}

async function sql(query,key,request){
  const response=await request("https://extract.cash/market-sql",{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),
    headers:{"X-API-Key":key,"Content-Type":"text/plain"},body:query+" FORMAT JSONEachRow"
  });
  if(!response.ok)throw Error("extract_http_"+response.status);
  const rows=lines(await response.text());
  if(rows.length>49000)throw Error("extract_row_limit");
  return rows;
}

export async function fetchSample(start,key,request=fetch){
  if(!positive(start) || start+7260>Date.now()/1000)throw Error("unfinished_sample");
  if(!/^exr_[a-f0-9]{32}$/.test(key))throw Error("invalid_extract_key");
  const launches=await fetchLaunches(start,start+3600,100,key,request);
  if(!launches.length)throw Error("invalid_launch_sample");
  const end=Math.max(...launches.map(l=>l.created))+3660;
  return {launches,trades:await fetchSwaps(launches,start,end,key,request)};
}

function marketWindow(start,end){
  if(!positive(start) || !positive(end) || end<=start || end-start>7260)throw Error("invalid_window");
  return "block_date_utc >= toDate(toDateTime("+start+")) AND block_time >= toDateTime("+start+") AND block_time < toDateTime("+end+")";
}

export async function fetchLaunches(start,end,limit,key,request=fetch){
  if(!positive(limit) || limit>100)throw Error("invalid_launch_limit");
  const rows=await sql("SELECT mint,creator,signature,slot,toUnixTimestamp(block_time) AS created FROM pumpfun_token_creation WHERE "+
    marketWindow(start,end)+" ORDER BY slot,mint LIMIT "+limit,key,request);
  const launches=rows.map(l=>({...l,created:unixSeconds(l.created)}));
  if(launches.length>limit || launches.some(l=>!isSolanaPublicKey(l.mint) ||
     l.created===null || l.created<start || l.created>=end))throw Error("invalid_launch_sample");
  return launches;
}

export async function fetchSwaps(launches,start,end,key,request=fetch){
  if(!launches.length || launches.length>100 || launches.some(l=>!isSolanaPublicKey(l.mint)))
    throw Error("invalid_launch_sample");
  const window=marketWindow(start,end);
  const mints=launches.map(l=>"'"+l.mint+"'").join(",");

  const pumpfunQuery="SELECT base_coin AS mint,toUnixTimestamp(block_time) AS at,"+
    " base_coin_amount AS tokens,quote_coin_amount AS lamports,signature,slot,tx_idx,signing_wallet,direction,base_coin AS baseAsset"+
    " FROM pumpfun_all_swaps WHERE "+window+" AND failed=0"+
    " AND quote_coin='"+sol+"' AND base_coin IN ("+mints+")"+
    " ORDER BY slot,tx_idx LIMIT 49001";

  // PumpSwap stores the traded pair in either orientation. Normalize both:
  // WSOL as base => quote side is the token; WSOL as quote => base is the token.
  const pumpswapQuery="SELECT "+
    "if(base_token = '"+sol+"', quote_token, base_token) AS mint,"+
    "toUnixTimestamp(block_time) AS at,"+
    "if(base_token = '"+sol+"', quote_token_amount, base_token_amount) AS tokens,"+
    "if(base_token = '"+sol+"', base_token_amount, quote_token_amount) AS lamports,"+
    "signature,slot,tx_idx,signing_wallet,direction,base_token AS baseAsset "+
    "FROM pumpswap_all_swaps "+
    "WHERE "+window+" AND ("+
    "(base_token = '"+sol+"' AND quote_token IN ("+mints+")) "+
    "OR (quote_token = '"+sol+"' AND base_token IN ("+mints+"))"+
    ") ORDER BY slot,tx_idx LIMIT 49001";

  const trades=await Promise.all([sql(pumpfunQuery,key,request),sql(pumpswapQuery,key,request)]);
  return trades.flat();
}

// Sequential windows keep provider request bursts bounded. Each window is one
// hour of launches; overlapping or duplicate launch cohorts are rejected.
export async function fetchSamples(starts,key,request=fetch){
  if(!Array.isArray(starts) || !starts.length)throw Error("invalid_sample_starts");
  const parsed=parseSampleStarts(starts.join(","));
  const launches=[],trades=[],seenMints=new Set();
  for(const start of parsed){
    const sample=await fetchSample(start,key,request);
    for(const launch of sample.launches){
      if(seenMints.has(launch.mint))throw Error("duplicate_launch_across_windows");
      seenMints.add(launch.mint);
      launches.push(launch);
    }
    trades.push(...sample.trades);
  }
  return {launches,trades,sampleStarts:parsed};
}

// Snapshots must already exist when the entry window opens. Never regenerate
// old scores using current wallet projections or a retrospective trade database.
export function evaluate({launches,trades,sampleStarts=[]},reports=[],audit){
  const byMint=new Map();
  for(const l of launches){
    if(byMint.has(l.mint))throw Error("ambiguous_launch");
    byMint.set(l.mint,{...l,entry:[],exit:[],snapshots:[],early:new Map(),reviewTrades:[]});
  }
  const seen=new Set(),duplicates=new Set();
  for(const t of trades){
    const id=t.mint+":"+t.signature;
    if(seen.has(id))duplicates.add(id);
    seen.add(id);
  }
  let rejected=0;
  for(const t of trades){
    const row=byMint.get(t.mint);
    const at=unixSeconds(t.at);
    const tokens=positiveRawInteger(t.tokens);
    const lamports=positiveRawInteger(t.lamports);
    if(!row || at===null || tokens===null || lamports===null ||
      !isSolanaSignature(t.signature) || duplicates.has(t.mint+":"+t.signature)){
      if(audit && row){
        const age=at===null?null:at-row.created;
        if(age===null || (age>=0 && age<300))row.earlyInvalid=true;
        if(age===null || (age>=360 && age<420) || (age>=3600 && age<3660))row.priceInvalid=true;
      }
      rejected++;continue;
    }
    const age=at-row.created;
    if(audit && age>=0 && age<300){
      observeEarly(row,t,at,lamports);
      row.reviewTrades.push({t,at,tokens,lamports});
    }
    const trade={tokens,lamports};
    if(age>=360 && age<420)row.entry.push(trade);
    if(age>=3600 && age<3660)row.exit.push(trade);
  }
  for(const r of reports){
    if(typeof r?.tokenId!=="string" || r.kind==="source-mention-v1")continue;
    const row=byMint.get(r.tokenId?.replace(/^solana:/,""));
    if(!row || r.tokenId!=="solana:"+row.mint || !isWalletCreator(row.creator) ||
       r.creator?.address!==row.creator || r.window?.start!==row.created ||
       r.window.anchor!=="stored_creation" || r.window.launchTimeConflict!==false ||
       r.window.earlyElapsed!==true || r.smartMoney?.policy!=="same-creator-closed-sample-v1" ||
       r.smartMoney.status!=="observed")continue;
    const age=Date.parse(r.generatedAt)/1000-row.created;
    const score=r.smartMoney.score;
    if(age>=300 && age<360 && Number.isFinite(score) && score>=0 && score<=100)
      row.snapshots.push({age,score});
  }
  const stats={sampleWindows:sampleStarts.length||1,launches:launches.length,rawTrades:trades.length,rejectedTrades:rejected,
    invalidCreators:0,withEntry:0,withExit:0,paired:0,withSignal:0,matched:0};
  const sample=[];
  function price(rows){
    let base=0n,quote=0n;
    for(const r of rows){base+=r.tokens;quote+=r.lamports;}
    const value=Number(quote)/Number(base);
    if(!Number.isFinite(value) || value<=0)throw Error("invalid_window_price");
    return value;
  }
  for(const row of byMint.values()){
    if(!isWalletCreator(row.creator))stats.invalidCreators++;
    if(row.entry.length)stats.withEntry++;
    if(row.exit.length)stats.withExit++;
    const first=row.snapshots.sort((a,b)=>a.age-b.age)[0];
    const usable=first && !row.snapshots.some(s=>s.age===first.age && s.score!==first.score);
    row.smartSnapshot=usable?first:null;
    row.smartConflict=!!first && !usable;
    if(usable)stats.withSignal++;
    if(!row.entry.length || !row.exit.length)continue;
    stats.paired++;
    const changePct=100*(price(row.exit)/price(row.entry)-1);
    if(!Number.isFinite(changePct))throw Error("invalid_price_change");
    sample.push({mint:row.mint,changePct,score:usable?first.score:null});
    if(usable)stats.matched++;
  }
  stats.pairedWithoutSignal=stats.paired-stats.matched;
  stats.signalCoveragePct=stats.launches?100*stats.withSignal/stats.launches:null;
  stats.matchedCoveragePct=stats.paired?100*stats.matched/stats.paired:null;

  function quantile(values,p){
    if(!values.length)return null;
    const index=(values.length-1)*p;
    const lower=Math.floor(index),upper=Math.ceil(index);
    if(lower===upper)return values[lower];
    return values[lower]+(values[upper]-values[lower])*(index-lower);
  }
  function wilsonInterval(successes,n){
    if(!n)return null;
    const z=1.959963984540054,p=successes/n,z2=z*z;
    const denominator=1+z2/n;
    const center=(p+z2/(2*n))/denominator;
    const margin=z*Math.sqrt((p*(1-p)+z2/(4*n))/n)/denominator;
    return {low:Math.max(0,center-margin),high:Math.min(1,center+margin)};
  }
  const group=rows=>{
    const changes=rows.map(r=>r.changePct).sort((a,b)=>a-b);
    const n=changes.length,positiveCount=rows.filter(r=>r.changePct>0).length;
    return {
      n,positiveCount,
      positiveRate:n?positiveCount/n:null,
      positiveRate95CI:wilsonInterval(positiveCount,n),
      meanChangePct:n?changes.reduce((sum,value)=>sum+value,0)/n:null,
      medianChangePct:quantile(changes,0.5),
      q25ChangePct:quantile(changes,0.25),
      q75ChangePct:quantile(changes,0.75)
    };
  };
  const signalSample=sample.filter(r=>r.score!==null);
  const bands=[[0,0],[0,10],[10,25],[25,100]].map(([lo,hi])=>({lo,hi,
    ...group(signalSample.filter(r=>hi===0?r.score===0:r.score>lo && r.score<=hi))}));
  let research={};
  if(audit){
    const review=launchReview(byMint.values(),audit);
    const developers=rankDevelopers(byMint.values(),sample,audit);
    research={launchReview:review,developerRanking:developers,
      unifiedRating:unifiedRating(byMint,reports,review,developers)};
  }
  return {
    ...research,
    sampleStarts,stats,pairedBaseline:group(sample),signalMatchedBaseline:group(signalSample),bands,
    uncertainty:"Wilson 95% intervals describe the observed positive-return proportion only; they do not correct selection bias or establish predictive significance.",
    calibration:"research_only",sample
  };
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const starts=parseSampleStarts(process.argv[2]);
    const args=process.argv.slice(3);
    const table=args.includes("--risk-table");
    const ratings=args.includes("--rating-table");
    if((ratings || table) && !args.includes("--rpc"))throw Error("table_requires_rpc");
    if(ratings && table)throw Error("invalid_arguments");
    const paths=args.filter(x=>x!=="--rpc" && x!=="--risk-table" && x!=="--rating-table");
    if(paths.length>1)throw Error("invalid_arguments");
    const reports=paths.length?lines(readFileSync(paths[0],"utf8")):[];
    const data=await fetchSamples(starts,process.env.EXTRACT_API_KEY);
    let audit;
    if(args.includes("--rpc")){
      audit=await inspectLaunches(data.launches,process.env.EXTRACT_API_KEY);
      data.launches=data.launches.map((l,i)=>({...l,creator:audit[i].creatorSigned?audit[i].creator:null}));
    }
    const report=evaluate(data,reports,audit);
    if(ratings)console.log(ratingTable(report.unifiedRating));
    else console.log(table?riskTable(report.launchReview):
      JSON.stringify({...report,rpc:audit?rpcCoverage(audit):undefined,audit},null,2));
  }catch(e){
    console.error(e.message==="table_requires_rpc"?"Для вывода таблицы требуется --rpc":/^extract_http_\d+$/.test(e.message)?e.message:"extract_backtest_failed");
    process.exitCode=1;
  }
}

import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {isSolanaPublicKey,isSolanaSignature} from "@claude-project/contracts";
import {isWalletCreator} from "../dist/wallet-research.js";

const sol="So11111111111111111111111111111111111111112";
const lines=s=>s.split(/\r?\n/).filter(l=>l.trim()).map(l=>JSON.parse(l));
const positive=n=>Number.isSafeInteger(n) && n>0;
const UINT64_MAX=(1n<<64n)-1n;

function unixSeconds(value){
  const n=typeof value==="string" && /^\d+$/.test(value)?Number(value):value;
  return positive(n)?n:null;
}

// ClickHouse may serialize UInt64 values as JSON numbers or decimal strings.
// Keep amounts exact until the final price ratio is calculated.
function positiveRawInteger(value){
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
  const window="block_date_utc >= toDate(toDateTime("+start+")) AND block_time >= toDateTime("+start+") AND block_time < toDateTime(";
  const rawLaunches=await sql("SELECT mint,creator,toUnixTimestamp(block_time) AS created FROM pumpfun_token_creation WHERE "+
    window+(start+3600)+") ORDER BY slot,mint LIMIT 100",key,request);
  const launches=rawLaunches.map(l=>({...l,created:unixSeconds(l.created)}));
  if(!launches.length || launches.length>100 || launches.some(l=>!isSolanaPublicKey(l.mint) ||
     l.created===null || l.created<start || l.created>=start+3600))throw Error("invalid_launch_sample");
  const end=Math.max(...launches.map(l=>l.created))+3660;
  const mints=launches.map(l=>"'"+l.mint+"'").join(",");

  const pumpfunQuery=`SELECT base_coin AS mint,toUnixTimestamp(block_time) AS at,
    base_coin_amount AS tokens,quote_coin_amount AS lamports,signature,slot,tx_idx
    FROM pumpfun_all_swaps WHERE ${window}${end}) AND failed=0
    AND quote_coin='${sol}' AND base_coin IN (${mints})
    ORDER BY slot,tx_idx LIMIT 49001`;

  // PumpSwap stores the traded pair in either orientation. Normalize both:
  // WSOL as base => quote side is the token; WSOL as quote => base is the token.
  const pumpswapQuery=`SELECT
    if(base_token = '${sol}', quote_token, base_token) AS mint,
    toUnixTimestamp(block_time) AS at,
    if(base_token = '${sol}', quote_token_amount, base_token_amount) AS tokens,
    if(base_token = '${sol}', base_token_amount, quote_token_amount) AS lamports,
    signature,slot,tx_idx
    FROM pumpswap_all_swaps
    WHERE ${window}${end}) AND (
      (base_token = '${sol}' AND quote_token IN (${mints}))
      OR (quote_token = '${sol}' AND base_token IN (${mints}))
    )
    ORDER BY slot,tx_idx LIMIT 49001`;

  const trades=await Promise.all([sql(pumpfunQuery,key,request),sql(pumpswapQuery,key,request)]);
  return {launches,trades:trades.flat()};
}

// Snapshots must already exist when the entry window opens. Never regenerate
// old scores using current wallet projections or a retrospective trade database.
export function evaluate({launches,trades},reports=[]){
  const byMint=new Map();
  for(const l of launches){
    if(byMint.has(l.mint))throw Error("ambiguous_launch");
    byMint.set(l.mint,{...l,entry:[],exit:[],snapshots:[]});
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
      rejected++;continue;
    }
    const age=at-row.created;
    const trade={tokens,lamports};
    if(age>=360 && age<420)row.entry.push(trade);
    if(age>=3600 && age<3660)row.exit.push(trade);
  }
  for(const r of reports){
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
  const stats={launches:launches.length,rawTrades:trades.length,rejectedTrades:rejected,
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
    if(usable)stats.withSignal++;
    if(!row.entry.length || !row.exit.length)continue;
    stats.paired++;
    const changePct=100*(price(row.exit)/price(row.entry)-1);
    sample.push({mint:row.mint,changePct,score:usable?first.score:null});
    if(usable)stats.matched++;
  }
  const group=rows=>({n:rows.length,
    positiveRate:rows.length?rows.filter(r=>r.changePct>0).length/rows.length:null,
    meanChangePct:rows.length?rows.reduce((a,r)=>a+r.changePct,0)/rows.length:null});
  const bands=[[0,0],[0,10],[10,25],[25,100]].map(([lo,hi])=>({lo,hi,
    ...group(sample.filter(r=>r.score!==null && (hi===0?r.score===0:r.score>lo && r.score<=hi)))}));
  return {stats,pairedBaseline:group(sample),bands,calibration:"research_only",sample};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const reports=process.argv[3]?lines(readFileSync(process.argv[3],"utf8")):[];
    const data=await fetchSample(Number(process.argv[2]),process.env.EXTRACT_API_KEY);
    console.log(JSON.stringify(evaluate(data,reports),null,2));
  }catch(e){
    console.error(/^extract_http_\d+$/.test(e.message)?e.message:"extract_backtest_failed");
    process.exitCode=1;
  }
}

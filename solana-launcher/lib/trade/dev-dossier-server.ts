// Server-only bounded archive reader. This path does not import the writable trade DB
// singleton (its module creates directories), the live DEV server or any RPC client.
import 'server-only';
import Database from 'better-sqlite3';
import type { LocalDb } from './dev-dossier-evidence';
import path from 'node:path';
import { readDossierInputs } from './dev-dossier-store.ts';
import { readLaunchContext } from './dev-dossier-context.ts';
import { lookupSavedNarratives } from './dev-dossier-narratives.ts';
import { summarizeDossier } from './dev-dossier-model.ts';
import { boundedReader } from './dev-dossier-request.ts';

async function buildLocalDevDossier(mint:string){
  const now=Date.now(), deadline=performance.now()+1200;
  let expired=false;
  const check=()=>{if(performance.now()>deadline){expired=true;throw Error('archive_time_budget');}};
  const tradeFile=path.resolve(process.env.SOLANA_TRADE_DB_PATH?.trim()||path.join(process.cwd(),'data','trade.db'));
  const chainFile=path.resolve(process.env.DEV_DOSSIER_CHAIN_DB_PATH?.trim()||tradeFile);
  const open=(file:string)=>{let db:Database.Database|null=null;
    try{db=new Database(file,{readonly:true,fileMustExist:true,timeout:150});db.pragma('query_only = ON');return db;}
    catch{db?.close();return null;}};
  const trade=open(tradeFile),chain=chainFile===tradeFile?trade:open(chainFile);
  const view=(db:Database.Database|null):LocalDb|null=>db?{prepare(sql){
    check();const statement=db.prepare<(string|number|null)[]>(sql);
    return {get(...p){check();return statement.get(...p);},all(...p){check();return statement.all(...p);}};
  }}:null;
  const tradeView=view(trade),chainView=chain===trade?tradeView:view(chain);
  let input;
  try{input=readDossierInputs(tradeView,chainView,mint,now,readLaunchContext);}
  finally{if(chain!==trade)chain?.close();trade?.close();}
  if(expired){input.capped=true;input.limits?.push('Остановлено по лимиту времени чтения SQLite: это неполный срез.');}
  const timed=input.lots.flatMap(({link})=>link.createdAtMs==null?[]:[{mint:link.mint,createdAtMs:link.createdAtMs}]);
  const themes=await lookupSavedNarratives(timed);
  input.hasNarratives=themes.available; input.narrativeRows=themes.rows;
  if(!themes.available)input.limits?.push('Разрешённый архив ранних Telegram-меток не прочитан; это не означает отсутствия упоминаний.');
  return summarizeDossier(input);
}

// Cache only sanitized public on-chain/allowlisted aggregates; authorization is rechecked by the route on every hit.
export const readLocalDevDossier=boundedReader(buildLocalDevDossier);

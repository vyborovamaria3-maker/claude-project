import {fromReceipt, receiptMints, unpack, object, dict, isBase58Bytes, portalEvent, portalMigration, RECEIPT_COLS, chooseLink, epochMs, type Budget, type LocalDb} from './dev-dossier-evidence.ts';
import {DAY,PRIOR_LIMIT,WINDOWS,noContext, type DossierInputs,type Link,type Lot,type Frame, type LaunchContext} from './dev-dossier-model.ts';

type Row = Record<string,unknown>;
type ContextReader=(db:LocalDb,mint:string,creator:string,createdAtMs:number,cutoffMs:number,budget:Budget)=>LaunchContext;
const SEED_SQL=`scope_id,creator,mint,signature,slot,timestamp,evidence_source,CASE WHEN length(evidence_json)<=8192 THEN evidence_json END AS proof`;
const EVENT_SQL=`mint,source,kind,trader,tx_type,event_id,observed_at,CASE WHEN length(payload_json)<=8192 THEN payload_json END AS js`;
const number=(n:unknown,min:number):number|null=>typeof n==='number'&&Number.isFinite(n)&&n>=min?n:null;
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export function readDossierInputs(trade:LocalDb|null,chain:LocalDb|null,mint:string,now:number,readContext:ContextReader):DossierInputs {
  const limits=new Set<string>(), candidates=new Set<string>(), dbTables=new Map<LocalDb,Set<string>>();
  const budget:Budget={remaining:148,remainingBytes:10*1024*1024};
  const contextBudget:Budget={remaining:160,remainingBytes:8*1024*1024};
  let capped=false;
  const has=(db:LocalDb|null,name:string)=>{
    if(!db)return false;
    if(!dbTables.has(db)){try{
      dbTables.set(db,new Set((db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('dev_tokens','chain_pumpfun_creator_launches','market_events','chain_collection_scope_members','chain_temporal_snapshots','chain_seed_events')`).all() as Row[]).map(r=>String(r.name))));
    }catch{dbTables.set(db,new Set());limits.add('Локальный архив не прочитан.');}}
    return dbTables.get(db)!.has(name);
  };
  const select=(db:LocalDb|null,table:string,sql:string,params:(number|string|null)[],max:number)=>{
    if(!db||!has(db,table))return [] as Row[];
    try{const rows=db.prepare(sql).all(...params) as Row[];if(rows.length>max)capped=true;return rows.slice(0,max);}
    catch{limits.add('Часть индексированных таблиц локального архива недоступна.');return [] as Row[];}
  };
  const scope='seed-token:'+mint;
  const receipts=(key:string,where:string,p:(string|number)[],max:number)=>select(chain,'chain_seed_events',
    'SELECT '+RECEIPT_COLS+' FROM chain_seed_events '+where+' LIMIT '+(max+1),p,max)
    .map(row=>{const parsed=unpack(row,budget,now);return {raw:parsed?.raw??null,observed:parsed?.observed??null,key};});
  // Scope is derived from the validated requested mint. Do not scan unrelated research scopes.
  const scopeSamples=select(chain,'chain_pumpfun_creator_launches','SELECT '+SEED_SQL+
    ' FROM chain_pumpfun_creator_launches WHERE scope_id=? ORDER BY creator,mint LIMIT 17',[scope],16);
  const scopeCreators=select(chain,'chain_collection_scope_members',
    "SELECT address FROM chain_collection_scope_members WHERE scope_id=? AND kind='creator' ORDER BY address LIMIT 17",[scope],16);
  const cached=select(trade,'dev_tokens','SELECT mint,creator,substr(symbol,1,24) AS symbol,last_updated_at FROM dev_tokens WHERE mint=? LIMIT 4',[mint],3);
  const portal=select(trade,'market_events','SELECT '+EVENT_SQL+' FROM market_events INDEXED BY idx_market_events_mint_time WHERE mint=? ORDER BY observed_at LIMIT 9',[mint],8);
  const hints=portal.flatMap(r=>{const l=portalEvent(r,mint,now);return l?[l]:[];});
  const cachedLinks=(rows:Row[])=>rows.filter(r=>isBase58Bytes(r.creator,32)&&isBase58Bytes(r.mint,32)).map(r=>({
    mint:r.mint as string,creator:r.creator as string,evidence:'heuristic' as const,reference:null,createdAtMs:null,
    observedAtMs:epochMs(r.last_updated_at,now,'ms'),source:'dev_tokens · candidate only',symbol:typeof r.symbol==='string'?r.symbol:null}));
  const currentLinks:Link[]=[...hints,...cachedLinks(cached)];
  const currentRaw=receipts(mint,'INDEXED BY idx_chain_seed_events_latest WHERE kind=? AND address=? ORDER BY block_time ASC',['token',mint],5);
  for(const item of currentRaw){if(!item.raw)continue;const link=fromReceipt(item.raw,mint,null,null,item.observed,now);if(link)currentLinks.push(link);}
  const creators=new Set([...scopeSamples.map(x=>x.creator),...scopeCreators.map(r=>r.address),...currentLinks.map(x=>x.creator)].filter(x=>isBase58Bytes(x,32)) as string[]);
  const parsedMemo=new Map<string,Link|null>(),contradicted=new Set<string>();
  const consistent=(l:Link)=>!l.reference||!contradicted.has(l.mint+':'+l.reference);
  function indexedLink(row:Row):Link|null {
    const {mint:m,creator,signature,scope_id:sc}=row;
    if(!isBase58Bytes(m,32)||!isBase58Bytes(creator,32)||!isBase58Bytes(signature,64)||sc!==scope)return null;
    const k=m+':'+creator+':'+signature;if(parsedMemo.has(k))return parsedMemo.get(k)!;
    const proof=object(row.proof),s=String(row.evidence_source);let result:Link|null=null;
    const ok=proof?.programId===PUMP&&((s==='alchemy_raw_pump_fun_create_v2_and_event'&&proof.eventCreator===creator&&proof.instructionName==='create_v2')||
      (s==='helius_enhanced_pump_fun_create_instruction'&&proof.transactionSource==='PUMP_FUN'));
    if(ok){
      // Either archive target may hold this exact receipt. A stale/conflicting current revision invalidates it.
      const records=[
        ...receipts(m,'WHERE kind=? AND address=? AND signature=?',['token',m,signature],1),
        ...receipts(creator,'WHERE kind=? AND address=? AND signature=?',['creator',creator,signature],1),
      ];
      if(records.length){
        const decoded=records.map(x=>{
          if(!x.raw)return null;
          const slot=dict(x.raw.raw)?.slot??x.raw.slot;
          if(row.slot!=null&&slot!=null&&row.slot!==slot)return null;
          const l=fromReceipt(x.raw,m,creator,s,x.observed,now), indexedTime=epochMs(row.timestamp,now,'sec');
          if(l?.createdAtMs!=null&&indexedTime!=null&&l.createdAtMs!==indexedTime)return null;
          return l;
        });
        if(decoded.every(x=>x!=null))result=chooseLink(decoded as Link[],m);
        if(!result)contradicted.add(m+':'+signature);
      }
    }
    const candidate:Link=result??{mint:m,creator,evidence:'observed',reference:signature,createdAtMs:null,observedAtMs:null,source:'creator index · active receipt unconfirmed'};
    parsedMemo.set(k,candidate);return candidate;
  }
  for(const c of creators){
    const row=select(chain,'chain_pumpfun_creator_launches','SELECT '+SEED_SQL+' FROM chain_pumpfun_creator_launches WHERE scope_id=? AND creator=? AND mint=? LIMIT 1',[scope,c,mint],1)[0];
    if(row){const l=indexedLink(row);if(l)currentLinks.push(l);}
  }
  const current=chooseLink(currentLinks.filter(l=>l.evidence!=='verified'||consistent(l)),mint);
  if(!current&&currentLinks.length)limits.add('В локальных записях противоречивые создатели или сигнатуры; история не объединена.');
  if(current?.evidence!=='verified')limits.add('Подписанное создание с явным creator не подтверждено действующей сохранённой транзакцией. Создатель по первому трейдеру, владельцу или плательщику не подставляется.');
  const lots:Lot[]=[];
  if(current?.evidence==='verified'){
    const c=current.creator, asOf=current.createdAtMs??now;
    const cache=select(trade,'dev_tokens','SELECT mint,creator,substr(symbol,1,24) AS symbol,last_updated_at FROM dev_tokens INDEXED BY idx_dev_tokens_creator WHERE creator=? LIMIT 121',[c],120);
    const symbols=new Map<string,string>();for(const r of cache)if(isBase58Bytes(r.mint,32)&&r.mint!==mint){candidates.add(r.mint);if(typeof r.symbol==='string')symbols.set(r.mint,r.symbol);}
    const rows=select(chain,'chain_pumpfun_creator_launches','SELECT '+SEED_SQL+
      ' FROM chain_pumpfun_creator_launches INDEXED BY idx_chain_pumpfun_launch_creator WHERE scope_id=? AND creator=? AND timestamp<? ORDER BY timestamp DESC LIMIT 122',[scope,c,Math.ceil(asOf/1000)],121);
    const linksByMint=new Map<string,Link[]>();
    const add=(l:Link)=>{if(l.mint===mint||l.creator!==c)return;candidates.add(l.mint);const k=l.mint;linksByMint.set(k,[...(linksByMint.get(k)??[]),l]);};
    for(const row of rows){const m=row.mint;if(!isBase58Bytes(m,32)||m===mint||row.creator!==c)continue;
      candidates.add(m);const l=indexedLink(row);if(l)add(l);}
    // Older projects may have an exact creator archive but no seed scope for this mint.
    // Inspect a small indexed tail; no getSignatures/getTransaction and no address-wide scan.
    for(const item of receipts(c,'INDEXED BY idx_chain_seed_events_latest WHERE kind=? AND address=? AND block_time<=? ORDER BY block_time DESC',
      ['creator',c,Math.floor(asOf/1000)],12)){
      if(!item.raw)continue;
      for(const m of receiptMints(item.raw)){const l=fromReceipt(item.raw,m,c,null,item.observed,now);if(l)add(l);}
    }
    const accepted=[...linksByMint].map(([m,ls])=>chooseLink(ls.filter(l=>l.evidence!=='verified'||consistent(l)),m)).filter((l):l is Link=>l!=null&&l.evidence==='verified'&&(l.createdAtMs==null||l.createdAtMs<asOf))
      .sort((a,b)=>(b.createdAtMs??0)-(a.createdAtMs??0)||a.mint.localeCompare(b.mint));
    if(accepted.length>PRIOR_LIMIT)capped=true;
    for(const l of accepted.slice(0,PRIOR_LIMIT)){
      const m=l.mint;l.symbol=symbols.get(m)??null;
      const at=l.createdAtMs, frames:Frame[]=[];
      if(at!=null)for(const [offset,tol] of WINDOWS){
        const lo=at+offset,hi=Math.min(lo+tol,asOf);if(hi<lo)continue;
        // Read a bounded number of indexed observations; no lifetime MAX or current cap used as historical ATH.
        const pts=select(trade,'chain_temporal_snapshots',`SELECT observed_at,CASE WHEN length(payload)<=131072 AND json_valid(payload) THEN json_object(
          'schema',json_extract(payload,'$.schemaVersion'),'observed',json_extract(payload,'$.observedAt'),'price',json_extract(payload,'$.priceUsd'),
          'liquidity',json_extract(payload,'$.liquidityUsd'),'cap',json_extract(payload,'$.marketCapUsd'),
          'priceType',json_type(payload,'$.priceUsd'),'liqType',json_type(payload,'$.liquidityUsd'),'capType',json_type(payload,'$.marketCapUsd')) END AS summary
          FROM chain_temporal_snapshots WHERE mint=? AND observed_at BETWEEN ? AND ? ORDER BY observed_at ASC LIMIT 4`,[m,lo,hi],3);
        for(const pt of pts){const s=object(pt.summary), tm=epochMs(pt.observed_at,asOf,'ms');
          if(!s||s.schema!==1||s.observed!==pt.observed_at||tm==null)continue;
          const val=(v:unknown,kind:unknown)=>kind==='real'||kind==='integer'?number(v,0):null;
          frames.push({mint:m,atMs:tm,priceUsd:val(s.price,s.priceType),liquidityUsd:val(s.liquidity,s.liqType),marketCapUsd:val(s.cap,s.capType)});
        }
      }
      const migrations=select(trade,'market_events','SELECT '+EVENT_SQL+
        " FROM market_events INDEXED BY idx_market_events_migration_mint WHERE kind='migration' AND mint IS NOT NULL AND mint=? LIMIT 5",[m],4)
        .map(row=>portalMigration(row,m,asOf)).filter(x=>x!=null);
      // A reported migration must either be dated on chain or already observed within this historical cut-off.
      const migration=migrations.find(x=>x.atMs!=null&&(at==null||x.atMs>=at))??migrations.find(x=>x.atMs==null&&x.observedAtMs!=null)??null;
      const ctx=at!=null&&chain?readContext(chain,m,c,at,asOf,contextBudget):noContext();
      lots.push({link:l,frames,migration,context:ctx});
    }
  }
  if(budget.remaining<=0||budget.remainingBytes<=0)capped=true;
  if(contradicted.size)limits.add('Запись индекса не совпала с действующей сохранённой квитанцией или не прошла проверку: такие доказательства не использованы.');
  const hasArchive=has(chain,'chain_seed_events')||has(trade,'dev_tokens')||has(trade,'market_events');
  if(!has(chain,'chain_seed_events'))limits.add('Архив подписанных исходных транзакций отсутствует; сохранённое предположение не подтверждает создателя.');
  if(!has(trade,'chain_temporal_snapshots'))limits.add('Исторические USD-снимки в этой локальной базе недоступны.');
  return {mint,now,current,lots,candidateMints:[...candidates],narrativeRows:[],hasNarratives:false,hasArchive,capped,limits:[...limits]};
}

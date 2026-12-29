import type { DevBehavior, DevCounts, DevDossier, DevEvidence, DevEvent, DevGroup, DevLaunch, DevStats } from './dev-dossier';

export const HOUR = 3_600_000, DAY = 24 * HOUR, PRIOR_LIMIT = 120;
const MINUTE = 60_000;
// Match V3 lookup tolerances; never take an observation before its horizon.
export const WINDOWS = [[0, 90_000], [HOUR, 15*MINUTE], [DAY, 3*HOUR]] as const;
export type Link = {mint:string; creator:string; evidence:DevEvidence; reference:string|null; createdAtMs:number|null; observedAtMs:number|null; source:string; symbol?:string|null};
export type Frame = {mint:string; atMs:number; priceUsd:number|null; liquidityUsd:number|null; marketCapUsd:number|null};
export type Swap = {wallet:string; atMs:number; signature:string};
export type LaunchContext = {buys:Swap[]; sells:Swap[]; funding:DevDossier['funding']; priorMarketVolumeUsd:number|null; earlyWindowComplete:boolean; capped:boolean};
export const noContext=():LaunchContext=>({buys:[],sells:[],funding:[],priorMarketVolumeUsd:null,earlyWindowComplete:false,capped:false});
export type SavedNarrative = {mint:string;label:string;postedAtMs:number;classifiedAtMs:number;confidence:number;source:'tg-keyword-v1';reference:string|null};
export type Lot = {link:Link; frames:Frame[]; migration:{mint:string; atMs:number|null; reference:string; observedAtMs:number|null}|null; context:LaunchContext};
export type DossierInputs = {
  mint:string; now:number; current:Link|null; lots:Lot[]; narrativeRows:SavedNarrative[];
  candidateMints:string[]; capped:boolean; hasArchive:boolean; hasNarratives:boolean; limits?:string[];
};
const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
const positive=(n:unknown):n is number=>valid(n)&&n>0;
const nonneg=(n:unknown):n is number=>valid(n)&&n>=0;
const safeTime=(n:unknown,until:number):n is number=>Number.isSafeInteger(n)&&positive(n)&&n<=until;
const shortText=(s:string|null|undefined)=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,24)||null:null;
const q=(xs:number[],p:number)=>{const u=(xs.length-1)*p,a=Math.floor(u);return xs[a]+(xs[Math.ceil(u)]-xs[a])*(u-a);};
export function stats(values:(number|null|undefined)[],minimum=1):DevStats {
  const x=values.filter(valid).sort((a,b)=>a-b), n=x.length;
  return {n,median:n>=minimum?q(x,.5):null,p25:n>=minimum?q(x,.25):null,p75:n>=minimum?q(x,.75):null};
}
const count=(vals:(boolean|null)[]):DevCounts=>({known:vals.filter(x=>x!=null).length,yes:vals.filter(x=>x===true).length});
const wilson=(k:number,n:number):[number,number]|null=>{
  if(n<5)return null;
  const z=1.96,z2=z*z,p=k/n,den=1+z2/n, mid=(p+z2/(2*n))/den,err=z*Math.sqrt((p*(1-p)+z2/(4*n))/n)/den;
  return [100*Math.max(0,mid-err),100*Math.min(1,mid+err)];
};
export const classify=(v:number):DevBehavior['key']=> v>=20?'growth':v<=-20?'decline':'middle';
const NAMES=new Set(['frog','cat','dog','ai_agent','politics_us','gaming','defi','celebrity','animal_meme']);
function primaryTheme(rows:SavedNarrative[],mint:string,at:number|null,cutoff:number) {
  if(at==null)return null;
  // Fixed early information window, picked without viewing returns. A late reclassification cannot leak retrospective knowledge.
  const earliest=at-7*DAY, end=Math.min(cutoff,at+15*MINUTE);
  return rows.filter(x=>x.mint===mint&&x.source==='tg-keyword-v1'&&NAMES.has(x.label)&&x.confidence>=0.63&&x.confidence<=1&&
    safeTime(x.postedAtMs,end)&&x.postedAtMs>=earliest&&safeTime(x.classifiedAtMs,end)&&x.classifiedAtMs>=x.postedAtMs)
    .sort((a,b)=>b.confidence-a.confidence||a.classifiedAtMs-b.classifiedAtMs||a.label.localeCompare(b.label))[0]??null;
}
function makeLaunch(input:Lot, cutoff:number, narratives:SavedNarrative[]){
  const {link,context}=input, {mint}=link;
  const at=safeTime(link.createdAtMs,cutoff)?link.createdAtMs:null;
  const frames=input.frames.filter(f=>f.mint===mint&&safeTime(f.atMs,cutoff)&&at!=null&&f.atMs>=at).sort((a,b)=>a.atMs-b.atMs);
  const nearest=(offset:number,tolerance:number,field:'priceUsd'|'liquidityUsd')=>at==null?undefined:frames.find(f=>{
    return f.atMs>=at+offset&&f.atMs<=at+offset+tolerance&&(field==='liquidityUsd'?nonneg(f[field]):positive(f[field]));
  });
  const a=nearest(...WINDOWS[0],'priceUsd'), h=nearest(...WINDOWS[1],'priceUsd'), d=nearest(...WINDOWS[2],'priceUsd'), l=nearest(...WINDOWS[0],'liquidityUsd');
  const rel=(t:Frame|undefined)=>{if(!a||!t||!positive(a.priceUsd)||!positive(t.priceUsd))return null;
    const r=(t.priceUsd/a.priceUsd-1)*100;return valid(r)?Number(r.toFixed(8)):null;};
  const theme=primaryTheme(narratives,mint,at,cutoff);
  const sells=at==null?[]:context.sells.filter(s=>s.wallet===link.creator&&safeTime(s.atMs,cutoff)&&s.atMs>=at).sort((a,b)=>a.atMs-b.atMs);
  const first=sells[0], delta=at!=null&&first?(first.atMs-at)/MINUTE:null;
  const observedTrades=at==null?[]:[...context.buys,...context.sells].filter(s=>safeTime(s.atMs,cutoff)&&s.atMs>=at);
  const active24h=at!=null&&observedTrades.some(s=>s.atMs>=at+DAY&&s.atMs<=at+DAY+3*HOUR)?true:null;
  const funding=at==null?[]:context.funding.filter(f=>f.mint===mint&&f.to===link.creator&&safeTime(f.atMs,cutoff)&&f.atMs<at&&f.atMs>=at-DAY&&positive(f.amountSol));
  const m=input.migration;const migration=m&&m.mint===mint&&((m.atMs!=null&&safeTime(m.atMs,cutoff)&&(at==null||m.atMs>=at))||(m.atMs==null&&safeTime(m.observedAtMs,cutoff)))?m:null;
  const valuation=frames.map(x=>x.marketCapUsd).filter(positive);
  const out:DevLaunch={mint,creator:link.creator,evidence:link.evidence,reference:link.reference,symbol:shortText(link.symbol),createdAtMs:at,source:link.source,
    baselineAtMs:a?.atMs??null,outcome1hAtMs:h?.atMs??null,outcome24hAtMs:d?.atMs??null,
    observedAtMs:safeTime(link.observedAtMs,cutoff)?link.observedAtMs:null,
    narrative:theme?.label??null,narrativeSource:theme?.source??null,narrativeAtMs:theme?.postedAtMs??null,
    return1hPct:rel(h),return24hPct:rel(d),observedPeakCapUsd:valuation.length?Math.max(...valuation):null,
    migrated:migration?true:null, active24h, initialLiquidityUsd:l?.liquidityUsd??null,firstObservedSellMinutes:delta,
    earlySell:delta!=null&&delta<=15?true:at!=null&&at+15*MINUTE<=cutoff&&context.earlyWindowComplete?false:null,
    priorMarketVolumeUsd:nonneg(context.priorMarketVolumeUsd)?context.priorMarketVolumeUsd:null};
  const events:DevEvent[]=[];
  if(at!=null)events.push({kind:'create',atMs:at,source:link.source,reference:link.reference});
  if(first)events.push({kind:'sell',atMs:first.atMs,source:'signed-owner-swap',reference:first.signature});
  if(theme)events.push({kind:'narrative',atMs:theme.postedAtMs,source:theme.source,reference:theme.reference});
  if(migration?.atMs!=null)events.push({kind:'migration',atMs:migration.atMs,source:'signed-migration-event',reference:migration.reference});
  if(h&&out.return1hPct!=null)events.push({kind:'price1h',atMs:h.atMs,source:'chain_temporal_snapshots',reference:null});
  if(d&&out.return24hPct!=null)events.push({kind:'price24h',atMs:d.atMs,source:'chain_temporal_snapshots',reference:null});
  for(const f of funding.slice(0,2))events.push({kind:'funding',atMs:f.atMs,source:'observed-native-transfer',reference:f.signature});
  const buyers=new Set(context.buys.filter(b=>at!=null&&b.wallet!==link.creator&&safeTime(b.atMs,cutoff)&&b.atMs>=at&&b.atMs<=at+15*MINUTE).map(b=>b.wallet));
  return {out,events:events.sort((a,b)=>a.atMs-b.atMs),buyers,funding,complete:context.earlyWindowComplete};
}
function group(key:string,rows:DevLaunch[],cutoff:number,baselineMedian24h:number|null):DevGroup {
  const r=rows.map(x=>x.return24hPct).filter(valid),up=r.filter(x=>classify(x)==='growth').length;
  return {key,total:rows.length,mature24h:rows.filter(x=>x.createdAtMs!=null&&x.createdAtMs+DAY<=cutoff).length,known24h:r.length,
    up,down:r.filter(x=>classify(x)==='decline').length,returns24h:stats(r,5),riseInterval95Pct:wilson(up,r.length),baselineMedian24h,
    strength:r.length<5?'insufficient':r.length<10?'descriptive':'larger-sample'};
}
export function summarizeDossier(i:DossierInputs):DevDossier {
  const current=i.current?.mint===i.mint?i.current:null, proven=current?.evidence==='verified';
  const currentAt=current?.createdAtMs;
  const cutoff=safeTime(currentAt,i.now)?currentAt:i.now;
  const candidateMints=new Set(i.candidateMints.filter(m=>m!==i.mint));
  const unique=new Map<string,Lot>();const conflicts=new Set<string>();
  for(const lot of i.lots){const k=lot.link.mint;
    if(k===i.mint||!proven||lot.link.creator!==current!.creator||lot.link.evidence!=='verified')continue;
    if(lot.link.createdAtMs!=null&&(!safeTime(lot.link.createdAtMs,cutoff)||lot.link.createdAtMs>=cutoff))continue;
    const prior=unique.get(k);
    if(prior&&(prior.link.reference!==lot.link.reference||prior.link.createdAtMs!=null&&lot.link.createdAtMs!=null&&prior.link.createdAtMs!==lot.link.createdAtMs)){conflicts.add(k);continue;}
    if(!prior||prior.link.createdAtMs==null&&lot.link.createdAtMs!=null)unique.set(k,lot);
  }
  for(const c of conflicts)unique.delete(c);
  const capped=i.capped||unique.size>PRIOR_LIMIT||i.lots.some(x=>x.context.capped);
  const data=[...unique.values()].sort((a,b)=>(b.link.createdAtMs??0)-(a.link.createdAtMs??0)||a.link.mint.localeCompare(b.link.mint))
    .slice(0,PRIOR_LIMIT).map(l=>makeLaunch(l,cutoff,i.narrativeRows));
  const launches=data.map(x=>x.out);launches.forEach(x=>candidateMints.add(x.mint));
  // A confirmed creator with no block time is useful evidence but not a proven prior launch.
  const comparable=launches.filter(x=>x.createdAtMs!=null);
  const baseline=group('all-prior-verified',comparable,cutoff,null);const med=baseline.returns24h.median;
  const themes=[...new Set(comparable.map(x=>x.narrative??'unknown'))].sort().map(key=>group(key,comparable.filter(x=>(x.narrative??'unknown')===key),cutoff,med));
  const timeBins:DevDossier['timeBins']=[];
  for(let weekdayUtc=0;weekdayUtc<7;weekdayUtc++)for(let hourFromUtc=0;hourFromUtc<24;hourFromUtc+=6){
    const members=launches.filter(x=>x.createdAtMs!=null&&new Date(x.createdAtMs).getUTCDay()===weekdayUtc&&Math.floor(new Date(x.createdAtMs).getUTCHours()/6)*6===hourFromUtc);
    timeBins.push({...group(weekdayUtc+':'+hourFromUtc,members,cutoff,med),weekdayUtc,hourFromUtc});
  }
  const walletCounts=new Map<string,number>();for(const {buyers} of data)for(const w of buyers)walletCounts.set(w,(walletCounts.get(w)??0)+1);
  const recurringBuyers=[...walletCounts.entries()].filter(x=>x[1]>=2).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,12).map(([wallet,launches])=>({wallet,launches}));
  const keys=['growth','middle','decline'] as const;
  const behavior=keys.map(key=>{const batch=data.filter(x=>x.out.return24hPct!=null&&classify(x.out.return24hPct)===key);const rows=batch.map(x=>x.out);
    return {key,total:rows.length, earlySell:count(rows.map(x=>x.earlySell)), firstSellMinutes:stats(rows.map(x=>x.firstObservedSellMinutes),5),
      initialLiquidityUsd:stats(rows.map(x=>x.initialLiquidityUsd),5), migrated:count(rows.map(x=>x.migrated)),active24h:count(rows.map(x=>x.active24h)),
      recurringBuyer:count(batch.map(x=>[...x.buyers].some(w=>(walletCounts.get(w)??0)>=2)?true:null))};});
  const covered=comparable,times=covered.map(x=>x.createdAtMs!).sort((a,b)=>a-b);
  const known24h=baseline.known24h, labeled=launches.filter(x=>x.narrative!=null).length;
  const asOfs=[current?.observedAtMs,...launches.map(x=>x.observedAtMs),...data.flatMap(x=>x.events.filter(e=>e.kind==='price1h'||e.kind==='price24h').map(e=>e.atMs))].filter(x=>safeTime(x,i.now)) as number[];
  const coverage:DevDossier['coverage']={candidates:candidateMints.size,verified:launches.length,unverified:Math.max(0,candidateMints.size-launches.length),
    timed:times.length,mature1h:covered.filter(x=>x.createdAtMs!+HOUR<=cutoff).length,known1h:launches.filter(x=>x.return1hPct!=null).length,
    mature24h:baseline.mature24h,known24h,labeled,capped,latestObservationMs:asOfs.length?Math.max(...asOfs):null,
    market:launches.some(x=>x.priorMarketVolumeUsd!=null)?'available':'unavailable',narratives:i.hasNarratives?'available':'unavailable'};
  const cases:DevDossier['cases']=[];
  for(const key of ['growth','decline','middle'] as const){const c=data.find(x=>x.out.return24hPct!=null&&classify(x.out.return24hPct)===key);if(c)cases.push({mint:c.out.mint,outcome:key,events:c.events});}
  const funding=data.flatMap(x=>x.funding).slice(0,12);
  return {version:1,mint:i.mint,asOfMs:i.now,status:!i.hasArchive||!current?'unavailable':
    !proven||!launches.length||known24h<10||known24h<launches.length||labeled<launches.length||!i.hasNarratives||coverage.market==='unavailable'||capped?'partial':'ready',
    creator:{address:current?.creator??null,evidence:current?.evidence??'unknown',reference:current?.reference??null,source:current?.source??null,createdAtMs:current?.createdAtMs??null,observedAtMs:current?.observedAtMs??null},cutoffMs:cutoff,coverage,
    launches,narratives:themes,timeBins,baseline,behavior,cadenceHours:stats(times.slice(1).map((t,j)=>(t-times[j])/HOUR),5),
    recurringBuyers,recurringCoveredLaunches:data.filter(x=>x.buyers.size>0||x.complete).length,funding,cases,
    limits:[...new Set([...(i.limits??[]),
      'Только локальный архив для выбранного mint и ограниченной истории его создателя, не вся сеть. Неоднозначные mint исключены. Ни RPC, ни сборщики, ни AI не вызываются.',
      'Подтверждённое создание без времени блока не включается в когорты прошлых запусков; недатированная запись остаётся в истории с пометкой.',
      'Проводится ретроспективный пересчёт по сохранённым событиям; блок мог быть проиндексирован позже. Тема — ранняя классификация текста, не доказанное назначение токена.',
      cutoff===i.now?'Время создания текущего mint неизвестно: срез на момент запроса, а не до запуска.':'Срез исходов на момент создания текущего mint; более поздние запуски и результаты исключены.',
      'База цены: первый сохранённый USD-снимок в первые 90 секунд. Цель: от +1 ч до +1 ч 15 мин / от +24 ч до +27 ч; не PnL кошелька.',
      'Пик капитализации: максимум только среди отобранных снимков; это не ATH полной истории. Активность к суткам требует сделки в окне +24…27 ч.',
      'День и блоки по 6 ч в UTC. База сравнения — все прошлые подтверждённые запуски этого создателя в том же срезе. Менее 5 известных исходов: медиана скрыта.',
      'Порог группы: рост ≥20% / падение ≤−20% за 24 ч. Наблюдаемые адреса и переводы не доказывают общего владельца или назначения средств.',
      'Миграция: сохранённое сообщение PumpPortal с сигнатурой и точным mint, не самостоятельное декодирование миграции. Рынок до запуска не подменяется текущим или дневным объёмом.',
      'Отсутствие записи не считается отсутствием события. Временная последовательность и различия групп не устанавливают причину роста.'])]};
}

// One explicit Analyze click owns all bounded local source requests. No AI.
export type SourcePhase = "idle" | "loading" | "ready" | "partial" | "empty" | "unavailable" | "busy" | "cancelled";
export type SourceReason = "auth_required" | "unavailable" | "invalid_response" | "timeout" | "busy" | "cancelled";
export type SourceResult<T> = { phase: Exclude<SourcePhase,"idle"|"loading"|"cancelled">; data: T | null; reason?: SourceReason; retryAfterMs?: number };
export type SourceSlot<T> = {
  phase: SourcePhase; data: T | null; reason?: SourceReason; checkedAt: number | null;
  cached: boolean; retryAt?: number;
};
export type SourceContext = {mint: string; requestId: string; signal: AbortSignal};
export type SourceLoader<T> = (ctx: SourceContext) => Promise<SourceResult<T>>;
export type SourceLoaders<T extends Record<string,unknown>> = {[K in keyof T]: SourceLoader<T[K]>};
export type SourceSnapshot<T extends Record<string,unknown>> = {mint: string; requestId: string | null; slots:{[K in keyof T]: SourceSlot<T[K]>}};

const mintPattern=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Active<T extends Record<string,unknown>>={snapshot:SourceSnapshot<T>;pending:Map<keyof T,AbortController>;timers:Map<keyof T,ReturnType<typeof setTimeout>>};
const emptySlot=<T>():SourceSlot<T>=>({phase:"idle",data:null,checkedAt:null,cached:false});

export class UnifiedSourceCoordinator<T extends Record<string,unknown>> {
  private active: Active<T>|null=null;
  private cache=new Map<string,SourceSnapshot<T>["slots"]>();
  private publisher:(state:SourceSnapshot<T>)=>void;
  private readonly names:(keyof T)[];
  private loaders:SourceLoaders<T>;
  private options:{ttlMs:number;maxMints:number;timeoutMs:Partial<Record<keyof T,number>>;now?:()=>number};
  constructor(loaders:SourceLoaders<T>,publisher:(state:SourceSnapshot<T>)=>void,
              options:{ttlMs:number;maxMints:number;timeoutMs:Partial<Record<keyof T,number>>;now?:()=>number}) {
    this.loaders=loaders;this.options=options;
    this.names=Object.keys(loaders) as (keyof T)[];
    this.publisher=publisher;
  }
  subscribe(publisher:(state:SourceSnapshot<T>)=>void){this.publisher=publisher;}
  private now(){return this.options.now?.()??Date.now();}
  private clone(snapshot:SourceSnapshot<T>):SourceSnapshot<T>{return {...snapshot,slots:{...snapshot.slots}};}
  private blank(mint:string):SourceSnapshot<T> {
    return {mint,requestId:null,slots:Object.fromEntries(this.names.map(name=>[name,emptySlot()])) as SourceSnapshot<T>["slots"]};
  }
  private readCache(mint:string,force:boolean):SourceSnapshot<T>["slots"] {
    const slots=this.blank(mint).slots, stored=this.cache.get(mint), now=this.now();
    for(const name of this.names){
      const old=stored?.[name];
      if(!old)continue;
      if(old.phase==="busy" && typeof old.retryAt==="number" && old.retryAt>now) slots[name]={...old,cached:true};
      else if(!force && old.checkedAt!==null && now-old.checkedAt<=this.options.ttlMs &&
          (old.phase==="ready"||old.phase==="partial"||old.phase==="empty")) slots[name]={...old,cached:true};
    }
    return slots;
  }
  isPending(mint:string):boolean{return this.active?.snapshot.mint===mint && this.active.pending.size>0;}
  cached(mint:string):SourceSnapshot<T>{
    return {...this.blank(mint),slots:this.readCache(mint,false)};
  }
  start(mint:string,requestId:string,force=false):SourceSnapshot<T>|null {
    if(!mintPattern.test(mint)||!uuidPattern.test(requestId))return null;
    // A rapid repeated click for the same mint while any source is outstanding
    // must not create parallel requests. A different mint cancels the old run.
    if(this.active?.snapshot.mint===mint && this.active.pending.size>0)return this.clone(this.active.snapshot);
    if(this.active?.snapshot.requestId===requestId)return this.clone(this.active.snapshot);
    this.cancel(false);
    const snapshot={mint,requestId,slots:this.readCache(mint,force)};
    const active:Active<T>={snapshot,pending:new Map(),timers:new Map()};
    this.active=active;
    for(const name of this.names)if(snapshot.slots[name].phase==="idle"){
      snapshot.slots[name]={phase:"loading",data:null,reason:undefined,checkedAt:null,cached:false};
      active.pending.set(name,new AbortController());
    }
    this.publisher(this.clone(snapshot));
    // No all/allSettled: each loader publishes and caches its own completion.
    for(const name of this.names){const controller=active.pending.get(name);if(controller)void this.load(active,name,controller);}
    return this.clone(snapshot);
  }
  private remember<K extends keyof T>(mint:string,name:K,slot:SourceSlot<T[K]>) {
    if(!["ready","partial","empty","busy"].includes(slot.phase))return;
    const original=this.cache.get(mint)??this.blank(mint).slots;
    original[name]={...slot};
    this.cache.delete(mint);this.cache.set(mint,original);
    while(this.cache.size>this.options.maxMints){const oldest=this.cache.keys().next().value as string|undefined;if(oldest===undefined)break;this.cache.delete(oldest);}
  }
  private async load<K extends keyof T>(active:Active<T>,name:K,controller:AbortController) {
    const snapshot=active.snapshot;
    let timer: ReturnType<typeof setTimeout>;
    let finished=false;
    const finish=(result:SourceResult<T[K]>)=>{
      if(finished)return;finished=true;clearTimeout(timer);active.timers.delete(name);
      if(this.active!==active||active.pending.get(name)!==controller)return;
      active.pending.delete(name);
      const now=this.now();
      const slot:SourceSlot<T[K]>={phase:result.phase,data:result.data,reason:result.reason,checkedAt:now,cached:false};
      if(result.phase==="busy")slot.retryAt=now+Math.max(1000,Math.min(300000,result.retryAfterMs??60000));
      snapshot.slots[name]=slot;
      this.remember(snapshot.mint,name,slot);
      this.publisher(this.clone(snapshot));
    };
    timer=setTimeout(()=>{if(!finished){controller.abort();finish({phase:"unavailable",data:null,reason:"timeout"});}},this.options.timeoutMs[name]??20000);
    active.timers.set(name,timer);
    try {
      const result=await this.loaders[name]({mint:snapshot.mint,requestId:snapshot.requestId!,signal:controller.signal});
      if(!controller.signal.aborted)finish(result);
    } catch { if(!controller.signal.aborted)finish({phase:"unavailable",data:null,reason:"unavailable"}); }
    finally {clearTimeout(timer);active.timers.delete(name);}
  }
  cancel(notify=true){
    if(!this.active)return;
    const run=this.active;this.active=null;
    for(const [name,controller] of run.pending){
      controller.abort();
      const timer=run.timers.get(name);if(timer!==undefined)clearTimeout(timer);
      run.snapshot.slots[name]={phase:"cancelled",data:null,reason:"cancelled",checkedAt:null,cached:false};
    }
    run.pending.clear();run.timers.clear();
    if(notify)this.publisher(this.clone(run.snapshot));
  }
}
export function sourceStatusText(slot:SourceSlot<unknown>):string {
  const cached=slot.cached?" (из кэша)":"";
  switch(slot.phase){
    case "idle":return "Запустите общий анализ.";
    case "loading":return "Проверяем источник…";
    case "ready":return "Результат получен"+cached+".";
    case "partial":return "Получена ограниченная выборка"+cached+".";
    case "empty":return "В проверенной выборке записей нет"+cached+". Это не означает отсутствия данных в целом.";
    case "busy":return "Источник занят. Повторите общий анализ после указанного ожидания.";
    case "cancelled":return "Запрос отменён.";
    default:return slot.reason==="auth_required"?"Требуется вход или активный доступ.":slot.reason==="timeout"?"Источник не ответил вовремя.":"Источник недоступен. Результат неизвестен, а не равен нулю.";
  }
}

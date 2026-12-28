export interface LocalKol {source:"kol_trade_events"; status:"evidence"|"historical"|"empty"|"unavailable";complete:false;live:false;reason?:string;fetchedAt:number|null;historicalEventCount:number|null;actors:{handle:string;trades:number;verified:boolean;lastActivityAt:string|null}[];windows:Partial<Record<"1h"|"24h"|"7d",{buyers:number|null;sellers:number|null;buy_event_count:number|null;sell_event_count:number|null}>>;}
export function makeReadCache(options?:{maxEntries?:number;maxPending?:number;now?:()=>number}):<T>(key:string,load:()=>Promise<T>,ttlFor:(value:T)=>number)=>Promise<{value:T;cached:boolean}>;
export function localKolProjection(body:unknown,mint:string,fetchedAt?:number):LocalKol;
export function localKolUnavailable(reason?:string):LocalKol;
export function boundedJson(response:Response,maxBytes?:number):Promise<unknown>;

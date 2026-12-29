import { isBase58Bytes } from './dev-dossier-evidence.ts';
import type { DevDossier } from './dev-dossier';
export type DossierServices={
 authorize():Promise<Response|null>; allow():boolean; read(mint:string):Promise<DevDossier>;
};
const headers={ 'Cache-Control':'private, no-store, max-age=0','X-Content-Type-Options':'nosniff','Vary':'Cookie, Authorization, Origin' };
export async function dossierRequest(request:Request,svc:DossierServices):Promise<Response>{
  const fail=(status:number,error:string)=>Response.json({error},{status,headers});
  const u=new URL(request.url), origin=request.headers.get('origin'),site=request.headers.get('sec-fetch-site');
  if((origin&&origin!==u.origin)||(site&&site!=='same-origin'&&site!=='none'))return fail(403,'cross_origin_denied');
  const denied=await svc.authorize();if(denied)return new Response(denied.body,{status:denied.status,headers});
  if(request.method!=='GET'||u.searchParams.getAll('view').length!==1||u.searchParams.get('view')!=='dossier'||
    u.searchParams.getAll('mint').length!==1||[...u.searchParams.keys()].some(k=>k!=='mint'&&k!=='view'))return fail(400,'invalid_dossier_request');
  const mint=u.searchParams.get('mint');if(!isBase58Bytes(mint,32))return fail(400,'invalid_mint');
  if(!svc.allow())return fail(429,'rate_limited');
  try{return Response.json(await svc.read(mint),{headers});}
  catch{return fail(503,'local_dossier_unavailable');}
}

/** Process-local only. Never cache an auth decision or the raw archive. Bound distinct
 * pending builds and reuse a same-mint build; no background retry/cross-tenant evidence. */
export function boundedReader(read:(mint:string)=>Promise<DevDossier>, clock=Date.now){
  const done=new Map<string,{value:DevDossier;until:number}>(),inflight=new Map<string,Promise<DevDossier>>();
  return async(mint:string):Promise<DevDossier>=>{
    const now=clock(), cached=done.get(mint);if(cached&&cached.until>now)return cached.value;
    for(const [k,v] of done)if(v.until<=now)done.delete(k);
    const active=inflight.get(mint);if(active)return active;
    if(inflight.size>=2)throw Error('local_dossier_busy');
    const pending=Promise.resolve().then(()=>read(mint)).then(value=>{
      if(done.size>=24)done.delete(done.keys().next().value!);
      done.set(mint,{value,until:clock()+(value.status==='unavailable'?5_000:20_000)});return value;
    }).finally(()=>inflight.delete(mint));
    inflight.set(mint,pending);return pending;
  };
}

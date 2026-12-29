import test from "node:test";
import assert from "node:assert/strict";
import { xDossierRequest } from "../lib/trade/x-dossier-request.ts";
const MINT="E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump";
const req=(mint=MINT,headers={})=>new Request("https://example.test/api/trade/x-dossier?mint="+mint,{headers});
const fixture=()=>({version:1,mint:MINT,status:"evidence"});
const services=(patch={})=>({authorize:async()=>null,allow:()=>true,read:async()=>Response.json(fixture()),normalize:(x,m)=>{if(x.mint!==m)throw Error("bad");return {mint:x.mint,status:x.status}},...patch});
test("rejects cross site, wrong input and duplicate query before auth",async()=>{
 const denied=()=>{throw Error("unexpected auth")};const s=services({authorize:denied});
 assert.equal((await xDossierRequest(req(MINT,{origin:"https://other.invalid"}),s)).status,403);
 assert.equal((await xDossierRequest(req("11111111111111111111111111111111111111111111"),s)).status,400);
 assert.equal((await xDossierRequest(req(MINT+"&mint="+MINT),s)).status,400);
});
test("subscription denial and rate limit cannot read archive",async()=>{
 const no=()=>{throw Error("unexpected read")};
 assert.equal((await xDossierRequest(req(),services({authorize:async()=>new Response(null,{status:401}),read:no}))).status,401);
 assert.equal((await xDossierRequest(req(),services({authorize:async()=>new Response(null,{status:403}),read:no}))).status,403);
 assert.equal((await xDossierRequest(req(),services({allow:()=>false,read:no}))).status,429);
});
test("schema, content bounds, status and no-store",async()=>{
 const r=await xDossierRequest(req(),services({read:async()=>Response.json({...fixture(),extra:"not projected"})}));
 assert.equal(r.status,200);assert.match(r.headers.get("cache-control"),/no-store/);
 assert.deepEqual(await r.json(),{mint:MINT,status:"evidence"});
 for(const read of [async()=>Response.json({mint:"other"}),async()=>new Response("<html/>"),async()=>new Response(" ".repeat(1024*1024+1),{headers:{"content-type":"application/json"}})]){
   assert.equal((await xDossierRequest(req(),services({read}))).status,503);
 }
});

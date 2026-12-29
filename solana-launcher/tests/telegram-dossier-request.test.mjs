import test from "node:test";
import assert from "node:assert/strict";
import { telegramDossierRequest } from "../lib/trade/telegram-dossier-request.ts";

const MINT="E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump";
const OTHER="9Pq7aLAbhDG2tTnS22cm6kuysZVcZpLFE368HWuypump";
const origin="https://localhost:28443";
const at="2026-12-29T12:00:00+00:00";
function request(query="mint="+MINT,headers={}){
  return new Request(origin+"/api/trade/telegram-dossier?"+query,{headers});
}
function body(status="empty"){
  const post={url:"https://t.me/publicalpha/123",handle:"publicalpha",at,explicit:null,excerpt:null,editedAt:null,forwardedFrom:null};
  const evidence=status==="evidence";
  return {version:1,mint:MINT,status,scope:"saved_public_channel_archive",complete:false,asOf:evidence?at:null,
    coverage:{posts:evidence?1:0,channels:evidence?1:0,explicitCalls:0,historyTruncated:false,postTruncated:false,reason:"bound"},
    token:{firstMentionAt:evidence?at:null,firstCallAt:null,firstChannel:null,independentEstimate:null,coordinationRisk:null,narratives:[],summary:["example"],limitations:[]},
    posts:evidence?[post]:[],channels:evidence?[{handle:post.handle,label:"@"+post.handle,role:"mention_only",firstAt:at,firstCallAt:null,
      mentions:1,explicitCalls:0,evidence:[post],history:null,conclusion:[],limitations:[]}]:[],edges:[]};
}
function services(overrides={}){
  const observed={auth:0,guard:0,reads:[]};
  const svc={authorize:async()=>{observed.auth++;return null;},allow:()=>{observed.guard++;return true;},
    read:async mint=>{observed.reads.push(mint);return Response.json(body());},...overrides};
  return {observed,svc};
}
test("strict query and same origin",async()=>{
  for(const [req,status] of [[request("mint="+MINT,{Origin:"https://other.invalid"}),403],
    [request("mint="+MINT,{"sec-fetch-site":"cross-site"}),403],
    [request("mint="+MINT+"&mint="+MINT),400],[request("mint="+MINT+"&refresh=1"),400],
    [request("mint=111111111111111111111111111111111"),400],[request("mint=bad"),400]]){
    const {observed,svc}=services();const result=await telegramDossierRequest(req,svc);
    assert.equal(result.status,status);assert.equal(observed.reads.length,0);assert.equal(observed.auth,0);
  }
});
test("subscription denial and guard never reach upstream",async()=>{
  for(const status of [401,403,503]){
    const {observed,svc}=services({authorize:async()=>Response.json({secret:"no"}, {status})});
    const result=await telegramDossierRequest(request(),svc);
    assert.equal(result.status,status);assert.equal(observed.reads.length,0);assert.equal(observed.guard,0);
    assert.equal((await result.text()).includes("secret"),false);
  }
  const {observed,svc}=services({allow:()=>false});
  assert.equal((await telegramDossierRequest(request(),svc)).status,429);
  assert.equal(observed.reads.length,0);
});
test("valid empty keeps unknown and uses one exact read",async()=>{
  const {observed,svc}=services();
  const result=await telegramDossierRequest(request(),svc),v=await result.json();
  assert.equal(result.status,200);assert.equal(v.status,"empty");assert.equal(v.complete,false);
  assert.equal(v.token.independentEstimate,null);assert.deepEqual(observed.reads,[MINT]);
  assert.match(result.headers.get("cache-control"),/private, no-store/);
});
test("wrong upstream mint, count mismatch or legacy unavailable fails closed",async()=>{
  for(const malformed of [{...body(),mint:OTHER},{...body(),coverage:{...body().coverage,posts:99}},
    {...body(),complete:true},{...body(),version:2}]){
    const {svc}=services({read:async()=>Response.json(malformed)});
    assert.equal((await telegramDossierRequest(request(),svc)).status,503);
  }
  for(const response of [new Response("<html>",{headers:{"content-type":"text/html"}}),new Response("old route",{status:404}),
    new Response(" ".repeat(600000),{headers:{"content-type":"application/json"}})]){
    const {svc}=services({read:async()=>response});assert.equal((await telegramDossierRequest(request(),svc)).status,503);
  }
});
test("projection does not leak unexpected payload keys",async()=>{
  const data=body("evidence");data.rawSecret="private";data.channels[0].senderTelegramId=42;
  data.posts[0].raw="private";data.channels[0].evidence[0].privateSender="private";
  const {svc}=services({read:async()=>Response.json(data)});
  const result=await telegramDossierRequest(request(),svc);
  assert.equal(result.status,200);
  const text=await result.text();assert.equal(text.includes("rawSecret"),false);
  assert.equal(text.includes("senderTelegramId"),false);assert.equal(text.includes("privateSender"),false);
  const v=JSON.parse(text);assert.equal(v.posts[0].url,"https://t.me/publicalpha/123");
});
test("auth is checked on every request",async()=>{
  let authorized=true;
  const {observed,svc}=services({authorize:async()=>authorized?null:Response.json({}, {status:403})});
  assert.equal((await telegramDossierRequest(request(),svc)).status,200);
  authorized=false;
  assert.equal((await telegramDossierRequest(request(),svc)).status,403);
  assert.deepEqual(observed.reads,[MINT]);
});


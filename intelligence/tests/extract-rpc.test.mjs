import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {verifyLaunch,inspectLaunches,rpcCoverage} from "../scripts/extract-rpc.mjs";
import {capture} from "../scripts/capture-smart-money.mjs";

const mint="1".repeat(31)+"A",user="1".repeat(31)+"B";
const signature="1".repeat(63)+"C";
const l={mint,signature,creator:"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",slot:25,created:1700000000};
function fixture(v2=true,byte=10){
  const accounts=Array(16).fill(user);
  accounts[0]=mint;
  const tag=v2?"d6904cec5f8b31b4":"181ec828051c0777";
  let value=BigInt("0x"+tag+"01000000610000000000000000"+"00".repeat(31)+byte.toString(16).padStart(2,"0")+"00000000");
  let data="";
  while(value){
    data="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[Number(value%58n)]+data;
    value/=58n;
  }
  const ix={programId:"6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",accounts,data};
  return {slot:l.slot,blockTime:l.created,meta:{err:null},transaction:{signatures:[signature],
    message:{accountKeys:[mint,user].map(pubkey=>({pubkey,signer:true})),instructions:[ix]}}};
}
test("decode both Pump layouts and keep signer separate from creator",()=>{
  for(const flag of [false,true]){
    const r=verifyLaunch(l,fixture(flag));
    assert.equal(r.creator,user);
    assert.equal(r.creatorSigned,true);
    assert.equal(verifyLaunch(l,fixture(flag,11)).creatorSigned,false);
  }
  assert.equal(verifyLaunch({...l,creator:mint},fixture()).status,"creator_conflict");
  assert.equal(verifyLaunch({...l,slot:2},fixture()).creator,null);
  const tx=fixture();
  tx.transaction.message.instructions[0].data="invalid!";
  assert.equal(verifyLaunch(l,tx).creator,null);
  assert.equal(verifyLaunch(l,{...fixture(),meta:{err:"failed"}}).creator,null);
});

test("batch results keyed by id and prior history strictly before launch",async()=>{
  const second={...l,signature:"1".repeat(63)+"D"};
  const out=await inspectLaunches([l,second],"test",async(url,opts)=>{
    assert.equal(url,"https://extract.cash/rpc");
    assert.equal(opts.redirect,"error");
    const calls=JSON.parse(opts.body);
    const ok={jsonrpc:"2.0",id:1};
    if(calls[0].method==="getTransaction")return Response.json([
      {...ok,id:2,error:{code:-1}},{...ok,result:fixture()}]);
    assert.equal(calls[0].params[1].before,signature);
    const row={signature:second.signature,slot:23,blockTime:l.created-1,err:null};
    return Response.json([{...ok,result:[row,row,{...row,signature,slot:26},{...row,err:"bad"}]}]);
  });
  assert.equal(out[0].history.priorSuccessful.length,1);
  assert.equal(out[1].status,"rpc_error");
  assert.equal(out[1].code,-1);
  assert.deepEqual(rpcCoverage(out),{statuses:{verified_instruction:1,rpc_error:1},
    signedLaunches:1,distinctSignedCreators:1,repeatCreators:0,launchesByRepeatCreators:0,
    distinctPriorSignatures:1,historyPages:1,historyRows:4,priorSuccessfulRows:1});
  await assert.rejects(inspectLaunches([l],"test",async()=>Response.json([{jsonrpc:"2.0",id:3}])),/rpc_invalid_id/);
});

test("capture writes compact NDJSON only during the live snapshot window",()=>{
  const dir=mkdtempSync(join(tmpdir(),"snap-"));
  try{
    const file=join(dir,"a.ndjson");
    const report={tokenId:"solana:"+mint,generatedAt:new Date().toISOString(),
      window:{start:Math.floor(Date.now()/1000)-310,anchor:"stored_creation",launchTimeConflict:false,earlyElapsed:true},
      creator:{address:user},smartMoney:{score:0,examples:["unused"]}};
    capture(report,file);
    report.window.start-=60;
    assert.throws(()=>capture(report,file),/outside_snapshot_window/);
    assert.deepEqual(JSON.parse(readFileSync(file,"utf8")).smartMoney,{score:0});
  }finally{rmSync(dir,{recursive:true,force:true});}
});


test("RPC pages support multiple windows without treating provider errors as valid creators",async()=>{
  const launches=Array.from({length:101},()=>l);
  const sizes=[];
  const rows=await inspectLaunches(launches,"test",async(_,opts)=>{
    const calls=JSON.parse(opts.body);
    sizes.push(calls.length);
    return Response.json(calls.map(c=>({id:c.id,jsonrpc:"2.0",error:{code:-1}})));
  });
  assert.equal(rows.length,101);
  assert.deepEqual(sizes,[10,10,10,10,10,10,10,10,10,10,1]);
  assert.equal(rpcCoverage(rows).statuses.rpc_error,101);
  await assert.rejects(inspectLaunches(Array(601).fill(l),"test"),/invalid_launch_batch/);
});

test("null, omitted and rejected RPC results have distinct coverage and no raw errors",async()=>{
  const rows=await inspectLaunches([l,l,l],"test",async()=>Response.json([
    {jsonrpc:"2.0",id:1,result:null},
    {jsonrpc:"2.0",id:3,error:{code:-32015,message:"private"}}]));
  assert.deepEqual(rpcCoverage(rows).statuses,{unavailable:1,missing_response:1,rpc_error:1});
  assert.equal(JSON.stringify(rows).includes("private"),false);
});

test("gateway failure preserves earlier pages while authorization errors stop the run",async()=>{
  let n=0;
  const rows=await inspectLaunches(Array(11).fill(l),"test",async(_,opts)=>{
    if(n++===0)return Response.json(JSON.parse(opts.body).map(c=>({id:c.id,jsonrpc:"2.0",result:null})));
    return new Response(null,{status:504});
  });
  assert.deepEqual(rpcCoverage(rows).statuses,{unavailable:10,gateway_error:1});
  await assert.rejects(inspectLaunches([l],"test",async()=>new Response(null,{status:401})),/extract_http_401/);
});

test("repeat creators count only signed launches and shared history signatures count once",()=>{
  const row={creatorSigned:true,creator:user,status:"verified_instruction",
    history:{returned:1,priorSuccessful:[{signature}]}};
  const result=rpcCoverage([row,row,{...row,creatorSigned:false}]);
  assert.equal(result.repeatCreators,1);
  assert.equal(result.launchesByRepeatCreators,2);
  assert.equal(result.priorSuccessfulRows,2);
  assert.equal(result.distinctPriorSignatures,1);
});

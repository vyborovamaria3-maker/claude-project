import test from "node:test";
import assert from "node:assert/strict";
import {normalizeXLive} from "../../lib/trade/x-live-view.ts";
const mint="E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump",row={id:"123",handle:"fixture",url:"https://x.com/fixture/status/123",postedAt:"2026-12-29T23:59:00Z",kind:"exact_mint",visibility:"public_guest_verified"};
const report={version:1,mint,checkedAt:"2026-12-30T00:00:00Z",scope:"bounded_public_web_search",complete:false,archiveSaved:false,verifiedSession:true,ticker:"ZC",tickerVerified:true,fromCache:false,status:"evidence",rows:[row]};
test("strict public report",()=>assert.deepEqual(normalizeXLive(report,mint),report));
test("guest proof and identity fail closed",()=>{
 for(const r of [{...row,visibility:"unknown"},{...row,url:"https://evil.test"},{...row,kind:"unknown"}])assert.throws(()=>normalizeXLive({...report,rows:[r]},mint));
 assert.throws(()=>normalizeXLive({...report,rows:[row,row]},mint));
 assert.throws(()=>normalizeXLive({...report,complete:true},mint));
});
test("inconclusive remains unknown, no zero claim",()=>{
 assert.equal(normalizeXLive({...report,status:"inconclusive",rows:[]},mint).status,"inconclusive");
 assert.throws(()=>normalizeXLive({...report,status:"empty",rows:[],verifiedSession:false},mint));
 assert.throws(()=>normalizeXLive({...report,ticker:null,tickerVerified:false,rows:[{...row,kind:"ticker_context"}]},mint));
});

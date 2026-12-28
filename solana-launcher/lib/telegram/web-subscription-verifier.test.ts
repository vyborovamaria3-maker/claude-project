import { afterEach, describe, expect, it, vi } from "vitest";
import { Connection, PublicKey } from "@solana/web3.js";
import { verifyWebSubscriptionRequest } from "./web-subscription-verifier";
import { findVerifiedSolanaPayment } from "./solana-pay";

afterEach(()=>vi.restoreAllMocks());
const pub = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
const ref = new PublicKey(new Uint8Array(32).fill(8)).toBase58();
const env = {POTAPOFF_WEB_SUBSCRIPTION_ENABLED:"1",POTAPOFF_WEB_SUBSCRIPTION_MAINNET_ENABLED:"1",
  POTAPOFF_WEB_SUBSCRIPTION_VERIFIER_KEY:"x".repeat(48),POTAPOFF_WEB_SUBSCRIPTION_RPC_URL:"https://fixture.invalid/rpc"};
const data = {currency:"SOL",reference:ref,recipient:pub,total_amount:123,created_at:new Date().toISOString()};
const request=(input:unknown=data,key=env.POTAPOFF_WEB_SUBSCRIPTION_VERIFIER_KEY)=>new Request("http://frontend/api/internal/web-subscription-verify",{
  method:"POST",headers:{"Content-Type":"application/json","X-Web-Subscription-Verifier-Key":key},
  body:JSON.stringify(input),
});

describe("web private verifier",()=>{
  it("fails closed by default, unauthorized and TEST mode without any RPC",async()=>{
    const find=vi.fn();
    expect((await verifyWebSubscriptionRequest(request(),{},find)).status).toBe(404);
    expect((await verifyWebSubscriptionRequest(request(data,"bad"),env,find)).status).toBe(404);
    expect((await verifyWebSubscriptionRequest(request(),{...env,POTAPOFF_WEB_SUBSCRIPTION_TEST_MODE:"1"},find)).status).toBe(404);
    expect(find).not.toHaveBeenCalled();
  });
  it("rejects all unknown/invalid inputs including proof, RPC override, arbitrary recipient",async()=>{
    const find=vi.fn();
    for (const bad of [{...data,signature:"fake"},{...data,rpcUrl:"http://example.test"},
      {...data,total_amount:1.2},{...data,total_amount:9007199254740992},{...data,recipient:"bad"},
      {...data,created_at:"invalid"},{...data,currency:"USDC"},{...data,reference:"bad"}]) {
      expect((await verifyWebSubscriptionRequest(request(bad),env,find)).status).toBe(422);
    }
    expect(find).not.toHaveBeenCalled();
  });
  it.each(["SOL","USDT"])("sends immutable %s snapshot to bounded verifier", async currency=>{
    const proof={signature:"2".repeat(88),blockTime:1234,slot:88};
    const find=vi.fn().mockResolvedValue(proof);
    const res=await verifyWebSubscriptionRequest(request({...data,currency}),env,find);
    expect(await res.json()).toEqual({status:"verified",signature:proof.signature,block_time:1234,slot:88});
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(find).toHaveBeenCalledWith(expect.objectContaining({recipient:pub,reference:ref,currency,totalAmount:123,budget:expect.objectContaining({maxPages:3,maxTransactions:20,timeoutMs:12000})}));
  });
  it("distinguishes no finalized evidence from RPC failure",async()=>{
    const absent=await verifyWebSubscriptionRequest(request(),env,vi.fn().mockResolvedValue(null));
    expect(await absent.json()).toEqual({status:"pending"});
    const fail=await verifyWebSubscriptionRequest(request(),env,vi.fn().mockRejectedValue(new Error("RPC secret")));
    expect(fail.status).toBe(503);
    expect(await fail.text()).not.toContain("secret");
  });
  it("rejects other network and scan budget exhaustion",async()=>{
    const input={reference:ref,recipient:pub,currency:"SOL" as const,totalAmount:123,createdAt:data.created_at,rpcUrl:env.POTAPOFF_WEB_SUBSCRIPTION_RPC_URL,
      budget:{maxPages:1,maxTransactions:1,timeoutMs:1000,requireGenesisHash:"expected"}};
    const genesis=vi.spyOn(Connection.prototype,"getGenesisHash").mockResolvedValue("some-other-chain");
    const signatures=vi.spyOn(Connection.prototype,"getSignaturesForAddress").mockResolvedValue([
      {signature:"first",err:null,confirmationStatus:"finalized"},{signature:"second",err:null,confirmationStatus:"finalized"}
    ] as never);
    const transaction=vi.spyOn(Connection.prototype,"getTransaction").mockResolvedValue(null);
    await expect(findVerifiedSolanaPayment(input)).rejects.toThrow("Unexpected payment network");
    expect(signatures).not.toHaveBeenCalled();
    genesis.mockResolvedValue("expected");
    await expect(findVerifiedSolanaPayment(input)).rejects.toThrow("scan budget exceeded");
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});

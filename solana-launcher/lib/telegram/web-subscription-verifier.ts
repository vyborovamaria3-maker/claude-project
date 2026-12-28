/** Private read-only adapter for web checkout; no transaction submission or client proof acceptance. */
import { createHash, timingSafeEqual } from "node:crypto";
import { findVerifiedSolanaPayment, validateRecipientWallet } from "./solana-pay";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
type Environment = Record<string, string | undefined>;
type Finder = typeof findVerifiedSolanaPayment;
function json(body: object, status = 200) {
  return Response.json(body, {status, headers:{"Cache-Control":"no-store, private"}});
}
const hash = (value:string) => createHash("sha256").update(value).digest();

function configured(env:Environment): {rpcUrl:string,key:string}|null {
  const key = env.POTAPOFF_WEB_SUBSCRIPTION_VERIFIER_KEY || "";
  const others = [env.SUBSCRIPTION_INTERNAL_KEY, env.SUBSCRIPTION_ADMIN_KEY, env.BACKEND_API_KEY];
  const rawUrl = env.POTAPOFF_WEB_SUBSCRIPTION_RPC_URL || "";
  if (env.POTAPOFF_WEB_SUBSCRIPTION_ENABLED !== "1" ||
      env.POTAPOFF_WEB_SUBSCRIPTION_MAINNET_ENABLED !== "1" ||
      env.POTAPOFF_WEB_SUBSCRIPTION_TEST_MODE === "1" ||
      key.length < 32 || key !== key.trim() || others.includes(key) || !rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
    return {rpcUrl:url.href,key};
  } catch { return null; }
}

async function limitedJson(req:Request) {
  if (req.headers.get("content-type")?.split(";",1)[0].toLowerCase() !== "application/json" || !req.body) {
    throw new Error("JSON required");
  }
  const reader = req.body.getReader();
  let total = 0;
  let text = "";
  const decoder = new TextDecoder("utf-8",{fatal:true});
  try {
    while (true) {
      const row = await reader.read();
      if (row.done) break;
      total += row.value.length;
      if (total > 2048) {
        await reader.cancel();
        throw new Error("Request too large");
      }
      text += decoder.decode(row.value,{stream:true});
    }
    text += decoder.decode();
    return JSON.parse(text);
  } finally { reader.releaseLock(); }
}

function snapshot(v:unknown) {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid snapshot");
  const x = v as Record<string,unknown>;
  if (Object.keys(x).sort().join(",") !== "created_at,currency,recipient,reference,total_amount" ||
      typeof x.reference !== "string" || typeof x.recipient !== "string" ||
      !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x.reference) ||
      !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x.recipient) ||
      (x.currency !== "SOL" && x.currency !== "USDT") || typeof x.total_amount !== "number" ||
      !Number.isSafeInteger(x.total_amount) || x.total_amount <= 0 ||
      typeof x.created_at !== "string" || x.created_at.length > 40 ||
      !Number.isFinite(Date.parse(x.created_at))) throw new Error("Invalid snapshot");
  if (validateRecipientWallet(x.reference) !== x.reference || validateRecipientWallet(x.recipient) !== x.recipient) {
    throw new Error("Invalid public address");
  }
  return {
    reference:x.reference, recipient:x.recipient, currency:x.currency as "SOL"|"USDT",
    totalAmount:x.total_amount, createdAt:x.created_at,
  };
}

export async function verifyWebSubscriptionRequest(req:Request,env:Environment = process.env,
                                                   find:Finder = findVerifiedSolanaPayment) {
  // Further harden at the ingress: this endpoint must never be routed from a
  // public Caddy listener; only backend-to-frontend private service traffic.
  const config = configured(env);
  if (!config) return json({error:"Not found"},404);
  const supplied = req.headers.get("x-web-subscription-verifier-key") || "";
  if (!supplied || supplied.length > 512 || !timingSafeEqual(hash(supplied), hash(config.key))) {
    return json({error:"Not found"},404);
  }
  let input;
  try { input = snapshot(await limitedJson(req)); } catch { return json({error:"Invalid snapshot"},422); }
  try {
    const proof = await find({...input,rpcUrl:config.rpcUrl,
      budget:{maxPages:3,maxTransactions:20,timeoutMs:12000,requireGenesisHash:MAINNET_GENESIS}});
    if (!proof) return json({status:"pending"});
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(proof.signature) ||
        !Number.isSafeInteger(proof.blockTime) || !Number.isSafeInteger(proof.slot) || proof.slot < 0 ||
        proof.blockTime <= 0) return json({error:"Verifier unavailable"},503);
    return json({status:"verified",signature:proof.signature,block_time:proof.blockTime,slot:proof.slot});
  } catch {
    // No RPC URL, secrets or exception serialization in the public response.
    // Timeouts, wrong network, or budget exhaustion never mean "unpaid".
    return json({error:"Verifier unavailable"},503);
  }
}


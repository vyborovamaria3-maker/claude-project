import { createHash } from "node:crypto";
import type { NextRequest } from "next/server";

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function aiManualReceipt(req: NextRequest, route: string) {
  const id=req.headers.get("x-analysis-request-id") ?? "";
  const session=req.headers.get("authorization") || req.cookies.get("potapoff_access_token")?.value || "";
  if(!UUID.test(id)||!session)return null;
  return createHash("sha256").update(route).update("\0").update(session).update("\0").update(id).digest("hex");
}
const receipts=new Map<string,{fingerprint:string,promise:Promise<unknown>,settledAt:number|null}>();
// Reusing a receipt never causes another model call, including after client abort or upstream failure.
export function manualAiOnce<T>(receipt: string, input: unknown, run:()=>Promise<T>): Promise<T> {
  for(const [key,value] of receipts) if(value.settledAt!==null && Date.now()-value.settledAt>10*60_000)receipts.delete(key);
  const fingerprint=createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const existing=receipts.get(receipt);
  if(existing){if(existing.fingerprint!==fingerprint)throw Object.assign(new Error("ai_receipt_conflict"),{status:409});return existing.promise as Promise<T>;}
  if(receipts.size>=128)throw Object.assign(new Error("ai_receipt_capacity_exhausted"),{status:429});
  const promise=Promise.resolve().then(run);
  const entry={fingerprint,promise,settledAt:null as number|null};receipts.set(receipt,entry);
  void promise.then(()=>{entry.settledAt=Date.now();},()=>{entry.settledAt=Date.now();});return promise;
}
export function manualAiErrorStatus(error:unknown): number {
  const status=(error as {status?:number}|null)?.status;
  return status===409||status===429?status:502;
}

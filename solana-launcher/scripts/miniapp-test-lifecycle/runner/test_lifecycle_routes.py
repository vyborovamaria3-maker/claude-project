
"""Mount only inside explicit isolated TEST runner; no production import path.
All external Core calls use dedicated issuer keys, not Admin/front keys."""
from __future__ import annotations
import hmac,json,sqlite3
from contextlib import closing
from datetime import datetime,timezone
from typing import Callable
from urllib.parse import urlsplit
from fastapi import APIRouter,Request
from fastapi.responses import JSONResponse
import httpx
from telegram_test_hard_delete_general import Authorization,DeleteDenied,SCOPE,identity
from telegram_test_core_sync import SyncDenied,SyncPending,sync_paid,deliver_synced_password

def reply(body,status=200):
 return JSONResponse(body,status_code=status,headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"})
def key_ok(request,name,key):
 return isinstance(key,str) and len(key)>=32 and hmac.compare_digest(request.headers.get(name,"").encode(),key.encode())
async def body(request,keys,optional=()):
 if request.headers.get("content-type","").split(";")[0].lower()!="application/json":raise ValueError()
 raw=await request.body()
 if len(raw)>20*1024:raise ValueError()
 value=json.loads(raw)
 if not isinstance(value,dict) or not set(keys)<=set(value)<=set(keys)|set(optional):raise ValueError()
 return value
class CoreDeleteAuthority:
 def __init__(self,base_url,key,transport=None):
  u=urlsplit(base_url)
  if u.scheme not in ("http","https") or u.hostname!="127.0.0.1" or not u.port or u.path not in ("","/") or u.username or u.password or u.query or u.fragment or not isinstance(key,str) or len(key)<32:raise ValueError()
  self.base=base_url.rstrip("/");self.key=key;self.transport=transport
 async def call(self,kind,a,extra=None):
  b={"operation_id":a.operation_id,"user_id":a.user_id,"telegram_id":a.telegram_id,"revoked_generation":a.revoked_generation}
  if a.legacy_grant_digest is not None:b["legacy_grant_digest"]=a.legacy_grant_digest
  if extra:b.update(extra)
  async with httpx.AsyncClient(base_url=self.base,timeout=5,follow_redirects=False,trust_env=False,transport=self.transport) as client:
   async with client.stream("POST","/api/v1/users/internal/telegram-test/hard-delete/"+kind,json=b,headers={"X-Test-Account-Delete-Issuer-Key":self.key}) as response:
    if response.status_code!=200:raise DeleteDenied()
    raw=bytearray()
    async for chunk in response.aiter_bytes():
     raw.extend(chunk)
     if len(raw)>4096:raise DeleteDenied()
    d=json.loads(raw)
    if d.get("operation_id")!=a.operation_id or d.get("user_id")!=a.user_id or type(d.get("revoked_generation")) is not int or d["revoked_generation"]!=a.revoked_generation or d.get("status") not in ("authorized","prepared","core_deleted","completed") or (a.legacy_grant_digest is not None and d.get("legacy_grant_digest")!=a.legacy_grant_digest) or (a.legacy_grant_digest is None and "legacy_grant_digest" in d):raise DeleteDenied()
    return d["status"]

def existing_paid_payload(store,tgid,login):
 # User-supplied login is only compared; never changes the stored identity.
 with closing(store._conn(readonly=True)) as c:
  c.execute("BEGIN")
  for table in ("telegram_test_hard_delete_pending","telegram_test_hard_delete_pending_v2"):
   if c.execute(f"SELECT 1 FROM {table} WHERE telegram_id=?",(tgid,)).fetchone():raise SyncDenied()
  u=c.execute("SELECT id,email,is_active,is_superuser FROM users WHERE telegram_id=?",(tgid,)).fetchall()
  if len(u)!=1 or u[0]["is_active"]!=1 or u[0]["is_superuser"]!=0:raise SyncDenied()
  orders=c.execute("SELECT payload,login,status,currency,total_amount,recipient_wallet,payment_reference,payment_url,payment_signature FROM subscription_orders WHERE telegram_user_id=?",(int(tgid),)).fetchall()
  if not orders:return None
  if len(orders)!=1:raise SyncDenied()
  o=orders[0]
  if o["login"]!=login or o["currency"]!="DEMO" or o["total_amount"]!=0 or any(o[k] is not None for k in ("recipient_wallet","payment_reference","payment_url","payment_signature")):raise SyncDenied()
  if o["status"]=="pending":return None # canonical create-order reuses only exact pending
  if o["status"]!="paid" or u[0]["email"]!=login:raise SyncDenied()
  return o["payload"]

def make_lifecycle_router(*,delete_store=None,delete_authority=None,delete_admin_key=None,sync_store=None,sync_authority=None,sync_front_key=None,verify_signed:Callable|None=None,recover_password:Callable|None=None,verify_password:Callable|None=None):
 router=APIRouter()
 @router.post("/api/v1/test-admin/hard-delete/prepare")
 async def hard_delete(request:Request):
  if delete_store is None or delete_authority is None:return reply({"error":"DELETE_DISABLED"},503)
  if not key_ok(request,"X-Test-Hard-Delete-Admin-Key",delete_admin_key):return reply({"error":"FORBIDDEN"},403)
  try:
   d=await body(request,("operation_id","user_id","telegram_id","revoked_generation","scope"),optional=("legacy_grant_digest",));a=Authorization(**d);identity(a)
  except (ValueError,TypeError,DeleteDenied):return reply({"error":"INVALID_REQUEST"},400)
  base={"operation_id":a.operation_id,"user_id":a.user_id,"revoked_generation":a.revoked_generation}
  if a.legacy_grant_digest is not None:base["legacy_grant_digest"]=a.legacy_grant_digest
  try:
   existing=delete_store.operation_state(a)
   if existing is not None:return reply({**base,"status":"completed" if existing=="completed" else "pending"})
   if await delete_authority.call("status",a)!="authorized":return reply({**base,"status":"pending"})
   prep=delete_store.prepare(a)
  except (DeleteDenied,sqlite3.Error):return reply({**base,"status":"pending"})
  except Exception:return reply({**base,"status":"pending"})
  try:
   if await delete_authority.call("commit",a,{"prepare_receipt_id":prep})!="core_deleted":return reply({**base,"status":"pending"})
   deleted=delete_store.complete(a,prep)
   if await delete_authority.call("finalize",a,{"test_deleted_receipt_id":deleted})!="completed":return reply({**base,"status":"pending"})
   delete_store.finalize(a,deleted)
   return reply({**base,"status":"completed"})
  except Exception:
   # Durable local and Core pending state remains; explicit reconciliation, no retry.
   return reply({**base,"status":"pending"})
 @router.post("/api/v1/test-admin/hard-delete/reconcile")
 async def reconcile(request:Request):
  if delete_store is None or delete_authority is None:return reply({"error":"DELETE_DISABLED"},503)
  if not key_ok(request,"X-Test-Hard-Delete-Admin-Key",delete_admin_key):return reply({"error":"FORBIDDEN"},403)
  try:
   d=await body(request,("operation_id",));from uuid import UUID
   op=str(UUID(d["operation_id"]));state=delete_store.pending_state(op)
  except (ValueError,TypeError,DeleteDenied):return reply({"error":"INVALID_REQUEST"},400)
  if state is None:return reply({"error":"OPERATION_NOT_FOUND"},404)
  phase,a,prep,deleted=state;base={"operation_id":op}
  if phase=="completed":return reply({**base,"status":"completed"})
  try:
   upstream=await delete_authority.call("status",a)
   if upstream=="authorized" or upstream=="prepared":
    # Status does not prove a Core commit; never repeat it automatically.
    return reply({**base,"status":"pending","action":"manual_core_commit_required"})
   if upstream=="core_deleted":
    if phase=="prepared":deleted=delete_store.complete(a,prep)
    if not deleted:return reply({**base,"status":"pending"})
    if await delete_authority.call("finalize",a,{"test_deleted_receipt_id":deleted})!="completed":return reply({**base,"status":"pending"})
    delete_store.finalize(a,deleted)
    return reply({**base,"status":"completed"})
   if upstream=="completed" and phase=="test_deleted_pending_finalize" and deleted:
    delete_store.finalize(a,deleted)
    return reply({**base,"status":"completed"})
   return reply({**base,"status":"pending","action":"manual_reconcile_required"})
  except Exception:return reply({**base,"status":"pending"})
 @router.post("/api/v1/test-admin/core-credential-sync")
 async def credential_sync(request:Request):
  if sync_store is None or sync_authority is None or verify_signed is None or recover_password is None or verify_password is None:return reply({"error":"SYNC_DISABLED"},503)
  if not key_ok(request,"X-Test-Credential-Sync-Front-Key",sync_front_key):return reply({"error":"FORBIDDEN"},403)
  try:
   d=await body(request,("initData","login"))
   if not isinstance(d["initData"],str) or not 1<=len(d["initData"])<=4096 or not isinstance(d["login"],str):raise ValueError()
   user,fields=verify_signed(d["initData"])
   if type(user.get("id")) is not int or user["id"]<=0:raise ValueError()
   proof=int(fields["auth_date"]);age=(datetime.now(timezone.utc)-datetime.fromtimestamp(proof,tz=timezone.utc)).total_seconds()
   if not -30<=age<=120:raise ValueError()
  except (TypeError,ValueError,KeyError,OverflowError,OSError):return reply({"error":"INVALID_SIGNED_SESSION"},401)
  try:
   payload=existing_paid_payload(sync_store,str(user["id"]),d["login"])
   if payload is None:return reply({"error":"NO_PAID_TEST_GRANT"},404)
   req=await sync_paid(init_data=d["initData"],payload=payload,verify_signed=verify_signed,store=sync_store,authority=sync_authority)
   delivery=await deliver_synced_password(request=req,payload=payload,store=sync_store,recover_password=recover_password,verify_password=verify_password)
   return reply({"mode":"DEMO","status":"paid","payload":payload,"login":delivery.login,"password":delivery.password,"subscriptionExpiresAt":delivery.expires_at.isoformat(),"websiteReady":True,"handoffAvailable":False})
  except SyncDenied:return reply({"error":"TEST_CORE_SYNC_DENIED"},409)
  except (SyncPending,sqlite3.Error):return reply({"error":"TEST_CORE_SYNC_PENDING"},503)
  except Exception:return reply({"error":"TEST_CORE_SYNC_PENDING"},503)
 return router


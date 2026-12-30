
"""Source only: disabled-by-default local TEST-to-Core credential sync."""
from __future__ import annotations
import asyncio, hashlib, json, re, sqlite3
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Protocol
from urllib.parse import urlsplit
from uuid import UUID, uuid4

UTC=timezone.utc
MARKER="Telegram test only; never use for production"
TABLE="telegram_test_credential_sync"
ACTIVATION="telegram_test_sync_activation"
LEGACY="telegram_test_sync_legacy_exclusion"
DDL=f"""CREATE TABLE {TABLE} (
 request_id TEXT PRIMARY KEY NOT NULL, user_id TEXT UNIQUE NOT NULL,
 telegram_id TEXT UNIQUE NOT NULL, demo_grant_id TEXT UNIQUE NOT NULL,
 login TEXT NOT NULL, expires_at TEXT NOT NULL, hash_digest TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','committed','delivered')),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
)"""
class SyncDenied(Exception):pass
class SyncPending(Exception):pass
def utc(v):
    if isinstance(v,str):v=datetime.fromisoformat(v)
    return v.replace(tzinfo=UTC) if v.tzinfo is None else v.astimezone(UTC)
def hash_ok(value):
    return isinstance(value,str) and bool(
        re.fullmatch(r"\$2b\$1[0-4]\$[./A-Za-z0-9]{53}",value) or
        re.fullmatch(r"\$bcrypt-sha256\$v=2,t=2b,r=1[0-4]\$[./A-Za-z0-9]{22}\$[./A-Za-z0-9]{31}",value)
    )
def hash_digest(value):return hashlib.sha256(value.encode("ascii")).hexdigest()
def legacy_binding_digest(user_id,tgid,grant_digest):return hash_digest(f"{str(UUID(user_id))}:{str(int(tgid))}:{grant_digest}")
def stamp():return datetime.now(UTC).isoformat()
@dataclass(frozen=True)
class Snapshot:
    user_id:str; telegram_id:str; login:str; expires_at:datetime; password_hash:str; demo_grant_id:str
@dataclass(frozen=True)
class Request:
    request_id:str; snapshot:Snapshot; proof_timestamp:int
@dataclass(frozen=True)
class Receipt:
    request_id:str; user_id:str; status:str; generation:int; login:str; expires_at:datetime
@dataclass(frozen=True)
class Delivered:
    login:str; password:str; expires_at:datetime
class CoreAuthority(Protocol):
    async def sync(self,request:Request)->Receipt:
        """Authenticated exact local TEST ingress; create-only or exact idempotent replay."""
class SQLiteSyncStore:
    def __init__(self,path:Path):
        p=path.resolve(strict=True)
        if path.is_symlink() or p.name!="telegram-test.sqlite3" or not p.parent.name.startswith("miniapp-test-run-") or (p.parent/"isolated-test-only").read_text(encoding="utf-8").strip()!=MARKER:
            raise SyncDenied()
        self.path=p
    def _conn(self,readonly=False):
        c=sqlite3.connect(self.path.as_uri()+("?mode=ro" if readonly else "?mode=rw"),uri=True,timeout=2)
        c.row_factory=sqlite3.Row
        if readonly:c.execute("PRAGMA query_only=ON")
        else:c.execute("PRAGMA foreign_keys=ON")
        return c
    def provision_explicitly(self):
        # Only explicit offline provision can establish the activation cutoff. A
        # previously provisioned v1 journal must not be silently upgraded or
        # recaptured: any missing cutoff remains fail-closed.
        with closing(self._conn()) as c,c:
            c.execute("BEGIN IMMEDIATE")
            c.execute(DDL)
            c.execute(f"CREATE TABLE {ACTIVATION}(singleton INTEGER PRIMARY KEY CHECK(singleton=1), activated_at TEXT NOT NULL)")
            c.execute(f"CREATE TABLE {LEGACY}(kind TEXT NOT NULL CHECK(kind IN ('user','order','binding')), digest TEXT NOT NULL CHECK(length(digest)=64), PRIMARY KEY(kind,digest))")
            # Snapshot every existing user and order, not only paid DEMO.
            # No handles, Telegram IDs, passwords or ciphertext enter this table.
            for row in c.execute("SELECT id FROM users"):
                c.execute(f"INSERT INTO {LEGACY} VALUES('user',?)",(hash_digest(str(UUID(row[0]))),))
            for row in c.execute("SELECT payload FROM subscription_orders"):
                c.execute(f"INSERT INTO {LEGACY} VALUES('order',?)",(hash_digest(row[0]),))
            for row in c.execute("SELECT u.id,u.telegram_id,o.payload FROM users u JOIN subscription_orders o ON CAST(o.telegram_user_id AS TEXT)=u.telegram_id"):
                c.execute(f"INSERT INTO {LEGACY} VALUES('binding',?)",(legacy_binding_digest(row[0],row[1],hash_digest(row[2])),))
            c.execute(f"INSERT INTO {ACTIVATION} VALUES(1,?)",(stamp(),))
            for table in (ACTIVATION,LEGACY):
                for op in ("INSERT","UPDATE","DELETE"):
                    c.execute(f"CREATE TRIGGER {table}_deny_{op.lower()} BEFORE {op} ON {table} BEGIN SELECT RAISE(ABORT,'immutable TEST sync activation'); END")
    def _check_cutoff(self,c,user_id,payload):
        if c.execute(f"SELECT COUNT(*) FROM {ACTIVATION} WHERE singleton=1").fetchone()[0]!=1:raise SyncDenied()
        if c.execute(f"SELECT 1 FROM {LEGACY} WHERE (kind='user' AND digest=?) OR (kind='order' AND digest=?)",(hash_digest(str(UUID(user_id))),hash_digest(payload))).fetchone():raise SyncDenied()
    def _snapshot(self,c,tgid,payload):
        if any(c.execute(f"SELECT 1 FROM {table} WHERE telegram_id=?",(tgid,)).fetchone() for table in ("telegram_test_hard_delete_pending","telegram_test_hard_delete_pending_v2")):raise SyncDenied()
        users=c.execute("SELECT id,telegram_id,email,subscription_expires_at,hashed_password,is_active,is_superuser FROM users WHERE telegram_id=?",(tgid,)).fetchall()
        if len(users)!=1:raise SyncDenied()
        u=users[0]
        self._check_cutoff(c,u["id"],payload)
        if u["is_active"]!=1 or u["is_superuser"]!=0 or not u["email"] or not re.fullmatch(r"[A-Za-z0-9_]{4,32}",u["email"]) or not hash_ok(u["hashed_password"]) or not u["subscription_expires_at"]:raise SyncDenied()
        expiry=utc(u["subscription_expires_at"])
        if expiry<=datetime.now(UTC):raise SyncDenied()
        orders=c.execute("SELECT payload,login,currency,total_amount,status,recipient_wallet,payment_reference,payment_url,payment_signature FROM subscription_orders WHERE telegram_user_id=?",(int(tgid),)).fetchall()
        if len(orders)!=1:raise SyncDenied()
        o=orders[0]
        if o["payload"]!=payload or o["login"]!=u["email"] or o["currency"]!="DEMO" or o["total_amount"]!=0 or o["status"]!="paid" or any(o[k] is not None for k in ("recipient_wallet","payment_reference","payment_url","payment_signature")):raise SyncDenied()
        for table in ("subscription_payment_evidence","subscription_order_audit_events"):
            if c.execute(f"SELECT 1 FROM {table} WHERE order_payload=? LIMIT 1",(payload,)).fetchone():raise SyncDenied()
        events=c.execute("""SELECT created_at,CASE WHEN json_valid(meta) THEN json_extract(meta,'$.telegram_identity_source') END
          FROM auth_logs WHERE user_id=? AND telegram_id=? AND provider='telegram' AND event_type='telegram_login' AND success=1
          ORDER BY created_at DESC LIMIT 2""",(u["id"],tgid)).fetchall()
        if not events or events[0][1]!="signed_init_data" or (len(events)>1 and events[1][0]==events[0][0]):raise SyncDenied()
        age=(datetime.now(UTC)-utc(events[0][0])).total_seconds()
        if not -30<=age<=300:raise SyncDenied()
        return Snapshot(str(UUID(u["id"])),tgid,u["email"],expiry,u["hashed_password"],hashlib.sha256(payload.encode()).hexdigest())
    async def prepare(self,tgid,payload,proof_timestamp):
        def work():
            with closing(self._conn()) as c,c:
                c.execute("BEGIN IMMEDIATE");s=self._snapshot(c,tgid,payload)
                row=c.execute(f"SELECT * FROM {TABLE} WHERE user_id=? OR telegram_id=? OR demo_grant_id=?",(s.user_id,tgid,s.demo_grant_id)).fetchall()
                expected=(s.user_id,tgid,s.demo_grant_id,s.login,s.expires_at.isoformat(),hash_digest(s.password_hash))
                if row:
                    if len(row)!=1 or tuple(row[0][k] for k in ("user_id","telegram_id","demo_grant_id","login","expires_at","hash_digest"))!=expected or row[0]["state"]=="delivered":raise SyncDenied()
                    request_id=row[0]["request_id"]
                else:
                    request_id=str(uuid4());now=stamp()
                    c.execute(f"INSERT INTO {TABLE} VALUES(?,?,?,?,?,?,?,?,?,?)",(request_id,*expected,"pending",now,now))
                return Request(request_id,s,proof_timestamp)
        return await asyncio.to_thread(work)
    async def finalize(self,request,payload,receipt):
        def work():
            with closing(self._conn()) as c,c:
                c.execute("BEGIN IMMEDIATE")
                if self._snapshot(c,request.snapshot.telegram_id,payload)!=request.snapshot:raise SyncDenied()
                row=c.execute(f"SELECT state,hash_digest FROM {TABLE} WHERE request_id=? AND user_id=?",(request.request_id,request.snapshot.user_id)).fetchone()
                if not row or row["state"] not in ("pending","committed") or row["hash_digest"]!=hash_digest(request.snapshot.password_hash):raise SyncDenied()
                c.execute(f"UPDATE {TABLE} SET state='committed',updated_at=? WHERE request_id=?",(stamp(),request.request_id))
        await asyncio.to_thread(work)
    async def mark_delivered(self,request,payload):
        def work():
            with closing(self._conn()) as c,c:
                c.execute("BEGIN IMMEDIATE")
                if self._snapshot(c,request.snapshot.telegram_id,payload)!=request.snapshot:raise SyncDenied()
                if c.execute(f"UPDATE {TABLE} SET state='delivered',updated_at=? WHERE request_id=? AND user_id=? AND state='committed'",(stamp(),request.request_id,request.snapshot.user_id)).rowcount!=1:raise SyncDenied()
        await asyncio.to_thread(work)
class HttpCoreAuthority:
    def __init__(self,base_url,key,*,transport=None):
        url=urlsplit(base_url)
        if url.scheme not in ("http","https") or url.hostname!="127.0.0.1" or not url.port or url.path not in ("","/") or url.username or url.password or url.query or url.fragment or not isinstance(key,str) or len(key)<32:raise SyncDenied()
        self.base=base_url.rstrip("/");self.key=key;self.transport=transport
    async def sync(self,request):
        import httpx
        s=request.snapshot
        body={"request_id":request.request_id,"user_id":s.user_id,"telegram_id":s.telegram_id,"login":s.login,"expires_at":s.expires_at.isoformat(),"password_hash":s.password_hash,"demo_grant_id":s.demo_grant_id,"proof_timestamp":request.proof_timestamp}
        try:
            async with httpx.AsyncClient(base_url=self.base,timeout=5,follow_redirects=False,trust_env=False,transport=self.transport) as client:
                async with client.stream("POST","/api/v1/users/internal/telegram-test/credential-sync",json=body,headers={"X-Test-Credential-Sync-Key":self.key}) as response:
                    if response.status_code in (400,401,403,404,409,410,422):raise SyncDenied()
                    if response.status_code!=200:raise SyncPending()
                    raw=bytearray()
                    async for chunk in response.aiter_bytes():
                        raw.extend(chunk)
                        if len(raw)>4096:raise SyncPending()
                    d=json.loads(raw)
        except (SyncDenied,SyncPending):raise
        except Exception:raise SyncPending() from None
        try:return Receipt(d["request_id"],d["user_id"],d["status"],d["generation"],d["login"],utc(d["expires_at"]))
        except (KeyError,ValueError,TypeError):raise SyncPending() from None

async def sync_paid(*,init_data:str,payload:str,verify_signed:Callable,store:SQLiteSyncStore,authority:CoreAuthority|None)->Request:
    """Operator wires canonical HMAC verifier; no browser identity accepted."""
    if authority is None or not isinstance(payload,str) or not re.fullmatch(r"sub:[a-f0-9]{64}",payload) or not isinstance(init_data,str) or not 1<=len(init_data)<=4096:raise SyncDenied()
    try:
        user,fields=verify_signed(init_data)
        if not isinstance(user,dict) or type(user.get("id")) is not int or user["id"]<=0:raise ValueError()
        tgid=str(user["id"]);proof=int(fields["auth_date"]);age=(datetime.now(UTC)-datetime.fromtimestamp(proof,tz=UTC)).total_seconds()
        if not -30<=age<=120:raise ValueError()
    except (ValueError,KeyError,TypeError,OverflowError,OSError):raise SyncDenied() from None
    try:request=await store.prepare(tgid,payload,proof)
    except sqlite3.Error:raise SyncDenied() from None
    receipt=await authority.sync(request);s=request.snapshot
    if receipt.request_id!=request.request_id or receipt.user_id!=s.user_id or receipt.status not in ("committed","already_committed") or type(receipt.generation) is not int or receipt.generation!=0 or receipt.login!=s.login or utc(receipt.expires_at)!=s.expires_at:raise SyncPending()
    try:await store.finalize(request,payload,receipt)
    except (sqlite3.Error,SyncDenied):raise SyncPending() from None
    return request

async def deliver_synced_password(*,request:Request,payload:str,store:SQLiteSyncStore,recover_password:Callable,verify_password:Callable)->Delivered:
    """Expose plaintext just once after local journal commit. No plaintext persistence."""
    try:
        password=recover_password(payload)
        if asyncio.iscoroutine(password):password=await password
        if not isinstance(password,str) or not re.fullmatch(r"[A-HJ-NP-Z2-9]{32}",password) or not verify_password(password,request.snapshot.password_hash):raise SyncDenied()
        await store.mark_delivered(request,payload)
    except SyncDenied:raise
    except Exception:raise SyncPending() from None
    return Delivered(request.snapshot.login,password,request.snapshot.expires_at)


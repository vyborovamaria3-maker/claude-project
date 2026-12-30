
"""Actual Core ASGI ↔ TEST lifecycle fixture for disposable PostgreSQL CI.
All identifiers/passwords and Telegram signatures are generated synthetic inputs.
No live bot, provider, actual user or paid transaction.
"""
from __future__ import annotations
import hashlib,hmac,json,secrets,sqlite3,sys,time
from pathlib import Path
from contextlib import closing
from datetime import datetime,timedelta,timezone
from urllib.parse import urlencode
from uuid import uuid4
from fastapi import FastAPI
import httpx
sys.path.insert(0,str(Path(__file__).parents[1]/"runner"))
from telegram_test_hard_delete_general import TestDeleteStore,SCOPE,registration_blocked,verified_resume_counts
from telegram_test_core_sync import SQLiteSyncStore,HttpCoreAuthority
from test_lifecycle_routes import make_lifecycle_router,CoreDeleteAuthority
from app.services.auth import verify_telegram_init_data
from app.core.security import get_password_hash,verify_password

UTC=timezone.utc
ALPHABET="ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
def signed_init_data(token,tid):
    values={"auth_date":str(int(time.time())),"user":json.dumps({"id":int(tid),"username":"Fixture_Name"},separators=(",",":"))}
    secret=hmac.new(b"WebAppData",token.encode(),hashlib.sha256).digest()
    values["hash"]=hmac.new(secret,"\n".join(f"{k}={v}" for k,v in sorted(values.items())).encode(),hashlib.sha256).hexdigest()
    return urlencode(values)

async def run_actual_core_fixture(core_app,tmp_path,*,sync_issuer_key,delete_issuer_key,authorize_core_delete,verify_core_login=None,authorize_legacy_delete=None):
    fixture_root=Path(tmp_path)/("miniapp-test-run-ci-"+secrets.token_hex(6))
    fixture_root.mkdir()
    (fixture_root/"isolated-test-only").write_text("Telegram test only; never use for production")
    db=fixture_root/"telegram-test.sqlite3"
    with closing(sqlite3.connect(db)) as c,c:
        c.executescript("""
CREATE TABLE users(id TEXT PRIMARY KEY,telegram_id TEXT UNIQUE,email TEXT,is_active INTEGER,is_superuser INTEGER,subscription_expires_at TEXT,hashed_password TEXT);
CREATE TABLE auth_logs(id TEXT PRIMARY KEY,user_id TEXT,telegram_id TEXT,provider TEXT,event_type TEXT,success INTEGER,created_at TEXT,meta TEXT);
CREATE TABLE subscription_orders(payload TEXT PRIMARY KEY,telegram_user_id INTEGER,login TEXT,currency TEXT,total_amount INTEGER,status TEXT,recipient_wallet TEXT,payment_reference TEXT,payment_url TEXT,payment_signature TEXT);
CREATE TABLE subscription_order_audit_events(id INTEGER PRIMARY KEY,order_payload TEXT REFERENCES subscription_orders(payload));
CREATE TABLE subscription_payment_evidence(id INTEGER PRIMARY KEY,order_payload TEXT REFERENCES subscription_orders(payload));
CREATE TABLE telegram_test_hard_delete_pending(telegram_id TEXT PRIMARY KEY);
""")
    sync=SQLiteSyncStore(db)
    delete=TestDeleteStore(db,secrets.token_bytes(32));delete.provision_explicitly()
    # Both internal issuer clients exercise actual Core FastAPI routes against the
    # running PostgreSQL CI fixture, never a mocked Core response.
    transport=httpx.ASGITransport(app=core_app)
    sync_authority=HttpCoreAuthority("http://127.0.0.1:9999",sync_issuer_key,transport=transport)
    delete_authority=CoreDeleteAuthority("http://127.0.0.1:9999",delete_issuer_key,transport=transport)
    test_admin_key=secrets.token_urlsafe(48);front_key=secrets.token_urlsafe(48);test_bot_token="123456:"+secrets.token_urlsafe(48)
    tid=str(800000000+secrets.randbelow(100000000))
    passwords={}
    def verify_signed(raw):
        return verify_telegram_init_data(init_data=raw,bot_token=test_bot_token,max_age_hours=1)
    app=FastAPI()
    app.include_router(make_lifecycle_router(
        delete_store=delete,delete_authority=delete_authority,delete_admin_key=test_admin_key,
        sync_store=sync,sync_authority=sync_authority,sync_front_key=front_key,
        verify_signed=verify_signed,recover_password=lambda payload:passwords.get(payload),verify_password=verify_password,
    ))
    # The fixture paid zero-DEMO rows represent successful canonical TEST grant
    # inputs. The separate Windows checkout/backend fixture exercises issuance.
    def create_test_grant():
        uid=uuid4();login="fixture_"+secrets.token_hex(8);payload="sub:"+secrets.token_hex(32)
        expiry=(datetime.now(UTC)+timedelta(days=7)).isoformat();password="".join(secrets.choice(ALPHABET) for _ in range(32))
        h=get_password_hash(password)
        with closing(sqlite3.connect(db)) as c,c:
            c.execute("INSERT INTO users VALUES(?,?,?,?,?,?,?)",(uid.hex,tid,login,1,0,expiry,h))
            c.execute("INSERT INTO subscription_orders VALUES(?,?,?,?,?,?,?,?,?,?)",(payload,int(tid),login,"DEMO",0,"paid",None,None,None,None))
            c.execute("INSERT INTO auth_logs VALUES(?,?,?,?,?,?,?,?)",(uuid4().hex,uid.hex,tid,"telegram","telegram_login",1,datetime.now(UTC).isoformat(),json.dumps({"telegram_identity_source":"signed_init_data","telegram_username":"Fixture_Name"})))
        passwords[payload]=password
        return str(uid),login,payload,expiry,password
    async def sync_and_login(client,record):
        uid,login,payload,expiry,password=record
        response=await client.post("/api/v1/test-admin/core-credential-sync",
            json={"initData":signed_init_data(test_bot_token,tid),"login":login},
            headers={"X-Test-Credential-Sync-Front-Key":front_key})
        assert response.status_code==200, "Actual Core sync did not confirm"
        data=response.json()
        assert data["websiteReady"] is True and data["status"]=="paid" and data["login"]==login and data["password"]==password
        assert response.headers["cache-control"]=="no-store"
        replay=await client.post("/api/v1/test-admin/core-credential-sync",
            json={"initData":signed_init_data(test_bot_token,tid),"login":login},
            headers={"X-Test-Credential-Sync-Front-Key":front_key})
        assert replay.status_code==409, "A password must not be returned twice"
        if verify_core_login is not None:await verify_core_login(login,password,expected_active=True)
    # The pre-cutoff grant is deliberately installed BEFORE explicit provisioning.
    # Its authentic signed request must never create a Core account.
    legacy=create_test_grant() if authorize_legacy_delete is not None else None
    sync.provision_explicitly()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://fixture.invalid") as client:
        legacy_result={}
        if legacy is not None:
            old_uid,old_login,old_payload,old_expiry,old_password=legacy
            denied=await client.post("/api/v1/test-admin/core-credential-sync",
                json={"initData":signed_init_data(test_bot_token,tid),"login":old_login},
                headers={"X-Test-Credential-Sync-Front-Key":front_key})
            assert denied.status_code==409 and "password" not in denied.json()
            with closing(sqlite3.connect(db)) as c:
                assert c.execute("SELECT COUNT(*) FROM telegram_test_credential_sync").fetchone()[0]==0
            if verify_core_login is not None:await verify_core_login(old_login,old_password,expected_active=False)
            op=str(uuid4());digest=hashlib.sha256(old_payload.encode()).hexdigest()
            grant=await authorize_legacy_delete(user_id=old_uid,telegram_id=tid,login=old_login,
                expires_at=old_expiry,demo_grant_id=digest,operation_id=op)
            assert grant["operation_id"]==op and grant["status"]=="authorized" and grant["revoked_generation"]==0
            assert grant["legacy_grant_digest"]==digest
            body={"operation_id":op,"user_id":old_uid,"telegram_id":tid,"revoked_generation":0,
                "scope":SCOPE,"legacy_grant_digest":digest}
            wrong=dict(body,revoked_generation=1);wrong.pop("legacy_grant_digest")
            rejected=await client.post("/api/v1/test-admin/hard-delete/prepare",json=wrong,headers={"X-Test-Hard-Delete-Admin-Key":test_admin_key})
            assert rejected.status_code==200 and rejected.json()["status"]=="pending"
            assert not registration_blocked(db,tid)
            result=await client.post("/api/v1/test-admin/hard-delete/prepare",json=body,headers={"X-Test-Hard-Delete-Admin-Key":test_admin_key})
            assert result.status_code==200 and result.json()["status"]=="completed"
            assert result.json()["legacy_grant_digest"]==digest and not registration_blocked(db,tid)
            with closing(sqlite3.connect(db)) as c:
                assert verified_resume_counts(c)==(0,0,0)
                assert c.execute("SELECT COUNT(*) FROM telegram_test_sync_legacy_exclusion").fetchone()[0]==3
            passwords.pop(old_payload)
            legacy_result={"legacy_deleted_user_id":old_uid,"legacy_operation_id":op,"legacy_grant_digest":digest}
        first=create_test_grant();await sync_and_login(client,first)
        if legacy is not None:assert first[0]!=legacy[0] and first[1]!=legacy[1] and first[4]!=legacy[4]
        old_uid,old_login,old_payload,old_expiry,old_password=first
        op=str(uuid4());grant=await authorize_core_delete(user_id=old_uid,telegram_id=tid,login=old_login,expires_at=old_expiry,
            demo_grant_id=hashlib.sha256(old_payload.encode()).hexdigest(),operation_id=op)
        assert grant["operation_id"]==op and grant["status"]=="authorized" and type(grant["revoked_generation"]) is int
        body={"operation_id":op,"user_id":old_uid,"telegram_id":tid,"revoked_generation":grant["revoked_generation"],"scope":SCOPE}
        result=await client.post("/api/v1/test-admin/hard-delete/prepare",json=body,headers={"X-Test-Hard-Delete-Admin-Key":test_admin_key})
        assert result.status_code==200 and result.json()["status"]=="completed","Actual Core/TEST deletion did not complete"
        assert not registration_blocked(db,tid)
        with closing(sqlite3.connect(db)) as c:
            assert verified_resume_counts(c)==(0,0,0)
            assert c.execute("SELECT COUNT(*) FROM telegram_test_credential_sync").fetchone()[0]==0
        passwords.pop(old_payload)
        if verify_core_login is not None:await verify_core_login(old_login,old_password,expected_active=False)
        new=create_test_grant()
        assert new[0]!=old_uid and new[1]!=old_login and new[4]!=old_password
        await sync_and_login(client,new)
        return {"deleted_user_id":old_uid,"new_user_id":new[0],"operation_id":op,**legacy_result}


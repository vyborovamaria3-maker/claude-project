"""Actual Control Center security/router tests, synthetic accounts and loopback bridge stubs."""
from __future__ import annotations

import contextlib
import json
import os
import sqlite3
import tempfile
import time
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx
from fastapi.testclient import TestClient

from app.security_v2 import totp_code

ORIGIN = "https://localhost:28444"
SECRET = "JBSWY3DPEHPK3PXP"
PASSWORD = "fixture-password"
DSN = os.getenv("ADMIN_STATE_TEST_DSN", "").strip()
CORE_KEY = "fixture-access-" + "c" * 40
DELETE_KEY = "fixture-delete-" + "a" * 40
BRIDGE_KEY = "fixture-bridge-" + "b" * 40


class CoreSource:
    def __init__(self, uid: str, *, legacy: bool = False, active: bool = False):
        self.uid = uid
        self.config = SimpleNamespace(id="potapoff", kind="postgres", role="core", schema="public")
        self.row = None if legacy else {"id": uid, "email": "fixture", "is_active": active,
                                      "is_superuser": False, "auth_generation": 1}

    @contextlib.contextmanager
    def connect(self):
        yield self

    def execute(self, query, params):
        assert "WHERE id=%s" in query
        row = self.row if params == (UUID(self.uid),) else None
        return SimpleNamespace(fetchone=lambda: row)


def env_for(root: Path, backend: str):
    return {
        "ADMIN_ENVIRONMENT":"test","ADMIN_USERNAME":"account-fixture-"+uuid4().hex,
        "ADMIN_PASSWORD":PASSWORD,"ADMIN_PASSWORD_HASH":"","ADMIN_SESSION_SECRET":"s"*64,
        "ADMIN_SECURE_COOKIE":"true","ADMIN_ALLOWED_ORIGINS":ORIGIN,"ADMIN_ALLOWED_NETWORKS":"",
        "ADMIN_REQUIRE_MFA":"true","ADMIN_REQUIRE_REAUTH":"true","ADMIN_TOTP_SECRET":SECRET,
        "ADMIN_SESSION_BIND_USER_AGENT":"true","ADMIN_SESSION_BIND_IP":"false",
        "ADMIN_REQUIRE_NETWORK_ALLOWLIST":"false","ADMIN_IDLE_TIMEOUT_SECONDS":"300",
        "ADMIN_REAUTH_TTL_SECONDS":"60","ADMIN_SESSION_TTL_SECONDS":"28800",
        "ADMIN_LOCAL_REMEMBER_ME":"1","ADMIN_AUDIT_DB":str(root/"control.db"),
        "ADMIN_INTELLIGENCE_BACKEND":"sqlite","ADMIN_INTELLIGENCE_DB":str(root/"intel.db"),
        "ADMIN_STATE_POSTGRES_DSN":backend,"ADMIN_PG_SCHEMA_MODE":"legacy","ADMIN_WEB_WORKERS":"1",
        "ADMIN_SOURCES_FILE":"","ADMIN_LOGS_FILE":"","ADMIN_DATA_SOURCES":"[]","ADMIN_LOG_SOURCES":"[]",
        "POTAPOFF_LOCAL_ACCOUNT_SESSION_ONLY":"1","POTAPOFF_USER_ACCESS_ADMIN_KEY":CORE_KEY,
        "POTAPOFF_USER_ACCESS_PROTECTED_IDS":"","POTAPOFF_LOCAL_TELEGRAM_TEST_MODE":"1",
        "POTAPOFF_TEST_HARD_DELETE_SCOPE":"local-telegram-test","POTAPOFF_TEST_DELETE_CORE_ADMIN_KEY":DELETE_KEY,
        "POTAPOFF_TEST_DELETE_BRIDGE_KEY":BRIDGE_KEY,"POTAPOFF_TEST_DELETE_BRIDGE_URL":"http://127.0.0.1:9999",
        "POTAPOFF_TEST_DELETE_ISSUER_KEY":"","SOLANA_RPC_URL":"http://localhost:8899",
    }


def login(client, username, remembered, clock):
    r = client.post("/api/login", json={"username":username,"password":PASSWORD,"remember_me":remembered})
    assert r.status_code == 200, r.text
    r = client.post("/api/security/mfa/verify", json={"code":totp_code(SECRET,at=clock)})
    assert r.status_code == 200, r.text
    assert client.get("/api/security/session").json()["reauth_valid"] is False


def _check_access_exact_confirm_and_scope(tmp_path, backend, remembered):
    env=env_for(tmp_path,backend); uid=str(uuid4()); core=CoreSource(uid,active=True); calls=[]
    real_client=httpx.AsyncClient
    def handler(request):
        assert request.url.path.endswith(f"/admin/{uid}/access") and request.method=="PUT"
        assert request.headers["X-User-Access-Admin-Key"]==CORE_KEY
        b=json.loads(request.content)
        assert "confirm_user_id" not in b and b["expected_active"] is core.row["is_active"]
        assert b["expected_generation"]==core.row["auth_generation"]
        calls.append(b)
        core.row["is_active"]=b["active"];core.row["auth_generation"]+=1
        return httpx.Response(200,json={"id":uid,"active":b["active"],"generation":core.row["auth_generation"],"changed":True})
    def fixture_client(**kw):return real_client(transport=httpx.MockTransport(handler),**kw)
    with patch.dict(os.environ,env),patch("app.user_access_admin.httpx.AsyncClient",side_effect=fixture_client):
        from app.main_admin import create_app
        with TestClient(create_app(),base_url=ORIGIN,headers={"Origin":ORIGIN,"User-Agent":"Synthetic Browser"}) as c:
            c.app.state.registry=SimpleNamespace(get=lambda _:core)
            path=f"/api/users/potapoff/users/{uid}/access"
            body={"active":False,"expected_active":True,"expected_generation":1,"confirm_user_id":uid}
            assert c.put(path,json=body).status_code==401
            assert c.post("/api/login",json={"username":env["ADMIN_USERNAME"],"password":PASSWORD,"remember_me":remembered}).status_code==200
            assert c.put(path,json=body).json()["code"]=="mfa_required"
            clock=int(time.time())
            assert c.post("/api/security/mfa/verify",json={"code":totp_code(SECRET,at=clock)}).status_code==200
            assert c.get("/api/users/access-capability").json()["session_only"] is True
            assert c.put(path,json={**body,"confirm_user_id":str(uuid4())}).status_code==403
            assert c.put(path,json={k:v for k,v in body.items() if k!="confirm_user_id"}).status_code==403
            assert c.put(path,json={**body,"expected_generation":0}).status_code==409
            core.row["is_superuser"]=True
            assert c.put(path,json=body).status_code==403
            core.row["is_superuser"]=False
            core.row["email"]=env["ADMIN_USERNAME"]
            assert c.put(path,json=body).status_code==403
            core.row["email"]="fixture"
            with patch.dict(os.environ,{"POTAPOFF_USER_ACCESS_PROTECTED_IDS":uid}):
                assert c.put(path,json=body).status_code==403
            assert c.put(path.replace("/potapoff/","/telegram-test/"),json=body).status_code==428
            assert c.put(path,json=body,headers={"Origin":"https://evil.test"}).status_code in (403,428)
            assert c.put(path,json=body,headers={"Origin":""}).status_code in (403,428)
            assert c.put(path,json=body,headers={"Host":"evil.test"}).status_code in (403,428)
            assert c.put("/api/feature-flags/security.test",json={"name":"security.test","enabled":True}).status_code==428
            assert calls==[]
            assert c.put(path,json=body).status_code==200
            assert c.put(path,json=body).status_code==409  # stale replay
            assert c.put(path,json={"active":True,"expected_active":False,"expected_generation":2,"confirm_user_id":uid}).status_code==200
            assert len(calls)==2
            with patch.dict(os.environ,{"POTAPOFF_LOCAL_ACCOUNT_SESSION_ONLY":"0"}):
                assert c.get("/api/users/access-capability").json()["session_only"] is False
                assert c.put(path,json=body).status_code==428
            with patch("app.security_v2.time.time",return_value=int(time.time())+(604801 if remembered else 301)):
                assert c.put(path,json=body).status_code==401
            assert len(calls)==2


def _check_test_delete_proof_confirmation_and_reconcile(tmp_path, backend, legacy, remembered):
    uid=str(uuid4());oid=str(uuid4());generation=0 if legacy else 1; env=env_for(tmp_path,backend)
    core=CoreSource(uid,legacy=legacy);projection=tmp_path/"test.sqlite";now=datetime.now(UTC)
    with sqlite3.connect(projection) as db:
        db.executescript("""
          CREATE TABLE test_projection_meta(scope TEXT);
          CREATE TABLE users(id TEXT,email TEXT,telegram_id TEXT,is_superuser INTEGER,subscription_expires_at TEXT);
          CREATE TABLE auth_logs(user_id TEXT,telegram_id TEXT,event_type TEXT,provider TEXT,success INTEGER,telegram_identity_source TEXT,created_at TEXT);
          CREATE TABLE subscription_orders(order_id TEXT,telegram_user_id TEXT,login TEXT,currency TEXT,status TEXT,total_amount INTEGER,access_days INTEGER,paid_at TEXT);
        """)
        db.execute("INSERT INTO test_projection_meta VALUES('telegram-test-only')")
        db.execute("INSERT INTO users VALUES(?,?,?,?,?)",(UUID(uid).hex,"fixture","123",0,(now+timedelta(days=7)).isoformat()))
        db.execute("INSERT INTO auth_logs VALUES(?,?,?,?,?,?,?)",(UUID(uid).hex,"123","telegram_login","telegram",1,"signed_init_data",now.isoformat()))
        db.execute("INSERT INTO subscription_orders VALUES(?,?,?,?,?,?,?,?)",("a"*64,"123","fixture","DEMO","paid",0,7,now.isoformat()))
    @contextlib.contextmanager
    def test_connect():
        with sqlite3.connect(projection.as_uri()+"?mode=ro",uri=True) as db:
            db.row_factory=sqlite3.Row;db.execute("PRAGMA query_only=ON");yield db
    test=SimpleNamespace(config=SimpleNamespace(id="telegram-test",kind="sqlite",role="test-miniapp"),connect=test_connect)
    calls=[];real_client=httpx.AsyncClient
    legacy_fields={"legacy_grant_digest":"a"*64} if legacy else {}
    def handler(request):
        path=request.url.path;calls.append(path)
        if path.endswith(f"/admin/test-only/{uid}/hard-delete") if legacy else path.endswith(f"/admin/{uid}/test-hard-delete"):
            assert request.headers["X-Test-Account-Delete-Admin-Key"]==DELETE_KEY
            b=json.loads(request.content);assert b["operation_id"]==oid and b["revoked_generation"]==generation and b["demo_grant_id"]=="a"*64
            return httpx.Response(200,json={"operation_id":oid,"user_id":uid,"revoked_generation":generation,"status":"authorized",**legacy_fields})
        if path.endswith("/hard-delete/prepare"):
            assert request.headers["X-Test-Hard-Delete-Admin-Key"]==BRIDGE_KEY
            b=json.loads(request.content);assert b["operation_id"]==oid and b["user_id"]==uid
            return httpx.Response(200,json={"operation_id":oid,"user_id":uid,"revoked_generation":generation,"status":"pending",**legacy_fields})
        if path.endswith("/hard-delete/reconcile"):
            assert request.headers["X-Test-Hard-Delete-Admin-Key"]==BRIDGE_KEY
            assert json.loads(request.content)=={"operation_id":oid}
            return httpx.Response(200,json={"operation_id":oid,"status":"completed"})
        raise AssertionError("Unexpected TEST bridge request")
    def fixture_client(**kw):return real_client(transport=httpx.MockTransport(handler),**kw)
    with patch.dict(os.environ,env),patch("app.test_hard_delete_admin.httpx.AsyncClient",side_effect=fixture_client):
        from app.main_admin import create_app
        with TestClient(create_app(),base_url=ORIGIN,headers={"Origin":ORIGIN,"User-Agent":"Synthetic Browser"}) as c:
            c.app.state.registry=SimpleNamespace(get=lambda n:{"potapoff":core,"telegram-test":test}[n])
            source="telegram-test" if legacy else "potapoff";path=f"/api/users/{source}/users/{uid}/test-hard-delete"
            body={"operation_id":oid,"confirm_user_id":uid,"expected_generation":generation}
            assert c.post(path,json=body).status_code==401
            assert c.post("/api/login",json={"username":env["ADMIN_USERNAME"],"password":PASSWORD,"remember_me":remembered}).status_code==200
            assert c.post(path,json=body).json()["code"]=="mfa_required"
            clock=int(time.time())
            assert c.post("/api/security/mfa/verify",json={"code":totp_code(SECRET,at=clock)}).status_code==200
            assert c.get("/api/users/test-hard-delete-capability").json()["session_only"] is True
            assert c.post(path,json={**body,"confirm_user_id":str(uuid4())}).status_code==403
            assert c.post(path,json={**body,"expected_generation":2}).status_code==(403 if legacy else 409)
            assert c.post(path,json=body,headers={"Origin":"https://evil.test"}).status_code in (403,428)
            assert c.post(path,json=body,headers={"Origin":""}).status_code in (403,428)
            with sqlite3.connect(projection) as db:db.execute("UPDATE subscription_orders SET total_amount=1")
            assert c.post(path,json=body).status_code==409
            with sqlite3.connect(projection) as db:
                db.execute("UPDATE subscription_orders SET total_amount=0")
                db.execute("UPDATE auth_logs SET telegram_identity_source='unsigned'")
            assert c.post(path,json=body).status_code==409
            with sqlite3.connect(projection) as db:db.execute("UPDATE auth_logs SET telegram_identity_source='signed_init_data'")
            if legacy:
                core.row={"id":uid,"email":"fixture","is_active":False,"is_superuser":False,"auth_generation":1}
                assert c.post(path,json=body).status_code==409
                core.row=None
            else:
                core.row["is_superuser"]=True
                assert c.post(path,json=body).status_code==403
                core.row["is_superuser"]=False
            assert calls==[]
            r=c.post(path,json=body);assert r.status_code==202 and r.json()["status"]=="pending"
            reconcile=f"/api/users/test-hard-delete-operations/{oid}/reconcile"
            assert c.post(reconcile,json={"confirm_operation_id":str(uuid4())}).status_code==403
            r=c.post(reconcile,json={"confirm_operation_id":oid});assert r.status_code==200 and r.json()["status"]=="completed"
            assert len(calls)==3
            assert c.get("/api/security/session").json()["reauth_valid"] is False
            with patch.dict(os.environ,{"POTAPOFF_LOCAL_ACCOUNT_SESSION_ONLY":"0"}):
                assert c.post(path,json=body).status_code==428
            assert len(calls)==3


def _check_local_price_sol_usdt_only_exact_revision(tmp_path, backend, remembered):
    from app.telegram_test_demo_store import initialize
    from app.test_website_prices_store import read_prices

    control=tmp_path/"control"
    initialize(control)
    env=env_for(tmp_path,backend)
    env.update(POTAPOFF_LOCAL_PRICE_SESSION_ONLY="1",POTAPOFF_TELEGRAM_TEST_CONTROL_DIR=str(control))
    with patch.dict(os.environ,env),patch("app.subscription_admin._backend_request",side_effect=AssertionError("Business payment backend must never be reached")):
        from app.main_admin import create_app
        with TestClient(create_app(),base_url=ORIGIN,headers={"Origin":ORIGIN,"User-Agent":"Synthetic Browser","Sec-Fetch-Site":"same-origin"}) as c:
            path="/api/subscription-settings/telegram-test/prices"
            body={"monthly_price_sol":"0.123456789","monthly_price_usdt":"19.000001","expected_revision":0,"confirm_revision":0}
            assert c.put(path,json=body).status_code==401
            assert c.post("/api/login",json={"username":env["ADMIN_USERNAME"],"password":PASSWORD,"remember_me":remembered}).status_code==200
            assert c.put(path,json=body).json()["code"]=="mfa_required"
            clock=int(time.time())
            assert c.post("/api/security/mfa/verify",json={"code":totp_code(SECRET,at=clock)}).status_code==200
            initial=c.get(path).json()
            assert initial["session_only"] is True and initial["scope"]=="test-website-prices" and initial["live_payments_enabled"] is False
            assert c.put(path,json={k:v for k,v in body.items() if k!="confirm_revision"}).status_code==403
            assert c.put(path,json={**body,"confirm_revision":1}).status_code==403
            assert c.put(path,json={**body,"solana_recipient_wallet":"malicious-change"}).status_code==422
            assert c.put(path,json={**body,"free_demo_enabled":True}).status_code==422
            assert c.put(path,json={**body,"monthly_price_sol":"0.1234567891"}).status_code==422
            assert c.put(path,json={**body,"monthly_price_usdt":"19.0000011"}).status_code==422
            assert c.put(path,json=body,headers={"Origin":"https://evil.test"}).status_code in (403,428)
            assert c.put(path,json=body,headers={"Origin":""}).status_code in (403,428)
            assert c.put(path,json=body,headers={"Sec-Fetch-Site":"cross-site"}).status_code in (403,428)
            assert c.put("/api/subscription-settings",json=body).status_code==428
            assert c.put("/api/feature-flags/security.test",json={"name":"security.test","enabled":True}).status_code==428
            assert read_prices(control)==(0,0,0)
            r=c.put(path,json=body);assert r.status_code==200 and r.json()["revision"]==1
            assert r.json()["monthly_price_sol"]==body["monthly_price_sol"] and r.json()["monthly_price_usdt"]==body["monthly_price_usdt"]
            assert read_prices(control)==(123456789,19000001,1)
            assert c.put(path,json=body).status_code==409
            nxt={**body,"monthly_price_sol":"0","expected_revision":1,"confirm_revision":1}
            assert c.put(path,json=nxt).status_code==200
            assert read_prices(control)==(0,19000001,2)
            assert c.get("/api/subscription-settings/telegram-test").json()["enabled"] is False
            assert c.get("/api/security/session").json()["reauth_valid"] is False
            with patch.dict(os.environ,{"POTAPOFF_LOCAL_PRICE_SESSION_ONLY":"0"}):
                assert c.get(path).json()["session_only"] is False
                assert c.put(path,json=nxt).status_code==428
            with patch("app.security_v2.time.time",return_value=int(time.time())+(604801 if remembered else 301)):
                assert c.put(path,json=nxt).status_code==401
            assert read_prices(control)==(0,19000001,2)


class LocalConfirmationFixture:
    postgres = False

    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.backend = DSN if self.postgres else ""

    def test_access_short(self):
        _check_access_exact_confirm_and_scope(self.root, self.backend, False)

    def test_access_remembered(self):
        _check_access_exact_confirm_and_scope(self.root, self.backend, True)

    def test_canonical_test_delete_short(self):
        _check_test_delete_proof_confirmation_and_reconcile(self.root, self.backend, False, False)

    def test_canonical_test_delete_remembered(self):
        _check_test_delete_proof_confirmation_and_reconcile(self.root, self.backend, False, True)

    def test_legacy_test_delete_short(self):
        _check_test_delete_proof_confirmation_and_reconcile(self.root, self.backend, True, False)

    def test_legacy_test_delete_remembered(self):
        _check_test_delete_proof_confirmation_and_reconcile(self.root, self.backend, True, True)

    def test_prices_short(self):
        _check_local_price_sol_usdt_only_exact_revision(self.root, self.backend, False)

    def test_prices_remembered(self):
        _check_local_price_sol_usdt_only_exact_revision(self.root, self.backend, True)


class LocalConfirmationSQLite(LocalConfirmationFixture, unittest.TestCase):
    pass


@unittest.skipUnless(DSN, "actual Admin PostgreSQL DSN not configured")
class LocalConfirmationPostgreSQL(LocalConfirmationFixture, unittest.TestCase):
    postgres = True

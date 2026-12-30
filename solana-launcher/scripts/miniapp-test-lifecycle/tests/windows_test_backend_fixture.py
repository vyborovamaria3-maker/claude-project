
"""Windows CI: exact isolated TEST backend overlay + real canonical auth/DEMO service.
Core authority is a synthetic loopback fixture here; actual Core PG is covered separately.
"""
from __future__ import annotations
import asyncio,base64,hashlib,hmac,importlib,importlib.machinery,importlib.util,json,os,secrets,sqlite3,sys,tempfile,threading,time,types
from pathlib import Path
from contextlib import closing
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.parse import urlencode
from uuid import uuid4
import httpx
ROOT=Path(__file__).parents[1]
sys.path.insert(0,str(ROOT/"runner"))
def load(name,path):
    if "." in name:importlib.import_module(name.rsplit(".",1)[0])
    loader=importlib.machinery.SourceFileLoader(name,str(path));spec=importlib.util.spec_from_loader(name,loader);module=importlib.util.module_from_spec(spec);sys.modules[name]=module;loader.exec_module(module);return module
def signed(token,tid):
    d={"auth_date":str(int(time.time())),"user":json.dumps({"id":tid,"username":"Fixture_Name"},separators=(",",":"))}
    k=hmac.new(b"WebAppData",token.encode(),hashlib.sha256).digest();d["hash"]=hmac.new(k,"\n".join(f"{k}={v}" for k,v in sorted(d.items())).encode(),hashlib.sha256).hexdigest()
    return urlencode(d)
async def run():
    with tempfile.TemporaryDirectory(prefix="test-lifecycle-windows-") as tmp:
        root=Path(tmp)/"miniapp-test-run-fixture";root.mkdir();(root/"isolated-test-only").write_text("Telegram test only; never use for production")
        db=root/"telegram-test.sqlite3"
        with closing(sqlite3.connect(db)) as c,c:c.execute("CREATE TABLE telegram_test_hard_delete_pending(telegram_id TEXT PRIMARY KEY)")
        bot="123456:"+secrets.token_urlsafe(48);internal=secrets.token_urlsafe(48);front=secrets.token_urlsafe(48);sync_key=secrets.token_urlsafe(48);admin=secrets.token_urlsafe(48);delete_key=secrets.token_urlsafe(48)
        calls=[]
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_POST(self):
                b=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                kind=self.path.rsplit("/",1)[-1];calls.append(kind)
                if kind=="credential-sync":
                    assert self.headers.get("X-Test-Credential-Sync-Key")==sync_key and "password" not in b and "password_hash" in b
                    status=200;data={"request_id":b["request_id"],"user_id":b["user_id"],"status":"committed","generation":0,"login":b["login"],"expires_at":b["expires_at"]}
                else:
                    assert self.headers.get("X-Test-Account-Delete-Issuer-Key")==delete_key
                    status=200 if kind=="status" else 503
                    data={"operation_id":b["operation_id"],"user_id":b["user_id"],"revoked_generation":b["revoked_generation"],"status":"authorized"} if kind=="status" else {"error":"fixture ambiguity"}
                raw=json.dumps(data).encode();self.send_response(status);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(raw)));self.end_headers();self.wfile.write(raw)
        server=ThreadingHTTPServer(("127.0.0.1",0),Handler);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        env={
            "MINIAPP_TEST_RUN_DIR":str(root),"MINIAPP_TEST_SECRET":secrets.token_urlsafe(48),"TELEGRAM_BOT_TOKEN":bot,
            "SUBSCRIPTION_INTERNAL_KEY":internal,"SUBSCRIPTION_ADMIN_KEY":secrets.token_urlsafe(48),
            "POTAPOFF_TEST_HARD_DELETE_ENABLED":"1","POTAPOFF_TEST_CORE_SYNC_ENABLED":"1",
            "POTAPOFF_TEST_CORE_INTERNAL_URL":f"http://127.0.0.1:{server.server_port}",
            "POTAPOFF_TEST_DELETE_ADMIN_KEY":admin,"POTAPOFF_TEST_DELETE_ISSUER_KEY":delete_key,
            "POTAPOFF_TEST_DELETE_AUDIT_KEY_B64":base64.b64encode(secrets.token_bytes(32)).decode(),
            "POTAPOFF_TEST_SYNC_FRONT_KEY":front,"POTAPOFF_TEST_SYNC_ISSUER_KEY":sync_key,
        }
        old={k:os.environ.get(k) for k in env};os.environ.update(env)
        runtime=None
        try:
            # Exact private auth service and signed route overlay captured by hash;
            # use the project's immutable e657 TEST backend dependency/model base.
            load("app.services.auth",ROOT/"fixture/signed-auth.service.py.source")
            load("app.api.v1.auth",ROOT/"fixture/signed-auth.route.py.source")
            # These are explicitly synthetic control/pending-table adapters, not
            # production settings or the user's private TEST runner configuration.
            demo=types.ModuleType("telegram_test_demo_store")
            class PolicyUnavailable(Exception):pass
            demo.PolicyUnavailable=PolicyUnavailable;demo.configured_directory=lambda:root;demo.read=lambda _:types.SimpleNamespace(enabled=True)
            sys.modules[demo.__name__]=demo
            legacy=types.ModuleType("telegram_test_hard_delete")
            def registration_blocked(path,tid):
                try:
                    with closing(sqlite3.connect(path.as_uri()+"?mode=ro",uri=True)) as c:
                        return c.execute("SELECT 1 FROM telegram_test_hard_delete_pending WHERE telegram_id=?",(str(tid),)).fetchone() is not None
                except sqlite3.Error:return True
            legacy.registration_blocked=registration_blocked;sys.modules[legacy.__name__]=legacy
            runtime=load("isolated_test_backend_fixture",ROOT/"runner/miniapp_test_backend.py.source")
            app=runtime.app;tid=987651234;init=signed(bot,tid);login="fixture_only";password="X"*32;payload="sub:"+secrets.token_hex(32)
            async with app.router.lifespan_context(app):
                runtime.delete_store.provision_explicitly();runtime.sync_store.provision_explicitly()
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://fixture.invalid") as client:
                    verify=await client.post("/api/v1/auth/telegram/verify",json={"init_data":init})
                    assert verify.status_code==200,"signed TEST route failed"
                    jwt=verify.json()["access_token"]
                    order_body={"payload":payload,"telegram_user_id":tid,"username":"Fixture_Name","login":login,"currency":"DEMO","total_amount":0,"access_days":7}
                    order=await client.post("/api/v1/subscriptions/orders",headers={"X-API-Key":internal},json=order_body)
                    assert order.status_code==201,f"actual TEST order create status {order.status_code}"
                    assert order.json().get("password") is None,"201 order response leaked password"
                    done=await client.post("/api/v1/subscriptions/orders/"+payload+"/complete",headers={"X-API-Key":internal},json={"password":password})
                    assert done.status_code==200 and done.json().get("password") is None,"ordinary order response leaked password"
                    # Canonical create-order returns 201 even when reusing an exact
                    # paid payload. Opt-in redaction must cover ALL 2xx responses.
                    reused=await client.post("/api/v1/subscriptions/orders",headers={"X-API-Key":internal},json=order_body)
                    assert reused.status_code==201,f"exact TEST order replay status {reused.status_code}"
                    assert reused.json().get("password") is None,"201 paid order replay leaked password"
                    # Same real order-read middleware with explicit feature OFF:
                    # default standalone TEST behavior must remain unchanged.
                    runtime.sync_enabled=False
                    try:
                        standalone=await client.get("/api/v1/subscriptions/orders/"+payload,headers={"X-API-Key":internal})
                        assert standalone.status_code==200 and standalone.json().get("password")==password,"default-off TEST order behavior changed"
                    finally:
                        runtime.sync_enabled=True
                    sync=await client.post("/api/v1/test-admin/core-credential-sync",headers={"X-Test-Credential-Sync-Front-Key":front},json={"initData":init,"login":login})
                    assert sync.status_code==200 and sync.json()["websiteReady"] is True and sync.json()["password"]==password,"signed sync not confirmed"
                    retry=await client.post("/api/v1/test-admin/core-credential-sync",headers={"X-Test-Credential-Sync-Front-Key":front},json={"initData":init,"login":login})
                    assert retry.status_code==409 and "password" not in retry.json(),"password returned twice"
                    with closing(sqlite3.connect(db)) as c:uid=str(__import__("uuid").UUID(c.execute("SELECT id FROM users").fetchone()[0]))
                    result=await client.post("/api/v1/test-admin/hard-delete/prepare",headers={"X-Test-Hard-Delete-Admin-Key":admin},
                        json={"operation_id":str(uuid4()),"user_id":uid,"telegram_id":str(tid),"revoked_generation":1,"scope":"telegram-test-demo-hard-delete"})
                    assert result.status_code==200 and result.json()["status"]=="pending"
                    gate=await client.post("/api/v1/auth/telegram/verify",json={"init_data":init})
                    assert gate.status_code==403,"pending TEST gate failed"
                    session=await client.get("/api/v1/auth/me",headers={"Authorization":"Bearer "+jwt})
                    assert session.status_code==401,"old TEST JWT still active"
                    assert calls==["credential-sync","status","commit"],"unexpected Core call/replay"
            print("PASS exact TEST runner FastAPI, real signed auth + zero DEMO, order redaction, one-time sync delivery and pending gate")
        finally:
            if runtime is not None:
                await runtime.engine.dispose()
            server.shutdown();server.server_close();thread.join(timeout=5)
            for k,v in old.items():
                if v is None:os.environ.pop(k,None)
                else:os.environ[k]=v
if __name__=="__main__":asyncio.run(run())


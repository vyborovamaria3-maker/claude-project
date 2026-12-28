"""Staging only: actual canonical FastAPI auth+web router, isolated real user and admin-price schema.
No network, no real account, no production data, no verifier/secret or URI from production.
"""
import asyncio, json, os, secrets, sys, time
from datetime import datetime,timezone,timedelta
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
import httpx
from stage import staging

SITE="https://localhost:28443"; API="/api/v1/web-subscriptions"; HEAD={"origin":SITE,"sec-fetch-site":"same-origin"}
async def actual(d):
    os.environ.update(ENVIRONMENT="test",POTAPOFF_WEB_SUBSCRIPTION_ENABLED="1",POTAPOFF_WEB_SUBSCRIPTION_ORIGIN=SITE,
      POTAPOFF_WEB_SUBSCRIPTION_TEST_MODE="1",POTAPOFF_LOCAL_WEB_CHECKOUT_TEST_MODE="1",POTAPOFF_LOCAL_TELEGRAM_TEST_MODE="1",
      POTAPOFF_TELEGRAM_TEST_CONTROL_DIR=str(d/"control"),POTAPOFF_WEB_SUBSCRIPTION_MAINNET_ENABLED="0",
      SECRET_KEY=secrets.token_urlsafe(55),DATABASE_URL="sqlite+aiosqlite:///"+str(d/"users.sqlite3"))
    from app.api.v1.auth import router as auth_router
    from app.api.v1.web_subscriptions import router,USDT_MINT
    from app.api.deps import get_current_user,get_current_subscriber
    from app.core.config import Settings
    from app.core.security import get_password_hash,create_access_token
    from app.core.rate_limit import RateLimiter
    from app.db.base import Base
    from app.models.user import User
    from app.models.subscription_order import SubscriptionOrder
    from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
    from app.models.subscription_settings import SubscriptionSettings
    from app.models.web_subscription_order import WebSubscriptionOrder,SubscriptionPaymentClaim
    from app.services.web_subscriptions import VerifiedWebPayment
    from fastapi import FastAPI,Depends
    from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
    from sqlalchemy import select
    import base58
    from telegram_test_demo_store import initialize
    from test_website_prices_store import set_prices,read_prices,from_units
    # Fresh operator-owned, explicitly marker-guarded test folder: same storage code as the real local Admin.
    initialize(d/"control")
    set_prices(d/"control","0.123456789","19.500001",0)
    addr=lambda n:base58.b58encode(bytes([n])*32).decode()
    origin=SITE; settings=Settings(_env_file=None,environment="test", database_url=os.environ["DATABASE_URL"],secret_key=os.environ["SECRET_KEY"])
    engine=create_async_engine(settings.database_url);maker=async_sessionmaker(engine,expire_on_commit=False)
    who=str(uuid4()); other=str(uuid4()); n1="fixture_main";password=secrets.token_hex(16); hashed=get_password_hash(password)
    start=datetime.now(timezone.utc)-timedelta(days=4)
    async with engine.begin() as conn:
        for cls in (User,SubscriptionOrder,SubscriptionPaymentEvidence,SubscriptionSettings,WebSubscriptionOrder,SubscriptionPaymentClaim):
            await conn.run_sync(cls.__table__.create)
    async with maker() as db:
        db.add_all([User(id=who,email=n1,hashed_password=hashed,is_active=True,subscription_expires_at=start),
                    User(id=other,email="fixture_other",is_active=True)])
        await db.commit()
    app=FastAPI();app.state.settings=settings;app.state.sessionmaker=maker;app.state.rate_limiter=RateLimiter()
    app.include_router(auth_router,prefix="/api/v1/auth")
    app.include_router(router,prefix=API)
    @app.get("/ordinary")
    def ordinary(u=Depends(get_current_user)):return {"id":u.id}
    @app.get("/paid")
    def paid(u=Depends(get_current_subscriber)):return {"id":u.id}
    def policy(c):
        row=read_prices(d/"control"); re=addr(8)
        return (row.sol_units if c=="SOL" else row.usdt_units,re)
    app.state.web_subscription_test_price_policy=policy
    valid=set()
    async def verifier(snap):
        if snap["reference"] not in valid:return None
        return VerifiedWebPayment(signature=base58.b58encode((snap["reference"]+"_"*64).encode()[:64]).decode(),reference=snap["reference"],
             recipient=snap["recipient"],currency=snap["currency"],total_amount=snap["total_amount"],mint=USDT_MINT if snap["currency"]=="USDT" else None,
             block_time=int(time.time()),slot=100)
    app.state.web_subscription_test_verifier=verifier
    # Run preconditions through the real routes, with ordinary session and expired subscriber.
    async with httpx.AsyncClient(base_url=origin,transport=httpx.ASGITransport(app=app,client=("127.0.0.1",2525))) as client:
        assert (await client.get(API+"/settings")).status_code==401
        r=await client.post("/api/v1/auth/login-password",headers=HEAD,json={"login":n1,"password":password})
        assert r.status_code==403 and "expired" in str(r.text).lower(),(r.status_code,r.text)
        jwt_normal=create_access_token(subject=who,settings=settings)
        for p,expected in [(API+"/settings",200),("/ordinary",200),("/paid",403)]:
            x=await client.get(p,headers={"Cookie":"potapoff_access_token="+jwt_normal})
            assert x.status_code==expected,(p,x.status_code,x.text)
        bad=await client.post(API+"/renewal-login",headers={"Origin":"https://other.invalid","Sec-Fetch-Site":"cross-site"},json={"login":n1,"password":password})
        assert bad.status_code==403
        bad=await client.post(API+"/renewal-login",headers=HEAD,json={"login":n1,"password":"x"*32});assert bad.status_code==401
        ok=await client.post(API+"/renewal-login",headers=HEAD,json={"login":n1,"password":password})
        assert ok.status_code==200 and "token" not in ok.json();rc=ok.cookies.get("potapoff_renewal")
        assert rc and all(x in ok.headers["set-cookie"].lower() for x in ["httponly","secure","samesite=strict","path=/api/v1/web-subscriptions"])
        assert (await client.get(API+"/settings",headers={"Cookie":"potapoff_renewal="+rc})).status_code==200
        assert (await client.get("/ordinary",headers={"Cookie":"potapoff_access_token="+rc})).status_code==401
        assert (await client.get("/ordinary",headers={"Cookie":"potapoff_renewal="+rc})).status_code==401
        assert (await client.get("/paid",headers={"Cookie":"potapoff_access_token="+rc})).status_code==401
        client.cookies.clear()
        # Browser will still need to sign in itself: pass only synthetic temporary fixture credentials to the local driver.
        print(json.dumps({"fixture_ready":True,"login":n1,"password":password}),flush=True)
        for line in sys.stdin:
            op=json.loads(line)
            if op.get("op")=="quit":break
            if op.get("op")=="fixture_transfer":
                async with maker() as db:
                    o=await db.get(WebSubscriptionOrder,op["id"]);assert o.owner_id==who
                    valid.add(o.payment_reference)
                print('{"ready":true}',flush=True);continue
            if op.get("op")=="preference":
                old=read_prices(d/"control");set_prices(d/"control",op["sol"],op["usdt"],old.revision)
                print('{"ready":true}',flush=True);continue
            if op.get("op")=="entitlement":
                async with maker() as db:
                    u=await db.get(User,who);other_user=await db.get(User,other)
                    assert u.hashed_password==hashed and u.email==n1 and u.telegram_id is None and not u.is_superuser
                    assert other_user.subscription_expires_at is None
                    print(json.dumps({"days":round((u.subscription_expires_at.replace(tzinfo=timezone.utc)-datetime.now(timezone.utc)).total_seconds()/86400),
                                      "credentials_unchanged":True}),flush=True)
                continue
            assert op["path"].startswith(API+"/") and op["method"] in {"GET","POST"}
            h=op.get("headers",{}); body=op.get("body")
            client.cookies.clear()
            x=await client.request(op["method"],op["path"],headers=h,**({"content":body} if body is not None else {}))
            print(json.dumps({"status":x.status_code,"body":x.json(),"headers":{k:x.headers[k] for k in ("content-type","set-cookie","retry-after") if k in x.headers}}),flush=True)
    await engine.dispose()

if __name__=="__main__":
    with staging() as (_,d): asyncio.run(actual(d))

"""Run exclusively in an ephemeral private PostgreSQL+runtime network namespace.
No real wallet, signature, user data or external connection."""
import asyncio, pathlib, importlib.util, os
if os.environ.get("POTAPOFF_EMPTY_DISPOSABLE_PG_FIXTURE") != "1":
    raise RuntimeError("Run only inside an empty disposable fixture namespace")
from datetime import datetime,UTC,timedelta
from decimal import Decimal
from uuid import uuid4
import base58
from sqlalchemy import text,select
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from alembic.migration import MigrationContext
from alembic.operations import Operations
from app.db.base import Base
from app.models.user import User
from app.models.subscription_order import SubscriptionOrder
from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
from app.models.subscription_settings import SubscriptionSettings
from app.models.web_subscription_order import WebSubscriptionOrder,SubscriptionPaymentClaim
from app.services.web_subscriptions import create_web_order,settle_web_order,USDT_MINT,VerifiedWebPayment
from app.services.subscriptions import record_subscription_payment_evidence,SubscriptionConflictError

def addr(n):return base58.b58encode(bytes([n])*32).decode()
def sig(n):return base58.b58encode(bytes([n])*64).decode()
RECIPIENT=addr(8)
OWNER=str(uuid4());OTHER=str(uuid4())
ENGINE=create_async_engine("postgresql+asyncpg://fixture:fixture-only-password@127.0.0.1:5432/fixture_tests",pool_size=3,max_overflow=1)
S=async_sessionmaker(ENGINE,expire_on_commit=False)
rpath=pathlib.Path(__file__).resolve().parents[2]/"solana-launcher"/"backend"/"alembic"/"versions"/"0036_web_subscription_claims.py"
spec=importlib.util.spec_from_file_location("revision",rpath)
revision=importlib.util.module_from_spec(spec);spec.loader.exec_module(revision)
def migrate(conn,which):
    revision.op=Operations(MigrationContext.configure(conn))
    getattr(revision,which)()
async def upgrade():
    async with ENGINE.begin() as conn:
        await conn.run_sync(lambda c:migrate(c,"upgrade"))
        await conn.execute(text("UPDATE alembic_version SET version_num='0036_web_subscription_claims'"))
async def downgrade():
    async with ENGINE.begin() as conn:
        await conn.run_sync(lambda c:migrate(c,"downgrade"))
        await conn.execute(text("UPDATE alembic_version SET version_num='0035_subscription_order_audit'"))

async def order(db,owner,currency,ref,key=None,amount=None,decimal=None):
    if amount is None:amount=125000001 if currency=="SOL" else 19123456
    if decimal is None:decimal="0.125000001" if currency=="SOL" else "19.123456"
    reference=addr(ref)
    url=f"solana:{RECIPIENT}?amount={decimal}&reference={reference}"
    if currency=="USDT":url+="&spl-token="+USDT_MINT
    return await create_web_order(db,owner_id=owner,idempotency_key=key or str(uuid4()),currency=currency,
        total_amount=amount,recipient_wallet=RECIPIENT,payment_reference=reference,payment_url=url)
def proof(o,signature):
    return VerifiedWebPayment(signature=signature,reference=o.payment_reference,recipient=o.recipient_wallet,
        currency=o.currency,total_amount=o.total_amount,mint=o.mint,block_time=int(datetime.now(UTC).timestamp()),slot=100)
async def verify(owner,oid,p):
    async with S() as db:
        return await settle_web_order(db,owner_id=owner,order_id=oid,evidence=p)
async def legacy(name,signature):
    async with S() as db:
        return await record_subscription_payment_evidence(db,name,signature,block_time=100,slot=1)

async def main():
    async with ENGINE.begin() as c:
        assert await c.scalar(text("select current_database()")) == "fixture_tests"
        assert await c.scalar(text("select count(*) from pg_tables where schemaname = 'public'")) == 0, "Test DB must be empty"
        print("server",await c.scalar(text("SHOW server_version")),flush=True)
        tables=[User.__table__,SubscriptionSettings.__table__,SubscriptionOrder.__table__,SubscriptionPaymentEvidence.__table__]
        await c.run_sync(lambda conn:Base.metadata.create_all(conn,tables=tables))
        await c.execute(text("CREATE TABLE alembic_version(version_num VARCHAR(32) PRIMARY KEY)"))
        await c.execute(text("INSERT INTO alembic_version VALUES ('0035_subscription_order_audit')"))
    async with S() as db:
        db.add_all([User(id=OWNER,email="owner@example.test",hashed_password="fixture-hash",telegram_id="777",telegram_username="keep",wallet_address=addr(9),is_active=True),
                    User(id=OTHER,email="other@example.test",is_active=True),SubscriptionSettings(id=1,monthly_price_sol=Decimal("0.125000001"),
                    monthly_price_usdt=Decimal("19.123456"),solana_recipient_wallet=RECIPIENT)])
        for n in range(1,4):
            db.add(SubscriptionOrder(payload=f"legacy-{n}",telegram_user_id=n,login=f"legacy{n}",currency="SOL",total_amount=1,
                        recipient_wallet=RECIPIENT,payment_reference=addr(n+40),payment_url="fixture",status="paid" if n==1 else "pending",
                        payment_signature=sig(4) if n==1 else None))
        await db.commit()
        db.add(SubscriptionPaymentEvidence(order_payload="legacy-2",payment_signature=sig(4),block_time=100,slot=1))
        await db.commit()
    try:await upgrade()
    except RuntimeError as err:assert "Conflicting legacy" in str(err)
    else:raise AssertionError("Conflicting historical owners accepted")
    async with ENGINE.begin() as c:
        assert await c.scalar(text("SELECT to_regclass('subscription_payment_claims')")) is None
        await c.execute(text("UPDATE subscription_payment_evidence SET order_payload='legacy-1'"))
    await upgrade()
    async with S() as db:
        claim=await db.get(SubscriptionPaymentClaim,sig(4))
        assert (claim.channel,claim.order_id)==("telegram","legacy-1")
    await downgrade()
    async with ENGINE.begin() as c:
        assert await c.scalar(text("SELECT to_regclass('web_subscription_orders')")) is None
        assert await c.scalar(text("SELECT count(*) FROM subscription_orders"))==3
        assert await c.scalar(text("SELECT version_num FROM alembic_version"))=="0035_subscription_order_audit"
    await upgrade()
    print("PASS 0035 fixture -> actual 0036 migration, backfill, conflict refusal, downgrade -> reupgrade",flush=True)
    async with S() as db:
        key=str(uuid4());o=await order(db,OWNER,"SOL",1,key=key)
        oid=o.id;p=proof(o,sig(5))
        assert ((await order(db,OWNER,"SOL",2,key=key)).id)==oid
        try:await order(db,OWNER,"USDT",6)
        except SubscriptionConflictError:pass
        else:raise AssertionError("second pending order")
    results=await asyncio.gather(verify(OWNER,oid,p),verify(OWNER,oid,p))
    assert results[0][1]==results[1][1] and sum(not row[2] for row in results)==1
    expiry=results[0][1]
    async with S() as db:
        o=await order(db,OWNER,"USDT",3)
        oid=o.id;p=proof(o,sig(6))
        assert o.total_amount==19123456
        result=await settle_web_order(db,owner_id=OWNER,order_id=oid,evidence=p)
        assert result[1]-expiry==timedelta(days=30)
        u=await db.get(User,OWNER)
        assert (u.email,u.hashed_password,u.telegram_id,u.telegram_username,u.wallet_address)==(
              "owner@example.test","fixture-hash","777","keep",addr(9))
    print("PASS native SOL & exact SPL-USDT, idempotency, 2 parallel verifies credit once, preserve account",flush=True)
    async with S() as db:
        o=await order(db,OTHER,"SOL",7)
        oid=o.id;p=proof(o,sig(8))
    outcomes=await asyncio.gather(verify(OTHER,oid,p),legacy("legacy-3",p.signature),return_exceptions=True)
    assert sum(not isinstance(x,Exception) for x in outcomes)==1
    async with S() as db:
        claim=await db.get(SubscriptionPaymentClaim,p.signature)
        u=await db.get(User,OTHER)
        assert (u.subscription_expires_at is not None)==(claim.channel=="web")
    print("PASS cross-channel concurrent signature claim",flush=True)
    async with S() as db:
        c=await db.get(SubscriptionSettings,1)
        c.monthly_price_sol=Decimal("9007199.254740991")
        await db.commit()
        latest=await order(db,OWNER,"SOL",17,amount=9007199254740991,decimal="9007199.254740991")
        assert latest.total_amount==9007199254740991
    try:await downgrade()
    except RuntimeError as err:assert "Cannot discard" in str(err)
    else:raise AssertionError("Downgrade discarded web history")
    print("PASS exact maximum NUMERIC price & rollback refusal on nonempty web history",flush=True)

try:asyncio.run(main())
finally:pass

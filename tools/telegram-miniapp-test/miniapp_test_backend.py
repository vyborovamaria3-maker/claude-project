"""Loopback-only test server using canonical auth/subscription routers."""
import os, re, sys, json, pathlib
from contextlib import asynccontextmanager
from decimal import Decimal
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from app.core.config import Settings
from app.core.rate_limit import RateLimiter
from app.db.session import create_engine_and_sessionmaker
from app.models.user import User
from app.models.auth_log import AuthLog
from app.models.subscription_order import SubscriptionOrder
from app.models.subscription_order_audit_event import SubscriptionOrderAuditEvent
from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
from app.models.subscription_settings import SubscriptionSettings
from app.models.web_subscription_order import SubscriptionPaymentClaim, WebSubscriptionOrder
from app.api.v1.auth import router as auth_router
from app.api.v1.users import router as users_router
from app.api.v1.subscriptions import router as subscriptions_router
from telegram_test_demo_store import PolicyUnavailable, configured_directory, read as read_policy
import uvicorn

if os.getenv('POTAPOFF_LOCAL_TELEGRAM_TEST_MODE') != '1':
    raise RuntimeError('Explicit local Telegram TEST mode required')
root = pathlib.Path(os.environ['MINIAPP_TEST_RUN_DIR']).resolve(strict=True)
assert root.name.startswith('miniapp-test-run-') and (root / 'isolated-test-only').is_file()
db = root / 'telegram-test.sqlite3'
settings = Settings(_env_file=None, environment='test',
    database_url='sqlite+aiosqlite:///' + db.as_posix(),
    secret_key=os.environ['MINIAPP_TEST_SECRET'],
    telegram_bot_token=os.environ['TELEGRAM_BOT_TOKEN'],
    subscription_internal_key=os.environ['SUBSCRIPTION_INTERNAL_KEY'],
    subscription_admin_key=os.environ['SUBSCRIPTION_ADMIN_KEY'])
engine, sessionmaker = create_engine_and_sessionmaker(settings)
TABLES = [User, AuthLog, SubscriptionSettings, SubscriptionOrder,
          SubscriptionOrderAuditEvent, SubscriptionPaymentEvidence,
          WebSubscriptionOrder, SubscriptionPaymentClaim]

@asynccontextmanager
async def lifespan(app):
    async with engine.begin() as conn:
        for model in TABLES:
            await conn.run_sync(model.__table__.create, checkfirst=True)
    async with sessionmaker() as session:
        row = await session.get(SubscriptionSettings, 1)
        if row is None:
            row = SubscriptionSettings(id=1)
            session.add(row)
        # Real payment never enabled, even if an old test DB is reused.
        row.free_demo_enabled = False  # no implicit access on reboot
        row.demo_days = 7
        row.monthly_price_sol = Decimal(0)
        row.monthly_price_usdt = Decimal(0)
        row.solana_recipient_wallet = ''
        await session.commit()
    yield
    await engine.dispose()

app = FastAPI(title='POTAPoff Telegram TEST only', docs_url=None,
              redoc_url=None, openapi_url=None, lifespan=lifespan)
app.state.settings = settings
app.state.sessionmaker = sessionmaker
app.state.rate_limiter = RateLimiter()
app.include_router(auth_router, prefix='/api/v1/auth')
app.include_router(users_router, prefix='/api/v1/users')
app.include_router(subscriptions_router, prefix='/api/v1/subscriptions')

AUTH = {('POST','/api/v1/auth/telegram/verify'), ('POST','/api/v1/auth/login-password'),
        ('GET','/api/v1/auth/me'), ('GET','/api/v1/users/me'), ('GET','/api/v1/users/access'),
        ('GET','/health'), ('GET','/api/v1/subscriptions/settings')}
ORDER = re.compile(r'^/api/v1/subscriptions/orders/(sub:[a-f0-9]{64})(/complete)?$')

@app.middleware('http')
async def test_only(request: Request, call_next):
    path, method = request.url.path, request.method
    pair = method, path
    if method == 'POST':
        try:
            if int(request.headers.get('content-length','0')) > 20*1024:
                return JSONResponse({'error':'Test request too large'},status_code=413)
        except ValueError:
            return JSONResponse({'error':'Invalid length'},status_code=400)
    policy = None
    if pair == ('GET','/api/v1/subscriptions/settings') or (
        path.startswith('/api/v1/subscriptions/orders') or
        pair in {('GET','/api/v1/users/access'), ('POST','/api/v1/auth/login-password')}
    ):
        try:
            policy = read_policy(configured_directory())
        except PolicyUnavailable:
            return JSONResponse({'error':'Test control unavailable; no demo access'}, status_code=503,
                                headers={'Cache-Control':'no-store'})
        if pair != ('GET','/api/v1/subscriptions/settings') and not policy.enabled:
            return JSONResponse({'error':'Test demo access is disabled'}, status_code=403,
                                headers={'Cache-Control':'no-store'})
    if pair not in AUTH:
        match = ORDER.fullmatch(path)
        if pair == ('POST','/api/v1/subscriptions/orders'):
            try:
                body = await request.json()
                if (body.get('currency') != 'DEMO' or type(body.get('total_amount')) not in (int,float) or
                    body['total_amount'] != 0 or type(body.get('access_days')) is not int or
                    body['access_days'] != 7 or type(body.get('telegram_user_id')) is not int or
                    any(body.get(k) for k in ('recipient_wallet','payment_reference','payment_url'))):
                    raise ValueError()
            except (ValueError, TypeError, AttributeError):
                return JSONResponse({'error':'Only zero-cost test DEMO orders allowed'}, status_code=403)
            # Require a canonical account verified by /auth/telegram/verify. The
            # Next checkout verifies fresh signed initData and binds this ID.
            from sqlalchemy import select
            async with sessionmaker() as session:
                signed_id = str(body['telegram_user_id'])
                canonical = await session.scalar(select(User.id).join(AuthLog, AuthLog.user_id == User.id)
                    .where(User.telegram_id == signed_id, User.is_active.is_(True), User.is_superuser.is_(False),
                           AuthLog.provider == 'telegram', AuthLog.event_type == 'telegram_login',
                           AuthLog.success.is_(True)).limit(1))
                if canonical is None:
                    return JSONResponse({'error':'Sign in through the TEST Mini App first'},status_code=403)
        elif match and ((not match.group(2) and method == 'GET') or
                        (match.group(2) and method == 'POST')):
            if match.group(2):
                try:
                    body = await request.json()
                    if body.get('payment_signature'):
                        raise ValueError()
                except (ValueError, TypeError, AttributeError):
                    return JSONResponse({'error':'No payment evidence allowed in test'}, status_code=403)
            async with sessionmaker() as session:
                from sqlalchemy import select
                existing = await session.scalar(select(SubscriptionOrder).where(SubscriptionOrder.payload == match.group(1)))
                if existing is None or existing.currency != 'DEMO' or existing.total_amount != 0:
                    return JSONResponse({'error':'Unknown test DEMO order'}, status_code=404)
        else:
            return JSONResponse({'error':'Route disabled in isolated test profile'}, status_code=403)
    response = await call_next(request)
    if pair == ('GET','/api/v1/subscriptions/settings') and response.status_code == 200:
        # Keep the canonical internal-key check. Only the isolated TEST prices
        # and persisted TEST switch are returned, never production preferences.
        response = JSONResponse({'monthly_price_sol':'0','monthly_price_usdt':'0',
                                 'free_demo_enabled':bool(policy and policy.enabled),
                                 'demo_days':7,'solana_recipient_wallet':''})
    response.headers['Cache-Control'] = 'no-store'
    return response

@app.get('/health')
async def health():
    return {'status':'ok','scope':'telegram-test-auth-demo-only','database':'sqlite'}

if __name__ == '__main__':
    uvicorn.run(app,host='127.0.0.1',port=8311,access_log=False,log_level='warning')

"""Integration with the real subscriber dependency and an isolated SQLite archive."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import jwt
import pytest
from sqlalchemy import select

from app.models.social_intelligence import (
    SocialEvent,
    TelegramCall,
    TelegramChannel,
    TelegramMessage,
    TelegramTokenMention,
)
from app.models.user import User
from app.services.telegram_dossier_model import ALPHABET

TARGET = "E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump"
PATH = f"/api/v1/telegram/token/{TARGET}/dossier"


def mint_for(i: int) -> str:
    n = int.from_bytes(bytes([i]) + bytes(31), "big")
    result = ""
    while n:
        n, index = divmod(n, 58)
        result = ALPHABET[index] + result
    return result


async def subscriber(test_app, active: bool = True):
    async with test_app.state.sessionmaker() as db:
        user = User(
            email=f"dossier-api-{uuid4()}@example.test",
            is_active=True,
            subscription_expires_at=datetime.now(UTC)+timedelta(days=1 if active else -1),
        )
        db.add(user)
        await db.commit()
        await db.refresh(user)
        uid = str(user.id)
    settings = test_app.state.settings
    token = jwt.encode({"sub":uid},settings.secret_key,algorithm=settings.algorithm)
    return {"Authorization":f"Bearer {token}"}


async def add_post(db, channel, mint, at, message_id, *, explicit=True, measured=False):
    message = TelegramMessage(
        channel_id=channel.id, telegram_message_id=message_id, published_at=at,
        text=f"{mint} AI technology signal example", raw={"collector":"public_web",
        "forwarded_from":None},
    )
    db.add(message)
    await db.flush()
    mention = TelegramTokenMention(
        message_id=message.id,channel_id=channel.id,mint_address=mint,first_seen_at=at,
        source_url=f"https://t.me/{channel.username}/{message_id}",is_explicit_call=explicit,
    )
    db.add(mention)
    await db.flush()
    if explicit:
        target = at+timedelta(hours=24)
        call = TelegramCall(
            mention_id=mention.id,channel_id=channel.id,message_id=message.id,mint_address=mint,
            called_at=at,is_explicit_call=True,call_price_usd=10,call_market_cap_usd=25_000,
            roi_multiple=2.5 if measured else None,
            outcome="win" if measured else "pending",
            evaluated_at=at+timedelta(hours=72) if measured else None,
            meta={
                "collector":"public_web","evaluation_window_hours":72,"observed_hours":72,
                "final_to_peak":.8,"loss_requires_full_horizon":True,"causal_call_baseline":True,
                "outcome_windows_version":2,"outcome_windows_updated_at":target.isoformat(),
                "outcome_windows":{
                    "24h":{"complete":True,"minutes":1440,"target_at":target.isoformat(),
                           "observed_at":target.isoformat(),"samples":10,"baseline_kind":"price",
                           "close_price_usd":20,"close_multiple":2,"peak_multiple":2.5}
                },
            } if measured else {"collector":"public_web"},
        )
        db.add(call)
        await db.flush()


@pytest.mark.asyncio
async def test_real_request_unauthenticated_expired_empty(test_app, client):
    assert (await client.get(PATH)).status_code == 401
    expired = await subscriber(test_app, False)
    assert (await client.get(PATH,headers=expired)).status_code == 403
    auth = await subscriber(test_app)
    invalid = await client.get(PATH+"?refresh=1",headers=auth)
    assert invalid.status_code == 400
    assert (await client.get("/api/v1/telegram/token/bad/dossier",headers=auth)).status_code == 400
    reply = await client.get(PATH,headers=auth)
    assert reply.status_code == 200
    assert reply.json()["status"] == "empty"
    assert reply.json()["complete"] is False
    assert "private, no-store" in reply.headers["cache-control"]


@pytest.mark.asyncio
async def test_real_read_public_joins_history_and_does_not_mutate(test_app, client):
    auth = await subscriber(test_app)
    now = datetime.now(UTC)-timedelta(days=1)
    async with test_app.state.sessionmaker() as db:
        public = TelegramChannel(telegram_id=-101,username="publicalpha",title="Public",
                                 entity_type="channel",meta={"public_web":True})
        private = TelegramChannel(telegram_id=101,username="privategroup",title="Private fixture",
                                  entity_type="group",meta={"public_web":True})
        reused = TelegramChannel(
            telegram_id=-202, username="eventpublic", title="Reused fixture",
            entity_type="channel", meta={"public_web": True},
        )
        db.add_all([public, private, reused])
        await db.flush()
        await add_post(db,public,TARGET,now,1)
        await add_post(db,private,TARGET,now,1)
        # The public event shares a handle with existing archive data but not a proven
        # channel identity. Its dossier must not attach this unrelated prior history.
        await add_post(db, reused, mint_for(15), now-timedelta(days=8), 223, measured=True)
        for i in range(1,7):
            await add_post(db,public,mint_for(i),now-timedelta(days=i+5),100+i,measured=True)
        await add_post(db,public,TARGET,now+timedelta(minutes=1),999)
        db.add(SocialEvent(
            platform="telegram",event_type="token_mention",external_id="test:77",
            source_handle="eventpublic",source_url="https://t.me/eventpublic/77",
            mint_address=TARGET,text=f"{TARGET} public evidence",occurred_at=now+timedelta(
            minutes=3),
            payload={"origin":"bounded_public_mtproto_verified"},metrics={},
        ))
        await db.commit()
        before=(await db.execute(select(TelegramCall.id,TelegramCall.outcome,
            TelegramCall.meta))).all()
        before=[(r.id,r.outcome,r.meta) for r in before]
    response=await client.get(PATH,headers=auth)
    assert response.status_code == 200, response.text
    report=response.json()
    assert report["status"]=="evidence"
    assert report["coverage"]["channels"]==2
    assert "privategroup" not in response.text
    assert report["token"]["firstChannel"]=="publicalpha"
    alpha=next(c for c in report["channels"] if c["handle"]=="publicalpha")
    assert alpha["history"]["uniqueMints"]==6
    assert alpha["history"]["evaluated"]==6
    window=next(w for w in alpha["history"]["windows"] if w["label"]=="24h")
    assert window["samples"]==6
    assert window["medianReturnPct"]==100
    assert window["medianDrawdownPct"]==-20
    event=next(c for c in report["channels"] if c["handle"]=="eventpublic")
    assert event["history"] is None
    async with test_app.state.sessionmaker() as db:
        after=(await db.execute(select(TelegramCall.id,TelegramCall.outcome,
            TelegramCall.meta))).all()
        assert [(r.id,r.outcome,r.meta) for r in after]==before


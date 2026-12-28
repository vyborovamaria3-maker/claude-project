"""Atomic shared signature registry. Do not commit here: reservation and evidence/
entitlement write must commit together inside the owning service."""

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.web_subscription_order import SubscriptionPaymentClaim


class SignatureConflict(ValueError):
    pass


async def reserve_signature(session: AsyncSession, signature: str, channel: str, order_id: str):
    dialect = session.get_bind().dialect.name
    if dialect not in {"postgresql", "sqlite"}:
        raise RuntimeError("Unsupported payment registry database")
    insert = pg_insert if dialect == "postgresql" else sqlite_insert
    await session.execute(
        insert(SubscriptionPaymentClaim)
        .values(signature=signature, channel=channel, order_id=order_id)
        .on_conflict_do_nothing(index_elements=["signature"])
    )
    row = await session.scalar(
        select(SubscriptionPaymentClaim).where(SubscriptionPaymentClaim.signature == signature)
    )
    if row is None or row.channel != channel or row.order_id != order_id:
        raise SignatureConflict("Payment signature already belongs to another order")

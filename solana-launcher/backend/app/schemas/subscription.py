import re
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

LOGIN_RE = re.compile(r"^[A-Za-z0-9_]{4,32}$")


class SubscriptionSettingsRead(BaseModel):
    monthly_price_sol: Decimal
    monthly_price_usdt: Decimal
    free_demo_enabled: bool
    demo_days: int
    solana_recipient_wallet: str


class SubscriptionSettingsUpdate(BaseModel):
    monthly_price_sol: Decimal = Field(ge=0, max_digits=20, decimal_places=9)
    monthly_price_usdt: Decimal = Field(ge=0, max_digits=20, decimal_places=6)
    free_demo_enabled: bool
    demo_days: int = Field(ge=1, le=3650)
    solana_recipient_wallet: str = Field(default="", max_length=64)

    @field_validator("solana_recipient_wallet")
    @classmethod
    def normalize_wallet(cls, value: str) -> str:
        return (value or "").strip()


class SubscriptionOrderCreate(BaseModel):
    payload: str = Field(min_length=16, max_length=128)
    telegram_user_id: int = Field(ge=1)
    username: str | None = Field(default=None, max_length=255)
    login: str = Field(min_length=4, max_length=32)
    currency: Literal["SOL", "USDT", "DEMO"]
    total_amount: int = Field(ge=0, le=9_000_000_000_000_000)
    access_days: int = Field(ge=1, le=3650)
    recipient_wallet: str | None = Field(default=None, max_length=64)
    payment_reference: str | None = Field(default=None, max_length=64)
    payment_url: str | None = Field(default=None, max_length=4096)

    @field_validator("login")
    @classmethod
    def validate_login(cls, value: str) -> str:
        normalized = value.strip()
        if not LOGIN_RE.fullmatch(normalized):
            raise ValueError("login must be 4-32 ASCII letters, digits, or underscore")
        return normalized


class SubscriptionOrderComplete(BaseModel):
    password: str = Field(min_length=32, max_length=32)
    payment_signature: str | None = Field(default=None, max_length=128)


class SubscriptionOrderRecover(BaseModel):
    payment_signature: str = Field(
        min_length=64, max_length=128, pattern=r"^[1-9A-HJ-NP-Za-km-z]+$"
    )


class SubscriptionOrderRead(BaseModel):
    payload: str
    telegram_user_id: int
    username: str | None
    login: str
    currency: str
    total_amount: int
    access_days: int
    status: str
    password: str | None = None
    recipient_wallet: str | None
    payment_reference: str | None
    payment_url: str | None
    payment_signature: str | None
    created_at: datetime
    updated_at: datetime
    expires_at: datetime
    paid_at: datetime | None
    subscription_expires_at: datetime | None = None
    already_paid: bool = False


class SubscriptionOrderAuditEventRead(BaseModel):
    id: int
    order_payload: str
    event_type: str
    actor: str
    payment_signature: str | None = None
    block_time: int | None = None
    slot: int | None = None
    created_at: datetime


class SubscriptionPaymentEvidenceCreate(BaseModel):
    payment_signature: str = Field(
        min_length=64, max_length=128, pattern=r"^[1-9A-HJ-NP-Za-km-z]+$"
    )
    block_time: int | None = Field(default=None, ge=0)
    slot: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def require_chain_position_pair(self):
        if (self.block_time is None) != (self.slot is None):
            raise ValueError("block_time and slot must be supplied together")
        return self


class SubscriptionPaymentEvidenceRead(BaseModel):
    order_payload: str
    payment_signature: str
    observed_at: datetime
    order_status: str
    currency: str
    total_amount: int
    settled: bool
    block_time: int | None = None
    slot: int | None = None
    after_checkout_expiry: bool = False

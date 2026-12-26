from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class UserBase(BaseModel):
    email: EmailStr | None = None
    full_name: str | None = None
    wallet_address: str | None = None
    telegram_id: str | None = None
    telegram_username: str | None = None
    first_name: str | None = None
    last_name: str | None = None
    photo_url: str | None = None


class UserCreate(UserBase):
    email: EmailStr
    password: str = Field(min_length=8)


class UserRead(UserBase):
    # Paid-password accounts historically store their validated login in this
    # column. Input registration still requires EmailStr on UserCreate.
    email: str | None = None
    id: UUID
    is_active: bool
    is_superuser: bool
    last_login_at: datetime | None = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)

"""Small, database-independent session-generation and action policy helpers."""

from typing import Any, TypeGuard
from uuid import UUID

MAX_GENERATION = (1 << 53) - 2  # JavaScript safe integer; refuse overflow.


def valid_generation(value: object) -> TypeGuard[int]:
    return type(value) is int and 0 <= value <= MAX_GENERATION


def generation_matches(claims: dict[str, Any], current: int) -> bool:
    # Legacy signed access/renewal tokens omit the claim. They remain valid
    # only until the first access transition for that account.
    value = claims.get("auth_generation", 0)
    return valid_generation(value) and valid_generation(current) and value == current


def protected_ids(raw: str) -> frozenset[str]:
    return frozenset(str(UUID(item.strip())) for item in raw.split(",") if item.strip())


def protected_account(
    user_id: str,
    email: str | None,
    is_superuser: bool,
    admin_username: str,
    protected: frozenset[str],
) -> bool:
    return (
        is_superuser
        or user_id in protected
        or bool(email and email.strip().casefold() == admin_username.strip().casefold())
    )

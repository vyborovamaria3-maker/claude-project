"""Only the explicit canonical Core source can render account controls."""

import os
from typing import Any
from uuid import UUID

CORE_ID = "potapoff"
CORE_TABLE = "users"
MAX_GENERATION = (1 << 53) - 2


def canonical_source(source: Any) -> bool:
    c = source.config
    return c.id == CORE_ID and c.kind == "postgres" and c.role == "core" and c.schema == "public"


def canonical_account(source: Any, table: str, row: dict[str, Any]) -> dict[str, Any] | None:
    if not canonical_source(source) or table != CORE_TABLE:
        return None
    if row.get("is_superuser") is not False or type(row.get("is_active")) is not bool:
        return None
    generation = row.get("auth_generation")
    if type(generation) is not int or not 0 <= generation <= MAX_GENERATION:
        return None
    try:
        user_id = str(UUID(str(row["id"])))
        protected = {
            str(UUID(item.strip()))
            for item in os.getenv("POTAPOFF_USER_ACCESS_PROTECTED_IDS", "").split(",")
            if item.strip()
        }
    except (ValueError, KeyError, TypeError):
        return None
    email = str(row.get("email") or "").strip().casefold()
    admin = os.getenv("ADMIN_USERNAME", "admin").strip().casefold()
    if user_id in protected or (email and email == admin):
        return None
    return {"id": user_id, "active": row["is_active"], "generation": generation}

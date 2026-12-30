import unicodedata

from fastapi import APIRouter, Depends, Response

from app.api.deps import get_current_subscriber, get_current_user
from app.api.v1.test_account_delete import router as test_hard_delete_router
from app.api.v1.test_credential_sync import router as test_credential_sync_router
from app.api.v1.user_access_admin import router as access_admin_router
from app.schemas.user import UserRead

router = APIRouter()
router.include_router(access_admin_router)
router.include_router(test_credential_sync_router)
router.include_router(test_hard_delete_router)


@router.get("/me", response_model=UserRead)
async def read_current_user(current_user=Depends(get_current_user)) -> UserRead:
    return UserRead.model_validate(current_user)


@router.get("/session-display")
async def read_session_display(
    response: Response, current_user=Depends(get_current_user)
) -> dict[str, str | None]:
    """Minimal authenticated name; avoids EmailStr validation on DEMO logins."""
    response.headers["Cache-Control"] = "private, no-store, max-age=0"
    candidate = (
        current_user.email
        or ("@" + current_user.telegram_username if current_user.telegram_username else "")
        or current_user.full_name
        or ""
    )
    display = "".join(
        c for c in str(candidate) if unicodedata.category(c) not in {"Cc", "Cf", "Cs"}
    ).strip()
    return {"display": display[:160] or None}


@router.get("/access")
async def read_current_subscriber(current_user=Depends(get_current_subscriber)) -> dict[str, bool]:
    """Lightweight paid-access probe used by server-side route authorization."""
    return {"active": True}

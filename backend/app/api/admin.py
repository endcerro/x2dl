import hmac

from fastapi import APIRouter, Depends, HTTPException, Header, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database import get_db
from app.models import User
from app.schemas import UserCreate, UserOut
from app.auth.jwt import hash_password
from app.rate_limit import limiter

settings = get_settings()
router = APIRouter(prefix="/admin", tags=["admin"])


@router.post("/users", response_model=UserOut, status_code=status.HTTP_201_CREATED)
@limiter.limit("5/minute")
async def create_user(
    request: Request,
    body: UserCreate,
    x_admin_secret: str = Header(default="", alias="X-Admin-Secret"),
    db: AsyncSession = Depends(get_db),
):
    """Create a new user (admin only — requires X-Admin-Secret header)."""
    if not x_admin_secret or not hmac.compare_digest(
        x_admin_secret.encode("utf-8"), settings.ADMIN_SECRET.encode("utf-8")
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid admin secret",
        )

    # Check if username already exists
    result = await db.execute(select(User).where(User.username == body.username))
    if result.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username already exists",
        )

    user = User(
        username=body.username,
        hashed_password=hash_password(body.password),
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user
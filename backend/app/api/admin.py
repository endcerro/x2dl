from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import User
from app.schemas import UserCreate, UserOut
from app.auth.jwt import hash_password

router = APIRouter(prefix="/admin", tags=["admin"])

# NOTE: In production, protect this with an admin token or remove entirely.
# For now it's the way to seed users since there's no self-registration.

ADMIN_SECRET = "x2dl-admin-bootstrap"


@router.post("/users", response_model=UserOut, status_code=status.HTTP_201_CREATED)
async def create_user(
    body: UserCreate,
    admin_secret: str = Query(default=""),
    db: AsyncSession = Depends(get_db),
):
    """Create a new user (admin only — requires admin_secret query param)."""
    if admin_secret != ADMIN_SECRET:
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
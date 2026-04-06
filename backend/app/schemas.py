import uuid
from datetime import datetime
from pydantic import BaseModel, ConfigDict
from app.models import JobStatus, SourceType


# ── Auth ──────────────────────────────────────────────

class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class TokenRefreshRequest(BaseModel):
    refresh_token: str


class LoginRequest(BaseModel):
    username: str
    password: str


# ── Users ─────────────────────────────────────────────

class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    username: str
    created_at: datetime
    is_active: bool


class UserCreate(BaseModel):
    username: str
    password: str


# ── Download Jobs ─────────────────────────────────────

class DownloadRequest(BaseModel):
    url: str


class DownloadJobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    url: str
    source: SourceType
    status: JobStatus
    title: str | None
    artist: str | None
    filename: str | None
    file_size: int | None
    error_message: str | None
    created_at: datetime
    completed_at: datetime | None


class DownloadJobList(BaseModel):
    jobs: list[DownloadJobOut]
    total: int

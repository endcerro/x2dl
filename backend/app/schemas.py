import uuid
from datetime import datetime
from pydantic import BaseModel, ConfigDict, Field, field_validator
from app.models import JobStatus, SourceType


# -- Auth ----------------------------------------------

class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class TokenRefreshRequest(BaseModel):
    refresh_token: str = Field(..., min_length=10, max_length=2048)


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=256)


# -- Users ---------------------------------------------

class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    username: str
    created_at: datetime
    is_active: bool


class UserCreate(BaseModel):
    username: str = Field(..., min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9_.-]+$")
    password: str = Field(..., min_length=12, max_length=256)


# -- Download Jobs -------------------------------------

class DownloadRequest(BaseModel):
    url: str = Field(..., min_length=10, max_length=2048)

    @field_validator("url")
    @classmethod
    def _must_be_http(cls, v: str) -> str:
        v = v.strip()
        if not (v.startswith("http://") or v.startswith("https://")):
            raise ValueError("URL must start with http:// or https://")
        return v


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
    parent_id: uuid.UUID | None = None
    is_playlist: bool = False
    created_at: datetime
    completed_at: datetime | None


class DownloadJobList(BaseModel):
    jobs: list[DownloadJobOut]
    total: int


class DownloadSubmitResponse(BaseModel):
    """Response for download submission — works for both single tracks and playlists."""
    jobs: list[DownloadJobOut]
    is_playlist: bool = False
    track_count: int


class ArchiveRequest(BaseModel):
    """Request to bundle multiple completed jobs into a zip archive."""
    job_ids: list[uuid.UUID] = Field(..., min_length=1, max_length=50)
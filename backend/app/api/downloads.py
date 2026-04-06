import os
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database import get_db
from app.models import User, DownloadJob, JobStatus
from app.schemas import (
    DownloadRequest,
    DownloadJobOut,
    DownloadJobList,
    DownloadSubmitResponse,
)
from app.auth.jwt import get_current_user
from app.services.downloader import detect_source, extract_track_urls
from app.worker import task_download
from app.rate_limit import limiter

settings = get_settings()
router = APIRouter(prefix="/downloads", tags=["downloads"])


def _safe_filepath(filename: str) -> str:
    """Resolve a download filename to a safe absolute path within DOWNLOAD_DIR.

    Strips directory components to prevent path-traversal attacks.
    """
    safe_name = os.path.basename(filename)
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid filename")
    resolved = os.path.realpath(os.path.join(settings.DOWNLOAD_DIR, safe_name))
    if not resolved.startswith(os.path.realpath(settings.DOWNLOAD_DIR)):
        raise HTTPException(status_code=400, detail="Invalid filename")
    return resolved

# Hard limit on tracks per playlist to prevent abuse
MAX_PLAYLIST_TRACKS = 50


@router.post("", response_model=DownloadSubmitResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("15/minute")
async def submit_download(
    request: Request,
    body: DownloadRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Submit a URL for download. Playlists are split into individual track jobs."""
    # Validate source
    try:
        source = detect_source(body.url)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported URL. Currently only SoundCloud links are supported.",
        )

    # Extract individual track URLs (handles both single tracks and playlists)
    try:
        track_urls = extract_track_urls(body.url)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Could not extract tracks from URL: {str(exc)[:200]}",
        )

    is_playlist = len(track_urls) > 1

    if is_playlist and len(track_urls) > MAX_PLAYLIST_TRACKS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Playlist has {len(track_urls)} tracks, max is {MAX_PLAYLIST_TRACKS}.",
        )

    # For playlists, create a parent job first
    parent_job = None
    if is_playlist:
        parent_job = DownloadJob(
            user_id=user.id,
            url=body.url,
            source=source,
            status=JobStatus.COMPLETED,
            is_playlist=True,
            title=f"Playlist ({len(track_urls)} tracks)",
        )
        db.add(parent_job)
        await db.flush()  # Get the parent ID before creating children

    # Create one job per track
    jobs = []
    for track_url in track_urls:
        job = DownloadJob(
            user_id=user.id,
            url=track_url,
            source=source,
            status=JobStatus.PENDING,
            parent_id=parent_job.id if parent_job else None,
        )
        db.add(job)
        jobs.append(job)

    await db.commit()

    # Refresh all to get generated IDs
    for job in jobs:
        await db.refresh(job)
    if parent_job:
        await db.refresh(parent_job)

    # Dispatch each track to Celery
    for job in jobs:
        task_download.delay(str(job.id))

    return DownloadSubmitResponse(
        jobs=jobs,
        is_playlist=is_playlist,
        track_count=len(jobs),
    )


@router.get("", response_model=DownloadJobList)
async def list_downloads(
    skip: int = 0,
    limit: int = 50,
    status_filter: JobStatus | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """List the current user's download jobs (track jobs only, not playlist parents)."""
    query = select(DownloadJob).where(
        DownloadJob.user_id == user.id,
        DownloadJob.is_playlist == False,  # noqa: E712 — SQLAlchemy requires ==
    )
    count_query = select(func.count()).select_from(DownloadJob).where(
        DownloadJob.user_id == user.id,
        DownloadJob.is_playlist == False,  # noqa: E712
    )

    if status_filter:
        query = query.where(DownloadJob.status == status_filter)
        count_query = count_query.where(DownloadJob.status == status_filter)

    query = query.order_by(DownloadJob.created_at.desc()).offset(skip).limit(limit)

    result = await db.execute(query)
    jobs = result.scalars().all()

    count_result = await db.execute(count_query)
    total = count_result.scalar()

    return DownloadJobList(jobs=jobs, total=total)


@router.get("/{job_id}", response_model=DownloadJobOut)
async def get_download(
    job_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Get a specific download job."""
    result = await db.execute(
        select(DownloadJob).where(
            DownloadJob.id == job_id, DownloadJob.user_id == user.id
        )
    )
    job = result.scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="Download not found")
    return job


@router.get("/{job_id}/file")
async def download_file(
    job_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Download the actual file for a completed job."""
    result = await db.execute(
        select(DownloadJob).where(
            DownloadJob.id == job_id, DownloadJob.user_id == user.id
        )
    )
    job = result.scalar_one_or_none()

    if job is None:
        raise HTTPException(status_code=404, detail="Download not found")

    if job.status != JobStatus.COMPLETED:
        raise HTTPException(status_code=400, detail=f"Job is {job.status.value}")

    if not job.filename:
        raise HTTPException(status_code=404, detail="File not available")

    filepath = _safe_filepath(job.filename)
    if not os.path.exists(filepath):
        raise HTTPException(
            status_code=410,
            detail="File has been cleaned up. Please re-submit the download.",
        )

    return FileResponse(
        filepath,
        filename=os.path.basename(job.filename),
        media_type="application/octet-stream",
    )


@router.delete("/{job_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_download(
    job_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Delete a download job (and its file if it exists).
    Deleting a playlist parent also deletes all child track jobs.
    """
    result = await db.execute(
        select(DownloadJob).where(
            DownloadJob.id == job_id, DownloadJob.user_id == user.id
        )
    )
    job = result.scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="Download not found")

    # If this is a playlist parent, delete all child jobs first
    if job.is_playlist:
        children_result = await db.execute(
            select(DownloadJob).where(DownloadJob.parent_id == job.id)
        )
        children = children_result.scalars().all()
        for child in children:
            if child.filename:
                filepath = _safe_filepath(child.filename)
                if os.path.exists(filepath):
                    os.remove(filepath)
            await db.delete(child)

    # Clean up file if it exists (for track jobs)
    if job.filename:
        filepath = _safe_filepath(job.filename)
        if os.path.exists(filepath):
            os.remove(filepath)

    await db.delete(job)
    await db.commit()
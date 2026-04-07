import io
import os
import re
import zipfile
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database import get_db
from app.models import User, DownloadJob, JobStatus
from app.schemas import (
    ArchiveRequest,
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


_UUID_PREFIX = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_",
    re.IGNORECASE,
)


def _client_filename(disk_name: str) -> str:
    """Strip the leading UUID prefix from a disk filename for client-facing use.

    Disk files are stored as ``{uuid}_{yt-dlp title}.{ext}`` to guarantee
    uniqueness. The UUID is an internal implementation detail and should never
    be exposed in Content-Disposition headers or zip entry names.
    """
    return _UUID_PREFIX.sub("", os.path.basename(disk_name))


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
        filename=_client_filename(job.filename),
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


@router.post("/archive")
@limiter.limit("10/minute")
async def download_archive(
    request: Request,
    body: ArchiveRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Stream a zip archive containing the requested completed tracks.

    Security guarantees:
    - All job IDs are validated as UUIDs by Pydantic.
    - Every job is checked for ownership (user_id == current user).
    - Only COMPLETED jobs with a filename are included.
    - File paths are resolved through _safe_filepath() to prevent path traversal.
    - Archive is built in-memory; no temp files written to disk.
    """
    # Deduplicate while preserving order
    seen: set[UUID] = set()
    unique_ids: list[UUID] = []
    for jid in body.job_ids:
        if jid not in seen:
            seen.add(jid)
            unique_ids.append(jid)

    # Fetch all requested jobs in one query — ownership + status enforced in WHERE
    result = await db.execute(
        select(DownloadJob).where(
            DownloadJob.id.in_(unique_ids),
            DownloadJob.user_id == user.id,
            DownloadJob.status == JobStatus.COMPLETED,
            DownloadJob.is_playlist == False,  # noqa: E712
        )
    )
    jobs = result.scalars().all()

    if not jobs:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No completed tracks found for the given IDs.",
        )

    # Build the zip in memory
    buf = io.BytesIO()
    used_names: dict[str, int] = {}

    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_STORED) as zf:
        for job in jobs:
            if not job.filename:
                continue
            try:
                filepath = _safe_filepath(job.filename)
            except HTTPException:
                continue
            if not os.path.exists(filepath):
                continue  # Silently skip cleaned-up files

            entry_name = _client_filename(filepath)
            if entry_name in used_names:
                used_names[entry_name] += 1
                base, ext = os.path.splitext(entry_name)
                entry_name = f"{base} ({used_names[entry_name]}){ext}"
            else:
                used_names[entry_name] = 0

            zf.write(filepath, arcname=entry_name)

    if buf.tell() == 0:
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail="None of the requested files are available on disk. They may have been cleaned up.",
        )

    buf.seek(0)

    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="x2dl-archive.zip"'},
    )
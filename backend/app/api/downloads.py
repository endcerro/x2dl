import os
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database import get_db
from app.models import User, DownloadJob, JobStatus
from app.schemas import DownloadRequest, DownloadJobOut, DownloadJobList
from app.auth.jwt import get_current_user
from app.services.downloader import detect_source
from app.worker import task_download

settings = get_settings()
router = APIRouter(prefix="/downloads", tags=["downloads"])


@router.post("", response_model=DownloadJobOut, status_code=status.HTTP_201_CREATED)
async def submit_download(
    body: DownloadRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Submit a URL for download."""
    # Detect source
    try:
        source = detect_source(body.url)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported URL. Currently only SoundCloud links are supported.",
        )

    # Create job
    job = DownloadJob(
        user_id=user.id,
        url=body.url,
        source=source,
        status=JobStatus.PENDING,
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)

    # Dispatch to Celery
    task_download.delay(str(job.id))

    return job


@router.get("", response_model=DownloadJobList)
async def list_downloads(
    skip: int = 0,
    limit: int = 50,
    status_filter: JobStatus | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """List the current user's download jobs."""
    query = select(DownloadJob).where(DownloadJob.user_id == user.id)
    count_query = select(func.count()).select_from(DownloadJob).where(
        DownloadJob.user_id == user.id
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

    filepath = os.path.join(settings.DOWNLOAD_DIR, job.filename)
    if not os.path.exists(filepath):
        raise HTTPException(
            status_code=410,
            detail="File has been cleaned up. Please re-submit the download.",
        )

    return FileResponse(
        filepath,
        filename=job.filename,
        media_type="application/octet-stream",
    )


@router.delete("/{job_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_download(
    job_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Delete a download job (and its file if it exists)."""
    result = await db.execute(
        select(DownloadJob).where(
            DownloadJob.id == job_id, DownloadJob.user_id == user.id
        )
    )
    job = result.scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="Download not found")

    # Clean up file if it exists
    if job.filename:
        filepath = os.path.join(settings.DOWNLOAD_DIR, job.filename)
        if os.path.exists(filepath):
            os.remove(filepath)

    await db.delete(job)
    await db.commit()

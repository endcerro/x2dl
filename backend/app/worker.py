"""Celery app — async task workers for downloads + scheduled cleanup."""

import os
from datetime import datetime, timezone

from celery import Celery
from celery.schedules import crontab
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings
from app.models import DownloadJob, JobStatus
from app.services.downloader import get_handler
from app.services.cleanup import cleanup_old_downloads

settings = get_settings()

celery_app = Celery("x2dl", broker=settings.REDIS_URL, backend=settings.REDIS_URL)

celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
    beat_schedule={
        "cleanup-old-downloads": {
            "task": "app.worker.task_cleanup",
            "schedule": crontab(hour=4, minute=0),  # Daily at 4 AM UTC
        },
    },
)

# Sync engine for Celery tasks (Celery workers are sync)
sync_engine = create_engine(settings.DATABASE_URL)
SyncSession = sessionmaker(sync_engine)


@celery_app.task(name="app.worker.task_download", bind=True, max_retries=2)
def task_download(self, job_id: str):
    """Download a track for a given job."""
    with SyncSession() as db:
        job = db.get(DownloadJob, job_id)
        if job is None:
            return {"error": "Job not found"}

        # Mark as downloading
        job.status = JobStatus.DOWNLOADING
        db.commit()

        try:
            handler = get_handler(job.source)
            os.makedirs(settings.DOWNLOAD_DIR, exist_ok=True)

            result = handler.download(
                url=job.url,
                dest_dir=settings.DOWNLOAD_DIR,
                job_id=str(job.id),
            )

            job.status = JobStatus.COMPLETED
            job.title = result.title
            job.artist = result.artist
            job.filename = result.filename
            job.file_size = result.file_size
            job.completed_at = datetime.now(timezone.utc)
            db.commit()

            # Future: conversion step would be triggered here
            # if job.output_format:
            #     task_convert.delay(str(job.id))

            return {"status": "completed", "title": result.title}

        except Exception as exc:
            job.status = JobStatus.FAILED
            job.error_message = str(exc)[:1000]
            db.commit()

            # Retry on transient errors
            if self.request.retries < self.max_retries:
                raise self.retry(exc=exc, countdown=30 * (self.request.retries + 1))

            return {"status": "failed", "error": str(exc)}


@celery_app.task(name="app.worker.task_cleanup")
def task_cleanup():
    """Purge old download files from disk."""
    removed = cleanup_old_downloads()
    return {"removed": removed}

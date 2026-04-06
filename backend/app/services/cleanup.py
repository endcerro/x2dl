"""Daily cleanup of expired download files."""

import os
import time

from app.config import get_settings


def cleanup_old_downloads():
    """Remove files older than CLEANUP_MAX_AGE_HOURS from the download directory."""
    settings = get_settings()
    download_dir = settings.DOWNLOAD_DIR
    max_age_seconds = settings.CLEANUP_MAX_AGE_HOURS * 3600
    now = time.time()
    removed = 0

    if not os.path.exists(download_dir):
        return removed

    for filename in os.listdir(download_dir):
        filepath = os.path.join(download_dir, filename)
        if os.path.isfile(filepath):
            file_age = now - os.path.getmtime(filepath)
            if file_age > max_age_seconds:
                os.remove(filepath)
                removed += 1

    return removed

"""
Download service — source-agnostic abstraction over yt-dlp.

Each source gets its own handler class. The pipeline is:
  1. detect_source(url) → SourceType
  2. handler.download(url, dest_dir) → metadata dict
  3. (future) convert step would go here

Adding a new source = adding a handler + registering it in HANDLERS.
"""

import os
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass

import yt_dlp

from app.models import SourceType


@dataclass
class DownloadResult:
    title: str
    artist: str | None
    filename: str
    file_size: int


class SourceHandler(ABC):
    """Base class for source-specific download logic."""

    @abstractmethod
    def match(self, url: str) -> bool:
        """Return True if this handler can process the given URL."""
        ...

    @abstractmethod
    def download(self, url: str, dest_dir: str, job_id: str) -> DownloadResult:
        """Download the track and return metadata."""
        ...


class SoundCloudHandler(SourceHandler):
    URL_PATTERN = re.compile(r"https?://(www\.)?soundcloud\.com/.+/.+")

    def match(self, url: str) -> bool:
        return bool(self.URL_PATTERN.match(url))

    def download(self, url: str, dest_dir: str, job_id: str) -> DownloadResult:
        output_template = os.path.join(dest_dir, f"{job_id}_%(title)s.%(ext)s")

        ydl_opts = {
            "format": "bestaudio/best",
            "outtmpl": output_template,
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "writethumbnail" : True,
            "postprocessors": [
                {
                    "key": "EmbedThumbnail",
                }
            ]
            # No postprocessors — raw file, conversion comes later
        }

        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)

        # Find the actual downloaded file
        filename = ydl.prepare_filename(info)
        # yt-dlp might change extension; find the real file
        base = os.path.splitext(filename)[0]
        actual_file = None
        for f in os.listdir(dest_dir):
            if f.startswith(os.path.basename(base)):
                actual_file = f
                break

        if actual_file is None:
            raise RuntimeError("Download completed but file not found on disk")

        filepath = os.path.join(dest_dir, actual_file)
        file_size = os.path.getsize(filepath)

        return DownloadResult(
            title=info.get("title", "Unknown"),
            artist=info.get("uploader", info.get("artist")),
            filename=actual_file,
            file_size=file_size,
        )


# ── Handler registry ──────────────────────────────────
# Order matters — first match wins

HANDLERS: list[tuple[SourceType, SourceHandler]] = [
    (SourceType.SOUNDCLOUD, SoundCloudHandler()),
    # (SourceType.YOUTUBE, YouTubeHandler()),
    # (SourceType.BANDCAMP, BandcampHandler()),
]


def detect_source(url: str) -> SourceType:
    """Detect which source a URL belongs to."""
    for source_type, handler in HANDLERS:
        if handler.match(url):
            return source_type
    raise ValueError(f"Unsupported URL: {url}")


def get_handler(source: SourceType) -> SourceHandler:
    """Get the handler for a given source type."""
    for source_type, handler in HANDLERS:
        if source_type == source:
            return handler
    raise ValueError(f"No handler for source: {source}")

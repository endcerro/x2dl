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

    def extract_track_urls(self, url: str) -> list[str]:
        """Extract individual track URLs from a URL (playlist or single track).

        Returns a list of track URLs. For a single track, returns [url].
        For a playlist, returns each track's URL.
        Subclasses can override for source-specific logic.
        """
        ydl_opts = {
            "quiet": True,
            "no_warnings": True,
            "extract_flat": True,  # Don't download, just get metadata
            "noplaylist": False,   # Allow playlist expansion for extraction
        }
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)

        if info is None:
            raise ValueError(f"Could not extract info from URL: {url}")

        # If it's a playlist, return individual track URLs
        if info.get("_type") == "playlist" and "entries" in info:
            track_urls = []
            for entry in info["entries"]:
                if entry is None:
                    continue
                track_url = entry.get("url") or entry.get("webpage_url")
                if track_url:
                    track_urls.append(track_url)
            if not track_urls:
                raise ValueError("Playlist is empty or could not extract track URLs")
            return track_urls

        # Single track — return the original URL
        return [url]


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

        # Find the actual downloaded file (exclude thumbnails)
        filename = ydl.prepare_filename(info)
        base = os.path.splitext(filename)[0]
        base_name = os.path.basename(base)
        actual_file = None
        for f in os.listdir(dest_dir):
            if not f.startswith(base_name):
                continue
            # Skip thumbnail files written by writethumbnail
            if f.lower().endswith((".jpg", ".jpeg", ".png", ".webp")):
                continue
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


def extract_track_urls(url: str) -> list[str]:
    """Extract individual track URLs from any supported URL.

    Detects the source, then uses its handler to expand playlists.
    Returns a list of individual track URLs.
    """
    source = detect_source(url)
    handler = get_handler(source)
    return handler.extract_track_urls(url)
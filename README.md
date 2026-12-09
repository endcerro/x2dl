# x2dl

Download tracks from SoundCloud (and more, soon) — built for DJs.

## Quick Start

```bash
# 1. Clone and configure
cp .env.example .env
# Edit .env — change SECRET_KEY at minimum

# 2. Start everything
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build

# 3. Create your first user
curl -X POST http://localhost:8000/api/admin/users \
  -H "X-Admin-Secret: x2dl-admin-bootstrap" \
  -H "Content-Type: application/json" \
  -d '{"username": "dj", "password": "at-least-12-chars"}'

# 4. Open the app
open http://localhost:3000
```

## Architecture

| Service    | Port | Description                    |
|------------|------|--------------------------------|
| frontend   | 3000 | React (Vite) UI                |
| backend    | 8000 | FastAPI REST API               |
| worker     | —    | Celery worker (yt-dlp jobs)    |
| beat       | —    | Celery Beat (daily cleanup)    |
| db         | 5432 | PostgreSQL 16                  |
| redis      | 6379 | Redis (broker + result store)  |

## Adding Users

No self-registration by design. Seed users via the admin endpoint:

```bash
curl -X POST http://localhost:8000/api/admin/users \
  -H "X-Admin-Secret: x2dl-admin-bootstrap" \
  -H "Content-Type: application/json" \
  -d '{"username": "friend_name", "password": "at-least-12-chars"}'
```

## File Cleanup

Downloaded files are automatically purged every 24 hours (runs at 4 AM UTC via Celery Beat). Adjust `CLEANUP_MAX_AGE_HOURS` in `.env`.

## Roadmap

- [ ] YouTube support
- [ ] Bandcamp support
- [ ] Format conversion (MP3 320, WAV, AIFF)
- [ ] Bulk playlist downloads
- [ ] Invite system

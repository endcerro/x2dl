from pydantic_settings import BaseSettings
from functools import lru_cache


class Settings(BaseSettings):
    DATABASE_URL: str = "postgresql://root:root@db:5432/x2dl"
    REDIS_URL: str = "redis://redis:6379/0"

    SECRET_KEY: str = "change-me-to-a-random-secret-in-production"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    DOWNLOAD_DIR: str = "/data/downloads"
    CLEANUP_MAX_AGE_HOURS: int = 24

    BACKEND_URL: str = "http://localhost:8000"

    class Config:
        env_file = ".env"


@lru_cache
def get_settings() -> Settings:
    return Settings()

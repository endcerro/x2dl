import warnings
from pydantic_settings import BaseSettings
from pydantic import model_validator
from functools import lru_cache


_INSECURE_DEFAULT_KEY = "change-me-to-a-random-secret-in-production"
_INSECURE_DEFAULT_ADMIN = "x2dl-admin-bootstrap"


class Settings(BaseSettings):
    # -- Environment ---------------------------------------
    ENV: str = "development"  # "development" | "production"

    # -- Database / Redis ----------------------------------
    DATABASE_URL: str = "postgresql://root:root@db:5432/x2dl"
    REDIS_URL: str = "redis://redis:6379/0"

    # -- Auth ----------------------------------------------
    SECRET_KEY: str = _INSECURE_DEFAULT_KEY
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    # -- Admin bootstrap -----------------------------------
    ADMIN_SECRET: str = _INSECURE_DEFAULT_ADMIN

    # -- Downloads -----------------------------------------
    DOWNLOAD_DIR: str = "/data/downloads"
    CLEANUP_MAX_AGE_HOURS: int = 24

    # -- Networking ----------------------------------------
    BACKEND_URL: str = "http://localhost:8000"
    ALLOWED_ORIGINS: str = "http://localhost:3000,http://localhost:5173"

    @property
    def is_production(self) -> bool:
        return self.ENV.lower() == "production"

    @property
    def cors_origins(self) -> list[str]:
        """Parse comma-separated ALLOWED_ORIGINS into a list."""
        return [o.strip() for o in self.ALLOWED_ORIGINS.split(",") if o.strip()]

    @model_validator(mode="after")
    def _validate_production_secrets(self):
        """Refuse to start in production with insecure defaults."""
        if self.is_production:
            if self.SECRET_KEY == _INSECURE_DEFAULT_KEY:
                raise ValueError(
                    "SECRET_KEY must be set to a strong random value in production. "
                    'Generate one with: python -c "import secrets; print(secrets.token_urlsafe(64))"'
                )
            if self.ADMIN_SECRET == _INSECURE_DEFAULT_ADMIN:
                raise ValueError(
                    "ADMIN_SECRET must be changed from the default in production."
                )
            if "root:root" in self.DATABASE_URL:
                raise ValueError(
                    "DATABASE_URL still uses default credentials — change them for production."
                )
        else:
            # Warn in development so devs know they're on insecure defaults
            if self.SECRET_KEY == _INSECURE_DEFAULT_KEY:
                warnings.warn(
                    "Running with default SECRET_KEY — acceptable for local dev only.",
                    stacklevel=2,
                )
        return self

    class Config:
        env_file = ".env"


@lru_cache
def get_settings() -> Settings:
    return Settings()
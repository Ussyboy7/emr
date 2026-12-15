"""Django settings for the EMR backend project."""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path
import os
from urllib.parse import quote

from dotenv import load_dotenv


# ---------------------------------------------------------------------------
# Paths & Environment Loading
# ---------------------------------------------------------------------------

BASE_DIR = Path(__file__).resolve().parent.parent

DJANGO_ENV = os.environ.get("DJANGO_ENV", "local")
IS_LOCAL_ENV = DJANGO_ENV == "local"
IS_STRICT_ENV = not IS_LOCAL_ENV
# Try env/ directory first (for docker-compose setups)
env_file = BASE_DIR / "env" / f"{DJANGO_ENV}.env"

if env_file.exists():
    load_dotenv(env_file)
else:
    # Keep local dev ergonomic, but fail fast in non-local environments.
    if IS_LOCAL_ENV:
        fallback_env = BASE_DIR / f".env.{DJANGO_ENV}"
        if fallback_env.exists():
            load_dotenv(fallback_env)
        else:
            final_fallback = BASE_DIR / ".env"
            if final_fallback.exists():
                load_dotenv(final_fallback)
    elif not os.getenv("DJANGO_SECRET_KEY"):
        # Docker Compose `env_file` injects variables without mounting the file
        # at /app/env/ (see backend/.dockerignore). Accept injected runtime env.
        raise RuntimeError(
            f"Expected environment file not found: {env_file}. "
            "Refusing to use implicit .env fallbacks outside local."
        )


def getenv_strict(name: str, default: str | None = None) -> str:
    value = os.getenv(name)
    if value is not None and value != "":
        return value
    if default is not None and not IS_STRICT_ENV:
        return default
    raise RuntimeError(
        f"Missing required environment variable: {name} "
        f"(DJANGO_ENV={DJANGO_ENV!r})."
    )


# ---------------------------------------------------------------------------
# Core Settings
# ---------------------------------------------------------------------------

SECRET_KEY = getenv_strict("DJANGO_SECRET_KEY", "changeme-in-production")
DEBUG = os.getenv("DJANGO_DEBUG", "True").lower() == "true"

ALLOWED_HOSTS = [
    host.strip()
    for host in getenv_strict(
        "ALLOWED_HOSTS", "localhost,127.0.0.1,emr.npa.local,172.16.0.32"
    ).split(
        ","
    )
    if host.strip()
]

CSRF_TRUSTED_ORIGINS = [
    origin.strip()
    for origin in getenv_strict(
        "CSRF_TRUSTED_ORIGINS",
        "http://localhost:8001,http://127.0.0.1:8001,http://localhost:3001,http://127.0.0.1:3001,http://emr.npa.local,https://emr.npa.local,http://172.16.0.32",
    ).split(",")
    if origin.strip()
]


# ---------------------------------------------------------------------------
# Applications
# ---------------------------------------------------------------------------

DJANGO_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "django.contrib.postgres",
]

THIRD_PARTY_APPS = [
    "rest_framework",
    "rest_framework_simplejwt",
    "rest_framework_simplejwt.token_blacklist",
    "django_filters",
    "corsheaders",
    "channels",
    "drf_spectacular",
]

LOCAL_APPS = [
    "common",
    "accounts",
    "organization",
    "support",
    "patients",
    "laboratory",
    "pharmacy",
    "radiology",
    "physiotherapy",
    "eyecare",
    "consultation",
    "nursing",
    "wards",
    "audit",
    "notifications.apps.NotificationsConfig",
    "permissions",
    "dashboard",
    "reports",
    "analytics",
    "appointments",
    "hr",
]

INSTALLED_APPS = DJANGO_APPS + THIRD_PARTY_APPS + LOCAL_APPS


# ---------------------------------------------------------------------------
# Middleware & URL Configuration
# ---------------------------------------------------------------------------

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    # Annotates responses served under the legacy /api/ alias with
    # RFC 8594 deprecation headers. See common/middleware.py.
    "common.middleware.LegacyApiDeprecationMiddleware",
    # Records per-minute response time + 5xx counts in the cache for
    # the admin dashboard Performance Metrics card. Must come AFTER any
    # middleware that does request work we want included in the timing
    # (auth, deprecation header), but BEFORE any debug-only profilers.
    "common.middleware.ApiTimingMiddleware",
]

# Target removal date for the un-versioned /api/ URL alias. Emitted on every
# legacy response via the `Sunset` header so clients can programmatically
# detect the deadline. Override in env to shift the date without a code change.
LEGACY_API_SUNSET_DATE = os.getenv(
    "LEGACY_API_SUNSET_DATE",
    "Wed, 31 Dec 2025 23:59:59 GMT",
)

ROOT_URLCONF = "emr_backend.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "emr_backend.wsgi.application"
ASGI_APPLICATION = "emr_backend.asgi.application"


# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": getenv_strict("DB_NAME", "emr_db"),
        "USER": getenv_strict("DB_USER", "emr_user"),
        "PASSWORD": getenv_strict("DB_PASSWORD", "emr_password"),
        "HOST": getenv_strict("DB_HOST", "localhost"),
        "PORT": getenv_strict("DB_PORT", "5432"),
        # Daphne/ASGI can serve concurrent requests from one process. Persistent
        # connections multiply across request execution contexts and can exhaust
        # PostgreSQL; opt into persistence explicitly when a pooler is present.
        "CONN_MAX_AGE": int(
            os.getenv("DB_CONN_MAX_AGE", "0" if os.getenv("DJANGO_ENV") == "prod" else "60")
        ),
        "OPTIONS": {
            "connect_timeout": int(os.getenv("DB_CONNECT_TIMEOUT", "5")),
        },
    }
}


# ---------------------------------------------------------------------------
# Authentication & Authorization
# ---------------------------------------------------------------------------

AUTH_USER_MODEL = "accounts.User"

AUTH_PASSWORD_VALIDATORS = [
    {
        "NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"
    },
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]


# ---------------------------------------------------------------------------
# Internationalization
# ---------------------------------------------------------------------------

LANGUAGE_CODE = "en-us"
TIME_ZONE = os.getenv("TIME_ZONE", "Africa/Lagos")
USE_I18N = True
USE_TZ = True


# ---------------------------------------------------------------------------
# Static & Media Files
# ---------------------------------------------------------------------------

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"

MEDIA_URL = "/media/"
MEDIA_ROOT = BASE_DIR / "media"

# OpenAPI Swagger/ReDoc — off in production unless explicitly enabled.
ENABLE_API_DOCS = os.getenv("ENABLE_API_DOCS", "").lower() == "true"

# Deprecated: public media serving removed; use /api/v1/common/media/ instead.
SERVE_MEDIA = os.getenv("SERVE_MEDIA", "").lower() == "true"


# ---------------------------------------------------------------------------
# Django REST Framework & OpenAPI
# ---------------------------------------------------------------------------

REST_FRAMEWORK = {
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
        "permissions.drf_permissions.ApiPageAccessPermission",
    ],
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "accounts.authentication.JWTAuthenticationWithActivity"
    ],
    "DEFAULT_FILTER_BACKENDS": [
        "django_filters.rest_framework.DjangoFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ],
    # Enable `page_size` query param consistently across endpoints.
    "DEFAULT_PAGINATION_CLASS": "common.pagination.StandardPageNumberPagination",
    "PAGE_SIZE": int(os.getenv("PAGINATION_PAGE_SIZE", "50")),
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    # --- Throttling ---------------------------------------------------------
    # Baseline protection against brute-force and scraping. Views that need a
    # dedicated bucket (login, token refresh, file upload, etc.) should set
    # ``throttle_classes = [ScopedRateThrottle]`` and declare a
    # ``throttle_scope`` matching one of the keys in DEFAULT_THROTTLE_RATES.
    "DEFAULT_THROTTLE_CLASSES": [
        "rest_framework.throttling.AnonRateThrottle",
        "rest_framework.throttling.UserRateThrottle",
        "rest_framework.throttling.ScopedRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        # Global baselines.
        "anon": os.getenv("THROTTLE_ANON", "30/min"),
        "user": os.getenv("THROTTLE_USER", "1000/min"),
        # Scoped buckets — attach via ``throttle_scope`` on the view.
        "auth_login": os.getenv("THROTTLE_AUTH_LOGIN", "10/min"),
        "auth_refresh": os.getenv("THROTTLE_AUTH_REFRESH", "30/min"),
        "auth_password_reset": os.getenv("THROTTLE_AUTH_PW_RESET", "5/hour"),
        "file_upload": os.getenv("THROTTLE_FILE_UPLOAD", "60/hour"),
        "reports_export": os.getenv("THROTTLE_REPORTS_EXPORT", "30/hour"),
        "support_ticket": os.getenv("THROTTLE_SUPPORT_TICKET", "10/hour"),
        # High limit: frontend batches warnings/errors every 2s per tab, and
        # unauthenticated requests share one bucket per IP (hospital NAT).
        "client_logs": os.getenv("THROTTLE_CLIENT_LOGS", "3000/min"),
    },
}

# Help desk notification target for support tickets (audit log is always written).
EMR_SUPPORT_EMAIL = os.getenv("EMR_SUPPORT_EMAIL", "emr-support@nigerianports.gov.ng")
EMR_SUPPORT_PHONE = os.getenv("EMR_SUPPORT_PHONE", "Contact your site IT desk for the helpdesk extension")

SPECTACULAR_SETTINGS = {
    "TITLE": "NPA EMR API",
    "DESCRIPTION": (
        "REST API for the NPA Electronic Medical Records platform. "
        "Authenticate with JWT; module access is enforced via role page permissions."
    ),
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "TAGS": [
        {"name": "Authentication", "description": "Login, token refresh, logout"},
        {"name": "Accounts", "description": "Users and system roles"},
        {"name": "Organization", "description": "Clinics, departments, rooms, configuration"},
        {"name": "Patients", "description": "Patient registration and demographics"},
        {"name": "Visits", "description": "Patient visits and workflow"},
        {"name": "Vitals", "description": "Vital sign recordings"},
        {"name": "Appointments", "description": "Scheduling and slots"},
        {"name": "Consultation", "description": "Sessions, queues, diagnoses, referrals"},
        {"name": "Nursing", "description": "Orders and procedures"},
        {"name": "Wards", "description": "Wards, beds, admissions"},
        {"name": "Laboratory", "description": "Lab orders, tests, results"},
        {"name": "Pharmacy", "description": "Prescriptions, inventory, dispensing"},
        {"name": "Radiology", "description": "Imaging orders and studies"},
        {"name": "Permissions", "description": "Roles and user-role assignments"},
        {"name": "Audit", "description": "Activity and security audit log"},
        {"name": "Notifications", "description": "User notifications and preferences"},
        {"name": "HR", "description": "Annual check-up compliance"},
        {"name": "Physiotherapy", "description": "Physio orders, sessions, templates"},
        {"name": "Eyecare", "description": "Eye clinic orders and sessions"},
        {"name": "Reports", "description": "Operational and clinical reports"},
        {"name": "Dashboard", "description": "Dashboard aggregates and statistics"},
        {"name": "Common", "description": "Uploads, export, metrics, system health"},
        {"name": "Analytics", "description": "Module analytics summaries"},
    ],
    "ENUM_NAME_OVERRIDES": {
        "LabTestStatusEnum": "laboratory.models.LabTest.STATUS_CHOICES",
        "PhysioOrderStatusEnum": "physiotherapy.models.PhysioOrder.STATUS_CHOICES",
        "PhysioSessionStatusEnum": "physiotherapy.models.PhysioSession.STATUS_CHOICES",
        "AppointmentStatusEnum": "appointments.models.Appointment.STATUS_CHOICES",
        "RoomStatusEnum": "organization.models.Room.STATUS_CHOICES",
        "LabOrderPriorityEnum": "laboratory.models.LabOrder.PRIORITY_CHOICES",
        "NotificationPriorityEnum": "notifications.models.Notification.PRIORITY_CHOICES",
        "NursingOrderPriorityEnum": "nursing.models.NursingOrder.PRIORITY_CHOICES",
        "RadiologyReportPriorityEnum": "radiology.models.RadiologyReport.PRIORITY_CHOICES",
        "PatientCategoryEnum": "patients.models.Patient.CATEGORY_CHOICES",
    },
}


# ---------------------------------------------------------------------------
# CORS & Security
# ---------------------------------------------------------------------------

CORS_ALLOWED_ORIGINS = [
    origin.strip()
    for origin in getenv_strict(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:3001,http://127.0.0.1:3001,http://emr.npa.local,https://emr.npa.local,http://172.16.0.32",
    ).split(",")
    if origin.strip()
]
CORS_ALLOW_CREDENTIALS = True


# ---------------------------------------------------------------------------
# JWT
# ---------------------------------------------------------------------------

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(
        minutes=int(os.getenv("JWT_ACCESS_MINUTES", "60"))
    ),
    "REFRESH_TOKEN_LIFETIME": (
        timedelta(days=int(os.getenv("JWT_REFRESH_DAYS")))
        if os.getenv("JWT_REFRESH_DAYS")
        else timedelta(minutes=int(os.getenv("JWT_REFRESH_MINUTES")))
        if os.getenv("JWT_REFRESH_MINUTES")
        else timedelta(hours=int(os.getenv("JWT_REFRESH_HOURS", "8")))
    ),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
    "ALGORITHM": os.getenv("JWT_ALGORITHM", "HS256"),
    "SIGNING_KEY": SECRET_KEY,
    "AUTH_HEADER_TYPES": ("Bearer",),
}


# ---------------------------------------------------------------------------
# Redis resolution
# ---------------------------------------------------------------------------
# Redis is shared by Channels and Celery. In ``local`` we default to
# ``localhost`` so bare-metal dev works without containers. In every other
# environment ``REDIS_HOST`` MUST be set explicitly — there is no useful
# default in staging/prod and falling back to ``localhost`` historically
# masked misconfigurations (the app appeared healthy but WebSockets and
# Celery talked to a non-existent broker).

REDIS_HOST = getenv_strict("REDIS_HOST", "localhost")
REDIS_PORT = getenv_strict("REDIS_PORT", "6379")
REDIS_PASSWORD = os.getenv("REDIS_PASSWORD") or None


# ---------------------------------------------------------------------------
# Channels
# ---------------------------------------------------------------------------

USE_REDIS_CHANNEL_LAYER = os.getenv("USE_REDIS_CHANNEL_LAYER", "").lower() == "true"

# In local dev, default to in-memory channel layer so WebSockets work without Redis.
# In staging/production, Redis should be enabled via USE_REDIS_CHANNEL_LAYER=true.
if DJANGO_ENV == "local" and not USE_REDIS_CHANNEL_LAYER:
    CHANNEL_LAYERS = {
        "default": {
            "BACKEND": "channels.layers.InMemoryChannelLayer",
        }
    }
else:
    CHANNEL_LAYERS = {
        "default": {
            "BACKEND": "channels_redis.core.RedisChannelLayer",
            "CONFIG": {
                "hosts": [
                    {
                        "address": f"redis://{REDIS_HOST}:{REDIS_PORT}/0",
                        "password": REDIS_PASSWORD,
                        # channels_redis defaults to a pool of 10 connections.
                        # Each open notifications WebSocket holds one connection
                        # while waiting for messages, so the pool must exceed
                        # the number of open tabs/users. At 50 the pool filled
                        # up and every new group_add raised MaxConnectionsError.
                        # Redis allows 10000 clients by default. Passed through
                        # create_pool to ConnectionPool.from_url (host-level
                        # kwarg).
                        "max_connections": 500,
                        # channels_redis blocks on a Redis BZPOPMIN with a 5s
                        # timeout while receiving; redis-py 8.x defaults
                        # socket_timeout to 5s too, so the client read times
                        # out before the blocking pop returns, dropping the
                        # WebSocket consumer (and, under reconnect storms,
                        # exhausting nginx/daphne FDs → 500s). Keep the socket
                        # timeout comfortably above the blocking read so the
                        # BZPOPMIN can complete. Passed through create_pool to
                        # ConnectionPool.from_url.
                        "socket_timeout": 30,
                    }
                ]
            },
        }
    }


# ---------------------------------------------------------------------------
# Celery Configuration
# ---------------------------------------------------------------------------


def _default_celery_redis_url(db_index: str = "0") -> str:
    """Build a Redis URL for Celery; include password when REDIS_PASSWORD is set (staging/prod)."""
    password = (REDIS_PASSWORD or "").strip()
    if password:
        safe_pw = quote(password, safe="")
        return f"redis://:{safe_pw}@{REDIS_HOST}:{REDIS_PORT}/{db_index}"
    return f"redis://{REDIS_HOST}:{REDIS_PORT}/{db_index}"


CELERY_BROKER_URL = os.getenv("CELERY_BROKER_URL", _default_celery_redis_url("0"))
CELERY_RESULT_BACKEND = os.getenv(
    "CELERY_RESULT_BACKEND", _default_celery_redis_url("0")
)
CELERY_ACCEPT_CONTENT = ["json"]
CELERY_TASK_SERIALIZER = "json"
CELERY_RESULT_SERIALIZER = "json"
CELERY_TIMEZONE = os.getenv("TIME_ZONE", "UTC")
CELERY_TASK_TRACK_STARTED = True
CELERY_TASK_TIME_LIMIT = 30 * 60  # 30 minutes
CELERY_TASK_SOFT_TIME_LIMIT = 25 * 60  # 25 minutes

CELERY_BEAT_SCHEDULE = {
    "annual_checkup_reminders_daily": {
        "task": "hr.tasks.send_annual_checkup_reminders_task",
        "schedule": 60 * 60 * 24,  # daily
    },
}


# ---------------------------------------------------------------------------
# Cache (Redis) — dashboard stats, metrics snapshots
# ---------------------------------------------------------------------------

def _cache_redis_url(db_index: str = "1") -> str:
    password = (REDIS_PASSWORD or "").strip()
    if password:
        safe_pw = quote(password, safe="")
        return f"redis://:{safe_pw}@{REDIS_HOST}:{REDIS_PORT}/{db_index}"
    return f"redis://{REDIS_HOST}:{REDIS_PORT}/{db_index}"


if DJANGO_ENV == "local" and not USE_REDIS_CHANNEL_LAYER:
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
            "LOCATION": "emr-default",
        }
    }
else:
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": os.getenv("CACHE_REDIS_URL", _cache_redis_url("1")),
        }
    }


# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO")

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "verbose": {
            "format": "{levelname} {asctime} {name} {message}",
            "style": "{",
        }
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "formatter": "verbose",
        },
    },
    "root": {
        "handlers": ["console"],
        "level": LOG_LEVEL,
    },
}


# ---------------------------------------------------------------------------
# Defaults
# ---------------------------------------------------------------------------

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# Application URLs
FRONTEND_BASE_URL = os.getenv("FRONTEND_BASE_URL", "http://localhost:3001")

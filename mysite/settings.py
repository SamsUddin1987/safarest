
from pathlib import Path
import os
import dj_database_url

# =====================================================
# BASE DIRECTORY
# =====================================================

BASE_DIR = Path(__file__).resolve().parent.parent


# =====================================================
# ODA FILE CONVERTER
# =====================================================

ODA_CONVERTER_PATH = os.environ.get(
    "ODA_CONVERTER_PATH",
    r"C:\Program Files\ODA\ODAFileConverter\ODAFileConverter.exe"
)


# =====================================================
# SECURITY AND ENVIRONMENT
# =====================================================

SECRET_KEY = os.environ.get(
    "SECRET_KEY",
    "p$jkd_)tit@-=1o1*u+wb=y5a-nxj2m@52e5pk^uy_flp1)x54"
)

DEBUG = os.environ.get("DEBUG", "True").lower() == "true"

ALLOWED_HOSTS = [
    "localhost",
    "127.0.0.1",
    ".vercel.app",
]

# Vercel terminates HTTPS at its edge and forwards the original scheme.
# Django must recognise that forwarded scheme for CSRF Origin validation.
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

# Keep the production site origin trusted for Django CSRF checks. Additional
# preview/custom origins can be supplied through the environment variable.
_csrf_origins = {
    "https://safarest-samsuddin.vercel.app",
}
_csrf_origins.update(
    origin.strip().rstrip("/")
    for origin in os.environ.get("CSRF_TRUSTED_ORIGINS", "").split(",")
    if origin.strip()
)
_vercel_url = os.environ.get("VERCEL_URL", "").strip()
if _vercel_url:
    _csrf_origins.add(
        _vercel_url if _vercel_url.startswith("https://") else f"https://{_vercel_url}"
    )
_vercel_production_url = os.environ.get("VERCEL_PROJECT_PRODUCTION_URL", "").strip()
if _vercel_production_url:
    _csrf_origins.add(
        _vercel_production_url
        if _vercel_production_url.startswith("https://")
        else f"https://{_vercel_production_url}"
    )
CSRF_TRUSTED_ORIGINS = sorted(_csrf_origins)

# Secure cookies on production HTTPS; local DEBUG development remains usable.
CSRF_COOKIE_SECURE = not DEBUG
SESSION_COOKIE_SECURE = not DEBUG


# =====================================================
# APPLICATIONS
# =====================================================

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "home.intelligence.apps.IntelligenceConfig",

    "home",
]


# =====================================================
# MIDDLEWARE
# =====================================================

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]


# =====================================================
# URL AND WSGI CONFIGURATION
# =====================================================

ROOT_URLCONF = "mysite.urls"

WSGI_APPLICATION = "mysite.wsgi.application"


# =====================================================
# TEMPLATES
# =====================================================

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",

        "DIRS": [],

        "APP_DIRS": True,

        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]


# =====================================================
# DATABASE
# =====================================================

DATABASE_URL = os.environ.get("DATABASE_URL")

if DATABASE_URL:
    DATABASES = {
        "default": dj_database_url.parse(
            DATABASE_URL,
            conn_max_age=600,
        )
    }

else:
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": BASE_DIR / "db.sqlite3",
        }
    }


# =====================================================
# PASSWORD VALIDATION
# =====================================================

AUTH_PASSWORD_VALIDATORS = [
    {
        "NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator",
    },
    {
        "NAME": "django.contrib.auth.password_validation.MinimumLengthValidator",
    },
    {
        "NAME": "django.contrib.auth.password_validation.CommonPasswordValidator",
    },
    {
        "NAME": "django.contrib.auth.password_validation.NumericPasswordValidator",
    },
]


# =====================================================
# INTERNATIONALIZATION
# =====================================================

LANGUAGE_CODE = "en-us"

TIME_ZONE = "Asia/Kolkata"

USE_I18N = True

USE_TZ = True


# =====================================================
# STATIC FILES
# =====================================================

STATIC_URL = "/static/"

STATIC_ROOT = BASE_DIR / "staticfiles"

STATICFILES_DIRS = [
    BASE_DIR / "home" / "static",
]


# =====================================================
# DEFAULT PRIMARY KEY
# =====================================================

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

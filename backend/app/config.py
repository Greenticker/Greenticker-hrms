import os
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parents[1]

# Must run before other modules read os.environ.
# Load the shared .env at the repo root (one file for frontend + backend);
# fall back to backend/.env if the root file is absent.
load_dotenv(BACKEND_ROOT.parent / ".env")
load_dotenv(BACKEND_ROOT / ".env")

# Vercel sets VERCEL=1. Its filesystem is read-only apart from /tmp, so there all data
# (including uploaded files) lives in MongoDB.
IS_VERCEL = bool(os.environ.get("VERCEL"))

DATA_FILE = Path(os.environ.get("HRMS_DATA_FILE") or BACKEND_ROOT / "data" / "hrms_store.json")
# Local disk copy of uploads; only used when MongoDB is not configured (local development)
UPLOADS_DIR = Path(os.environ.get("HRMS_UPLOADS_DIR") or ("/tmp/hrms-uploads" if IS_VERCEL else BACKEND_ROOT / "uploads"))
FRONTEND_DIST = BACKEND_ROOT.parent / "frontend" / "dist"

DEV_JWT_SECRET = "zenith-hrms-enterprise-jwt-super-secret-key-2026"
JWT_SECRET = os.environ.get("JWT_SECRET") or DEV_JWT_SECRET
JWT_EXPIRES_SECONDS = 24 * 60 * 60

PORT = int(os.environ.get("PORT") or 5000)


def is_production() -> bool:
    return os.environ.get("NODE_ENV") == "production" or os.environ.get("APP_ENV") == "production"


# ------------------------------------------------------------------ job portals (app/integrations)

def job_board_env() -> str:
    """'production' or 'staging'. Anything but an explicit 'production' is staging, so a typo cannot post live jobs."""
    return "production" if (os.environ.get("JOB_BOARD_ENV") or "").strip().lower() == "production" else "staging"


def job_portal_enabled(portal: str) -> bool:
    """Feature flag per portal, e.g. JOB_BOARD_ZWAYAM_ENABLED=true. The fake board is on by default outside production."""
    flag = (os.environ.get(f"JOB_BOARD_{portal.upper()}_ENABLED") or "").strip().lower()
    return flag in ("1", "true", "yes") if flag else portal == "mock" and not is_production()

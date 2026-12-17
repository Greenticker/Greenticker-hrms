"""Portal credentials are encrypted at rest with Fernet. The key comes from JOB_BOARD_ENCRYPTION_KEY;
to change it, put the new key first and keep the old one after a comma until every portal is saved again."""

import json
import os

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from app.errors import ApiError


def _fernet() -> MultiFernet:
    keys = [k.strip() for k in (os.environ.get("JOB_BOARD_ENCRYPTION_KEY") or "").split(",") if k.strip()]
    if not keys:
        raise ApiError(503, "Job portals are not set up on this server: JOB_BOARD_ENCRYPTION_KEY is missing.")
    try:
        return MultiFernet([Fernet(k) for k in keys])
    except ValueError:
        raise ApiError(503, "Job portals are not set up on this server: JOB_BOARD_ENCRYPTION_KEY is not a valid key.")


def encrypt(data: dict) -> str:
    return _fernet().encrypt(json.dumps(data).encode()).decode()


def decrypt(token: str) -> dict:
    try:
        return json.loads(_fernet().decrypt(token.encode()))
    except InvalidToken:
        raise ApiError(503, "The saved portal credentials cannot be read with the current encryption key. Enter them again.")


def mask(value: str) -> str:
    return "•" * 8 + (value[-4:] if len(value) > 8 else "") if value else ""

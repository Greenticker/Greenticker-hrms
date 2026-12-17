"""Shared primitives for job-board distribution adapters.

Every adapter turns an internal job opening into an action on an external board
(LinkedIn / Indeed / Naukri) and reports a normalised status. Where an automated
API is not available or not yet credentialed, the adapter returns a ready-to-post
payload and a MANUAL_REQUIRED status instead of failing silently.
"""

from __future__ import annotations

import asyncio
import os
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Optional

# ------------------------------------------------------------------ statuses
PENDING = "pending"              # queued, not yet attempted
PUBLISHED = "published"          # live via the board's API, with an external id/url
FEED_UPDATED = "feed_updated"    # present in our XML/JSON feed the board ingests
MANUAL_REQUIRED = "manual_required"  # needs a human to post (payload provided)
FAILED = "failed"                # attempted and errored after retries

TERMINAL_OK = (PUBLISHED, FEED_UPDATED, MANUAL_REQUIRED)
DEFAULT_EXPIRY_DAYS = 30

# Hype words we strip so the public/feed title stays clean and ATS-friendly.
_HYPE = re.compile(
    r"\b(rockstar|ninja|guru|wizard|superstar|jedi|unicorn|hero|hustler|rock\s*star)\b",
    re.IGNORECASE,
)
_EMOJI = re.compile("[\U0001F000-\U0001FAFF☀-➿←-⇿⬀-⯿]")
_MULTI_PUNCT = re.compile(r"[!¡]{1,}|\*{2,}|~{2,}")
_MULTI_SPACE = re.compile(r"\s{2,}")

_TYPE_LABELS = {
    "FULL_TIME": "Full-time", "PART_TIME": "Part-time", "CONTRACT": "Contract",
    "INTERNSHIP": "Internship", "TEMPORARY": "Temporary",
}
_TYPE_FEED = {
    "FULL_TIME": "fulltime", "PART_TIME": "parttime", "CONTRACT": "contract",
    "INTERNSHIP": "internship", "TEMPORARY": "temporary",
}


def env(key: str, default: str = "") -> str:
    """Read an env var at call time (so configuration/tests can change between calls)."""
    return (os.environ.get(key) or default).strip()


def app_url() -> str:
    return env("APP_URL", "http://localhost:3000").rstrip("/")


def clean_title(raw: Optional[str]) -> str:
    """A plain, non-hype job title: drop rockstar/ninja/etc., emojis and shouting."""
    t = str(raw or "").strip()
    t = _EMOJI.sub("", t)
    t = _HYPE.sub("", t)
    t = _MULTI_PUNCT.sub("", t)
    t = _MULTI_SPACE.sub(" ", t).strip(" -–—|•,")
    return t or "Open position"


def workplace_type(job: dict) -> str:
    """Infer remote / hybrid / on-site from the location text (no dedicated field today)."""
    loc = str(job.get("location") or "").lower()
    if "remote" in loc:
        return "Remote"
    if "hybrid" in loc:
        return "Hybrid"
    return "On-site"


def salary_range(job: dict) -> Optional[str]:
    lo, hi = job.get("salaryBandMin"), job.get("salaryBandMax")
    if lo and hi:
        return f"INR {int(lo):,} - {int(hi):,} per annum"
    if lo:
        return f"INR {int(lo):,}+ per annum"
    if hi:
        return f"Up to INR {int(hi):,} per annum"
    return None


def posted_date(job: dict) -> str:
    return str(job.get("postedDate") or job.get("publishedAt") or date.today().isoformat())[:10]


def expiry_date(job: dict) -> str:
    if job.get("expiryDate"):
        return str(job["expiryDate"])[:10]
    try:
        start = date.fromisoformat(posted_date(job))
    except ValueError:
        start = date.today()
    return (start + timedelta(days=DEFAULT_EXPIRY_DAYS)).isoformat()


def apply_url(job: dict, source: str) -> str:
    """Public apply link with UTM tracking per board."""
    jid = job.get("_id") or job.get("id") or ""
    return (
        f"{app_url()}/careers?job={jid}"
        f"&utm_source={source}&utm_medium=jobboard&utm_campaign=job_{jid}"
    )


def job_to_payload(job: dict, source: str) -> dict:
    """A clean, board-agnostic representation of a job for feeds and manual posting."""
    return {
        "reference": job.get("_id"),
        "requisitionId": job.get("requisitionId"),
        "title": clean_title(job.get("title")),
        "rawTitle": job.get("title"),
        "company": env("COMPANY_NAME", "Greenticker"),
        "department": job.get("department"),
        "location": job.get("location") or "Head Office",
        "workplaceType": workplace_type(job),
        "employmentType": _TYPE_LABELS.get(job.get("type"), "Full-time"),
        "employmentTypeCode": _TYPE_FEED.get(job.get("type"), "fulltime"),
        "experienceRequired": job.get("experienceRequired"),
        "openings": job.get("openingsCount"),
        "skills": job.get("skillsRequired") or [],
        "salary": salary_range(job),
        "description": job.get("description") or "",
        "applyUrl": apply_url(job, source),
        "postedDate": posted_date(job),
        "expiryDate": expiry_date(job),
    }


# ------------------------------------------------------------------ results
@dataclass
class AdapterResult:
    status: str
    external_id: Optional[str] = None
    external_url: Optional[str] = None
    error: Optional[str] = None
    action_item: Optional[str] = None
    payload: Optional[dict] = field(default=None)

    def as_record(self, attempts: int) -> dict:
        return {
            "status": self.status,
            "externalId": self.external_id,
            "externalUrl": self.external_url,
            "error": self.error,
            "actionItem": self.action_item,
            "payload": self.payload,
            "attempts": attempts,
            "updatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }


class RetryableError(Exception):
    """Raised by an adapter for a transient failure that should be retried."""


async def with_retries(factory, attempts: int = 3, base_delay: float = 1.0):
    """Call an async factory with exponential backoff on RetryableError.
    `factory` is a zero-arg coroutine function so each attempt is a fresh call."""
    last: Optional[Exception] = None
    for i in range(attempts):
        try:
            return await factory()
        except RetryableError as err:
            last = err
            if i < attempts - 1:
                await asyncio.sleep(base_delay * (2 ** i))
    raise last if last else RetryableError("unknown error")


# ------------------------------------------------------------------ adapter base
class JobBoardAdapter:
    name: str = "base"

    def is_configured(self) -> bool:
        """True when real API credentials are present (otherwise feed/manual fallback)."""
        return False

    async def publish(self, job: dict) -> AdapterResult:  # pragma: no cover - overridden
        raise NotImplementedError

    async def close(self, job: dict) -> AdapterResult:
        """Default close: nothing to call remotely; removal happens via the feed refresh."""
        return AdapterResult(status=FEED_UPDATED, action_item="Removed from the job feed on close.")

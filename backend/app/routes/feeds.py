"""Authenticated job feeds for aggregators (Indeed, LinkedIn, etc.).

    GET /api/feeds/jobs.xml     Indeed/LinkedIn-compatible XML
    GET /api/feeds/jobs.json    JSON with the same standard fields

Access is gated by JOB_FEED_TOKEN (query ?token=, X-Feed-Token header, or
Authorization: Bearer). When the token is unset, the feed is open only in
non-production so local development works.
"""

import hmac
from typing import Optional

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

from app.config import is_production
from app.errors import ApiError
from app.services.job_boards.base import env
from app.services.job_boards.feed import json_feed, xml_feed
from app.stores.modules_store import modules_store

router = APIRouter()


def _provided_token(request: Request) -> str:
    token = request.query_params.get("token") or request.headers.get("x-feed-token") or ""
    if not token:
        auth = request.headers.get("authorization") or ""
        if auth.lower().startswith("bearer "):
            token = auth[7:]
    return token.strip()


def _authorize(request: Request) -> None:
    expected = env("JOB_FEED_TOKEN")
    if not expected:
        if is_production():
            raise ApiError(503, "Job feed is not configured. Set JOB_FEED_TOKEN to enable it.")
        return  # dev convenience: open when no token is configured
    if not hmac.compare_digest(_provided_token(request), expected):
        raise ApiError(401, "Invalid or missing feed token.")


def _jobs() -> list:
    return list(modules_store.jobOpenings.values())


@router.get("/feeds/jobs.xml", include_in_schema=False)
async def jobs_xml(request: Request, source: Optional[str] = "feed"):
    _authorize(request)
    xml = xml_feed(_jobs(), source=source or "feed")
    return Response(content=xml, media_type="application/xml",
                    headers={"Cache-Control": "public, max-age=900"})


@router.get("/feeds/jobs.json", include_in_schema=False)
async def jobs_json(request: Request, source: Optional[str] = "feed"):
    _authorize(request)
    return JSONResponse(json_feed(_jobs(), source=source or "feed"),
                        headers={"Cache-Control": "public, max-age=900"})

"""JobBoardPublisher: orchestrates distribution of a job opening to external boards.

Flow on publish:
  1. init per-board status to `pending` (synchronous, so the UI shows it immediately);
  2. emit a `job.published` event (log + optional JOB_EVENT_WEBHOOK_URL);
  3. fan out to each board adapter in a background task with retries/backoff;
  4. persist the resulting statuses (also works outside a request via save_now()).
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from typing import Iterable, Optional

import httpx

from app.services.job_boards.base import PENDING, AdapterResult, env
from app.services.job_boards.indeed import IndeedAdapter
from app.services.job_boards.linkedin import LinkedInAdapter
from app.services.job_boards.naukri import NaukriAdapter

# Publish channel (from recruitment.PUBLISH_CHANNELS) -> distribution board key.
# CAREERS_PAGE / INTERNAL are served by our own feed/careers page, not an adapter.
EXTERNAL_BOARDS = {"LINKEDIN": "linkedin", "INDEED": "indeed", "NAUKRI": "naukri"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class JobBoardPublisher:
    def __init__(self) -> None:
        self.adapters = {
            "linkedin": LinkedInAdapter(),
            "indeed": IndeedAdapter(),
            "naukri": NaukriAdapter(),
        }

    # -- helpers ---------------------------------------------------------
    def boards_for(self, channels: Iterable[str]) -> list:
        """The external board keys for the given publish channels (deduped, ordered)."""
        out = []
        for ch in channels or []:
            board = EXTERNAL_BOARDS.get(str(ch).upper())
            if board and board not in out:
                out.append(board)
        return out

    def init_distribution(self, job: dict, channels: Iterable[str]) -> dict:
        """Set selected boards to `pending`; leave existing records for other boards intact."""
        dist = dict(job.get("distribution") or {})
        for board in self.boards_for(channels):
            dist[board] = {"status": PENDING, "externalId": None, "externalUrl": None,
                           "error": None, "actionItem": None, "payload": None,
                           "attempts": 0, "updatedAt": _now()}
        job["distribution"] = dist
        return dist

    # -- event + webhook -------------------------------------------------
    async def emit_event(self, job: dict, event: str, channels: Iterable[str]) -> None:
        boards = self.boards_for(channels)
        print(f"[job-boards] event={event} job={job.get('_id')} title={job.get('title')!r} boards={boards}")
        url = env("JOB_EVENT_WEBHOOK_URL")
        if not url:
            return
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                await client.post(url, json={"event": event, "jobId": job.get("_id"),
                                             "title": job.get("title"), "boards": boards, "at": _now()})
        except httpx.HTTPError as err:  # best-effort; never blocks publishing
            print(f"[job-boards] event webhook failed: {err}")

    # -- run -------------------------------------------------------------
    async def _run_board(self, job: dict, board: str, close: bool) -> None:
        adapter = self.adapters[board]
        prior = (job.get("distribution") or {}).get(board) or {}
        attempts = int(prior.get("attempts") or 0) + 1
        try:
            result: AdapterResult = await (adapter.close(job) if close else adapter.publish(job))
        except Exception as err:  # noqa: BLE001 - any adapter failure becomes a `failed` status
            from app.services.job_boards.base import FAILED
            result = AdapterResult(status=FAILED, error=str(err)[:500],
                                   action_item="Automated attempt failed after retries. Use manual retry.")
        job.setdefault("distribution", {})[board] = result.as_record(attempts)

    async def run(self, job: dict, channels: Iterable[str], close: bool = False) -> dict:
        boards = self.boards_for(channels)
        if boards:
            await asyncio.gather(*(self._run_board(job, b, close) for b in boards))
        try:
            from app.database import persistence
            await persistence.save_now()
        except Exception as err:  # noqa: BLE001 - persistence is best-effort for background writes
            print(f"[job-boards] save_now failed: {err}")
        return job.get("distribution") or {}

    def schedule(self, coro) -> None:
        """Run a coroutine in the background if an event loop is available, else inline-sync."""
        try:
            asyncio.get_running_loop().create_task(coro)
        except RuntimeError:  # no running loop (e.g. sync context/tests)
            asyncio.run(coro)

    # -- public entry points --------------------------------------------
    def distribute(self, job: dict, channels: Iterable[str], event: str = "job.published") -> dict:
        """Mark selected boards pending, emit the event and fan out in the background.
        Returns immediately so the Publish button stays responsive."""
        self.init_distribution(job, channels)

        async def _bg() -> None:
            await self.emit_event(job, event, channels)
            await self.run(job, channels, close=False)

        self.schedule(_bg())
        return job["distribution"]

    def retry(self, job: dict, board: str) -> dict:
        """Manually re-run one board (from the dashboard)."""
        if board not in self.adapters:
            return job.get("distribution") or {}
        channel = next(k for k, v in EXTERNAL_BOARDS.items() if v == board)
        self.init_distribution(job, [channel])
        self.schedule(self.run(job, [channel], close=False))
        return job["distribution"]

    def close_sync(self, job: dict, skip: Iterable[str] = ()) -> dict:
        """On job close/unpublish, run each previously-distributed board's close()."""
        boards = [b for b in job.get("distribution") or {} if b not in skip]
        channels = [k for k, v in EXTERNAL_BOARDS.items() if v in boards]
        if channels:
            self.schedule(self.run(job, channels, close=True))
        return job.get("distribution") or {}


publisher = JobBoardPublisher()

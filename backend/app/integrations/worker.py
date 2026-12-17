"""Carries out queued portal work: publish, update, close, status checks and received webhooks.

Vercel Cron starts it every minute; locally a loop does. The data lock (persistence.request_scope) is
held only to read and to save, never while a portal is answering, so a slow portal does not hold up
the rest of the app. A per-posting lock stops two workers from taking the same posting."""

import asyncio
import random
import time

from pydantic import ValidationError

from app.database import persistence
from app.errors import ApiError
from app.integrations import applications, records, service
from app.integrations.base import PortalError, RetryableError, UncertainError, to_portal_job
from app.stores.modules_store import modules_store
from app.utils.jsutil import now_iso

MAX_ATTEMPTS = 6                    # about 1, 2, 4, 8 and 16 minutes apart
SYNC_LIVE_SECONDS = 60 * 60
BUDGET_SECONDS = 45                 # stop starting new work after this; the next run continues


def backoff(attempts: int, retry_after: int = 0) -> float:
    return min(3600, max(60 * 2 ** (attempts - 1) * random.uniform(1, 1.25), retry_after))


async def run_due(budget: float = BUDGET_SECONDS) -> dict:
    """Everything that is due now."""
    stop, done, seen = time.monotonic() + budget, {"postings": 0, "webhooks": 0}, set()
    while time.monotonic() < stop:
        event = await records.claim_inbound()
        if not event:
            break
        await _run_webhook(event)
        done["webhooks"] += 1
    while time.monotonic() < stop:
        async with persistence.request_scope(writes=False):
            now = now_iso()
            due = sorted((p["dueAt"], p["_id"], p["opId"]) for p in modules_store.jobPostings.values() if p.get("op") and p["dueAt"] <= now)
        todo = [(pid, op_id) for _, pid, op_id in due if op_id not in seen]
        if not todo:
            break
        for pid, op_id in todo:
            if time.monotonic() >= stop:
                break
            seen.add(op_id)
            done["postings"] += await _run_posting(pid)
    return done


async def loop() -> None:
    """Long-running servers only (local development)."""
    while True:
        await asyncio.sleep(10)
        try:
            await run_due()
        except Exception as err:  # noqa: BLE001 - never kill the loop
            print("[job-portals] run failed:", repr(err))


# ------------------------------------------------------------------ postings

async def _run_posting(pid: str) -> bool:
    lock = await records.acquire(pid)
    if not lock:
        return False
    calls: list = []
    try:
        async with persistence.request_scope():
            p = modules_store.jobPostings.get(pid)
            if not p or not p.get("op") or p["dueAt"] > now_iso():
                return False
            op, op_id = p["op"], p["opId"]
            if op == "publish" and p["status"] == "publishing":      # a worker died while sending it
                _finish(p, op, op_id, None, UncertainError("The last attempt was interrupted."), False)
                return True
            try:
                conn = service.usable_connection(p["organizationId"], p["portal"])
                adapter, hidden = service.open_adapter(conn, p["board"], calls.append)
                job = to_portal_job(modules_store.jobOpenings[p["jobId"]], p["reference"]) if op in ("publish", "update") else None
            except (ApiError, PortalError, ValidationError, KeyError) as err:
                reason = err.body["error"] if isinstance(err, ApiError) else "The job or its details could not be read."
                _finish(p, op, op_id, None, PortalError(reason), False)
                return True
            if op == "publish":
                service.set_status(p, "publishing")
            external_id, about = p.get("externalId"), {k: p[k] for k in ("_id", "portal", "organizationId")}

        result = error = None
        try:
            if op == "publish":
                result = await adapter.publish(job)
            elif op == "update":
                await adapter.update(external_id, job)
            elif op == "close":
                await adapter.close(external_id)
            else:
                result = await adapter.get_status(external_id)
        except PortalError as err:
            error = err
        except Exception as err:  # noqa: BLE001 - e.g. an answer in an unexpected shape
            print(f"[job-portals] {about['portal']} {op} failed:", repr(err))
            error = UncertainError(f"{adapter.label} sent an answer we could not use.")

        async with persistence.request_scope():
            p = modules_store.jobPostings.get(pid)
            if p:
                _finish(p, op, op_id, result, error, adapter.safe_to_retry)
        for entry in calls:
            await records.add_outbound(about, entry, hidden)
        return True
    finally:
        await records.release(pid, lock)


def _finish(p: dict, op: str, op_id: str, result, error, safe_to_retry: bool) -> None:
    """Record how the work went and decide what comes next. The recruiter may have asked for something else
    meanwhile (p["opId"] differs); that request is then left in place."""
    current = p.get("opId") == op_id
    again = isinstance(error, RetryableError) or (isinstance(error, UncertainError) and (op != "publish" or safe_to_retry))

    if op == "sync":
        if not current:
            return
        if error:
            p["syncError"] = str(error)
        else:
            p["syncError"] = None
            service.apply_status(p, result)
        _next_check(p)
        return

    if op == "publish" and not error:
        p.update(externalId=result, publishedAt=None, syncCount=0)
        if p.get("closeRequested"):
            service.set_status(p, "publishing")
            service.enqueue(p, "close")
        else:
            service.set_status(p, "publishing")
            service.enqueue(p, "sync")
        return
    if op == "close" and not error:
        service.set_status(p, "closed")
        return
    if not current:
        return
    if op == "publish" and p.get("closeRequested") and again:
        service.set_status(p, "closed")                    # it was not posted, and is no longer wanted
        return
    if again and p["attempts"] + 1 < MAX_ATTEMPTS:
        p["attempts"] += 1
        p["dueAt"] = records.in_seconds(backoff(p["attempts"], getattr(error, "retry_after", None) or 0))
        service.set_status(p, "queued" if op == "publish" else p["status"], str(error))
        return
    if op == "publish":
        p.update(op=None, needsCheck=isinstance(error, UncertainError))
        service.set_status(p, "failed", f"{error} {service.CHECK_PORTAL}" if p["needsCheck"] else str(error))
        return
    # update or close: the job itself is still on the portal
    p["lastError"] = str(error) if error else None
    service.enqueue(p, "sync", SYNC_LIVE_SECONDS if error else 0)


def _next_check(p: dict) -> None:
    if p["status"] not in ("publishing", "live"):
        p["op"] = None
        return
    p["syncCount"] = (p.get("syncCount") or 0) + 1
    service.enqueue(p, "sync", SYNC_LIVE_SECONDS if p["status"] == "live" else min(1800, 60 * 2 ** (p["syncCount"] - 1)))


# ------------------------------------------------------------------ webhooks

def _posting_for(event, conn: dict):
    mine = [p for p in modules_store.jobPostings.values() if p["organizationId"] == conn["organizationId"] and p["portal"] == conn["portal"]]
    return next((p for p in mine if event.external_job_id and p.get("externalId") == event.external_job_id), None) or next(
        (p for p in mine if event.reference and p.get("reference") == event.reference), None)


async def _run_webhook(event: dict) -> None:
    try:
        async with persistence.request_scope(writes=False):
            conn = modules_store.portalConnections.get(event["connectionId"])
            if not conn:
                raise PortalError("The portal was disconnected.")
            adapter, _ = service.open_adapter(conn)
        for e in adapter.parse_webhook(event["headers"], event["body"].encode()):
            async with persistence.request_scope(writes=False):
                p = _posting_for(e, conn)
                if not p:
                    raise RetryableError("No job here matches this message.")      # may arrive before we have saved the job's id
                pid, new = p["_id"], e.kind == "application" and not applications.already_received(p, e.application)
            resume = None
            if new:
                data = await adapter.fetch_resume(e.application)
                resume = await applications.store_resume(e.application, data) if data else None
            async with persistence.request_scope():
                p = modules_store.jobPostings[pid]
                if e.kind == "application":
                    applications.receive(p, e.application, resume)
                else:
                    service.apply_status(p, e.status)
        await records.finish_inbound(event)
    except PortalError as err:
        await records.finish_inbound(event, str(err), retry=isinstance(err, RetryableError))
    except (ValueError, KeyError, TypeError, AttributeError) as err:
        await records.finish_inbound(event, f"The message was not in the expected format ({type(err).__name__}).")
    except Exception as err:  # noqa: BLE001 - network or database trouble: try again later
        print("[job-portals] webhook failed:", repr(err))
        await records.finish_inbound(event, "Could not be handled yet.", retry=True)

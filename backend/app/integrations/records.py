"""Locks and the call / webhook log.

These go straight to MongoDB instead of through the in-memory store: a lock must be atomic across
server instances, and the log would grow in every instance's memory. Without MongoDB (local
development, tests) both are kept in this process."""

import json
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.database import persistence
from app.utils.jsutil import iso, now_iso

LOCKS, EVENTS = "jobPortalLocks", "jobPortalEvents"
KEEP_DAYS = 90
MAX_EVENT_ATTEMPTS = 5
HIDDEN = "***"
_SECRET_NAME = re.compile(r"secret|token|key|auth|password|passwd|signature|cookie", re.I)

_local_locks: dict = {}
_local_events: list = []
_indexed = False


def in_seconds(seconds: float) -> str:
    return iso(datetime.now(timezone.utc) + timedelta(seconds=seconds))


# ------------------------------------------------------------------ locks

async def acquire(key: str, seconds: int = 180) -> Optional[str]:
    """A token if nobody else is working on `key`, else None. The lock lapses by itself if its holder dies."""
    token, now, until = secrets.token_hex(8), now_iso(), in_seconds(seconds)
    db = persistence.get_db()
    if db is None:
        if (_local_locks.get(key) or {}).get("until", "") > now:
            return None
        _local_locks[key] = {"token": token, "until": until}
        return token
    try:
        await db[LOCKS].find_one_and_update({"_id": key, "until": {"$lte": now}}, {"$set": {"token": token, "until": until}}, upsert=True)
        return token
    except DuplicateKeyError:
        return None


async def release(key: str, token: str) -> None:
    db = persistence.get_db()
    if db is None:
        if (_local_locks.get(key) or {}).get("token") == token:
            del _local_locks[key]
        return
    await db[LOCKS].delete_one({"_id": key, "token": token})


# ------------------------------------------------------------------ redaction

def redact(value: Any, known_secrets: tuple = ()) -> Any:
    """A copy without secrets: fields that are named like one, and any of the connection's own secret values."""
    if isinstance(value, dict):
        return {k: HIDDEN if _SECRET_NAME.search(str(k)) else redact(v, known_secrets) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [redact(v, known_secrets) for v in value]
    if isinstance(value, str):
        for s in known_secrets:
            if s:
                value = value.replace(s, HIDDEN)
        if value[:1] in "{[" and value:
            try:
                return json.dumps(redact(json.loads(value)), ensure_ascii=False)
            except ValueError:
                pass
    return value


# ------------------------------------------------------------------ events

async def _events():
    global _indexed
    db = persistence.get_db()
    if db is not None and not _indexed:
        await db[EVENTS].create_index("expireAt", expireAfterSeconds=0)
        await db[EVENTS].create_index([("state", 1), ("dueAt", 1)])
        _indexed = True
    return db[EVENTS] if db is not None else None


async def add_event(event: dict) -> str:
    doc = {"_id": f"pev_{secrets.token_hex(10)}", "at": now_iso(), "expireAt": datetime.now(timezone.utc) + timedelta(days=KEEP_DAYS), **event}
    col = await _events()
    if col is None:
        _local_events.append(doc)
        del _local_events[:-500]
    else:
        await col.insert_one(doc)
    return doc["_id"]


async def add_outbound(posting: dict, entry: dict, known_secrets: tuple) -> None:
    await add_event({"direction": "out", "state": "done", "portal": posting["portal"], "organizationId": posting["organizationId"],
                     "postingId": posting.get("_id"), **redact(entry, known_secrets)})


async def claim_inbound() -> Optional[dict]:
    """The oldest webhook waiting to be handled, reserved for this worker. A crashed worker's webhook comes back later."""
    now = now_iso()
    query = {"state": "waiting", "dueAt": {"$lte": now}}
    col = await _events()
    if col is None:
        event = next((e for e in _local_events if e.get("state") == "waiting" and e["dueAt"] <= now), None)
        if event:
            event.update(dueAt=in_seconds(180), attempts=event["attempts"] + 1)
        return dict(event) if event else None
    return await col.find_one_and_update(query, {"$set": {"dueAt": in_seconds(180)}, "$inc": {"attempts": 1}}, sort=[("dueAt", 1)], return_document=ReturnDocument.AFTER)


async def finish_inbound(event: dict, error: str = "", retry: bool = False) -> None:
    change: dict = {"state": "failed" if error else "done", "error": error or None}
    if retry and event["attempts"] < MAX_EVENT_ATTEMPTS:
        change.update(state="waiting", dueAt=in_seconds(60 * 2 ** event["attempts"]))
    col = await _events()
    if col is None:
        next(e for e in _local_events if e["_id"] == event["_id"]).update(change)
    else:
        await col.update_one({"_id": event["_id"]}, {"$set": change})


async def list_events(organization_id: str, posting_id: str = "", limit: int = 100) -> list:
    """For the screen: what happened and when, without message bodies (they hold applicants' personal details)."""
    query = {"organizationId": organization_id, **({"postingId": posting_id} if posting_id else {})}
    fields = ("_id", "at", "direction", "state", "portal", "postingId", "method", "url", "httpStatus", "durationMs", "error", "attempts")
    col = await _events()
    if col is None:
        rows = [e for e in reversed(_local_events) if all(e.get(k) == v for k, v in query.items())][:limit]
    else:
        rows = await col.find(query).sort("at", -1).limit(limit).to_list(None)
    return [{k: r[k] for k in fields if r.get(k) is not None} for r in rows]

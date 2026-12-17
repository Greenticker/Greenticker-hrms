"""Connecting portals, and publishing / updating / closing jobs on them.

A posting (one job on one board) carries its own next piece of work: `op` (publish, update, close or
sync), when it is due and how often it was tried. Saving the posting therefore queues the work in the
same write; worker.py carries it out. A posting's id is made from the job and the board, so pressing
Publish twice can never create two."""

import hashlib
import hmac
import secrets
from typing import Optional

from pydantic import ValidationError

from app.config import job_board_env, job_portal_enabled
from app.errors import ApiError
from app.integrations import crypto
from app.integrations.base import DETAIL_LABELS, JobBoardAdapter, JobDetails, PortalStatus, to_portal_job
from app.integrations.records import in_seconds
from app.integrations.registry import PORTALS, adapter_class, enabled_class
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, now_iso

ACTIVE = ("queued", "publishing", "live")
CHECK_PORTAL = "We did not get a clear answer, so the job may already be live. Check the portal before publishing again."


def org_of(user: dict) -> str:
    return user.get("organizationId") or "default"


def _who(user: dict) -> str:
    return f"{user.get('firstName') or ''} {user.get('lastName') or ''}".strip() or user.get("email") or ""


# ------------------------------------------------------------------ connections

def connection(org: str, portal: str) -> Optional[dict]:
    return modules_store.portalConnections.get(f"conn_{org}_{portal}")


def usable_connection(org: str, portal: str) -> dict:
    cls = enabled_class(portal)
    conn = connection(org, portal)
    if not conn:
        raise ApiError(400, f"{cls.label} is not connected yet.")
    if not conn["enabled"]:
        raise ApiError(400, f"{cls.label} is switched off in the portal settings.")
    if conn["environment"] == "production" and job_board_env() != "production":
        raise ApiError(400, f"{cls.label} is set to production, but this server only allows staging.")
    return conn


def _secrets_of(conn: dict) -> dict:
    return crypto.decrypt(conn["secrets"])


def open_adapter(conn: dict, board: Optional[str] = None, log=None) -> tuple:
    """(adapter, secret values to keep out of the log)"""
    cls, saved = adapter_class(conn["portal"]), _secrets_of(conn)
    creds = cls.credential_schema.model_validate(saved["credentials"])
    hidden = tuple(saved["credentials"].get(k) or "" for k in cls.secret_fields()) + (saved["webhookSecret"],)
    return cls(creds, conn["environment"], [board] if board else conn["boards"], log), hidden


def connection_view(conn: dict) -> dict:
    cls, creds = adapter_class(conn["portal"]), _secrets_of(conn)["credentials"]
    hidden = cls.secret_fields()
    return {**{k: conn.get(k) for k in ("portal", "environment", "enabled", "boards", "status", "lastVerifiedAt", "lastError", "updatedAt", "updatedBy")},
            "credentials": {k: crypto.mask(v) if k in hidden else v for k, v in creds.items()}}


def portal_view(org: str, cls: type[JobBoardAdapter]) -> dict:
    conn, hidden = connection(org, cls.name), cls.secret_fields()
    return {
        "portal": cls.name, "label": cls.label, "available": job_portal_enabled(cls.name), "apiReady": cls.SPEC_READY,
        "boards": [{"key": k, "label": v} for k, v in cls.boards.items()],
        "credentialFields": [{"key": k, "label": f.title, "secret": k in hidden, "required": f.is_required()} for k, f in cls.credential_schema.model_fields.items()],
        "jobFields": [{"key": k, "label": DETAIL_LABELS[k]} for k in cls.job_fields],
        "connection": connection_view(conn) if conn else None,
    }


def save_connection(user: dict, portal: str, body: dict) -> tuple:
    """Connect a portal or change its settings. Returns (connection, new webhook details or None). A secret
    left empty, or sent back masked, keeps its saved value. Webhook details are shown this once only."""
    cls, org = enabled_class(portal), org_of(user)
    old = connection(org, portal)
    saved = _secrets_of(old) if old else {"credentials": {}, "webhookSecret": ""}
    given = body.get("credentials") if isinstance(body.get("credentials"), dict) else {}
    creds = {}
    for key in cls.credential_schema.model_fields:
        value = js_str(given.get(key) or "").strip()
        creds[key] = saved["credentials"].get(key, "") if not value or "•" in value else value
    try:
        creds = cls.credential_schema.model_validate(creds).model_dump()
    except ValidationError as err:
        errors = [f"Enter the {cls.credential_schema.model_fields[str(e['loc'][0])].title}." for e in err.errors()]
        raise ApiError(400, errors[0] if len(errors) == 1 else "Some credentials are missing.", errors=errors)

    environment = body.get("environment") or (old or {}).get("environment") or "staging"
    if environment not in ("staging", "production"):
        raise ApiError(400, "Environment must be staging or production.")
    if environment == "production" and job_board_env() != "production":
        raise ApiError(400, "This server only allows staging. Set JOB_BOARD_ENV=production to post real jobs.")
    boards = body["boards"] if isinstance(body.get("boards"), list) else (old or {}).get("boards") or list(cls.boards)
    if not boards or any(not isinstance(b, str) or b not in cls.boards for b in boards):
        raise ApiError(400, f"Choose at least one of: {', '.join(cls.boards.values())}.")

    changed = not old or creds != saved["credentials"] or environment != old["environment"]
    conn = {
        **(old or {"_id": f"conn_{org}_{portal}", "organizationId": org, "portal": portal, "createdAt": now_iso(), "lastVerifiedAt": None}),
        "environment": environment, "boards": list(dict.fromkeys(boards)), "enabled": body.get("enabled") is not False if "enabled" in body or not old else old["enabled"],
        "updatedAt": now_iso(), "updatedBy": _who(user),
        **({"status": "unverified", "lastError": None} if changed else {}),
    }
    webhook = None
    if not old:
        saved["webhookSecret"], webhook = _new_webhook(conn)
    given_secret = js_str(body.get("webhookSecret") or "").strip()
    if given_secret and "•" not in given_secret:             # for a portal that issues the secret itself
        saved["webhookSecret"] = given_secret
        if webhook:
            webhook["secret"] = given_secret
    conn["secrets"] = crypto.encrypt({"credentials": creds, "webhookSecret": saved["webhookSecret"]})
    modules_store.portalConnections[conn["_id"]] = conn
    return conn, webhook


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _new_webhook(conn: dict) -> tuple:
    token, secret = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    conn["webhookTokenHash"] = _hash(token)
    return secret, {"path": f"/api/webhooks/{conn['portal']}/{token}", "secret": secret}


def renew_webhook(org: str, portal: str) -> dict:
    """A new webhook address and secret. The old ones stop working."""
    conn = connection(org, portal)
    if not conn:
        raise ApiError(404, f"{adapter_class(portal).label} is not connected.")
    saved = _secrets_of(conn)
    saved["webhookSecret"], webhook = _new_webhook(conn)
    conn.update(secrets=crypto.encrypt(saved), updatedAt=now_iso())
    return webhook


def connection_by_token(portal: str, token: str) -> Optional[dict]:
    wanted = _hash(token)
    return next((c for c in modules_store.portalConnections.values() if c["portal"] == portal and hmac.compare_digest(c["webhookTokenHash"], wanted)), None)


def webhook_secret(conn: dict) -> str:
    return _secrets_of(conn)["webhookSecret"]


def disconnect(org: str, portal: str, force: bool = False) -> None:
    """Deletes the credentials. Jobs still on the portal can then no longer be closed from here."""
    conn = connection(org, portal)
    if not conn:
        raise ApiError(404, f"{adapter_class(portal).label} is not connected.")
    open_ = [p for p in modules_store.jobPostings.values() if p["organizationId"] == org and p["portal"] == portal and p["status"] in ACTIVE]
    if open_ and not force:
        raise ApiError(409, f"{len(open_)} job(s) are still on {adapter_class(portal).label}. Close them first; after disconnecting they can only be closed on the portal itself.")
    for p in open_:
        p.update(op=None, updatedAt=now_iso())
        if p["status"] == "queued":
            set_status(p, "closed")
        elif p["status"] == "publishing":
            p["needsCheck"] = True
            set_status(p, "failed", CHECK_PORTAL)
        else:
            p["lastError"] = "The portal was disconnected while this job was live. Close it on the portal."
    del modules_store.portalConnections[conn["_id"]]


# ------------------------------------------------------------------ postings

def postings_of(job_id: str) -> list:
    return [p for p in modules_store.jobPostings.values() if p["jobId"] == job_id]


def posting_view(p: dict) -> dict:
    cls = PORTALS.get(p["portal"])
    return {**{k: p.get(k) for k in ("_id", "jobId", "portal", "board", "externalId", "externalUrl", "status", "lastError", "needsCheck", "attempts",
                                     "createdAt", "updatedAt", "publishedAt", "closedAt", "lastSyncedAt")},
            "boardLabel": cls.boards.get(p["board"], p["board"]) if cls else p["board"],
            "pending": p.get("op") if p.get("op") != "sync" else None, "nextAttemptAt": p.get("dueAt") if p.get("op") not in (None, "sync") else None}


def enqueue(p: dict, op: str, delay: float = 0) -> None:
    p.update(op=op, opId=secrets.token_hex(6), dueAt=in_seconds(delay), attempts=0, updatedAt=now_iso())


# our status -> what the job-board badges on the Recruitment page show
_BADGE = {"draft": "manual_required", "queued": "pending", "publishing": "pending", "live": "published", "failed": "failed"}


def set_status(p: dict, status: str, error: Optional[str] = None) -> None:
    p.update(status=status, lastError=error, updatedAt=now_iso())
    if status == "closed":
        p.update(closedAt=now_iso(), op=None, closeRequested=False)
    job = modules_store.jobOpenings.get(p["jobId"])
    if not job:
        return
    shown = job.setdefault("distribution", {})
    if status == "closed":
        shown.pop(p["board"], None)
    else:
        shown[p["board"]] = {"status": _BADGE[status], "externalId": p.get("externalId"), "externalUrl": p.get("externalUrl"), "attempts": p.get("attempts") or 0,
                             "error": error if status == "failed" else None, "actionItem": error if status == "draft" else None, "payload": None, "updatedAt": p["updatedAt"]}


def apply_status(p: dict, st: PortalStatus) -> None:
    """What the portal says about a posting, from a status check or a webhook."""
    if p["status"] == "closed":
        return
    if st.external_url:
        p["externalUrl"] = st.external_url
    p["lastSyncedAt"] = now_iso()
    if st.state == "live" and not p.get("publishedAt"):
        p["publishedAt"] = now_iso()
    error = st.message or "The portal took the job down." if st.state == "failed" else p.get("lastError") if p["status"] == st.state else None
    set_status(p, st.state, error)
    if st.state == "failed":
        p["op"] = None


def _errors_for(job: dict, cls: type[JobBoardAdapter], conn: dict, board: str) -> list:
    adapter, _ = open_adapter(conn, board)
    return [f"{cls.boards[board]}: {e}" for e in adapter.validate_job(to_portal_job(job, "check"))]


def _start(p: dict) -> None:
    """Queue a new attempt. Its reference stays the same through automatic retries."""
    p.update(reference=f"{p['_id']}-{secrets.token_hex(4)}", externalId=None, externalUrl=None, publishedAt=None, closedAt=None, lastSyncedAt=None,
             needsCheck=False, closeRequested=False, syncCount=0)
    enqueue(p, "publish")
    set_status(p, "queued")


def _posting(job: dict, conn: dict, board: str, user: dict) -> dict:
    pid = f"post_{job['_id']}_{conn['portal']}_{board}"
    return modules_store.jobPostings.setdefault(pid, {
        "_id": pid, "organizationId": conn["organizationId"], "jobId": job["_id"], "jobTitle": job.get("title"), "portal": conn["portal"], "board": board,
        "status": "draft", "createdAt": now_iso(), "createdBy": _who(user), "op": None, "attempts": 0})


def publish(user: dict, job: dict, targets: list) -> list:
    """Queue the job for each {portal, boards}. Nothing is queued unless every board accepts the job's details."""
    if job.get("status") != "OPEN":
        raise ApiError(400, "Only open jobs can be published.")
    chosen, errors = [], []
    for t in targets if isinstance(targets, list) else []:
        t = t if isinstance(t, dict) else {}
        portal = js_str(t.get("portal") or "")
        conn, cls = usable_connection(org_of(user), portal), adapter_class(portal)
        for board in t.get("boards") if isinstance(t.get("boards"), list) else conn["boards"]:
            if not isinstance(board, str) or board not in conn["boards"]:
                raise ApiError(400, f"{cls.boards.get(board, board) if isinstance(board, str) else 'That board'} is not switched on for {cls.label}.")
            if (conn, board) not in chosen:
                chosen.append((conn, board))
                errors += _errors_for(job, cls, conn, board)
    if not chosen:
        raise ApiError(400, "Choose at least one portal.")
    if errors:
        raise ApiError(400, "The job needs a few more details before it can be published.", errors=errors)
    out = [_posting(job, conn, board, user) for conn, board in chosen]
    unsure = [p for p in out if p.get("needsCheck")]
    if unsure:
        raise ApiError(409, f"{posting_view(unsure[0])['boardLabel']}: {CHECK_PORTAL}")
    for p in out:
        if p["status"] not in ACTIVE:
            _start(p)
    return out


def retry(p: dict, not_live: bool = False, external_id: str = "") -> None:
    """Try a failed posting again. After an unclear answer the recruiter must first say whether the job is on the portal."""
    if p["status"] != "failed":
        raise ApiError(400, "Only a failed posting can be tried again.")
    job = modules_store.jobOpenings.get(p["jobId"])
    if not job or job.get("status") != "OPEN":
        raise ApiError(400, "This job is no longer open.")
    conn = usable_connection(p["organizationId"], p["portal"])
    if p.get("needsCheck") and external_id:
        p.update(externalId=external_id, needsCheck=False, syncCount=0)
        enqueue(p, "sync")
        set_status(p, "publishing")
        return
    if p.get("needsCheck") and not not_live:
        raise ApiError(409, CHECK_PORTAL, needsCheck=True)
    errors = _errors_for(job, adapter_class(p["portal"]), conn, p["board"])
    if errors:
        raise ApiError(400, "The job needs a few more details before it can be published.", errors=errors)
    _start(p)


def update_everywhere(job: dict) -> list:
    """Send the job's current details to every portal it is on."""
    live = [p for p in postings_of(job["_id"]) if p["status"] in ("publishing", "live") and p.get("externalId") and p.get("op") != "close"]
    if not live:
        raise ApiError(400, "This job is not on any portal.")
    errors = []
    for p in live:
        errors += _errors_for(job, adapter_class(p["portal"]), usable_connection(p["organizationId"], p["portal"]), p["board"])
    if errors:
        raise ApiError(400, "The job needs a few more details before it can be updated.", errors=errors)
    for p in live:
        enqueue(p, "update")
    return live


def close_everywhere(job_id: str, portals: Optional[list] = None) -> list:
    out = [p for p in postings_of(job_id) if p["status"] != "closed" and (not portals or p["portal"] in portals)]
    for p in out:
        if p["status"] == "publishing" and p.get("op") == "publish":
            p["closeRequested"] = True                     # being sent right now; closed as soon as we have its id
        elif p.get("externalId") and p["status"] != "failed":
            if p.get("op") != "close":
                enqueue(p, "close")
        elif not p.get("needsCheck"):
            set_status(p, "closed")                        # never reached the portal
    return out


def save_details(job: dict, details: JobDetails) -> None:
    job["portalDetails"] = details.model_dump(mode="json", exclude_unset=True)


# ------------------------------------------------------------------ hooks for the existing recruitment pages

def take_channels(user: dict, job: dict, channels: list) -> list:
    """The channels left for the older publisher. Naukri goes through Zwayam once that is connected; a job without
    the details Naukri needs is kept as a draft that says what is missing."""
    conn = connection(org_of(user), "zwayam")
    if "NAUKRI" not in channels or not conn or not conn["enabled"] or not job_portal_enabled("zwayam") or "naukri" not in conn["boards"]:
        return channels
    p = _posting(job, conn, "naukri", user)
    try:
        publish(user, job, [{"portal": "zwayam", "boards": ["naukri"]}])
    except ApiError as err:
        set_status(p, "draft", " ".join(e.removeprefix("Naukri: ") for e in err.body.get("errors") or [err.body["error"]]))
    return [c for c in channels if c != "NAUKRI"]


def retry_board(job: dict, board: str) -> bool:
    """True if this board's badge belongs to a portal posting, which is then tried again."""
    p = next((p for p in postings_of(job["_id"]) if p["board"] == board), None)
    if not p:
        return False
    retry(p)
    return True

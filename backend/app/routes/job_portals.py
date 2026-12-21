"""Job portals: connect them, publish jobs to them, and receive their webhooks (app/integrations).

- Super Admin (and the legacy Admin) connects portals; recruiters publish, update and close jobs.
- Credentials are never returned, only masked.
- Publishing is queued; GET .../portals shows how it went."""

import hmac
import os

from fastapi import APIRouter, Depends, Request

from app.auth.security import require_auth, require_role
from app.database import persistence
from app.errors import ApiError
from app.integrations import records, service, worker
from app.integrations.base import PortalError, read_details
from app.integrations.registry import PORTALS, adapter_class, enabled_class
from app.routes.common import audit, get_app_base_url, read_body
from app.routes.recruitment import _can_read_pipeline, _is_recruiter, _job_or_404
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, now_iso
from app.auth.module_access import module_guard
from app.auth.role_sets import fixed

router = APIRouter()
require_role = module_guard("recruitment")  # role lists here follow the module's settings in Admin > Roles
CONNECT_ROLES = fixed("SUPER_ADMIN", "ADMIN")  # integration settings
MAX_WEBHOOK_BYTES = 4 * 1024 * 1024


def unscoped(path: str) -> bool:
    """Routes that talk to portals. They take the data lock themselves, for moments only (see main.sync_data)."""
    return path == "/api/job-portals/cron" or (path.startswith("/api/job-portals/") and path.endswith("/test"))


def _recruiter(user: dict = Depends(require_auth)) -> dict:
    if not _is_recruiter(user):
        raise ApiError(403, "Only HR can publish jobs to portals.")
    return user


def _reader(user: dict = Depends(require_auth)) -> dict:
    if not _can_read_pipeline(user):
        raise ApiError(403, "Access denied.")
    return user


# ------------------------------------------------------------------ connections

@router.get("/job-portals")
async def list_portals(user: dict = Depends(_reader)):
    return {"portals": [service.portal_view(service.org_of(user), cls) for cls in PORTALS.values() if cls.name != "mock" or service.job_portal_enabled("mock")],
            "environment": service.job_board_env(), "canConnect": user.get("role") in CONNECT_ROLES, "canPublish": _is_recruiter(user)}


@router.get("/job-portals/events")
async def list_events(postingId: str = "", user: dict = Depends(_reader)):
    return {"events": await records.list_events(service.org_of(user), postingId)}


@router.get("/job-portals/cron")
async def cron(request: Request):
    """Every minute from Vercel Cron (vercel.json), which sends 'Authorization: Bearer <CRON_SECRET>'."""
    secret = os.environ.get("CRON_SECRET") or ""
    if not secret or not hmac.compare_digest((request.headers.get("authorization") or "").encode(), f"Bearer {secret}".encode()):
        raise ApiError(401, "Not authorised.")
    return await worker.run_due()


def _webhook_view(request: Request, webhook: dict) -> dict:
    return {"url": get_app_base_url(request) + webhook["path"], "secret": webhook["secret"]}


@router.put("/job-portals/{portal}/connection")
async def connect(portal: str, request: Request, user: dict = Depends(require_role(CONNECT_ROLES))):
    conn, webhook = service.save_connection(user, portal, await read_body(request))
    audit(user, "JOB_PORTAL_SAVED", "RECRUITMENT", "PortalConnection", conn["_id"], {k: conn[k] for k in ("portal", "environment", "enabled", "boards")})
    return {"connection": service.connection_view(conn), "webhook": _webhook_view(request, webhook) if webhook else None}


@router.post("/job-portals/{portal}/webhook")
async def renew_webhook(portal: str, request: Request, user: dict = Depends(require_role(CONNECT_ROLES))):
    webhook = service.renew_webhook(service.org_of(user), portal)
    audit(user, "JOB_PORTAL_WEBHOOK_RENEWED", "RECRUITMENT", "PortalConnection", portal, {})
    return {"webhook": _webhook_view(request, webhook)}


@router.post("/job-portals/{portal}/test")
async def test_connection(portal: str, request: Request):
    """Asks the portal whether it accepts the credentials. Runs outside the data lock, so it signs the user in itself."""
    calls: list = []
    async with persistence.request_scope(writes=False):
        user = require_role(CONNECT_ROLES)(request)
        conn = service.connection(service.org_of(user), portal)
        if not conn:
            raise ApiError(404, f"{adapter_class(portal).label} is not connected.")
        service.usable_connection(service.org_of(user), portal)
        adapter, hidden = service.open_adapter(conn, log=calls.append)
        about = {"portal": portal, "organizationId": conn["organizationId"]}
    error = None
    try:
        await adapter.verify_credentials()
    except PortalError as err:
        error = str(err)
    async with persistence.request_scope():
        conn = modules_store.portalConnections.get(conn["_id"])
        if conn:
            conn.update({"status": "error", "lastError": error} if error else {"status": "connected", "lastError": None, "lastVerifiedAt": now_iso()})
            audit(user, "JOB_PORTAL_TESTED", "RECRUITMENT", "PortalConnection", conn["_id"], {"ok": not error})
    for entry in calls:
        await records.add_outbound(about, entry, hidden)
    return {"ok": not error, "detail": error or f"{adapter.label} accepted the credentials."}


@router.delete("/job-portals/{portal}/connection")
async def disconnect(portal: str, force: bool = False, user: dict = Depends(require_role(CONNECT_ROLES))):
    service.disconnect(service.org_of(user), portal, force)
    audit(user, "JOB_PORTAL_DISCONNECTED", "RECRUITMENT", "PortalConnection", portal, {"force": force})
    return {"success": True}


# ------------------------------------------------------------------ jobs

def _portals_of(job: dict) -> dict:
    return {"details": job.get("portalDetails") or {}, "postings": [service.posting_view(p) for p in service.postings_of(job["_id"])]}


@router.get("/recruitment/jobs/{job_id}/portals")
async def job_portals(job_id: str, user: dict = Depends(_reader)):
    return _portals_of(_job_or_404(job_id))


@router.put("/recruitment/jobs/{job_id}/portal-details")
async def save_details(job_id: str, request: Request, user: dict = Depends(_recruiter)):
    job = _job_or_404(job_id)
    details, errors = read_details(await read_body(request))
    if errors:
        raise ApiError(400, errors[0] if len(errors) == 1 else "Please fix the highlighted fields.", errors=errors)
    service.save_details(job, details)
    audit(user, "JOB_PORTAL_DETAILS_SAVED", "RECRUITMENT", "Job", job_id, {"details": job["portalDetails"]})
    return _portals_of(job)


@router.post("/recruitment/jobs/{job_id}/portals/publish")
async def publish(job_id: str, request: Request, user: dict = Depends(_recruiter)):
    """{"targets": [{"portal": "zwayam", "boards": ["naukri", "hirist"]}, {"portal": "foundit"}]}"""
    job = _job_or_404(job_id)
    done = service.publish(user, job, (await read_body(request)).get("targets"))
    audit(user, "JOB_PORTALS_PUBLISHED", "RECRUITMENT", "Job", job_id, {"boards": [p["board"] for p in done]})
    return _portals_of(job)


@router.post("/recruitment/jobs/{job_id}/portals/update")
async def update(job_id: str, user: dict = Depends(_recruiter)):
    job = _job_or_404(job_id)
    done = service.update_everywhere(job)
    audit(user, "JOB_PORTALS_UPDATED", "RECRUITMENT", "Job", job_id, {"boards": [p["board"] for p in done]})
    return _portals_of(job)


@router.post("/recruitment/jobs/{job_id}/portals/close")
async def close(job_id: str, request: Request, user: dict = Depends(_recruiter)):
    """Take the job off every portal, or only {"portals": [...]}. The job itself stays open here."""
    job = _job_or_404(job_id)
    portals = (await read_body(request)).get("portals")
    done = service.close_everywhere(job_id, portals if isinstance(portals, list) else None)
    audit(user, "JOB_PORTALS_CLOSED", "RECRUITMENT", "Job", job_id, {"boards": [p["board"] for p in done]})
    return _portals_of(job)


@router.post("/recruitment/postings/{posting_id}/retry")
async def retry(posting_id: str, request: Request, user: dict = Depends(_recruiter)):
    """After an unclear answer, send {"notLive": true} once the portal was checked, or {"externalId": "..."} if the job is there."""
    p = modules_store.jobPostings.get(posting_id)
    if not p or p["organizationId"] != service.org_of(user):
        raise ApiError(404, "Posting not found.")
    b = await read_body(request)
    service.retry(p, b.get("notLive") is True, js_str(b.get("externalId") or "").strip())
    audit(user, "JOB_PORTAL_RETRIED", "RECRUITMENT", "JobPosting", posting_id, {"notLive": b.get("notLive") is True, "externalId": b.get("externalId")})
    return {"posting": service.posting_view(p)}


# ------------------------------------------------------------------ webhooks

KEEP_HEADERS = ("content-type", "user-agent")


@router.post("/webhooks/{portal}/{tenant_token}", include_in_schema=False)
async def webhook(portal: str, tenant_token: str, request: Request):
    """From a portal, not from our users. Checked, stored and answered at once; worker.py handles it afterwards."""
    cls, conn = enabled_class(portal), service.connection_by_token(portal, tenant_token)
    if not conn or not conn["enabled"]:
        raise ApiError(404, "Endpoint not found.")
    body = await request.body()
    if len(body) > MAX_WEBHOOK_BYTES:
        raise ApiError(413, "Message too large.")
    headers, secret = {k.lower(): v for k, v in request.headers.items()}, service.webhook_secret(conn)
    if not cls.verify_webhook(headers, body, secret):
        raise ApiError(401, "Signature not accepted.")
    await records.add_event({"direction": "in", "state": "waiting", "dueAt": now_iso(), "attempts": 0, "portal": portal, "organizationId": conn["organizationId"],
                             "connectionId": conn["_id"], "headers": {k: headers[k] for k in KEEP_HEADERS if k in headers},
                             "body": body.decode("utf-8", "replace").replace(secret, records.HIDDEN)})
    return {"received": True}

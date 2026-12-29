from app import config  # noqa: F401  - loads .env before anything reads os.environ

import asyncio
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import FRONTEND_DIST, IS_VERCEL, PORT, is_production
from app.database import persistence
from app.services import intimations
from app.errors import ApiError
from app.integrations import worker as job_portal_worker
from app.request_context import ip_of, reset_client_ip, set_client_ip
from app.auth.role_sets import reset_request_method, set_request_method
from app.request_path import RequestPathMiddleware
from app.routes import (
    admin,
    ai_assist,
    automation,
    assets,
    attendance,
    attendance_mgmt,
    auth,
    benefits,
    bulk_upload,
    manager_transfer,
    pay_schedules,
    common,
    documents,
    employees,
    exits,
    feeds,
    finance,
    helpdesk,
    job_portals,
    leave,
    onboarding,
    operations,
    organization,
    payroll,
    payroll_calculators,
    salary_controls,
    performance,
    performance_appraisal,
    performance_feedback,
    performance_ops,
    policies,
    rbac,
    recruitment,
    recruitment_ai,
    tds_challans,
    workflow,
    reports,
    tax_declarations,
)


async def policy_review_loop() -> None:
    """Long-running servers only, every 6 hours: policy review reminders and scheduled reports that are due."""
    from app.routes.reports import run_due_schedules
    from app.utils.policy_reviews import run_review_reminders
    while True:
        await asyncio.sleep(90)
        for name, job in (("policy review reminders", run_review_reminders), ("scheduled reports", run_due_schedules)):
            try:
                async with persistence.request_scope():
                    await job()
            except Exception as err:  # noqa: BLE001 - never kill the loop
                print(f"[jobs] {name} run failed:", err)
        await asyncio.sleep(6 * 3600 - 90)


async def autopilot_loop() -> None:
    """Long-running servers only, every hour: the Autopilot jobs that are switched on (each does a day's work once).
    On Vercel, Vercel Cron calls /api/automation/cron instead."""
    from app.services.automation import run_daily
    while True:
        await asyncio.sleep(120)
        try:
            async with persistence.request_scope():
                await run_daily()
        except Exception as err:  # noqa: BLE001 - never kill the loop
            print("[autopilot] run failed:", err)
        await asyncio.sleep(3600 - 120)


@asynccontextmanager
async def lifespan(_: FastAPI):
    # On Vercel this may not run at all; persistence also connects lazily on the first request.
    await persistence.connect()
    # Performance reminders; does nothing until HR switches them on. On Vercel, Vercel Cron
    # calls /api/performance/reminders/cron instead (see vercel.json).
    reminders = None if IS_VERCEL else asyncio.get_running_loop().create_task(performance_ops.reminder_loop())
    portal_work = None if IS_VERCEL else asyncio.get_running_loop().create_task(job_portal_worker.loop())
    # Yearly policy review reminders to HR (a week and a day before); Vercel Cron on Vercel.
    policy_reviews = None if IS_VERCEL else asyncio.get_running_loop().create_task(policy_review_loop())
    autopilot = None if IS_VERCEL or os.environ.get("AUTOPILOT_LOOP") == "off" else asyncio.get_running_loop().create_task(autopilot_loop())
    print(f"[RHYA HRMS] Server running on http://0.0.0.0:{PORT}")
    yield
    for task in (reminders, portal_work, policy_reviews, autopilot):
        if task:
            task.cancel()
    print("[RHYA HRMS] Shutting down, saving data...")
    await persistence.flush_and_close()


app = FastAPI(title="vetan.ai HRMS API", version="2.0.0", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None)


# ------------------------------------------------------------------ errors

@app.exception_handler(ApiError)
async def api_error_handler(_: Request, exc: ApiError):
    return JSONResponse(exc.body, status_code=exc.status)


@app.exception_handler(StarletteHTTPException)
async def http_error_handler(_: Request, exc: StarletteHTTPException):
    message = exc.detail if isinstance(exc.detail, str) else "Request failed."
    if exc.status_code == 404 and message == "Not Found":
        message = "Endpoint not found."
    return JSONResponse({"error": message}, status_code=exc.status_code)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_: Request, exc: RequestValidationError):
    return JSONResponse({"error": "Invalid request.", "details": exc.errors()}, status_code=400)


@app.exception_handler(Exception)
async def unhandled_error_handler(_: Request, exc: Exception):
    print("[RHYA HRMS] Unhandled error:", repr(exc))
    return JSONResponse({"error": "Internal server error."}, status_code=500)


# ------------------------------------------------------------- persistence

def _safe_begin():
    if (os.environ.get("INTIMATION_EMAILS") or "on").strip().lower() in ("off", "false", "0"):
        return None  # intimation emails switched off for this deployment
    try:
        return intimations.begin()
    except Exception as err:  # noqa: BLE001 - never block the change itself
        print("[intimations] snapshot failed:", err)
        return None


async def _send_intimations(request: Request, before: dict) -> None:
    """Email approvers and employees about the approvals this request moved (app/services/intimations.py)."""
    from app.auth.security import require_auth
    from app.routes.common import get_app_base_url
    try:
        actor = require_auth(request)
    except Exception:  # noqa: BLE001 - e.g. a candidate's public form: no signed-in actor
        actor = None
    from app.services.automation import remember_request
    remember_request(request)
    # Serverless functions may stop once they reply, so send before replying there
    await intimations.after_change(before, actor, get_app_base_url(request), wait=IS_VERCEL)


@app.middleware("http")
async def sync_data(request: Request, call_next):
    """Load other instances' changes before each API request and save this one's before replying."""
    if not request.url.path.startswith("/api"):
        return await call_next(request)
    ip_token = set_client_ip(ip_of(request))  # audit entries record the caller's real IP
    method_token = set_request_method(request.method)  # role checks: a GET is a view, anything else a change
    try:
        if job_portals.unscoped(request.url.path):
            return await call_next(request)
        writes = request.method not in ("GET", "HEAD", "OPTIONS")
        async with persistence.request_scope(writes=writes):
            before = _safe_begin() if writes else None
            response = await call_next(request)
            if before is not None and response.status_code < 400:
                await _send_intimations(request, before)
            return response
    finally:
        reset_request_method(method_token)
        reset_client_ip(ip_token)


# Added last, so it runs first: fixes the request path before routing (see app/request_path.py)
app.add_middleware(RequestPathMiddleware)


# ------------------------------------------------------------------ routes

for module in (automation, auth, employees, exits, organization, onboarding, documents, attendance_mgmt, attendance, leave, finance, benefits, assets, helpdesk, reports, admin,
               payroll, payroll_calculators, salary_controls, bulk_upload, manager_transfer, pay_schedules, performance, performance_feedback, performance_appraisal, performance_ops, policies, rbac, recruitment, recruitment_ai, tds_challans, workflow, job_portals, operations, tax_declarations, feeds, ai_assist):
    app.include_router(module.router, prefix="/api")


@app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
async def api_not_found(path: str):
    raise ApiError(404, "Endpoint not found.")


# Public files: ONLY organisation logos (never employee documents)
@app.get("/uploads/logos/{name}", include_in_schema=False)
async def logo_file(name: str):
    response = await common.stored_file_response(common.LOGOS, name, name, inline=True)
    if not response:
        raise ApiError(404, "Logo not found.")
    response.headers["Cache-Control"] = "public, max-age=86400"
    return response


# Built frontend (frontend/dist). Only served when it exists, e.g. in production;
# in development the Vite dev server serves the UI and proxies /api here.
if (FRONTEND_DIST / "index.html").is_file():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets", check_dir=False), name="frontend-assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa(full_path: str):
        candidate = (FRONTEND_DIST / full_path).resolve()
        if full_path and candidate.is_file() and FRONTEND_DIST.resolve() in candidate.parents:
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST / "index.html")
elif is_production():
    print('[RHYA HRMS] frontend/dist not found; run "npm run build" in frontend/. Serving API only.')


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host="0.0.0.0", port=PORT)

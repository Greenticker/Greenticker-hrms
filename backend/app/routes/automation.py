"""Autopilot: settings, runs, compliance calendar, joiner / leaver tasks, drafted letters, data-quality check,
missed punches, team leave clashes, and approve-from-email pages. The jobs themselves: services/automation.py."""

import os
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse

from app.auth.module_access import require_write
from app.auth.security import require_auth, require_role
from app.errors import ApiError
from app.routes.common import audit, read_body
from app.services import automation as auto
from app.services.mailer import esc
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, now_iso
from app.utils.workflow import employee_name, my_employee_id

router = APIRouter()

EDITORS = ("SUPER_ADMIN", "ADMIN", "ADMIN_1", "HR")
VIEWERS = EDITORS + ("ADMIN_2", "FINANCE", "AUDITORS")


def _remember(request: Request) -> None:
    auto.remember_request(request)


def _pms_on() -> bool:
    from app.routes.performance_ops import reminders_enabled
    return reminders_enabled()


# ------------------------------------------------------------------ settings and runs

@router.get("/automation")
async def overview(request: Request, user: dict = Depends(require_role(VIEWERS))):
    _remember(request)
    return {"jobs": auto.JOBS, "settings": auto.settings(), "runs": auto.state()["runs"][:15], "canEdit": user.get("role") in EDITORS,
            "pmsNudges": _pms_on(), "emailLinksReady": bool(auto.api_url()), "appUrlKnown": bool(auto.app_url()),
            "openTasks": sum(1 for t in modules_store.autopilotTasks.values() if t.get("status") == "OPEN"),
            "draftLetters": sum(1 for l in modules_store.issuedLetters.values() if l.get("status") == "DRAFT")}


def _clean(job: dict, cur: dict, b: dict) -> tuple:
    new, errors = dict(cur), []
    if "enabled" in b:
        new["enabled"] = bool(b["enabled"])
    for f in job["fields"]:
        if f["key"] not in b:
            continue
        v = b[f["key"]]
        if f["type"] == "bool":
            new[f["key"]] = bool(v)
        elif f["type"] == "number":
            try:
                n = int(float(v))
            except (TypeError, ValueError):
                errors.append(f"{f['label']} must be a number.")
                continue
            if not f.get("min", 0) <= n <= f.get("max", 10 ** 6):
                errors.append(f"{f['label']} must be {f.get('min')}–{f.get('max')}.")
                continue
            new[f["key"]] = n
        elif f["type"] == "select":
            if str(v) not in [o[0] for o in f["options"]]:
                errors.append(f"Choose a valid {f['label'].lower()}.")
                continue
            new[f["key"]] = str(v)
    if job["key"] == "approvalReminders" and new["escalateAfterDays"] <= new["remindAfterDays"]:
        errors.append("Escalate after must be more days than remind after.")
    return new, errors


@router.put("/automation/settings/{key}")
async def save_setting(key: str, request: Request, user: dict = Depends(require_role(EDITORS))):
    b = await read_body(request)
    if key == "pmsNudges":
        from app.routes import performance_ops as po
        old = _pms_on()
        enabled = bool(b.get("enabled"))
        po.pms_store.pmsSettings["reminders"] = po.stamp({"_id": "reminders", "enabled": enabled}, user)
        audit(user, "PMS_REMINDERS_" + ("ENABLED" if enabled else "DISABLED"), "PERFORMANCE", "pms_settings", "reminders", {"old": old, "new": enabled})
        return {"pmsNudges": enabled}
    job = next((j for j in auto.JOBS if j["key"] == key), None)
    if not job:
        raise ApiError(404, "Unknown automation.")
    s = auto.settings()
    new, errors = _clean(job, s[key], b)
    if errors:
        raise ApiError(400, errors[0], errors=errors)
    old = dict(s[key])
    s[key] = new
    audit(user, "AUTOPILOT_SETTING_CHANGED", "ADMIN", "Autopilot", key,
          {"changes": [{"field": k, "old": old.get(k), "new": v} for k, v in new.items() if old.get(k) != v]})
    _remember(request)
    return {"setting": new}


@router.post("/automation/run")
async def run_now(request: Request, user: dict = Depends(require_role(EDITORS))):
    _remember(request)
    only = js_str((await read_body(request)).get("only") or "") or None
    if only and only not in auto.JOB_KEYS:
        raise ApiError(400, "Unknown automation.")
    entry = await auto.run_daily(only)
    audit(user, "AUTOPILOT_RUN", "ADMIN", "Autopilot", only or "all", {"counts": entry["counts"], "emails": entry["emails"]})
    return entry


@router.get("/automation/cron")
async def cron(request: Request):
    """Vercel Cron (backend/vercel.json), every hour; sends 'Authorization: Bearer <CRON_SECRET>'."""
    secret = os.environ.get("CRON_SECRET") or ""
    if not secret or request.headers.get("authorization") != f"Bearer {secret}":
        raise ApiError(401, "Not authorised.")
    _remember(request)
    return await auto.run_daily()


# ------------------------------------------------------------------ compliance calendar

def _payroll_roles():
    from app.routes.payroll import MAKER, READ_ALL
    return MAKER, READ_ALL + ("ACCOUNTS",)


@router.get("/automation/compliance")
async def compliance(user: dict = Depends(require_auth)):
    maker, readers = _payroll_roles()
    if user.get("role") not in readers:
        raise ApiError(403, "Access denied.")
    return {"items": auto.compliance_items(), "canMark": user.get("role") in maker, "remindersOn": bool(auto.on("compliance"))}


@router.post("/automation/compliance/{key:path}/done")
async def compliance_done(key: str, request: Request, user: dict = Depends(require_auth)):
    maker, _ = _payroll_roles()
    if user.get("role") not in maker:
        raise ApiError(403, "Only payroll can mark filings as done.")
    item = next((i for i in auto.compliance_items() if i["key"] == key), None)
    if not item or not item["canMark"]:
        raise ApiError(404, "This item can't be marked here." if item else "Compliance item not found.")
    reference = js_str((await read_body(request)).get("reference") or "").strip()[:60]
    if not reference:
        raise ApiError(400, "Give the challan / acknowledgement number.")
    auto.state()["compliance"][key] = {"by": f"{user.get('firstName') or ''} {user.get('lastName') or ''}".strip(), "at": now_iso(), "reference": reference}
    audit(user, "COMPLIANCE_MARKED_DONE", "PAYROLL", "Compliance", key, {"reference": reference, "dueDate": item["dueDate"]})
    return {"items": auto.compliance_items()}


@router.delete("/automation/compliance/{key:path}/done")
async def compliance_undo(key: str, user: dict = Depends(require_auth)):
    maker, _ = _payroll_roles()
    if user.get("role") not in maker:
        raise ApiError(403, "Only payroll can change this.")
    old = auto.state()["compliance"].pop(key, None)
    if not old:
        raise ApiError(404, "This item is not marked as done.")
    audit(user, "COMPLIANCE_MARK_REMOVED", "PAYROLL", "Compliance", key, {"old": old})
    return {"items": auto.compliance_items()}


# ------------------------------------------------------------------ data quality

@router.get("/automation/data-quality")
async def data_quality(user: dict = Depends(require_auth)):
    from app.auth.employee_access import MASTER_WRITE_ROLES
    if user.get("role") not in MASTER_WRITE_ROLES + ("AUDITORS",):
        raise ApiError(403, "Access denied.")
    return auto.data_quality()


# ------------------------------------------------------------------ tasks

def _task_mine(t: dict, user: dict) -> bool:
    return any(u["_id"] == user["_id"] for u in auto.task_owners(t))


@router.get("/automation/tasks")
async def tasks(scope: str = "mine", status: str = "OPEN", user: dict = Depends(require_auth)):
    see_all = user.get("role") in EDITORS + ("AUDITORS",)
    rows = [t for t in modules_store.autopilotTasks.values()
            if (status == "ALL" or t.get("status") == status) and ((see_all and scope == "all") or _task_mine(t, user))]
    rows.sort(key=lambda t: (t.get("dueDate") or "9999", t.get("employeeName") or ""))
    return {"tasks": [{**t, "mine": _task_mine(t, user)} for t in rows], "canSeeAll": see_all}


@router.post("/automation/tasks/{tid}/{action}")
async def task_action(tid: str, action: str, request: Request, user: dict = Depends(require_auth)):
    t = modules_store.autopilotTasks.get(tid)
    if not t:
        raise ApiError(404, "Task not found.")
    if not (_task_mine(t, user) or user.get("role") in EDITORS):
        raise ApiError(403, "This task is not yours.")
    if action not in ("done", "reopen"):
        raise ApiError(400, "Unknown action.")
    note = js_str((await read_body(request)).get("note") or "").strip()[:300]
    if action == "done":
        t.update({"status": "DONE", "doneAt": now_iso(), "doneBy": f"{user.get('firstName') or ''} {user.get('lastName') or ''}".strip(), "note": note or None})
    else:
        t.update({"status": "OPEN", "doneAt": None, "doneBy": None})
    audit(user, "AUTOPILOT_TASK_" + action.upper(), "ONBOARDING" if t["kind"] == "JOINER" else "EXIT", "Task", tid, {"title": t["title"], "employeeCode": t.get("employeeCode")})
    return {"task": {**t, "mine": _task_mine(t, user)}}


# ------------------------------------------------------------------ letters

@router.get("/automation/letters")
async def letters(status: str = "DRAFT", user: dict = Depends(require_write("core_hr"))):
    rows = [l for l in modules_store.issuedLetters.values() if status == "ALL" or l.get("status") == status]
    return {"letters": sorted(rows, key=lambda l: l.get("createdAt") or "", reverse=True)}


def _letter(lid: str) -> dict:
    l = modules_store.issuedLetters.get(lid)
    if not l:
        raise ApiError(404, "Letter not found.")
    return l


@router.put("/automation/letters/{lid}")
async def edit_letter(lid: str, request: Request, user: dict = Depends(require_write("core_hr"))):
    from app.routes.ai_assist import clean_letter_html
    l = _letter(lid)
    if l["status"] != "DRAFT":
        raise ApiError(409, "Only a draft letter can be changed.")
    b = await read_body(request)
    if "content" in b:
        l["content"] = clean_letter_html(js_str(b["content"]))[0]
    if js_str(b.get("subject") or "").strip():
        l["subject"] = js_str(b["subject"]).strip()[:200]
    l["updatedAt"] = now_iso()
    audit(user, "LETTER_EDITED", "CORE_HR", "Letter", lid, {"kind": l["kind"]})
    return {"letter": l}


@router.post("/automation/letters/{lid}/{action}")
async def letter_action(lid: str, action: str, user: dict = Depends(require_write("core_hr"))):
    l = _letter(lid)
    if l["status"] != "DRAFT":
        raise ApiError(409, "This letter has already been " + l["status"].lower() + ".")
    if action == "issue":
        return {"letter": await auto.issue_letter(l, user)}
    if action == "discard":
        l.update({"status": "DISCARDED", "discardedAt": now_iso()})
        audit(user, "LETTER_DISCARDED", "CORE_HR", "Letter", lid, {"kind": l["kind"]})
        return {"letter": l}
    raise ApiError(400, "Unknown action.")


@router.get("/letters/mine")
async def my_letters(user: dict = Depends(require_auth)):
    me = my_employee_id(user)
    rows = [l for l in modules_store.issuedLetters.values() if me and l.get("employeeId") == me and l.get("status") == "ISSUED"]
    return {"letters": sorted(rows, key=lambda l: l.get("issuedAt") or "", reverse=True)}


# ------------------------------------------------------------------ employees: missed punches, leave clashes

@router.get("/attendance/missed-punches")
async def my_missed_punches(user: dict = Depends(require_auth)):
    me = my_employee_id(user)
    return {"days": auto.missed_punches(me) if me else []}


@router.get("/leave/team-overlap")
async def team_overlap(start: str, end: str, user: dict = Depends(require_auth)):
    """Teammates (same manager, plus the manager) and, for managers, their reports on leave in [start, end]."""
    me = my_employee_id(user)
    try:
        a, b = date.fromisoformat(start[:10]), date.fromisoformat(end[:10])
    except ValueError:
        raise ApiError(400, "Dates must be YYYY-MM-DD.")
    if not me:
        return {"people": [], "teamSize": 0}
    if b < a:
        a, b = b, a
    emp = db_store.employees.get(me) or {}
    mgr = emp.get("reportingManagerId")
    team = {e["_id"] for e in db_store.employees.values() if e["_id"] != me and auto._active(e)
            and ((mgr and (e.get("reportingManagerId") == mgr or e["_id"] == mgr)) or e.get("reportingManagerId") == me)}
    people = {}
    for r in modules_store.leaveRequests.values():
        if r.get("employeeId") in team and r.get("status") in ("APPROVED", "PENDING") and (r.get("startDate") or "") <= b.isoformat() and (r.get("endDate") or "") >= a.isoformat():
            people.setdefault(r["employeeId"], []).append({"from": r.get("startDate"), "to": r.get("endDate"), "status": r.get("status")})
    return {"teamSize": len(team), "people": [{"employeeId": k, "employeeName": employee_name(k), "isManager": k == mgr, "leaves": v} for k, v in people.items()]}


# ------------------------------------------------------------------ approve from email

PAGE = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>{title}</title></head>
<body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<div style="max-width:560px;margin:40px auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:24px">{body}</div></body></html>"""


def _page(title: str, body: str, status: int = 200) -> HTMLResponse:
    return HTMLResponse(PAGE.format(title=esc(title), body=body), status_code=status,
                        headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY"})


def _msg(title: str, text: str, status: int = 200) -> HTMLResponse:
    return _page(title, f"<h2 style='margin-top:0'>{esc(title)}</h2><p>{esc(text)}</p>", status)


def _check(token: str) -> tuple:
    """(token data, user, flow, item, action spec) or an HTMLResponse to show instead."""
    from app.routes.workflow import _build, _can_act, _flow, _record
    if not auto.on("emailApprovals"):
        return None, _msg("Approving from email is switched off", "Open the HRMS to act on this request.", 403)
    from app.services.email_actions import read_token
    data = read_token(token)
    if not data:
        return None, _msg("This link has expired", "Open the HRMS to act on this request.", 410)
    if data.get("jti") in auto.state()["usedTokens"]:
        return None, _msg("This link has already been used", "Each email link works once. Open the HRMS to see the request.", 410)
    user = db_store.users.get(data["sub"])
    if not user or user.get("isActive", True) is False:
        return None, _msg("This link can't be used", "Your login is not active.", 403)
    try:
        f = _flow(data["f"])
        raw = _record(f, data["r"])
    except ApiError:
        return None, _msg("Request not found", "It may have been withdrawn or deleted.", 404)
    if auto.stage_stamp(f.id, data["r"]) != data["s"]:
        return None, _msg("This request has moved on", "Someone has already acted on it, or it changed after the email was sent. Open the HRMS to see where it is.", 409)
    capacity = _can_act(f, user, data["r"], raw)
    if not capacity:
        return None, _msg("This request is not waiting for you", "Open the HRMS to see where it is.", 403)
    spec = next((a for a in ((f.actions_by or {}).get(capacity) or f.actions) if a["id"] == data["a"]), None)
    it = _build(f, user, data["r"], raw)
    if not spec or not it:
        return None, _msg("This link can't be used", "Open the HRMS to act on this request.", 400)
    return (data, user, f, it, spec), None


@router.get("/workflow/email-action")
async def email_action_page(t: str = ""):
    ok, err = _check(t)
    if err:
        return err
    data, user, f, it, spec = ok
    rows = "".join(f"<tr><td style='padding:5px 8px;color:#64748b;width:150px'>{esc(k)}</td><td style='padding:5px 8px'>{esc(v)}</td></tr>"
                   for k, v in auto._rows(it) if v not in (None, ""))
    need = spec["comment"] == "required"
    colour = "#b91c1c" if data["a"] == "REJECT" else "#047857"
    body = (f"<h2 style='margin-top:0'>{esc(spec['label'])}: {esc(it.get('title'))}</h2>"
            f"<p style='color:#475569'>Signed in by email link as {esc((user.get('firstName') or '') + ' ' + (user.get('lastName') or ''))}.</p>"
            f"<table style='border-collapse:collapse;font-size:14px;width:100%;margin:10px 0'>{rows}</table>"
            f"<form method='post' action=''><input type='hidden' name='t' value='{esc(t)}'>"
            f"<label style='display:block;font-size:13px;margin:10px 0 4px'>Comment{' (required)' if need else ' (optional)'}</label>"
            f"<textarea name='comment' rows='3' {'required' if need else ''} style='width:100%;box-sizing:border-box;padding:8px;border:1px solid #cbd5e1;border-radius:6px'></textarea>"
            f"<button type='submit' style='margin-top:12px;background:{colour};color:#fff;border:0;padding:10px 18px;border-radius:6px;font-size:14px;cursor:pointer'>"
            f"Confirm: {esc(spec['label'])}</button></form>")
    return _page(f"{spec['label']}: {it.get('title')}", body)


@router.post("/workflow/email-action")
async def email_action_do(request: Request, t: str = ""):
    from app.routes.workflow import _act
    b = await read_body(request)
    token = js_str(b.get("t") or t)
    ok, err = _check(token)
    if err:
        return err
    data, user, f, it, spec = ok
    comment = js_str(b.get("comment") or "").strip()[:1000]
    if spec["comment"] == "required" and not comment:
        return _msg("A comment is needed", f"Go back and write why you want to {spec['label'].lower()}.", 400)
    auto.state()["usedTokens"][data["jti"]] = data.get("exp")
    try:
        await _act(user, f.id, data["r"], data["a"], comment, {})
    except ApiError as e:
        return _msg("That didn't work", (e.body or {}).get("message") or "Open the HRMS to act on this request.", e.status)
    audit(user, "WORKFLOW_EMAIL_ACTION", "WORKFLOW", f.label, data["r"], {"action": data["a"], "comment": comment or None, "via": "email link"})
    return _msg("Done", f"{it.get('title')} for {it.get('employeeName') or 'the employee'}: {spec['label'].lower()} recorded. You can close this page.")

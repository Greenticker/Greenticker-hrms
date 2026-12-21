"""
Scheduled pay inputs (Payroll > Pay inputs > Scheduled deductions and payments).

A schedule repeats one pay input for an employee every month from a start month until a
"till" month (or until it is stopped). Any single month can be overridden with a different
amount or skipped. The rows a schedule puts into each month are ordinary pay inputs
(utils/pay_schedules.py); approving a month locks its rows like any other input.
"""
from typing import Optional

from fastapi import APIRouter, Depends, Request

from app.auth.security import require_role
from app.errors import ApiError
from app.routes.common import audit, read_body
from app.routes.payroll import MAKER, READ_ALL, _month
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, now_iso, now_ms, rand_base36
from app.utils.pay_schedules import (
    MAX_MONTHS, SCHEDULE_KINDS, amount_for, last_month, months_between, progress, resync_open_months, shift,
)
from app.utils.workflow import PAYROLL_INPUT_KINDS, PAYROLL_SPECIAL_KINDS, actor_name, employee_name, my_employee_id, payroll_month_locked
from app.auth.module_access import module_guard

router = APIRouter()
require_role = module_guard("payroll")  # role lists here follow the module's settings in Admin > Roles


def _amount(value, kind: str, what: str = "Monthly amount") -> float:
    try:
        amount = round(float(value if value not in (None, "") else "x"), 2)
    except (TypeError, ValueError):
        raise ApiError(400, f"{what} must be a number.")
    if amount < 0 or (amount == 0 and kind not in PAYROLL_SPECIAL_KINDS):
        raise ApiError(400, f"{what} must be above zero." + (" Use 'skip' to leave a month out." if what != "Monthly amount" else ""))
    return amount


def _paid_months(s: dict) -> list:
    prefix = f"sched:{s['_id']}:"
    return sorted(r["month"] for r in modules_store.payrollInputs.values()
                  if (r.get("sourceId") or "").startswith(prefix) and r.get("status") == "PROCESSED")


def check_schedule(user: dict, b: dict, existing: Optional[dict] = None) -> dict:
    """Validates a new schedule or a change. Every problem is reported together."""
    errors = []
    emp_id = existing["employeeId"] if existing else b.get("employeeId")
    kind = existing["kind"] if existing else b.get("kind")
    if not existing:
        if emp_id not in db_store.employees:
            raise ApiError(404, "Employee not found.")
        if emp_id == my_employee_id(user):
            raise ApiError(403, "You cannot schedule pay inputs for yourself.")
        if kind not in SCHEDULE_KINDS:
            raise ApiError(400, f"Type must be one of: {', '.join(PAYROLL_INPUT_KINDS[k][0] for k in SCHEDULE_KINDS)}.")
    try:
        amount = _amount(b.get("amount"), kind)
    except ApiError as e:
        errors.append(e.body["error"])
        amount = 0
    start = js_str(b.get("startMonth") or (existing or {}).get("startMonth") or "")[:7]
    try:
        start = _month(start)
    except ApiError:
        errors.append("From month must be a month as YYYY-MM.")
        start = ""
    end = js_str(b.get("endMonth") or "")[:7] or None
    if end:
        try:
            end = _month(end)
        except ApiError:
            errors.append("Till month must be a month as YYYY-MM, or blank to run until stopped.")
            end = None
    if start and end:
        if end < start:
            errors.append("Till month cannot be before the from month.")
        elif len(months_between(start, end)) > MAX_MONTHS:
            errors.append(f"A schedule can run for at most {MAX_MONTHS} months ({MAX_MONTHS // 12} years).")
    if start:
        paid = _paid_months(existing) if existing else []
        if existing and paid:
            if start != existing["startMonth"]:
                errors.append(f"The from month cannot change: {len(paid)} month(s) have already been paid.")
            if end and end < paid[-1]:
                errors.append(f"The till month cannot be before {paid[-1]}, which has already been paid.")
        elif (not existing or start != existing["startMonth"]) and payroll_month_locked(start):
            errors.append(f"Payroll for {start} is locked; start from a later month.")
        if existing and existing.get("stoppedFrom"):
            errors.append("This schedule has been stopped. Create a new schedule instead.")
    label = js_str(b.get("label") or "").strip()[:120]
    if errors:
        raise ApiError(400, errors[0] if len(errors) == 1 else "Please fix the schedule.", errors=errors)
    return {"employeeId": emp_id, "kind": kind, "amount": amount, "startMonth": start, "endMonth": end,
            "label": label or PAYROLL_INPUT_KINDS[kind][0], "notes": js_str(b.get("notes") or "").strip()[:500]}


def save_schedule(user: dict, f: dict) -> dict:
    sid = f"sch_{now_ms()}_{rand_base36(5)}"
    s = {"_id": sid, **f, "overrides": {}, "status": "ACTIVE", "createdAt": now_iso(), "createdBy": actor_name(user),
         "createdByUserId": user["_id"]}
    modules_store.paySchedules[sid] = s
    resync_open_months(s)
    audit(user, "PAY_SCHEDULE_CREATED", "PAYROLL", "PaySchedule", sid,
          {k: f[k] for k in ("employeeId", "kind", "amount", "startMonth", "endMonth")})
    return s


def _status(s: dict) -> str:
    if s.get("stoppedFrom"):
        return "STOPPED"
    end = last_month(s)
    if end and all(payroll_month_locked(m) for m in months_between(s["startMonth"], end)):
        return "COMPLETED"
    return "ACTIVE"


def _view(s: dict) -> dict:
    emp = db_store.employees.get(s["employeeId"]) or {}
    return {**s, "employeeName": employee_name(s["employeeId"]), "employeeCode": emp.get("employeeCode"),
            "kindLabel": PAYROLL_INPUT_KINDS[s["kind"]][0], "earning": PAYROLL_INPUT_KINDS[s["kind"]][1],
            "status": _status(s), "lastMonth": last_month(s), "progress": progress(s)}


def _get(schedule_id: str) -> dict:
    s = modules_store.paySchedules.get(schedule_id)
    if not s:
        raise ApiError(404, "Schedule not found.")
    return s


def _maker_check(user: dict, s: dict) -> None:
    if s["employeeId"] == my_employee_id(user):
        raise ApiError(403, "You cannot change a schedule for yourself.")


@router.get("/payroll/schedules")
async def list_schedules(user: dict = Depends(require_role(READ_ALL))):
    rows = sorted((_view(s) for s in modules_store.paySchedules.values()), key=lambda r: (r["status"] != "ACTIVE", r["employeeName"], r["startMonth"]))
    return {"schedules": rows, "kinds": [{"kind": k, "label": PAYROLL_INPUT_KINDS[k][0], "earning": PAYROLL_INPUT_KINDS[k][1],
                                          "zeroAllowed": k in PAYROLL_SPECIAL_KINDS} for k in SCHEDULE_KINDS],
            "maxMonths": MAX_MONTHS}


@router.get("/payroll/schedules/{schedule_id}")
async def get_schedule(schedule_id: str, user: dict = Depends(require_role(READ_ALL))):
    s = _get(schedule_id)
    end = last_month(s) or shift(max(s["startMonth"], now_iso()[:7]), 11)
    paid = {r["month"]: r for r in modules_store.payrollInputs.values()
            if (r.get("sourceId") or "").startswith(f"sched:{s['_id']}:") and r.get("status") == "PROCESSED"}
    months = [{"month": m, "amount": amount_for(s, m), "planned": s["amount"], "override": (s.get("overrides") or {}).get(m),
               "locked": payroll_month_locked(m), "paid": m in paid, "paidAmount": (paid.get(m) or {}).get("amount")}
              for m in months_between(s["startMonth"], end)]
    return {"schedule": _view(s), "months": months, "openEnded": not last_month(s)}


@router.post("/payroll/schedules", status_code=201)
async def create_schedule(request: Request, user: dict = Depends(require_role(MAKER))):
    return {"schedule": _view(save_schedule(user, check_schedule(user, await read_body(request))))}


@router.put("/payroll/schedules/{schedule_id}")
async def update_schedule(schedule_id: str, request: Request, user: dict = Depends(require_role(MAKER))):
    s = _get(schedule_id)
    _maker_check(user, s)
    f = check_schedule(user, await read_body(request), s)
    end = f["endMonth"]
    # Overrides that fall outside the new period no longer mean anything
    s["overrides"] = {m: o for m, o in (s.get("overrides") or {}).items() if m >= f["startMonth"] and (not end or m <= end)}
    s.update({k: f[k] for k in ("amount", "startMonth", "endMonth", "label", "notes")}, updatedAt=now_iso(), updatedBy=actor_name(user))
    resync_open_months(s)
    audit(user, "PAY_SCHEDULE_UPDATED", "PAYROLL", "PaySchedule", s["_id"], {k: f[k] for k in ("amount", "startMonth", "endMonth")})
    return {"schedule": _view(s)}


def _override_month(s: dict, month: str) -> str:
    month = _month(month)
    end = last_month(s)
    if month < s["startMonth"] or (end and month > end):
        raise ApiError(400, f"{month} is outside this schedule ({s['startMonth']} to {end or 'until stopped'}).")
    if payroll_month_locked(month):
        raise ApiError(409, f"Payroll for {month} is locked; that month can no longer change.")
    return month


@router.put("/payroll/schedules/{schedule_id}/months/{month}")
async def override_month(schedule_id: str, month: str, request: Request, user: dict = Depends(require_role(MAKER))):
    """One month differs: {"amount": 2500} or {"skip": true}, with an optional note."""
    s = _get(schedule_id)
    _maker_check(user, s)
    month = _override_month(s, month)
    b = await read_body(request)
    note = js_str(b.get("note") or "").strip()[:200] or None
    o = {"skip": True} if b.get("skip") else {"amount": _amount(b.get("amount"), s["kind"], f"Amount for {month}")}
    s.setdefault("overrides", {})[month] = {**o, "note": note, "by": actor_name(user), "at": now_iso()}
    s["updatedAt"] = now_iso()
    resync_open_months(s)
    audit(user, "PAY_SCHEDULE_MONTH_OVERRIDDEN", "PAYROLL", "PaySchedule", s["_id"], {"month": month, **o})
    return {"schedule": _view(s)}


@router.delete("/payroll/schedules/{schedule_id}/months/{month}")
async def clear_override(schedule_id: str, month: str, user: dict = Depends(require_role(MAKER))):
    s = _get(schedule_id)
    _maker_check(user, s)
    month = _override_month(s, month)
    if (s.get("overrides") or {}).pop(month, None) is None:
        raise ApiError(404, f"{month} has no override.")
    resync_open_months(s)
    audit(user, "PAY_SCHEDULE_MONTH_RESET", "PAYROLL", "PaySchedule", s["_id"], {"month": month})
    return {"schedule": _view(s)}


@router.post("/payroll/schedules/{schedule_id}/stop")
async def stop_schedule(schedule_id: str, request: Request, user: dict = Depends(require_role(MAKER))):
    """Stops the schedule from a month on (default: the first month that is not locked). Paid months stay paid."""
    s = _get(schedule_id)
    _maker_check(user, s)
    if s.get("stoppedFrom"):
        raise ApiError(409, "This schedule is already stopped.")
    b = await read_body(request)
    first_open = s["startMonth"]
    while payroll_month_locked(first_open):
        first_open = shift(first_open, 1)
    month = _month(b.get("fromMonth")) if b.get("fromMonth") else first_open
    if month < first_open:
        raise ApiError(409, f"Payroll up to {shift(first_open, -1)} is locked; stop from {first_open} or later.")
    s.update(stoppedFrom=month, stoppedAt=now_iso(), stoppedBy=actor_name(user), stopReason=js_str(b.get("reason") or "").strip()[:200] or None)
    resync_open_months(s)
    audit(user, "PAY_SCHEDULE_STOPPED", "PAYROLL", "PaySchedule", s["_id"], {"fromMonth": month})
    return {"schedule": _view(s)}


@router.delete("/payroll/schedules/{schedule_id}")
async def delete_schedule(schedule_id: str, user: dict = Depends(require_role(MAKER))):
    """Only a schedule that has not paid anything yet can be deleted; otherwise stop it."""
    s = _get(schedule_id)
    _maker_check(user, s)
    if _paid_months(s):
        raise ApiError(409, "Months of this schedule have already gone through payroll. Stop it instead, so the history is kept.")
    for row in modules_store.payrollInputs.values():
        if (row.get("sourceId") or "").startswith(f"sched:{s['_id']}:") and row.get("status") == "OPEN":
            row.update(status="CANCELLED", updatedAt=now_iso())
    modules_store.paySchedules.pop(s["_id"])
    audit(user, "PAY_SCHEDULE_DELETED", "PAYROLL", "PaySchedule", s["_id"], {"employeeId": s["employeeId"], "kind": s["kind"]})
    return {"success": True}

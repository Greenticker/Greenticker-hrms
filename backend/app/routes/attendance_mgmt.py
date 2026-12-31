"""
Attendance workflow on top of daily check-in / check-out:

- Settings (grace, late-mark deduction, geofence policy, overtime rate, comp-off expiry).
- Shift for a date (fixed or rotational), late-coming / early-going marks.
- Requests: regularization (missed punch), overtime and comp-off. They go to the reporting
  manager (a manager's own request goes to *their* manager; nobody approves their own) and
  only change attendance once approved.
- HR bulk upload (row-wise errors), biometric / device punches (de-duplicated), month lock with
  a second-person unlock, and month finalisation that feeds paid days / LOP to payroll.
Finance / Accounts / Auditors have read-only access to attendance.
"""

import csv
import math
import hashlib
import io
import re
import secrets
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, Request

from app.auth.employee_access import MASTER_WRITE_ROLES
from app.auth.security import require_auth, require_role
from app.errors import ApiError
from app.routes.common import audit, read_body, read_fields_and_files
from app.routes.leave import credit_compoff, holidays_for
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, now_iso, now_ms, office_today_str, rand_base36, today_str
from app.utils.workflow import (
    actor_name, add_payroll_input, cancel_payroll_inputs, employee_name, is_in_team, manager_of, my_employee_id,
    notify_employee, notify_roles,
)
from app.auth.module_access import module_guard
from app.auth.role_sets import module_roles

router = APIRouter()
require_role = module_guard("attendance")  # role lists here follow the module's settings in Admin > Roles

ATT_HR = module_roles("attendance", MASTER_WRITE_ROLES, mode="write")
ATT_ADMIN_ROLES = module_roles("attendance", MASTER_WRITE_ROLES + ("ADMIN_2",), mode="write")  # HR + admins manage attendance
DEVICE_ROLES = module_roles("attendance", ("ADMIN", "ADMIN_1", "ADMIN_2"), grant=False)  # device configuration
ATT_READ_ALL = module_roles("attendance", ATT_ADMIN_ROLES + ("AUDITORS",), mode="read")
# A month unlock is approved by someone other than the requester: a setting never adds approvers
UNLOCK_APPROVERS = module_roles("attendance", ("ADMIN", "HR", "ADMIN_1"), grant=False)
_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
PRESENT_STATUSES = ("PRESENT", "LATE", "WORK_FROM_HOME", "HALF_DAY")


# ------------------------------------------------------------------ settings

def settings() -> dict:
    if "settings" not in modules_store.attendanceSettings:
        modules_store.attendanceSettings["settings"] = {
            "_id": "settings",
            "lateMarksPerHalfDay": 3,       # every 3 late marks in a month = 0.5 day LOP
            "outsideGeofence": "FLAG",      # FLAG (accept, marked) or BLOCK
            "otMultiplier": 2.0,            # overtime paid at 2x the hourly rate
            "compOffExpiryDays": 60,
            "halfDayMinHours": 4,
            "fullDayMinHours": 8,
        }
    s = modules_store.attendanceSettings["settings"]
    s.setdefault("missedPunchDeductionDays", 1.0)  # PL (then LOP) per missed punch left unregularised
    return s


@router.get("/attendance/settings")
async def get_settings(_: dict = Depends(require_auth)):
    return {"settings": settings()}


@router.put("/attendance/settings")
async def save_settings(request: Request, user: dict = Depends(require_role(ATT_ADMIN_ROLES))):
    b = await read_body(request)
    s = settings()
    old = dict(s)
    for key, cast, lo, hi in (("lateMarksPerHalfDay", int, 1, 31), ("otMultiplier", float, 1, 4), ("compOffExpiryDays", int, 1, 365),
                              ("halfDayMinHours", float, 1, 12), ("fullDayMinHours", float, 1, 16)):
        if key in b:
            try:
                v = cast(b[key])
            except (TypeError, ValueError):
                raise ApiError(400, f"{key} must be a number.")
            if not lo <= v <= hi:
                raise ApiError(400, f"{key} must be between {lo} and {hi}.")
            s[key] = v
    if "missedPunchDeductionDays" in b:
        try:
            v = float(b["missedPunchDeductionDays"])
        except (TypeError, ValueError):
            v = -1
        if v not in (0.5, 1.0):
            raise ApiError(400, "A missed punch costs either half a day (0.5) or a full day (1).")
        s["missedPunchDeductionDays"] = v
    if "outsideGeofence" in b:
        if b["outsideGeofence"] not in ("FLAG", "BLOCK"):
            raise ApiError(400, "outsideGeofence must be FLAG or BLOCK.")
        s["outsideGeofence"] = b["outsideGeofence"]
    audit(user, "ATTENDANCE_SETTINGS_UPDATED", "ATTENDANCE", "AttendanceSettings", "settings",
          {"changes": [{"field": k, "oldValue": old.get(k), "newValue": s.get(k)} for k in s if old.get(k) != s.get(k)]})
    return {"settings": s}


# ------------------------------------------------------------------ shifts for a date

def _minutes(hhmm: Optional[str]) -> Optional[int]:
    if not hhmm or not _TIME.match(hhmm):
        return None
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def shift_for(emp: dict, on: str) -> Optional[dict]:
    """The shift an employee works on a date. Rotational shifts cycle through their member
    shifts every `rotateEveryDays` days from `rotationStart`."""
    shift = db_store.resolve_shift(emp.get("shift"))
    if shift and shift.get("type") == "ROTATIONAL" and shift.get("rotationShiftIds"):
        try:
            start = date.fromisoformat(shift.get("rotationStart") or "2026-01-05")
            idx = ((date.fromisoformat(on) - start).days // max(1, int(shift.get("rotateEveryDays") or 7))) % len(shift["rotationShiftIds"])
            return db_store.shifts.get(shift["rotationShiftIds"][idx]) or shift
        except ValueError:
            return shift
    return shift


# ------------------------------------------------------------------ policy lists (attendance exception / payroll on attendance)

INACTIVE_STATUSES = ("TERMINATED", "EXITED", "INACTIVE", "ABSCONDED", "DEACTIVATED")
# list id -> (employee field, title). Both default to No.
POLICY_LISTS = {
    "exempt": ("attendanceExempt", "Attendance exception"),
    "payroll": ("payrollOnAttendance", "Payroll on attendance"),
}


def is_exempt(emp: Optional[dict]) -> bool:
    """Exempted employees do not follow the attendance policy: no late marks, no LOP or PL cut from attendance."""
    return bool((emp or {}).get("attendanceExempt"))


def pays_on_attendance(emp: Optional[dict]) -> bool:
    """Salary follows attendance (absent days, half days and late marks become loss of pay). Default: no."""
    return bool((emp or {}).get("payrollOnAttendance"))


def policy_list_spec(list_id: str) -> tuple:
    spec = POLICY_LISTS.get(list_id)
    if not spec:
        raise ApiError(404, "Unknown list. Use exempt or payroll.")
    return spec


def set_policy_flag(user: dict, emp: dict, list_id: str, value: bool, source: str) -> bool:
    """Set one employee's yes/no on a list; True when it changed. Nobody changes their own."""
    field, title = policy_list_spec(list_id)
    if emp["_id"] == my_employee_id(user):
        raise ApiError(403, f"You cannot change your own {title.lower()} setting. Another HR user has to do it.")
    if js_str(emp.get("status") or "").upper() in INACTIVE_STATUSES:
        raise ApiError(400, f"{employee_name(emp['_id'])} is no longer active ({emp.get('status')}).")
    old = bool(emp.get(field))
    if old == bool(value):
        return False
    emp[field] = bool(value)
    emp[f"{field}UpdatedBy"] = actor_name(user)
    emp[f"{field}UpdatedAt"] = now_iso()
    audit(user, "ATTENDANCE_POLICY_LIST_UPDATED", "ATTENDANCE", "Employee", emp["_id"], {
        "employeeCode": emp.get("employeeCode"), "list": title, "source": source,
        "changes": [{"field": title, "oldValue": "Yes" if old else "No", "newValue": "Yes" if value else "No"}],
    })
    return True


def _policy_rows(field: str) -> list:
    rows = []
    for e in db_store.employees.values():
        if js_str(e.get("status") or "").upper() in INACTIVE_STATUSES:
            continue
        rows.append({"employeeId": e["_id"], "employeeCode": e.get("employeeCode"), "employeeName": employee_name(e["_id"]),
                     "department": e.get("department"), "designation": e.get("designation"), "value": bool(e.get(field)),
                     "updatedBy": e.get(f"{field}UpdatedBy"), "updatedAt": e.get(f"{field}UpdatedAt")})
    return sorted(rows, key=lambda r: (r["employeeCode"] or "", r["employeeName"] or ""))


@router.get("/attendance/policy-lists/{list_id}")
async def get_policy_list(list_id: str, user: dict = Depends(require_role(ATT_READ_ALL, "FINANCE", "ACCOUNTS"))):
    field, title = policy_list_spec(list_id)
    rows = _policy_rows(field)
    return {"list": list_id, "title": title, "rows": rows, "yes": sum(1 for r in rows if r["value"]),
            "canEdit": user.get("role") in ATT_HR, "me": my_employee_id(user)}


@router.put("/attendance/policy-lists/{list_id}")
async def save_policy_list(list_id: str, request: Request, user: dict = Depends(require_role(ATT_HR))):
    """Body: {changes: [{employeeId, value}]}. Every row is checked first; nothing is saved if any is wrong."""
    field, title = policy_list_spec(list_id)
    changes = (await read_body(request)).get("changes")
    if not isinstance(changes, list) or not changes:
        raise ApiError(400, "Nothing to save.")
    errors, todo = [], []
    for c in changes:
        emp = db_store.employees.get(js_str((c or {}).get("employeeId") or ""))
        if not emp:
            errors.append("An employee in the list was not found.")
            continue
        if emp["_id"] == my_employee_id(user):
            errors.append(f"You cannot change your own {title.lower()} setting.")
            continue
        if js_str(emp.get("status") or "").upper() in INACTIVE_STATUSES:
            errors.append(f"{employee_name(emp['_id'])} is no longer active.")
            continue
        todo.append((emp, bool(c.get("value"))))
    if errors:
        raise ApiError(400, errors[0], errors=errors)
    changed = sum(1 for emp, value in todo if set_policy_flag(user, emp, list_id, value, "SCREEN"))
    rows = _policy_rows(field)
    return {"list": list_id, "title": title, "changed": changed, "rows": rows, "yes": sum(1 for r in rows if r["value"])}


def mark_timing(record: dict, emp: dict) -> None:
    """Late coming (after start + grace) and early going (before end), using the day's shift."""
    shift = shift_for(emp, record["date"])
    if not shift:
        return
    start, end = _minutes(shift.get("startTime")), _minutes(shift.get("endTime"))
    grace = int(shift.get("gracePeriodMinutes") or 0)
    cin, cout = _minutes(record.get("checkInTime")), _minutes(record.get("checkOutTime"))
    record["shiftName"] = shift.get("name")
    if start is not None and cin is not None:
        late = cin - start
        if shift.get("isNightShift") and late < -12 * 60:
            late += 24 * 60
        record["lateMinutes"] = max(0, late)
        record["isLate"] = late > grace and not is_exempt(emp)
        if record["isLate"] and record.get("status") in ("PRESENT", None):
            record["status"] = "LATE"
    if end is not None and cout is not None:
        early = end - cout
        if shift.get("isNightShift") and early > 12 * 60:
            early -= 24 * 60
        record["earlyMinutes"] = max(0, early)
        record["isEarlyOut"] = early > 0
    hours = record.get("effectiveWorkingHours") or 0
    if cout is not None and hours and hours < settings()["halfDayMinHours"] - 1e-9:
        record["status"] = "HALF_DAY"


# ------------------------------------------------------------------ locks

def is_locked(month: str) -> bool:
    return bool((modules_store.attendanceLocks.get(month) or {}).get("locked"))


def require_unlocked(day: str) -> None:
    if is_locked(day[:7]):
        raise ApiError(423, f"Attendance for {day[:7]} is locked after payroll cut-off. HR must get it unlocked (with approval) first.")


@router.get("/attendance/locks")
async def list_locks(_: dict = Depends(require_auth)):
    return {"locks": sorted(modules_store.attendanceLocks.values(), key=lambda x: x["_id"], reverse=True)}


@router.post("/attendance/lock")
async def lock_month(request: Request, user: dict = Depends(require_role(ATT_ADMIN_ROLES))):
    month = js_str((await read_body(request)).get("month") or "")[:7]
    if not re.match(r"^\d{4}-\d{2}$", month):
        raise ApiError(400, "Month must be YYYY-MM.")
    if is_locked(month):
        raise ApiError(400, f"{month} is already locked.")
    lock = modules_store.attendanceLocks.setdefault(month, {"_id": month, "history": []})
    lock.update({"locked": True, "lockedBy": actor_name(user), "lockedAt": now_iso(), "unlockRequest": None})
    lock["history"].append({"action": "LOCKED", "by": actor_name(user), "at": now_iso()})
    audit(user, "ATTENDANCE_MONTH_LOCKED", "ATTENDANCE", "AttendanceMonth", month, {"month": month})
    return {"lock": lock}


@router.post("/attendance/unlock-request")
async def request_unlock(request: Request, user: dict = Depends(require_role(ATT_ADMIN_ROLES))):
    b = await read_body(request)
    month = js_str(b.get("month") or "")[:7]
    reason = js_str(b.get("reason") or "").strip()
    if not is_locked(month):
        raise ApiError(400, f"{month} is not locked.")
    if not reason:
        raise ApiError(400, "Give the reason for unlocking.")
    lock = modules_store.attendanceLocks[month]
    lock["unlockRequest"] = {"reason": reason, "by": actor_name(user), "byUserId": user["_id"], "at": now_iso()}
    lock["history"].append({"action": "UNLOCK_REQUESTED", "by": actor_name(user), "at": now_iso(), "reason": reason})
    notify_roles(("ADMIN", "HR"), "Attendance unlock needs approval", f"{actor_name(user)} asked to unlock {month}: {reason}",
                 "ATTENDANCE", exclude_user_id=user["_id"])
    audit(user, "ATTENDANCE_UNLOCK_REQUESTED", "ATTENDANCE", "AttendanceMonth", month, {"reason": reason})
    return {"lock": lock}


@router.post("/attendance/unlock/{month}/approve")
async def approve_unlock(month: str, user: dict = Depends(require_role(UNLOCK_APPROVERS))):
    lock = modules_store.attendanceLocks.get(month)
    req = (lock or {}).get("unlockRequest")
    if not req:
        raise ApiError(400, "There is no unlock request for this month.")
    if req["byUserId"] == user["_id"]:
        raise ApiError(403, "Maker-checker: someone other than the requester must approve the unlock.")
    lock.update({"locked": False, "unlockedBy": actor_name(user), "unlockedAt": now_iso(), "unlockRequest": None})
    lock["history"].append({"action": "UNLOCKED", "by": actor_name(user), "at": now_iso(), "requestedBy": req["by"], "reason": req["reason"]})
    audit(user, "ATTENDANCE_MONTH_UNLOCKED", "ATTENDANCE", "AttendanceMonth", month, {"requestedBy": req["by"], "reason": req["reason"]})
    return {"lock": lock}


# ------------------------------------------------------------------ requests (regularization / OT / comp-off)

def _approver(emp_id: str) -> Optional[str]:
    return manager_of(emp_id)


def _can_decide(user: dict, req: dict) -> bool:
    """The reporting manager (or HR), never the person who raised it."""
    me = my_employee_id(user)
    if not me or me == req["employeeId"]:
        return False
    return me == req.get("approverId") or user.get("role") in ATT_HR


def _req_view(req: dict, user: dict) -> dict:
    return {**req, "approverName": employee_name(req.get("approverId")) or "HR", "canDecide": req["status"] == "PENDING" and _can_decide(user, req)}


def _record_for(emp_id: str, day: str) -> Optional[dict]:
    return next((r for r in db_store.attendanceRecords.values() if r.get("employeeId") == emp_id and r.get("date") == day), None)


def _hourly_rate(emp: dict) -> float:
    from app.utils.salary_structure import compute_salary_structure
    ctc = emp.get("annualSalary") or 0
    if not ctc:
        return 0.0
    gross = compute_salary_structure(ctc)["netPay"]["monthlyGross"]
    return gross / 26 / 8


def _is_off_day(emp: dict, day: str) -> bool:
    from app.routes.leave import _settings as leave_settings
    d = date.fromisoformat(day)
    return d.weekday() in (leave_settings().get("weekendDays") or [5, 6]) or day in holidays_for(emp)


@router.post("/attendance/requests")
async def raise_request(request: Request, user: dict = Depends(require_auth)):
    b = await read_body(request)
    me = my_employee_id(user)
    if not me:
        raise ApiError(400, "No employee record linked to your login.")
    emp = db_store.employees[me]
    kind = b.get("kind")
    day = js_str(b.get("date") or "")[:10]
    reason = js_str(b.get("reason") or "").strip()
    try:
        d = date.fromisoformat(day)
    except ValueError:
        raise ApiError(400, "Date must be YYYY-MM-DD.")
    if day > office_today_str():
        raise ApiError(400, "You cannot raise this for a future date.")
    if not reason:
        raise ApiError(400, "Give a reason.")
    require_unlocked(day)
    if any(r for r in modules_store.attendanceRequests.values()
           if r["employeeId"] == me and r["date"] == day and r["kind"] == kind and r["status"] == "PENDING"):
        raise ApiError(409, "You already have a pending request of this kind for that date.")

    rec = _record_for(me, day)
    data: dict = {}
    if kind == "REGULARIZATION":
        cin, cout = b.get("checkInTime"), b.get("checkOutTime")
        if not (_TIME.match(cin or "") and _TIME.match(cout or "")):
            raise ApiError(400, "Give the correct check-in and check-out times (HH:MM).")
        data = {"checkInTime": cin, "checkOutTime": cout, "previous": {k: (rec or {}).get(k) for k in ("checkInTime", "checkOutTime", "status")}}
    elif kind == "OVERTIME":
        try:
            hours = float(b.get("hours"))
        except (TypeError, ValueError):
            raise ApiError(400, "Overtime hours must be a number.")
        if not rec or not rec.get("checkOutTime"):
            raise ApiError(400, "There is no completed attendance on that date to claim overtime against.")
        worked = (rec.get("totalMinutesWorked") or 0) / 60
        shift = shift_for(emp, day) or {}
        expected = float(shift.get("expectedHours") or 8) + (shift.get("breakMinutes") or 60) / 60
        max_ot = max(0.0, round(worked - expected, 2)) if not _is_off_day(emp, day) else round(worked, 2)
        if hours <= 0 or hours > max_ot + 0.01:
            raise ApiError(400, f"You can claim at most {max_ot:g} overtime hour(s) for {day} based on your punches.")
        data = {"hours": round(hours, 2)}
    elif kind == "COMP_OFF":
        if not _is_off_day(emp, day):
            raise ApiError(400, "Comp-off can only be claimed for work on a weekly off or holiday.")
        if not rec or (rec.get("effectiveWorkingHours") or 0) < settings()["halfDayMinHours"]:
            raise ApiError(400, f"You need at least {settings()['halfDayMinHours']:g} worked hours on {day} to claim comp-off.")
        days = 1.0 if (rec.get("effectiveWorkingHours") or 0) >= settings()["fullDayMinHours"] - 1 else 0.5
        data = {"days": days}
    else:
        raise ApiError(400, "kind must be REGULARIZATION, OVERTIME or COMP_OFF.")

    rid = f"attreq_{now_ms()}_{rand_base36(4)}"
    req = {"_id": rid, "kind": kind, "employeeId": me, "employeeName": employee_name(me), "employeeCode": emp.get("employeeCode"),
           "date": day, "reason": reason, **data, "status": "PENDING", "approverId": _approver(me), "raisedAt": now_iso()}
    modules_store.attendanceRequests[rid] = req
    label = {"REGULARIZATION": "Attendance regularization", "OVERTIME": "Overtime", "COMP_OFF": "Comp-off"}[kind]
    if req["approverId"]:
        notify_employee(req["approverId"], f"{label} to approve", f"{req['employeeName']} raised {label.lower()} for {day}.", "ATTENDANCE")
    else:
        notify_roles(("HR",), f"{label} to approve", f"{req['employeeName']} raised {label.lower()} for {day}.", "ATTENDANCE", exclude_user_id=user["_id"])
    audit(user, f"ATTENDANCE_{kind}_RAISED", "ATTENDANCE", "AttendanceRequest", rid, {"date": day, **{k: v for k, v in data.items() if k != "previous"}})
    return {"request": _req_view(req, user)}


@router.get("/attendance/requests")
async def list_requests(scope: str = "mine", status: Optional[str] = None, kind: Optional[str] = None,
                        dateFrom: Optional[str] = None, dateTo: Optional[str] = None, user: dict = Depends(require_auth)):
    """dateFrom / dateTo (YYYY-MM-DD, both optional) pick requests by the attendance date they are for."""
    for label, value in (("From date", dateFrom), ("To date", dateTo)):
        if value:
            try:
                date.fromisoformat(value)
            except ValueError:
                raise ApiError(400, f"{label} must be a date (YYYY-MM-DD).")
    if dateFrom and dateTo and dateFrom > dateTo:
        raise ApiError(400, "From date cannot be after To date.")
    me = my_employee_id(user)
    items = list(modules_store.attendanceRequests.values())
    if scope == "approvals":
        items = [r for r in items if r["status"] == "PENDING" and _can_decide(user, r)]
    elif scope == "all":
        if user.get("role") not in ATT_READ_ALL:
            raise ApiError(403, "Only HR can see everyone's attendance requests.")
    elif scope == "team":
        items = [r for r in items if is_in_team(me, r["employeeId"])]
    else:
        items = [r for r in items if r["employeeId"] == me]
    if status and status != "ALL":
        items = [r for r in items if r["status"] == status]
    if kind and kind != "ALL":
        items = [r for r in items if r["kind"] == kind]
    if dateFrom:
        items = [r for r in items if (r.get("date") or "") >= dateFrom]
    if dateTo:
        items = [r for r in items if (r.get("date") or "") <= dateTo]
    items.sort(key=lambda r: r["raisedAt"], reverse=True)
    return {"requests": [_req_view(r, user) for r in items]}


@router.post("/attendance/requests/{req_id}/decide")
async def decide_request(req_id: str, request: Request, user: dict = Depends(require_auth)):
    req = modules_store.attendanceRequests.get(req_id)
    if not req:
        raise ApiError(404, "Request not found.")
    if req["status"] != "PENDING":
        raise ApiError(400, f"This request is already {req['status'].lower()}.")
    if req["employeeId"] == my_employee_id(user):
        raise ApiError(403, "You cannot approve your own request. It goes to your manager.")
    if not _can_decide(user, req):
        raise ApiError(403, "Access denied: you are not the approver for this request.")
    b = await read_body(request)
    decision = b.get("decision")
    comment = js_str(b.get("comment") or "").strip()
    if decision not in ("APPROVED", "REJECTED"):
        raise ApiError(400, "Decision must be APPROVED or REJECTED.")
    if decision == "REJECTED" and not comment:
        raise ApiError(400, "Give a reason for rejecting.")
    require_unlocked(req["date"])
    emp = db_store.employees.get(req["employeeId"]) or {}
    changes = []
    if decision == "APPROVED":
        if req["kind"] == "REGULARIZATION":
            rec = _record_for(req["employeeId"], req["date"])
            if not rec:
                rid = f"att_{now_ms()}_{rand_base36(5)}"
                rec = {"_id": rid, "employeeId": req["employeeId"], "employeeName": req["employeeName"], "employeeCode": req.get("employeeCode"),
                       "department": emp.get("department"), "date": req["date"], "shiftName": emp.get("shift"), "breakMinutes": 60}
                db_store.attendanceRecords[rid] = rec
            before = {k: rec.get(k) for k in ("checkInTime", "checkOutTime", "status")}
            rec.update({"checkInTime": req["checkInTime"], "checkOutTime": req["checkOutTime"], "status": "PRESENT",
                        "isRegularized": True, "regularizedBy": actor_name(user), "regularizationReason": req["reason"]})
            db_store.apply_shift_hours(rec)
            mark_timing(rec, emp)
            changes = [{"field": k, "oldValue": v, "newValue": rec.get(k)} for k, v in before.items() if v != rec.get(k)]
        elif req["kind"] == "OVERTIME":
            amount = round(req["hours"] * _hourly_rate(emp) * float(settings()["otMultiplier"]), 2)
            req["amount"] = amount
            add_payroll_input(req["employeeId"], req["date"][:7], "OVERTIME", amount=amount, days=0, source="ATTENDANCE",
                              source_id=req_id, label=f"Overtime {req['hours']:g}h on {req['date']}", by=user)
        elif req["kind"] == "COMP_OFF":
            expires = (date.fromisoformat(req["date"]) + timedelta(days=int(settings()["compOffExpiryDays"]))).isoformat()
            req["expiresOn"] = expires
            credit_compoff(req["employeeId"], req["days"], expires, req_id)
    req.update({"status": decision, "decidedBy": actor_name(user), "decidedAt": now_iso(), "comment": comment or None})
    notify_employee(req["employeeId"], f"{req['kind'].replace('_', ' ').title()} {decision.lower()}",
                    f"Your request for {req['date']} was {decision.lower()} by {actor_name(user)}" + (f": {comment}" if comment else "."), "ATTENDANCE")
    audit(user, f"ATTENDANCE_{req['kind']}_{decision}", "ATTENDANCE", "AttendanceRequest", req_id,
          {"employeeCode": req.get("employeeCode"), "date": req["date"], "comment": comment, "changes": changes})
    return {"request": _req_view(req, user)}


# ------------------------------------------------------------------ bulk upload (see routes/bulk_upload.py)

def check_attendance_row(emp: dict, row: dict) -> dict:
    errors = []
    day, cin, cout = row["date"], row["checkInTime"], row["checkOutTime"]
    status = row["status"] or "PRESENT"
    if day > office_today_str():
        errors.append("Date is in the future.")
    if emp.get("joiningDate") and day < emp["joiningDate"][:10]:
        errors.append(f"Date is before the employee joined ({emp['joiningDate'][:10]}).")
    if status != "ABSENT" and not (cin and cout):
        errors.append("Check-in and check-out are required unless the status is ABSENT.")
    if status == "ABSENT" and (cin or cout):
        errors.append("Leave check-in and check-out empty for an absent day.")
    if cin and cin == cout:
        errors.append("Check-in and check-out cannot be the same time.")
    if is_locked(day[:7]):
        errors.append(f"Attendance for {day[:7]} is locked.")
    if errors:
        raise ApiError(400, errors[0], errors=errors)
    return {"employeeId": emp["_id"], "date": day, "checkInTime": cin or None, "checkOutTime": cout or None, "status": status}


def save_attendance_row(user: dict, fields: dict, index: Optional[dict] = None) -> dict:
    """`index` ({(employee id, date): record}) saves scanning every record for each row of a large upload."""
    emp, day = db_store.employees[fields["employeeId"]], fields["date"]
    rec = index.get((emp["_id"], day)) if index is not None else _record_for(emp["_id"], day)
    if not rec:
        rid = f"att_{now_ms()}_{rand_base36(5)}"
        rec = {"_id": rid, "employeeId": emp["_id"], "employeeName": employee_name(emp["_id"]), "employeeCode": emp.get("employeeCode"),
               "department": emp.get("department"), "date": day, "shiftName": emp.get("shift"), "breakMinutes": 60}
        db_store.attendanceRecords[rid] = rec
        if index is not None:
            index[(emp["_id"], day)] = rec
    rec.update({**fields, "source": "BULK_UPLOAD", "uploadedBy": actor_name(user)})
    if rec["status"] == "ABSENT":
        for key in ("totalMinutesWorked", "effectiveWorkingHours", "overtimeMinutes", "overtimeHours", "extraDayCredit", "extraPayTier",
                    "lateMinutes", "isLate", "earlyMinutes", "isEarlyOut"):
            rec.pop(key, None)  # left over from an earlier present-day record
    if rec["checkInTime"] and rec["checkOutTime"]:
        db_store.apply_shift_hours(rec)
        mark_timing(rec, emp)
    return rec


# ------------------------------------------------------------------ biometric / devices

def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


@router.get("/attendance/devices")
async def list_devices(_: dict = Depends(require_role(DEVICE_ROLES, "HR", "AUDITORS"))):
    return {"devices": [{k: v for k, v in d.items() if k != "keyHash"} for d in modules_store.attendanceDevices.values()]}


@router.post("/attendance/devices")
async def add_device(request: Request, user: dict = Depends(require_role(DEVICE_ROLES))):
    b = await read_body(request)
    name = js_str(b.get("name") or "").strip()
    if not name:
        raise ApiError(400, "Device name is required.")
    key = secrets.token_hex(16)
    did = f"dev_{now_ms()}_{rand_base36(4)}"
    dev = {"_id": did, "name": name, "location": js_str(b.get("location") or "").strip(), "syncIntervalMinutes": int(b.get("syncIntervalMinutes") or 5),
           "keyHash": _hash(key), "createdBy": actor_name(user), "createdAt": now_iso(), "lastSyncAt": None, "punchCount": 0}
    modules_store.attendanceDevices[did] = dev
    audit(user, "ATTENDANCE_DEVICE_ADDED", "ATTENDANCE", "Device", did, {"name": name, "location": dev["location"]})
    # The key is shown only once; the server keeps a hash
    return {"device": {k: v for k, v in dev.items() if k != "keyHash"}, "deviceKey": key}


def _ingest_punches(punches: list, source: str, device: Optional[dict]) -> dict:
    """Group punches per employee and day: first = check-in, last = check-out. Punches within a
    minute of one already stored are duplicates and ignored."""
    by_code = {(e.get("employeeCode") or "").upper(): e for e in db_store.employees.values()}
    accepted = duplicates = 0
    errors = []
    for i, p in enumerate(punches, start=1):
        emp = by_code.get(js_str(p.get("employeeCode") or "").upper())
        try:
            ts = datetime.fromisoformat(js_str(p.get("timestamp") or "").replace("Z", ""))
        except ValueError:
            ts = None
        if not emp or not ts:
            errors.append({"index": i, "error": "Unknown employee code or bad timestamp."})
            continue
        day, hhmm = ts.date().isoformat(), ts.strftime("%H:%M")
        next_day = False
        # Night shift crossing midnight: an early-morning punch closes the previous day's shift.
        prev_day = (ts.date() - timedelta(days=1)).isoformat()
        prev_shift = shift_for(emp, prev_day) or {}
        ps, pe = _minutes(prev_shift.get("startTime")), _minutes(prev_shift.get("endTime"))
        prev_rec = _record_for(emp["_id"], prev_day)
        if (prev_shift.get("isNightShift") or (ps is not None and pe is not None and pe < ps)) and pe is not None \
                and _minutes(hhmm) <= pe + 4 * 60 and prev_rec and prev_rec.get("checkInTime"):
            day, next_day = prev_day, True
        if is_locked(day[:7]):
            errors.append({"index": i, "error": f"{day[:7]} is locked."})
            continue
        rec = _record_for(emp["_id"], day)
        if not rec:
            rid = f"att_{now_ms()}_{rand_base36(5)}"
            rec = {"_id": rid, "employeeId": emp["_id"], "employeeName": employee_name(emp["_id"]), "employeeCode": emp.get("employeeCode"),
                   "department": emp.get("department"), "date": day, "shiftName": emp.get("shift"), "breakMinutes": 60, "status": "PRESENT",
                   "punches": []}
            db_store.attendanceRecords[rid] = rec
        punches_today = rec.setdefault("punches", [])
        abs_min = lambda x: _minutes(x["time"]) + (24 * 60 if x.get("nextDay") else 0)
        this = {"time": hhmm, "source": source, "deviceId": (device or {}).get("_id"), **({"nextDay": True} if next_day else {})}
        if any(abs(abs_min(x) - abs_min(this)) <= 1 for x in punches_today):
            duplicates += 1
            continue
        punches_today.append(this)
        ordered = sorted(punches_today, key=abs_min)
        rec["checkInTime"] = ordered[0]["time"]
        rec["checkOutTime"] = ordered[-1]["time"] if len(ordered) > 1 else None
        if next_day:
            rec["shiftName"] = prev_shift.get("name") or rec.get("shiftName")
        rec["source"] = source
        if rec["checkOutTime"]:
            db_store.apply_shift_hours(rec)
        mark_timing(rec, emp)
        accepted += 1
    if device:
        device["lastSyncAt"] = now_iso()
        device["punchCount"] = (device.get("punchCount") or 0) + accepted
    return {"accepted": accepted, "duplicates": duplicates, "errors": errors}


@router.post("/attendance/device-punches")
async def device_punches(request: Request):
    """Called by a biometric device / its sync service with header X-Device-Key."""
    key = request.headers.get("x-device-key") or ""
    device = next((d for d in modules_store.attendanceDevices.values() if key and d["keyHash"] == _hash(key)), None)
    if not device:
        raise ApiError(401, "Unknown device key.")
    b = await read_body(request)
    return _ingest_punches(b.get("punches") or [], "BIOMETRIC", device)


@router.post("/attendance/device-punches/upload")
async def upload_punch_file(request: Request, user: dict = Depends(require_role(DEVICE_ROLES, "HR"))):
    """Manual import of a device export (CSV: employeeCode,timestamp)."""
    _, files = await read_fields_and_files(request)
    upload = (files.get("file") or [None])[0]
    if not upload:
        raise ApiError(400, "Upload the device export (.csv).")
    rows = list(csv.DictReader(io.StringIO((await upload.read()).decode("utf-8-sig", errors="replace"))))
    result = _ingest_punches(rows, "BIOMETRIC_FILE", None)
    audit(user, "ATTENDANCE_PUNCHES_IMPORTED", "ATTENDANCE", "DevicePunches", f"import_{now_ms()}", {k: v for k, v in result.items() if k != "errors"})
    return result


# ------------------------------------------------------------------ month summary / finalise

def _month_days(month: str) -> list:
    y, m = (int(x) for x in month.split("-"))
    d = date(y, m, 1)
    out = []
    while d.month == m:
        out.append(d)
        d += timedelta(days=1)
    return out


def regularization_requested(emp_id: str, day: str) -> bool:
    """A regularization raised for the day that is waiting or was approved: the missed punch is being dealt with."""
    return any(r for r in modules_store.attendanceRequests.values()
               if r.get("employeeId") == emp_id and r.get("date") == day and r.get("kind") == "REGULARIZATION"
               and r.get("status") in ("PENDING", "APPROVED"))


def is_missed_punch(rec: Optional[dict], day: str, today: str) -> bool:
    """Only one of check-in / check-out on a past day, not corrected since."""
    if not rec or day >= today or rec.get("isRegularized"):
        return False
    return bool(rec.get("checkInTime")) != bool(rec.get("checkOutTime"))


def pl_available(emp_id: str, credit_back: float = 0.0) -> float:
    """Privilege (earned) leave the employee can still use, in half days. `credit_back` adds back what an
    earlier finalise of the same month already took, so re-finalising does not take it twice."""
    from app.routes.leave import balance_view
    row = next((r for r in balance_view(emp_id) if r.get("code") == "EL"), None)
    if not row or row.get("available") is None:
        return 0.0
    return math.floor(((row["available"] or 0) + credit_back) * 2 + 1e-9) / 2


def summarise(emp: dict, month: str, pl_credit_back: float = 0.0) -> dict:
    from app.routes.leave import _settings as leave_settings
    weekend = set(leave_settings().get("weekendDays") or [5, 6])
    hols = holidays_for(emp)
    joined = (emp.get("joiningDate") or "0000")[:10]
    exited = (emp.get("exitedOn") or "9999")[:10]
    today = office_today_str()
    last_day = min(today, exited)
    recs = {r["date"]: r for r in db_store.attendanceRecords.values() if r.get("employeeId") == emp["_id"] and (r.get("date") or "").startswith(month)}
    leave_days = {}
    for lr in modules_store.leaveRequests.values():
        if lr.get("employeeId") != emp["_id"] or lr.get("status") != "APPROVED":
            continue
        for d in _month_days(month):
            if lr["startDate"] <= d.isoformat() <= lr["endDate"]:
                leave_days[d.isoformat()] = 0.5 if lr.get("isHalfDay") else 1
    working = present = absent = half = on_leave = 0.0
    late = 0
    missed: list = []
    for d in _month_days(month):
        day = d.isoformat()
        if day < joined or day > last_day or d.weekday() in weekend or day in hols:
            continue
        working += 1
        rec = recs.get(day)
        if day in leave_days:
            on_leave += leave_days[day]
            if leave_days[day] == 0.5 and rec and rec.get("status") in PRESENT_STATUSES:
                present += 0.5
            continue
        if is_missed_punch(rec, day, today) and not regularization_requested(emp["_id"], day):
            missed.append(day)
            continue
        if rec and rec.get("status") in PRESENT_STATUSES:
            if rec.get("status") == "HALF_DAY":
                present += 0.5
                half += 0.5
            else:
                present += 1
            late += 1 if rec.get("isLate") or rec.get("status") == "LATE" else 0
        else:
            absent += 1
    exempt, on_attendance = is_exempt(emp), pays_on_attendance(emp)
    per_half = int(settings()["lateMarksPerHalfDay"])
    late_deduction = 0.0 if exempt else (late // per_half) * 0.5
    # Absent days, half days and late marks cost pay only for people paid on attendance
    attendance_lop = absent + half + late_deduction if on_attendance and not exempt else 0.0
    # A missed punch nobody asked to regularise is taken from privilege leave, and as loss of pay once that runs out
    missed_days = 0.0 if exempt else len(missed) * float(settings()["missedPunchDeductionDays"])
    pl_cut = min(missed_days, pl_available(emp["_id"], pl_credit_back)) if missed_days else 0.0
    missed_lop = round(missed_days - pl_cut, 2)
    ot_hours = sum(r.get("hours") or 0 for r in modules_store.attendanceRequests.values()
                   if r["employeeId"] == emp["_id"] and r["kind"] == "OVERTIME" and r["status"] == "APPROVED" and r["date"].startswith(month))
    return {"employeeId": emp["_id"], "employeeName": employee_name(emp["_id"]), "employeeCode": emp.get("employeeCode"),
            "department": emp.get("department"), "month": month, "workingDays": working, "presentDays": present,
            "leaveDays": on_leave, "halfDays": half, "absentDays": absent, "lateMarks": late, "lateDeductionDays": late_deduction,
            "attendanceExempt": exempt, "payrollOnAttendance": on_attendance,
            "missedPunches": len(missed), "missedPunchDates": missed, "plDeducted": pl_cut, "missedPunchLopDays": missed_lop,
            "attendanceLopDays": attendance_lop, "lopDays": round(attendance_lop + missed_lop, 2), "approvedOvertimeHours": round(ot_hours, 2)}


def _missed_punch_adjustment_id(emp_id: str, month: str) -> str:
    return f"ladj_missedpunch_{month}_{emp_id}"


def _give_back_pl(emp_id: str, month: str, days: float) -> None:
    """Undo the privilege leave an earlier finalise of this month took (before finalising it again)."""
    from app.routes.leave import _balance_doc
    modules_store.leaveAdjustments.pop(_missed_punch_adjustment_id(emp_id, month), None)
    if days:
        b = _balance_doc(emp_id)["earned"]
        b["used"] = round(max(0.0, (b.get("used") or 0) - days), 2)


def _take_pl(user: dict, emp_id: str, month: str, days: float, dates: list) -> None:
    from app.routes.leave import _balance_doc
    b = _balance_doc(emp_id)["earned"]
    b["used"] = round((b.get("used") or 0) + days, 2)
    listed = ", ".join(dates)
    aid = _missed_punch_adjustment_id(emp_id, month)
    modules_store.leaveAdjustments[aid] = {
        "_id": aid, "employeeId": emp_id, "leaveType": "EL", "days": -days, "kind": "MISSED_PUNCH", "month": month,
        "reason": f"Missed punch without a regularization request: {listed}", "by": actor_name(user), "byUserId": user["_id"], "at": now_iso()}
    notify_employee(emp_id, "Privilege leave deducted for missed punches",
                    f"{days:g} day(s) of privilege leave were deducted for {month} because a punch was missing and no regularization was raised ({listed}).",
                    "ATTENDANCE")


@router.get("/attendance/summary")
async def month_summary(month: str, user: dict = Depends(require_auth)):
    me = my_employee_id(user)
    if user.get("role") in ATT_READ_ALL + ("FINANCE", "ACCOUNTS"):
        people = [e for e in db_store.employees.values() if e.get("status") not in ("TERMINATED", "INACTIVE")]
    else:
        people = [e for e in db_store.employees.values() if e["_id"] == me or is_in_team(me, e["_id"])]
    final = modules_store.attendanceSummaries.get(month)
    rows = [((final or {}).get("rows") or {}).get(e["_id"]) or summarise(e, month) for e in people]
    return {"month": month, "finalised": bool(final), "finalisedBy": (final or {}).get("by"), "locked": is_locked(month), "rows": rows}


@router.post("/attendance/finalize")
async def finalize_month(request: Request, user: dict = Depends(require_role(ATT_HR))):
    """Freeze the month's attendance summary and send LOP days to payroll (overtime goes on approval)."""
    b = await read_body(request)
    month = js_str(b.get("month") or "")[:7]
    if not re.match(r"^\d{4}-\d{2}$", month):
        raise ApiError(400, "Month must be YYYY-MM.")
    if month > office_today_str()[:7]:
        raise ApiError(400, "You cannot finalise a future month.")
    if is_locked(month):
        raise ApiError(423, f"{month} is locked; unlock it to re-finalise.")
    before = ((modules_store.attendanceSummaries.get(month) or {}).get("rows") or {})
    taken = {emp_id: float(r.get("plDeducted") or 0) for emp_id, r in before.items()}
    rows = {e["_id"]: summarise(e, month, taken.get(e["_id"], 0.0)) for e in db_store.employees.values()
            if e.get("status") not in ("TERMINATED", "INACTIVE")}
    if b.get("dryRun"):
        return {"dryRun": True, "rows": list(rows.values())}
    for emp_id in set(taken) - set(rows):
        _give_back_pl(emp_id, month, taken[emp_id])
    for emp_id, row in rows.items():
        _give_back_pl(emp_id, month, taken.get(emp_id, 0.0))
        if row["plDeducted"]:
            _take_pl(user, emp_id, month, row["plDeducted"], row["missedPunchDates"])
        cancel_payroll_inputs(f"attendance:{month}:{emp_id}")
        if row["lopDays"]:
            parts = []
            if row["attendanceLopDays"]:
                parts.append(f"absent {row['absentDays']:g}, half days {row['halfDays']:g}, late {row['lateDeductionDays']:g}")
            if row["missedPunchLopDays"]:
                parts.append(f"missed punches {row['missedPunchLopDays']:g} (no privilege leave left)")
            add_payroll_input(emp_id, month, "LOP_DAYS", days=row["lopDays"], source="ATTENDANCE", source_id=f"attendance:{month}:{emp_id}",
                              label=f"Attendance LOP {month} ({'; '.join(parts)})", by=user)
    modules_store.attendanceSummaries[month] = {"_id": month, "rows": rows, "by": actor_name(user), "at": now_iso()}
    audit(user, "ATTENDANCE_MONTH_FINALISED", "ATTENDANCE", "AttendanceMonth", month,
          {"employees": len(rows), "lopDays": sum(r["lopDays"] for r in rows.values())})
    if any(r["missedPunches"] for r in rows.values()):
        audit(user, "ATTENDANCE_MISSED_PUNCHES_DEDUCTED", "ATTENDANCE", "AttendanceMonth", month, {
            "missedPunches": sum(r["missedPunches"] for r in rows.values()), "plDeducted": sum(r["plDeducted"] for r in rows.values()),
            "missedPunchLopDays": sum(r["missedPunchLopDays"] for r in rows.values())})
    return {"dryRun": False, "rows": list(rows.values())}


# ------------------------------------------------------------------ my month: calendar, time balance, rules

def _hhmm(minutes: int) -> str:
    minutes %= 24 * 60
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def shift_window(shift: Optional[dict]) -> dict:
    """Start, end, length (break included), break and grace of a shift, with office defaults when none is set."""
    shift = shift or {}
    start, end = _minutes(shift.get("startTime")) or 9 * 60, _minutes(shift.get("endTime"))
    end = end if end is not None else start + 9 * 60
    length = end - start if end > start else end + 24 * 60 - start
    return {"name": shift.get("name") or "Standard shift", "startTime": _hhmm(start), "endTime": _hhmm(end), "lengthMinutes": length,
            "breakMinutes": int(shift.get("breakMinutes") if shift.get("breakMinutes") is not None else 60),
            "graceMinutes": int(shift.get("gracePeriodMinutes") or 0), "isNightShift": bool(shift.get("isNightShift")),
            "expectedHours": shift.get("expectedHours") or round((length - int(shift.get("breakMinutes") or 60)) / 60, 2)}


def leave_times(check_in: Optional[str], window: dict) -> Optional[dict]:
    """When someone who punched in at `check_in` can leave: after a full shift (break included), and the
    earliest time that still counts as a half day."""
    cin = _minutes(check_in)
    if cin is None:
        return None
    s = settings()
    half = cin + int(float(s["halfDayMinHours"]) * 60) + window["breakMinutes"]
    full = cin + window["lengthMinutes"]
    return {"fullDayAt": _hhmm(full), "halfDayAt": _hhmm(half), "shiftEndsAt": window["endTime"],
            "note": "A full day is your shift length counted from your check-in, break included."}


@router.get("/attendance/my-month")
async def my_month(month: Optional[str] = None, employeeId: Optional[str] = None, user: dict = Depends(require_auth)):
    """One employee's month: a calendar of each day (status, in / out, worked, overtime, short time),
    totals, when they can leave today, and the attendance rules that apply to them."""
    from app.routes.leave import _settings as leave_settings
    me = my_employee_id(user)
    emp_id = employeeId or me
    if not emp_id:
        raise ApiError(400, "No employee record linked to your login.")
    if emp_id != me and not (user.get("role") in ATT_READ_ALL or is_in_team(me, emp_id)):
        raise ApiError(403, "You can only see your own attendance (or your team's).")
    emp = db_store.employees.get(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    month = (month or office_today_str()[:7])[:7]
    if not re.match(r"^\d{4}-\d{2}$", month):
        raise ApiError(400, "Month must be YYYY-MM.")

    s = settings()
    weekend = set(leave_settings().get("weekendDays") or [5, 6])
    hols = holidays_for(emp)
    today = office_today_str()
    joined = (emp.get("joiningDate") or "0000")[:10]
    recs = {r["date"]: r for r in db_store.attendanceRecords.values() if r.get("employeeId") == emp_id and (r.get("date") or "").startswith(month)}
    leaves = {}
    for lr in modules_store.leaveRequests.values():
        if lr.get("employeeId") == emp_id and lr.get("status") in ("APPROVED", "PENDING"):
            for d in _month_days(month):
                if lr["startDate"] <= d.isoformat() <= lr["endDate"]:
                    leaves[d.isoformat()] = {"type": lr.get("leaveTypeName") or lr.get("leaveType") or "Leave", "status": lr.get("status"),
                                             "half": bool(lr.get("isHalfDay"))}

    days, tot = [], {"workedMinutes": 0, "expectedMinutes": 0, "overtimeMinutes": 0, "shortMinutes": 0, "lateMarks": 0,
                     "present": 0.0, "absent": 0, "leave": 0.0, "halfDays": 0, "holidays": 0, "weeklyOffs": 0, "missedPunches": 0}
    exempt = is_exempt(emp)
    for d in _month_days(month):
        day = d.isoformat()
        win = shift_window(shift_for(emp, day))
        rec = recs.get(day)
        row = {"date": day, "weekday": d.strftime("%a"), "shift": win["name"], "shiftStart": win["startTime"], "shiftEnd": win["endTime"]}
        off = hols.get(day) or ("Weekly off" if d.weekday() in weekend else None)
        if off and rec and (rec.get("checkInTime") or rec.get("checkOutTime")):
            # Worked on a weekly off / holiday: show the punches (comp-off can be claimed for it)
            worked = int(rec.get("totalMinutesWorked") or 0) if rec.get("checkOutTime") else 0
            row.update(kind="WORKED_OFF_DAY", label=f"Worked on {off.lower() if off == 'Weekly off' else off}", offDay=off,
                       checkIn=rec.get("checkInTime"), checkOut=rec.get("checkOutTime"), workedMinutes=worked, overtimeMinutes=worked,
                       regularized=bool(rec.get("isRegularized")), workMode=rec.get("workMode"))
            if day == today and not rec.get("checkOutTime"):
                row["leaveAt"] = leave_times(rec.get("checkInTime"), win)
            tot["workedMinutes"] += worked
            tot["overtimeMinutes"] += worked
            tot["holidays" if day in hols else "weeklyOffs"] += 1
        elif day in hols:
            row.update(kind="HOLIDAY", label=hols[day])
            tot["holidays"] += 1
        elif d.weekday() in weekend:
            row.update(kind="WEEKLY_OFF", label="Weekly off")
            tot["weeklyOffs"] += 1
        elif day < joined:
            row.update(kind="NOT_JOINED", label="Before joining")
        elif day > today:
            row.update(kind="UPCOMING", label=leaves[day]["type"] if day in leaves else "")
            if day in leaves:
                row.update(kind="LEAVE", leave=leaves[day])
        elif day in leaves and not (rec and rec.get("checkInTime") and leaves[day]["half"]):
            row.update(kind="LEAVE", label=leaves[day]["type"], leave=leaves[day])
            tot["leave"] += 0.5 if leaves[day]["half"] else 1
        elif is_missed_punch(rec, day, today):
            requested = regularization_requested(emp_id, day)
            row.update(kind="MISSED_PUNCH", label="Regularization raised" if requested else "Missed punch",
                       checkIn=rec.get("checkInTime"), checkOut=rec.get("checkOutTime"), regularizationRaised=requested,
                       workMode=rec.get("workMode"))
            tot["missedPunches"] += 0 if requested else 1
        elif rec and rec.get("checkInTime"):
            status = rec.get("status") or "PRESENT"
            row.update(kind=status, label=status.replace("_", " ").title(), checkIn=rec.get("checkInTime"), checkOut=rec.get("checkOutTime"),
                       lateMinutes=rec.get("lateMinutes") or 0, earlyMinutes=rec.get("earlyMinutes") or 0, isLate=bool(rec.get("isLate")),
                       regularized=bool(rec.get("isRegularized")), workMode=rec.get("workMode"))
            if rec.get("checkOutTime"):
                worked = int(rec.get("totalMinutesWorked") or 0)
                diff = worked - win["lengthMinutes"]
                row.update(workedMinutes=worked, overtimeMinutes=max(0, diff), shortMinutes=max(0, -diff))
                tot["workedMinutes"] += worked
                tot["expectedMinutes"] += win["lengthMinutes"]
                tot["overtimeMinutes"] += max(0, diff)
                tot["shortMinutes"] += max(0, -diff)
            elif day == today:
                row["leaveAt"] = leave_times(rec.get("checkInTime"), win)
            if status == "HALF_DAY":
                tot["halfDays"] += 1
                tot["present"] += 0.5
            else:
                tot["present"] += 1
            tot["lateMarks"] += 1 if (rec.get("isLate") or status == "LATE") else 0
        elif day == today:
            row.update(kind="TODAY", label="Not checked in yet")
        else:
            row.update(kind="ABSENT", label="Absent / no punch")
            tot["absent"] += 1
        days.append(row)

    tot["balanceMinutes"] = tot["overtimeMinutes"] - tot["shortMinutes"]
    per_half = int(s["lateMarksPerHalfDay"])
    tot["lateDeductionDays"] = 0 if exempt else (tot["lateMarks"] // per_half) * 0.5
    missed_cost = float(s["missedPunchDeductionDays"])
    today_shift = shift_window(shift_for(emp, today))
    today_rec = db_store.attendanceRecords.get(f"att_{emp_id}_{today}") or next(
        (r for r in db_store.attendanceRecords.values() if r.get("employeeId") == emp_id and r.get("date") == today), None)
    rules = {
        "shift": today_shift,
        "graceMinutes": today_shift["graceMinutes"],
        "lateMarksPerHalfDay": per_half,
        "halfDayMinHours": s["halfDayMinHours"],
        "fullDayMinHours": s["fullDayMinHours"],
        "otMultiplier": s["otMultiplier"],
        "compOffExpiryDays": s["compOffExpiryDays"],
        "outsideGeofence": s["outsideGeofence"],
        "weekendDays": sorted(weekend),
        "lines": [
            f"Your shift: {today_shift['name']}, {today_shift['startTime']} to {today_shift['endTime']}, including a {today_shift['breakMinutes']}-minute break.",
            f"Grace period: {today_shift['graceMinutes']} minutes. A check-in after {_hhmm((_minutes(today_shift['startTime']) or 0) + today_shift['graceMinutes'])} is a late mark.",
            (f"Every {per_half} late marks in a month cost half a day's pay (loss of pay)." if pays_on_attendance(emp)
             else f"Late marks are recorded (every {per_half} count as half a day), but they reduce pay only for employees paid on attendance."),
            f"Under {float(s['halfDayMinHours']):g} hours of work (after the break) is a half day; a full day is {float(s['fullDayMinHours']):g} hours.",
            "Leaving before your shift ends is marked as early going.",
            f"Overtime needs approval and is paid at {float(s['otMultiplier']):g}x your hourly rate.",
            f"Comp-off for working on a weekly off or holiday must be used within {int(s['compOffExpiryDays'])} days.",
            "Check-in and check-out need your GPS location; " + ("punches outside the office geo-fence are blocked." if s["outsideGeofence"] == "BLOCK"
                                                                  else "punches outside the office geo-fence are accepted but flagged."),
            f"Missed a punch? Raise a regularization request before the month is finalised. Otherwise each missed punch costs "
            f"{'half a day' if missed_cost == 0.5 else 'a full day'} of privilege leave, or loss of pay if you have no privilege leave left.",
            ("Your salary is paid on attendance: absent days, half days and late-mark deductions are loss of pay."
             if pays_on_attendance(emp) else "Your salary is not paid on attendance: absent days and late marks do not reduce it."),
        ],
        "exempt": exempt,
        "payrollOnAttendance": pays_on_attendance(emp),
        "missedPunchDeductionDays": missed_cost,
    }
    if exempt:
        rules["lines"] = [
            "You are exempted from the attendance policy: late marks, missed punches and absences are not deducted from your leave or pay.",
            f"Your shift for reference: {today_shift['name']}, {today_shift['startTime']} to {today_shift['endTime']}.",
            "Please keep punching in and out so your attendance record stays complete.",
        ]
    today_info = None
    if today.startswith(month) or not month:
        cin = (today_rec or {}).get("checkInTime")
        today_info = {"date": today, "checkIn": cin, "checkOut": (today_rec or {}).get("checkOutTime"),
                      "leaveAt": leave_times(cin, today_shift) if cin else None}
    return {"employeeId": emp_id, "employeeName": employee_name(emp_id), "month": month, "days": days, "totals": tot,
            "today": today_info, "rules": rules}

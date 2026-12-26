import asyncio
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.auth.security import require_auth, require_role
from app.errors import ApiError
from app.routes.common import audit, client_ip, read_body
from app.stores.db_store import db_store
from app.auth.employee_access import MASTER_WRITE_ROLES
from app.utils.geofence import OFFICE_RADIUS_KM, distance_from_office, is_valid_fix, is_within_office
from app.utils.workflow import is_in_team, my_employee_id
from app.utils.jsutil import clean_num, is_finite_number, js_round, js_str, now_ms, office_today_str, s, today_str, to_number, truthy
from app.stores.db_store import AttendanceConflict
from app.auth.module_access import module_guard
from app.auth.role_sets import module_roles

router = APIRouter()
require_role = module_guard("attendance")  # role lists here follow the module's settings in Admin > Roles


def _location_text(location) -> str:
    if isinstance(location, dict) and is_finite_number(location.get("latitude")):
        lng = location.get("longitude")
        lng_text = f"{lng:.4f}" if is_finite_number(lng) else "NaN"
        return f"Lat: {location['latitude']:.4f}, Lng: {lng_text} (±{js_round(to_number(location.get('accuracy'), 10))}m)"
    if isinstance(location, str):
        return location
    return "Office Location"


def _round2(x: float):
    return clean_num(js_round(x * 100) / 100)


ATT_HR = module_roles("attendance", MASTER_WRITE_ROLES, mode="write")
ATT_ADMIN_ROLES = module_roles("attendance", MASTER_WRITE_ROLES + ("ADMIN_2",), mode="write")
ATT_READ_ALL = module_roles("attendance", ATT_ADMIN_ROLES + ("AUDITORS", "FINANCE", "ACCOUNTS"), mode="read")


def _target_employee_id(user: dict, requested) -> str:
    """Everyone punches for themself only (punching for someone else would be fake attendance)."""
    return user.get("employeeId")


@router.get("/attendance")
async def list_attendance(
    date: Optional[str] = None,
    month: Optional[str] = None,
    employeeId: Optional[str] = None,
    status: Optional[str] = None,
    user: dict = Depends(require_auth),
):
    me = my_employee_id(user)
    if employeeId and employeeId != me and user.get("role") not in ATT_READ_ALL and not is_in_team(me, employeeId):
        raise ApiError(403, "Access denied: you can only view your own (or your team's) attendance.")
    records = list(db_store.attendanceRecords.values())
    if employeeId:
        records = [r for r in records if r.get("employeeId") == employeeId]
    elif user.get("role") not in ATT_READ_ALL:
        records = [r for r in records if r.get("employeeId") == me or is_in_team(me, r.get("employeeId"))]
    if date:
        records = [r for r in records if r.get("date") == date]
    if month:
        records = [r for r in records if (r.get("date") or "").startswith(month)]
    if status and status != "ALL":
        records = [r for r in records if r.get("status") == status]
    records.sort(key=lambda r: r.get("date") or "", reverse=True)
    today = office_today_str()
    today_records = [r for r in records if r.get("date") == today]
    stats = {
        "totalRecords": len(records),
        "todayPresent": sum(1 for r in today_records if r.get("status") in ("PRESENT", "WORK_FROM_HOME")),
        "todayCheckedInNow": sum(1 for r in today_records if r.get("checkInTime") and not r.get("checkOutTime")),
        "todayLate": sum(1 for r in today_records if r.get("status") == "LATE"),
        "totalOvertimeHours": _round2(sum(r.get("overtimeHours") or 0 for r in records)),
        "totalExtraDayCredit": _round2(sum(r.get("extraDayCredit") or 0 for r in records)),
        "totalWorkedHours": _round2(sum(r.get("effectiveWorkingHours") or 0 for r in records)),
    }
    return {"records": records, "stats": stats, "userRole": user.get("role")}


@router.post("/attendance/check-in")
async def check_in(request: Request, user: dict = Depends(require_auth)):
    body = await read_body(request)
    emp_id = _target_employee_id(user, body.get("employeeId"))
    if not emp_id:
        raise ApiError(400, "No associated employee record found for check-in.")

    location = body.get("location")
    location_text = _location_text(location)
    geo = location if is_valid_fix(location) else None
    from app.routes.attendance_mgmt import mark_timing, require_unlocked, settings as att_settings
    require_unlocked(office_today_str())
    emp = db_store.employees.get(emp_id) or {}
    outside = None
    if geo:
        outside = not is_within_office(distance_from_office(geo, emp.get("location"))["km"])
        if outside and att_settings()["outsideGeofence"] == "BLOCK":
            raise ApiError(403, f"You are outside the office geo-fence ({js_str(OFFICE_RADIUS_KM * 1000)} m). Punch-in is blocked; raise a regularization if you were on duty.")
    try:
        record = db_store.check_in(emp_id, location_text, client_ip(request), geo, body.get("clientTime"))
    except AttendanceConflict as err:
        raise ApiError(409, str(err))
    except ValueError as err:
        raise ApiError(500, str(err))
    record["geoFlag"] = "OUTSIDE_GEOFENCE" if outside else ("NO_GPS" if not geo else None)
    record["source"] = "WEB"
    mark_timing(record, emp)

    details = {
        "time": record.get("checkInTime"),
        "location": location_text,
        "workMode": record.get("workMode"),
        "distanceKm": record.get("checkInDistanceKm"),
    }
    audit(user, "ATTENDANCE_CHECK_IN", "ATTENDANCE", "AttendanceRecord", record["_id"], {k: v for k, v in details.items() if v is not None})

    distance = record.get("checkInDistanceKm")
    if record.get("workMode") == "WORK_FROM_OFFICE":
        mode_text = (
            f" You are {js_round((distance or 0) * 1000)} m from the office (within {js_str(OFFICE_RADIUS_KM * 1000)} m)"
            " - marked Work From Office."
        )
    elif record.get("workMode") == "WORK_FROM_HOME":
        mode_text = (
            f" You are {(distance if distance is not None else 0):.2f} km from the office (outside {js_str(OFFICE_RADIUS_KM)} km)"
            " - marked Work From Home."
        )
    else:
        mode_text = ""

    return {"success": True, "message": f"Checked in successfully at {s(record.get('checkInTime'))}.{mode_text}", "record": record}


@router.post("/attendance/check-out")
async def check_out(request: Request, user: dict = Depends(require_auth)):
    body = await read_body(request)
    emp_id = _target_employee_id(user, body.get("employeeId"))
    if not emp_id:
        raise ApiError(400, "No associated employee record found for check-out.")

    location = body.get("location")
    location_text = _location_text(location)
    geo = location if is_valid_fix(location) else None
    from app.routes.attendance_mgmt import mark_timing, require_unlocked
    require_unlocked(office_today_str())
    try:
        record = db_store.check_out(emp_id, location_text, geo, body.get("clientTime"))
    except AttendanceConflict as err:
        raise ApiError(409, str(err))
    except ValueError as err:
        raise ApiError(500, str(err))
    mark_timing(record, db_store.employees.get(emp_id) or {})

    details = {
        "time": record.get("checkOutTime"),
        "effectiveHours": record.get("effectiveWorkingHours"),
        "overtimeHours": record.get("overtimeHours"),
        "extraDayCredit": record.get("extraDayCredit"),
        "extraPayTier": record.get("extraPayTier"),
        "workMode": record.get("workMode"),
        "distanceKm": record.get("checkOutDistanceKm"),
    }
    audit(user, "ATTENDANCE_CHECK_OUT", "ATTENDANCE", "AttendanceRecord", record["_id"], {k: v for k, v in details.items() if v is not None})

    credit = record.get("extraDayCredit")
    if truthy(credit):
        credit_text = f" Extra pay earned: +{js_str(credit)} day{'' if credit == 1 else 's'}."
    else:
        credit_text = " No extra pay for this shift."

    if record.get("workMode") == "WORK_FROM_OFFICE":
        mode_text = " Day marked Work From Office (check-in and check-out both within 0.5 km of the office)."
    elif record.get("workMode") == "WORK_FROM_HOME":
        mode_text = " Day marked Work From Home (check-in or check-out was more than 0.5 km from the office)."
    else:
        mode_text = ""

    total_hours = js_str(_round2((record.get("totalMinutesWorked") or 0) / 60))
    return {
        "success": True,
        "message": f"Checked out successfully at {s(record.get('checkOutTime'))}. Total time: {total_hours}h (break included).{credit_text}{mode_text}",
        "record": record,
    }


@router.post("/attendance/{record_id}/regularize")
async def regularize(record_id: str, request: Request, user: dict = Depends(require_role(ATT_HR))):
    """HR correction of a record (employees raise a regularization request instead)."""
    from app.routes.attendance_mgmt import require_unlocked
    rec = db_store.attendanceRecords.get(record_id)
    if not rec:
        raise ApiError(404, "Attendance record not found.")
    if rec.get("employeeId") == my_employee_id(user):
        raise ApiError(403, "You cannot correct your own attendance; raise a regularization request.")
    require_unlocked(rec.get("date") or "")
    before = {k: rec.get(k) for k in ("checkInTime", "checkOutTime", "status")}
    body = await read_body(request)
    reason = body.get("reason")
    if not truthy(reason) or not js_str(reason).strip():
        raise ApiError(400, "A justification reason is required for regularization.")

    updated = db_store.regularize_attendance(
        record_id,
        {
            "checkInTime": body.get("checkInTime"),
            "checkOutTime": body.get("checkOutTime"),
            "status": body.get("status"),
            "regularizationReason": js_str(reason).strip(),
        },
        f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})",
    )
    if not updated:
        raise ApiError(404, "Attendance record not found.")

    audit(user, "ATTENDANCE_REGULARIZED", "ATTENDANCE", "AttendanceRecord", record_id, {
        "reason": js_str(reason).strip(),
        "changes": [{"field": k, "oldValue": v, "newValue": updated.get(k)} for k, v in before.items() if v != updated.get(k)],
    })
    return {"success": True, "record": updated}


# ------------------------------------------------------------------ shifts

def _shift_label(shift: dict) -> str:
    return f"{shift.get('name')} ({shift.get('startTime')} - {shift.get('endTime')})"


async def _assign_shift(employee_ids: list, shift: dict) -> None:
    """Assign a shift label to employees and e-mail anyone whose shift actually changed."""
    await _assign_shifts([(emp_id, shift) for emp_id in employee_ids or []])


async def _assign_shifts(pairs: list) -> None:
    """Apply every (employee id, shift) pair first, then send the e-mails a few at a time."""
    changed = []
    for emp_id, shift in pairs:
        emp, label = db_store.employees.get(emp_id), _shift_label(shift)
        if not emp or emp.get("shift") == label:
            continue
        changed.append((emp, emp.get("shift"), label))
        emp["shift"] = label
    limit = asyncio.Semaphore(5)

    async def notify(emp: dict, old: Optional[str], label: str) -> None:
        async with limit:
            await _send_shift_change(emp, old, label)

    await asyncio.gather(*(notify(*c) for c in changed))


async def _send_shift_change(emp: dict, old: Optional[str], label: str) -> None:
    from app.services.mailer import build_shift_change_email, send_mail
    email = js_str(emp.get("workEmail") or emp.get("personalEmail") or "").strip()
    if not email and emp.get("userId"):
        email = js_str((db_store.users.get(emp["userId"]) or {}).get("email") or "").strip()
    if not email or "@" not in email or "." not in email:
        return
    try:
        mail = build_shift_change_email({
            "employeeName": f"{emp.get('firstName') or ''} {emp.get('lastName') or ''}".strip(),
            "oldShift": old, "newShift": label,
        })
        await send_mail({"to": email, **mail})
    except Exception as err:  # noqa: BLE001
        print("[Shifts] shift-change email error:", err)


INACTIVE_EMPLOYEE_STATUSES = ("TERMINATED", "EXITED", "INACTIVE", "ABSCONDED", "DEACTIVATED")
# "Same day" for pausing/resuming means the office's calendar day, not the UTC one.
OFFICE_TZ = timezone(timedelta(hours=5, minutes=30))


def _office_today() -> str:
    return datetime.now(OFFICE_TZ).date().isoformat()


def _office_day(iso_ts) -> str:
    """Office calendar day of a stored UTC timestamp ('' when missing or unreadable)."""
    try:
        return datetime.fromisoformat(js_str(iso_ts or "").replace("Z", "+00:00")).astimezone(OFFICE_TZ).date().isoformat()
    except ValueError:
        return ""


def _effective_date(body: dict) -> str:
    raw = js_str(body.get("effectiveDate") or "").strip()
    if not raw:
        return _office_today()
    try:
        return date.fromisoformat(raw).isoformat()
    except ValueError:
        raise ApiError(400, "Effective date must be a valid date (YYYY-MM-DD).")


def _is_paused(shift: dict) -> bool:
    return shift.get("status") == "PAUSED" or shift.get("isActive") is False


def _employees_by_shift() -> dict:
    """shift id -> working employees on it. The employee's own `shift` is the source of truth;
    the shift's assignedEmployeeIds goes stale when someone is moved from their profile or the
    roster. Members of a rotational shift also count as assigned to every shift it rotates through."""
    out: dict = {}
    for emp in db_store.employees.values():
        if js_str(emp.get("status") or "").upper() in INACTIVE_EMPLOYEE_STATUSES:
            continue
        shift = db_store.resolve_shift(emp.get("shift"))
        if not shift:
            continue
        ids = {shift["_id"]}
        if shift.get("type") == "ROTATIONAL":
            ids.update(shift.get("rotationShiftIds") or [])
        for sid in ids:
            out.setdefault(sid, []).append(emp)
    return out


def _ensure_can_pause(shift_id: str) -> None:
    shift = db_store.shifts.get(shift_id)
    if not shift:
        raise ApiError(404, "Shift not found.")
    if _is_paused(shift):
        raise ApiError(400, "This shift is already paused.")
    assigned = _employees_by_shift().get(shift_id) or []
    if assigned:
        names = ", ".join(f"{e.get('firstName') or ''} {e.get('lastName') or ''}".strip() for e in assigned[:3])
        more = f" and {len(assigned) - 3} more" if len(assigned) > 3 else ""
        raise ApiError(409, f'"{shift.get("name")}" cannot be paused because {len(assigned)} employee(s) are assigned to it: '
                            f"{names}{more}. Move them to another shift first.")


@router.get("/shifts")
async def list_shifts(_: dict = Depends(require_auth)):
    by_shift = _employees_by_shift()
    return {"shifts": [{**x, "currentEmployeeIds": [e["_id"] for e in by_shift.get(x["_id"], [])]}
                       for x in db_store.get_shifts()]}


@router.post("/shifts")
async def create_shift(request: Request, user: dict = Depends(require_role(ATT_ADMIN_ROLES))):
    body = await read_body(request)
    name, start, end = body.get("name"), body.get("startTime"), body.get("endTime")
    shift_type = body.get("type") if body.get("type") in ("FIXED", "ROTATIONAL") else "FIXED"
    rotation = [sid for sid in (body.get("rotationShiftIds") or []) if sid in db_store.shifts]
    if shift_type == "ROTATIONAL":
        if len(rotation) < 2:
            raise ApiError(400, "A rotational shift needs at least two shifts to rotate between.")
        first = db_store.shifts[rotation[0]]
        start, end = start or first.get("startTime"), end or first.get("endTime")
    if not truthy(name) or not truthy(start) or not truthy(end):
        raise ApiError(400, "Shift name, start time, and end time are required.")
    if any((s_.get("name") or "").lower() == js_str(name).strip().lower() for s_ in db_store.shifts.values()):
        raise ApiError(409, f'A shift called "{name}" already exists.')

    assigned_ids = body.get("assignedEmployeeIds")
    assigned = body.get("assignedEmployees")
    shift = db_store.create_shift({
        "name": name,
        "code": body.get("code") or js_str(name)[:4].upper(),
        "startTime": start,
        "endTime": end,
        "expectedHours": to_number(body.get("expectedHours"), 8),
        "breakMinutes": body.get("breakMinutes") or 60,
        "gracePeriodMinutes": body.get("gracePeriodMinutes") or 15,
        "isNightShift": truthy(body.get("isNightShift")),
        "departments": body["departments"] if isinstance(body.get("departments"), list) else [],
        "isActive": truthy(body.get("isActive")) if "isActive" in body and body.get("isActive") is not None else True,
        "status": "ACTIVE",
        "assignedEmployeeIds": assigned_ids if isinstance(assigned_ids, list) else [],
        "assignedEmployees": assigned if isinstance(assigned, list) else [],
        "type": shift_type,
        "rotationShiftIds": rotation if shift_type == "ROTATIONAL" else [],
        "rotateEveryDays": int(body.get("rotateEveryDays") or 7),
        "rotationStart": body.get("rotationStart") or today_str(),
    })
    audit(user, "SHIFT_CREATED", "ATTENDANCE", "Shift", shift["_id"], {"name": shift.get("name"), "type": shift_type,
                                                                          "grace": shift.get("gracePeriodMinutes")})

    if isinstance(assigned_ids, list) and assigned_ids:
        await _assign_shift(assigned_ids, shift)
    return JSONResponse({"success": True, "shift": shift}, status_code=201)


MAX_BULK_SHIFT_ROWS = 1000


def _norm(value) -> str:
    return " ".join(js_str(value if value is not None else "").split()).lower()


def _check_shift_row(row: dict, user: dict, by_code: dict, by_shift: dict, code_count: dict) -> tuple:
    """One upload row -> (employee, shift, every error found on it)."""
    errors: list = []
    code, shift_text = js_str(row.get("employeeCode") or "").strip(), js_str(row.get("shift") or "").strip()

    emp = by_code.get(_norm(code))
    if not code:
        errors.append("Employee code is required.")
    elif not emp:
        errors.append(f"No employee found with code '{code}'.")
    else:
        full_name = f"{emp.get('firstName') or ''} {emp.get('lastName') or ''}".strip()
        if _norm(row.get("employeeName")) and _norm(row.get("employeeName")) != _norm(full_name):
            errors.append(f"Employee name does not match code {code}, which belongs to {full_name}.")
        status = js_str(emp.get("status") or "").upper()
        if status in INACTIVE_EMPLOYEE_STATUSES:
            errors.append(f"This employee is not active (status: {status}).")
        if emp["_id"] == user.get("employeeId"):
            errors.append("You cannot change your own shift. Another HR / admin user has to do it.")
    if code and code_count[_norm(code)] > 1:
        errors.append(f"Employee code '{code}' appears more than once in the file.")

    shift = by_shift.get(_norm(shift_text))
    if not shift_text:
        errors.append("Shift name is required.")
    elif not shift:
        errors.append(f"No shift found called '{shift_text}'.")
    elif _is_paused(shift):
        errors.append(f"Shift '{shift.get('name')}' is paused and cannot be assigned.")
    return emp, shift, errors


@router.post("/shifts/bulk-assign")
async def bulk_assign_shifts(request: Request, user: dict = Depends(require_role(ATT_ADMIN_ROLES))):
    """rows: [{row, employeeCode, employeeName?, shift}]. Every row is checked and reported. With
    dryRun nothing is saved; otherwise the valid rows are saved and the wrong ones are skipped."""
    body = await read_body(request)
    rows = body.get("rows")
    if not isinstance(rows, list) or not rows or not all(isinstance(r, dict) for r in rows):
        raise ApiError(400, "The file has no rows.")
    if len(rows) > MAX_BULK_SHIFT_ROWS:
        raise ApiError(400, f"At most {MAX_BULK_SHIFT_ROWS} rows can be uploaded at once (file has {len(rows)}).")
    dry_run = body.get("dryRun") is True

    by_code = {_norm(e.get("employeeCode")): e for e in db_store.employees.values() if e.get("employeeCode")}
    # Exact name, code or full label only: guessing from a partial name could assign the wrong shift.
    # An active shift wins over a paused one, and a name wins over a code.
    by_shift: dict = {}
    ordered = sorted(db_store.shifts.values(), key=_is_paused)
    for text_of in (lambda x: x.get("name"), _shift_label, lambda x: x.get("code")):
        for x in ordered:
            if _norm(text_of(x)):
                by_shift.setdefault(_norm(text_of(x)), x)
    code_count: dict = {}
    for r in rows:
        key = _norm(r.get("employeeCode"))
        code_count[key] = code_count.get(key, 0) + 1

    results, pairs = [], []
    counts = {"VALID": 0, "UPDATED": 0, "UNCHANGED": 0, "FAILED": 0}
    for i, r in enumerate(rows):
        emp, shift, errors = _check_shift_row(r, user, by_code, by_shift, code_count)
        if errors:
            status = "FAILED"
        elif emp.get("shift") == _shift_label(shift):
            status = "UNCHANGED"
        else:
            status = "VALID" if dry_run else "UPDATED"
            pairs.append((emp["_id"], shift))
        counts[status] += 1
        name = f"{emp.get('firstName') or ''} {emp.get('lastName') or ''}".strip() if emp and not errors else r.get("employeeName")
        results.append({"row": r.get("row") or i + 2, "employeeCode": js_str(r.get("employeeCode") or ""), "employeeName": js_str(name or ""),
                        "shift": shift.get("name") if shift else js_str(r.get("shift") or ""), "status": status, "errors": errors})

    summary = {"totalRows": len(rows), "valid": len(rows) - counts["FAILED"], "updated": counts["UPDATED"],
               "unchanged": counts["UNCHANGED"], "failed": counts["FAILED"], "dryRun": dry_run}
    if not dry_run:
        changes = [{"employeeId": emp_id, "oldShift": db_store.employees[emp_id].get("shift"), "newShift": _shift_label(shift)}
                   for emp_id, shift in pairs]
        audit(user, "SHIFTS_BULK_ASSIGNED", "ATTENDANCE", "ShiftUpload", f"shift_upload_{now_ms()}", {**summary, "changes": changes})
        await _assign_shifts(pairs)
    return {"success": True, "summary": summary, "results": results}


@router.put("/shifts/{shift_id}")
async def update_shift(shift_id: str, request: Request, _: dict = Depends(require_role(ATT_ADMIN_ROLES))):
    body = await read_body(request)
    body.pop("currentEmployeeIds", None)  # computed on read, never stored
    existing = db_store.shifts.get(shift_id)
    # Pausing and resuming have their own rules, so an edit must not do either.
    if existing and _is_paused(existing):
        raise ApiError(400, "This shift is paused. Resume it before editing.")
    if body.get("status") not in (None, "ACTIVE") or body.get("isActive") is False:
        raise ApiError(400, "Use Pause Shift to pause a shift.")
    updated = db_store.update_shift(shift_id, body)
    if not updated:
        raise ApiError(404, "Shift not found.")
    if isinstance(body.get("assignedEmployeeIds"), list):
        await _assign_shift(body["assignedEmployeeIds"], updated)
    return {"success": True, "shift": updated}


@router.post("/shifts/{shift_id}/pause")
async def pause_shift(shift_id: str, request: Request, user: dict = Depends(require_role(ATT_ADMIN_ROLES))):
    body = await read_body(request)
    effective = _effective_date(body)
    _ensure_can_pause(shift_id)
    paused = db_store.pause_shift(shift_id, body.get("reason"), user.get("email") or "Administrator", effective_date=effective)
    if not paused:
        raise ApiError(404, "Shift not found.")
    return {"success": True, "message": f"Shift paused (effective {effective}).", "shift": paused}


@router.post("/shifts/{shift_id}/resume")
async def resume_shift(shift_id: str, request: Request, user: dict = Depends(require_role(ATT_ADMIN_ROLES))):
    body = await read_body(request)
    shift = db_store.shifts.get(shift_id)
    if not shift:
        raise ApiError(404, "Shift not found.")
    if not _is_paused(shift):
        raise ApiError(400, "Only a paused shift can be resumed.")
    effective = _effective_date(body)
    # Resuming re-activates the shift immediately, so check the day it is done on as well as the
    # chosen date; otherwise picking tomorrow's date would bring it back today.
    paused_day = _office_day(shift.get("pausedAt"))
    if paused_day and _office_today() <= paused_day:
        raise ApiError(400, "A shift cannot be resumed on the same day it was paused. Try again tomorrow.")
    paused_from = max(paused_day, js_str(shift.get("pauseEffectiveDate") or "").strip())
    if paused_from and effective <= paused_from:
        raise ApiError(400, f"The resume date must be after the pause date ({paused_from}).")
    resumed = db_store.resume_shift(shift_id, effective, user.get("email") or "Administrator")
    return {"success": True, "message": f"Shift resumed, effective {effective}.", "shift": resumed}

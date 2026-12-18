"""Manager-to-manager transfer: moving employees who report to one manager over to another.

POST /api/lifecycle/manager-transfer
    {fromManagerId, toManagerId, employeeIds: [...], effectiveDate, reason, notes?}
    Moves the listed direct reports of fromManagerId (all of them when employeeIds is empty) to
    toManagerId. Every employee is checked first; nothing moves unless all of them can.

The same check_transfer / apply_transfer are used by the single "Transfer to another manager"
action (routes/documents.py) and by the Excel upload (routes/bulk_upload.py, kind
"manager-transfers"), so the three ways follow the same rules:
  - the employee must still report to the "from" manager (a stale sheet cannot undo a later change);
  - the new manager must be an active employee, not the employee, and not the current manager;
  - the move must not create a loop (the new manager may not report, directly or not, to the employee);
  - nobody changes their own record.
Each move is a MANAGER_CHANGE lifecycle event with the old manager kept in its history.
"""
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.auth.module_access import require_write
from app.errors import ApiError
from app.routes.common import audit, read_body
from app.stores.db_store import db_store
from app.utils.jsutil import js_str, now_iso, now_ms, rand_base36

router = APIRouter()

INACTIVE = ("TERMINATED", "EXITED", "INACTIVE")


def name_of(emp: Optional[dict]) -> str:
    return f"{(emp or {}).get('firstName') or ''} {(emp or {}).get('lastName') or ''}".strip()


def manager_label(mgr: dict) -> str:
    return f"{name_of(mgr)} ({mgr.get('designation')})" if mgr.get("designation") else name_of(mgr)


def reports_up_to(person: dict, boss_id: str) -> bool:
    """True when `person` reports to boss_id directly or further up the chain."""
    seen, cur = set(), person
    while cur and cur.get("reportingManagerId") and cur["_id"] not in seen:
        seen.add(cur["_id"])
        if cur["reportingManagerId"] == boss_id:
            return True
        cur = db_store.employees.get(cur["reportingManagerId"])
    return False


def check_date(value) -> str:
    text = js_str(value or "").strip()[:10]
    try:
        date.fromisoformat(text)
    except ValueError:
        raise ApiError(400, "Effective date must be a date in YYYY-MM-DD format.")
    return text


NO_MANAGER = "NONE"  # "from" value for employees who report to no one yet


def check_transfer(user: dict, emp: dict, to_mgr: Optional[dict], from_id: Optional[str] = None) -> None:
    """from_id: the manager the employee must report to now (NO_MANAGER: to no one); None skips that check."""
    """Raises ApiError (with every problem in `errors`) when emp cannot move to to_mgr."""
    errors = []
    who = name_of(emp) or emp.get("employeeCode") or "The employee"
    if emp.get("status") in INACTIVE:
        errors.append(f"{who} is no longer active.")
    if emp["_id"] == user.get("employeeId") or (emp.get("userId") and emp.get("userId") == user.get("_id")):
        errors.append("You cannot change your own reporting manager. Another HR / admin user has to do it.")
    current = emp.get("reportingManagerId") or None
    if from_id is not None and current != (None if from_id == NO_MANAGER else from_id):
        now = name_of(db_store.employees.get(current or "")) or "no one"
        expected = "no one" if from_id == NO_MANAGER else (name_of(db_store.employees.get(from_id)) or from_id)
        errors.append(f"{who} reports to {now}, not to {expected}.")
    if not to_mgr:
        errors.append("Select the new reporting manager.")
    else:
        if to_mgr.get("status") in INACTIVE:
            errors.append(f"{name_of(to_mgr)} is not an active employee and cannot be a manager.")
        if to_mgr["_id"] == emp["_id"]:
            errors.append(f"{who} cannot report to themselves.")
        elif to_mgr["_id"] == current:
            errors.append(f"{who} already reports to {name_of(to_mgr)}.")
        elif reports_up_to(to_mgr, emp["_id"]):
            errors.append(f"{name_of(to_mgr)} reports (directly or indirectly) to {who}; the move would create a reporting loop.")
    if errors:
        raise ApiError(400, errors[0], errors=errors)


def apply_transfer(user: dict, emp: dict, to_mgr: dict, effective_date: str, reason: str,
                   notes: Optional[str] = None, batch_id: Optional[str] = None) -> dict:
    """Records the MANAGER_CHANGE, updates the employee and tells them in-app. E-mails are sent by the caller."""
    old_id = emp.get("reportingManagerId")
    old_label = emp.get("reportingManagerName") or "None"
    label = manager_label(to_mgr)
    event = db_store.create_lifecycle_event({
        "employeeId": emp["_id"],
        "employeeName": name_of(emp),
        "employeeCode": emp.get("employeeCode"),
        "department": emp.get("department"),
        "eventType": "MANAGER_CHANGE",
        "effectiveDate": effective_date,
        "previousValue": old_label,
        "previousRecord": {"reportingManagerId": old_id, "reportingManagerName": emp.get("reportingManagerName")},
        "newValue": label,
        "reason": reason,
        "initiatedBy": f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})",
        "approvalStatus": "APPROVED",
        "notes": notes,
        "fromManagerId": old_id,
        "toManagerId": to_mgr["_id"],
        **({"transferBatchId": batch_id} if batch_id else {}),
    })
    db_store.update_employee(emp["_id"], {"reportingManagerId": to_mgr["_id"], "reportingManagerName": label})
    if emp.get("userId"):
        db_store.notifications.insert(0, {
            "_id": f"notif_{now_ms()}_{rand_base36(4)}", "recipientUserId": emp["userId"],
            "title": "Your reporting manager has changed",
            "message": f"From {effective_date} you report to {label} (previously {old_label}).",
            "type": "SYSTEM", "isRead": False, "createdAt": now_iso(),
        })
    audit(user, "LIFECYCLE_MANAGER_CHANGE", "LIFECYCLE", "Employee", emp["_id"], {
        "employeeCode": emp.get("employeeCode"), "previousValue": old_label, "newValue": label,
        "effectiveDate": effective_date, "reason": reason, **({"batchId": batch_id} if batch_id else {}),
        "changes": [{"field": "reportingManagerId", "oldValue": old_id, "newValue": to_mgr["_id"]}],
    })
    return {"event": event, "employeeId": emp["_id"], "fromManagerId": old_id, "fromLabel": old_label,
            "toManagerId": to_mgr["_id"], "toLabel": label, "effectiveDate": effective_date, "reason": reason}


async def send_transfer_emails(user: dict, moves: list) -> None:
    """One e-mail to each moved employee, and one summary to every old and new manager."""
    from app.routes.documents import _email_lifecycle, _emp_addr
    from app.services.mailer import build_lifecycle_email, send_mail
    hr_name = f"{user.get('firstName') or ''} {user.get('lastName') or ''}".strip()
    for m in moves:
        emp = db_store.employees.get(m["employeeId"])
        if emp:
            await _email_lifecycle(emp, "MANAGER_CHANGE", m["fromLabel"], m["toLabel"], m["effectiveDate"], m["reason"], user)
    summaries: dict = {}
    for m in moves:
        who = name_of(db_store.employees.get(m["employeeId"]))
        summaries.setdefault((m["toManagerId"], "in"), []).append((who, m))
        if m.get("fromManagerId"):
            summaries.setdefault((m["fromManagerId"], "out"), []).append((who, m))
    for (mgr_id, direction), items in summaries.items():
        mgr = db_store.employees.get(mgr_id)
        to = _emp_addr(mgr)
        if not to:
            continue
        names = ", ".join(w for w, _ in items)
        if direction == "in":
            text = f"{names} now report{'s' if len(items) == 1 else ''} to you"
        else:
            text = f"{names} no longer report{'s' if len(items) == 1 else ''} to you (moved to {', '.join(sorted({m['toLabel'] for _, m in items}))})"
        try:
            await send_mail({"to": to, **build_lifecycle_email({
                "employeeName": name_of(mgr), "eventType": "MANAGER_CHANGE", "previousValue": None, "newValue": text,
                "effectiveDate": items[0][1]["effectiveDate"], "reason": items[0][1]["reason"], "hrName": hr_name,
            })})
        except Exception as err:  # noqa: BLE001
            print("[ManagerTransfer] manager e-mail error:", err)


@router.post("/lifecycle/manager-transfer")
async def manager_transfer(request: Request, user: dict = Depends(require_write("core_hr"))):
    body = await read_body(request)
    from_id = js_str(body.get("fromManagerId") or "").strip()
    from_mgr = db_store.employees.get(from_id) if from_id != NO_MANAGER else None
    to_mgr = db_store.employees.get(js_str(body.get("toManagerId") or ""))
    if not from_id or (from_id != NO_MANAGER and not from_mgr):
        raise ApiError(400, "Select the manager the employees are moving from.")
    if not to_mgr:
        raise ApiError(400, "Select the manager the employees are moving to.")
    if from_id == to_mgr["_id"]:
        raise ApiError(400, "The new manager must be different from the current one.")
    effective_date = check_date(body.get("effectiveDate"))
    reason = js_str(body.get("reason") or "").strip()
    if not reason:
        raise ApiError(400, "Give a reason for the transfer.")

    wanted_mgr = None if from_id == NO_MANAGER else from_id
    team = [e for e in db_store.employees.values()
            if (e.get("reportingManagerId") or None) == wanted_mgr and e.get("status") not in INACTIVE and e["_id"] != to_mgr["_id"]]
    ids = [js_str(i) for i in (body.get("employeeIds") or []) if i]
    if ids:
        unknown = [i for i in ids if i not in db_store.employees]
        if unknown:
            raise ApiError(400, "Some selected employees were not found. Reload the page and try again.")
        chosen = [db_store.employees[i] for i in dict.fromkeys(ids)]
    else:
        chosen = team
    if not chosen:
        raise ApiError(400, f"{name_of(from_mgr) if from_mgr else 'Nobody'} has no active direct reports to move." if from_mgr
                       else "There are no active employees without a manager.")

    problems = []
    for emp in chosen:
        try:
            check_transfer(user, emp, to_mgr, from_id)
        except ApiError as err:
            problems.extend(err.body.get("errors") or [err.body["error"]])
    if problems:
        raise ApiError(400, f"Nothing was moved: {problems[0]}", errors=problems)

    batch = f"mgrxfer_{now_ms()}_{rand_base36(4)}"
    notes = js_str(body.get("notes") or "").strip() or None
    moves = [apply_transfer(user, emp, to_mgr, effective_date, reason, notes, batch) for emp in chosen]
    await send_transfer_emails(user, moves)
    return JSONResponse({"success": True, "moved": len(moves), "batchId": batch,
                         "from": name_of(from_mgr) or "No manager", "to": name_of(to_mgr),
                         "events": [m["event"] for m in moves]}, status_code=201)

"""Hold salary / stop salary processing for an employee (rules in utils/salary_controls.py)."""

from fastapi import APIRouter, Depends, Request

from app.auth.security import require_role
from app.errors import ApiError
from app.routes.common import audit, read_body
from app.routes.payroll import CHECKER, MAKER, READ_ALL, _month, _month_name, _run
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, now_iso, today_str
from app.utils.salary_controls import HOLD, NO_BANK, STOP, add_control, adopt_hold_inputs, bank_ready, held_slips
from app.utils.workflow import actor_name, employee_name, my_employee_id, notify_employee, payroll_month_locked
from app.auth.module_access import module_guard

router = APIRouter()
require_role = module_guard("payroll")  # role lists here follow the module's settings in Admin > Roles


def _previous(month: str) -> str:
    y, m = int(month[:4]), int(month[5:7])
    return f"{y - (m == 1)}-{12 if m == 1 else m - 1:02d}"


def _view(c: dict) -> dict:
    emp = db_store.employees.get(c["employeeId"]) or {}
    active = c["status"] == "ACTIVE" and (c["type"] == HOLD or not c.get("toMonth") or c["toMonth"] >= today_str()[:7])
    held = held_slips(c) if c["type"] == HOLD else []
    # Months whose other salaries are already paid have to be paid separately on release
    return {**c, "active": active, "employeeName": employee_name(c["employeeId"]) or "Former employee", "employeeCode": emp.get("employeeCode"),
            "department": emp.get("department"),
            "held": [{"month": p["month"], "monthName": p.get("monthName") or _month_name(p["month"]), "net": p.get("netSalary") or 0,
                      "payOnRelease": _run(p["month"]).get("status") == "PAID"} for p in held]}


def _open(control_id: str, kind: str, user: dict) -> dict:
    c = modules_store.salaryControls.get(control_id)
    if not c or c["type"] != kind:
        raise ApiError(404, "Record not found.")
    if c["status"] != "ACTIVE":
        raise ApiError(409, "This has already been released." if kind == HOLD else "Salary processing has already been resumed.")
    if c["employeeId"] == my_employee_id(user):
        raise ApiError(403, "You cannot change the hold or stop on your own salary.")
    return c


@router.get("/payroll/salary-controls")
async def list_controls(user: dict = Depends(require_role(READ_ALL))):
    adopt_hold_inputs()
    rows = [_view(c) for c in modules_store.salaryControls.values()]
    return {"controls": sorted(rows, key=lambda c: c["createdAt"], reverse=True)}


@router.post("/payroll/salary-controls")
async def create_control(request: Request, user: dict = Depends(require_role(MAKER))):
    b = await read_body(request)
    adopt_hold_inputs()
    emp_id, kind = b.get("employeeId"), b.get("type")
    if emp_id not in db_store.employees:
        raise ApiError(404, "Choose an employee.")
    if emp_id == my_employee_id(user):
        raise ApiError(403, "You cannot hold or stop your own salary.")
    if kind not in (HOLD, STOP):
        raise ApiError(400, "Type must be HOLD or STOP.")
    start = _month(b.get("fromMonth"))
    end = _month(b["toMonth"]) if b.get("toMonth") else None
    if end and end < start:
        raise ApiError(400, "The last month cannot be before the first month.")
    reason = js_str(b.get("reason") or "").strip()
    if not reason:
        raise ApiError(400, "Give the reason.")

    name = employee_name(emp_id)
    in_range = lambda m: start <= m and (not end or m <= end)  # noqa: E731
    for c in modules_store.salaryControls.values():
        if c["employeeId"] == emp_id and c["type"] == kind and c["status"] == "ACTIVE" and (not c.get("toMonth") or c["toMonth"] >= start) \
                and (not end or c["fromMonth"] <= end):
            raise ApiError(409, f"{name}'s salary is already {'on hold' if kind == HOLD else 'stopped'} from {_month_name(c['fromMonth'])}.")
    slips = [p for p in modules_store.payslips.values() if p.get("employeeId") == emp_id and in_range(p.get("month") or "")]
    paid = max((p["month"] for p in slips if p.get("status") == "PAID"), default=None)
    if paid:
        raise ApiError(409, f"{name}'s salary for {_month_name(paid)} is already paid. Choose a later month.")
    if kind == STOP:
        locked = max([p["month"] for p in slips if p.get("status") == "APPROVED"] + [m for m in modules_store.payrollLocks if in_range(m) and payroll_month_locked(m)],
                     default=None)
        if locked:
            raise ApiError(409, f"Payroll for {_month_name(locked)} is locked. Hold the salary instead, or choose a later month.")

    c = add_control(emp_id, kind, start, end, reason, actor_name(user))
    audit(user, "SALARY_HELD" if kind == HOLD else "SALARY_PROCESSING_STOPPED", "PAYROLL", "SalaryControl", c["_id"],
          {"employeeId": emp_id, "fromMonth": start, "toMonth": end, "reason": reason})
    return {"control": _view(c)}


@router.post("/payroll/salary-controls/{control_id}/release")
async def release_hold(control_id: str, request: Request, user: dict = Depends(require_role(CHECKER))):
    """End a hold. Months still to be released go out with everyone else's salary; months already
    released are marked as paid now, against the bank reference given here."""
    c = _open(control_id, HOLD, user)
    reference = js_str((await read_body(request)).get("reference") or "").strip()
    slips = held_slips(c)
    late = [p for p in slips if _run(p["month"]).get("status") == "PAID"]
    # Without a verified bank account the salary is not marked as paid: it waits in the payroll run like any unpaid salary
    no_bank = [p for p in late if (p.get("netSalary") or 0) > 0 and not bank_ready(db_store.employees.get(c["employeeId"]))]
    late = [p for p in late if p not in no_bank]
    amount = round(sum(max(0, p.get("netSalary") or 0) for p in late), 2)
    if amount and not reference:
        raise ApiError(400, "Give the bank payment or UTR reference for the salary that was held back.")
    for p in slips:
        p["onHold"] = False
    for p in no_bank:
        p["unpaidReason"] = NO_BANK
    for p in late:
        p.update({"status": "PAID", "payDate": today_str(), "transactionId": reference, "releasedBy": actor_name(user), "paidAfterHold": True})
        notify_employee(p["employeeId"], "Salary credited", f"Your salary for {_month_name(p['month'])} has been released.", "PAYROLL")
    c.update({"status": "RELEASED", "endedBy": actor_name(user), "endedAt": now_iso(), "paymentReference": reference or None, "paidAmount": amount,
              "paidMonths": [p["month"] for p in late], "unpaidNoBankMonths": [p["month"] for p in no_bank]})
    audit(user, "SALARY_HOLD_RELEASED", "PAYROLL", "SalaryControl", control_id,
          {"employeeId": c["employeeId"], "paidMonths": c["paidMonths"], "amount": amount, "reference": reference,
           "notPaidNoBank": c["unpaidNoBankMonths"]})
    return {"control": _view(c)}


@router.post("/payroll/salary-controls/{control_id}/resume")
async def resume_processing(control_id: str, request: Request, user: dict = Depends(require_role(MAKER))):
    """Put the employee back in the payroll from a month. The stopped months stay unpaid."""
    c = _open(control_id, STOP, user)
    start = _month((await read_body(request)).get("fromMonth"))
    if c.get("toMonth") and start > c["toMonth"]:
        raise ApiError(400, f"Processing already resumes after {_month_name(c['toMonth'])}.")
    locked = max((m for m in modules_store.payrollLocks if c["fromMonth"] <= m and start <= m and payroll_month_locked(m)), default=None)
    if locked:
        raise ApiError(409, f"Payroll for {_month_name(locked)} is already locked without this employee. Resume from a later month.")
    last = _previous(start)
    c.update({"endedBy": actor_name(user), "endedAt": now_iso()})
    if last < c["fromMonth"]:
        c["status"] = "CANCELLED"  # resumed before it took effect
    else:
        c["toMonth"] = last
    audit(user, "SALARY_PROCESSING_RESUMED", "PAYROLL", "SalaryControl", control_id, {"employeeId": c["employeeId"], "fromMonth": start})
    return {"control": _view(c)}

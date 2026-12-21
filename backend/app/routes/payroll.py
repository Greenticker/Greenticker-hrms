"""
Payroll process (maker-checker)

  HR (maker)      : statutory settings, salary structures, salary revisions (proposal), monthly
                    inputs, preview with exceptions / variance, prepare the run.
  Finance (checker): approve (locks the month) or reject, salary-revision approval, bank advice,
                    payment release. Never the person who prepared the run, never for an
                    employee they created.
  Accounts        : department summary only.   Auditors: read-only everything.
  Admin / Super Admin: no salary data.
Unlocking an approved month needs a request (HR) and a different approver (Finance) and is
logged; once payment is released corrections go into a later month.
"""

import csv
import io
import re
from datetime import date, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response

from app.auth.module_access import can_read
from app.auth.security import require_auth, require_role
from app.errors import ApiError
from app.routes.common import audit, read_body
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import clean_num, js_str, now_iso, now_ms, num, rand_base36, today_str
from app.utils.payroll_engine import (
    DEFAULT_STATUTORY, compute_payslip, employment_window, fy_of, payroll_settings, state_of, validate_structure,
)
from app.utils.salary_controls import HOLD, NO_BANK, STOP, adopt_hold_inputs, awaiting_bank, bank_ready, control_for, slip_held, stopped_ids
from app.utils.salary_revisions import apply_due_revisions, salary_for_month
from app.utils.salary_structure import compute_salary_structure
from app.utils.statutory_files import esic_rows, pf_rows
from app.utils.tds_statement import check_fy, check_quarter, company_identity, filing, form16_data, quarter_data, quarter_months
from app.utils.workflow import (
    PAYROLL_INPUT_KINDS, actor_name, add_payroll_input, employee_name, my_employee_id, notify_employee, notify_roles,
    payroll_inputs_for, payroll_month_locked,
)
from app.auth.module_access import module_guard
from app.auth.role_sets import module_roles

router = APIRouter()
require_role = module_guard("payroll")  # role lists here follow the module's settings in Admin > Roles

# HR and Finance have the same payroll access: either role can prepare (maker) and approve/lock (checker).
MAKER = module_roles("payroll", ("HR", "FINANCE"), mode="write")
# Approving is never granted by a role setting (only taken away), so a setting cannot make a new approver
CHECKER = module_roles("payroll", ("HR", "FINANCE"), mode="write", grant=False)
READ_ALL = module_roles("payroll", ("HR", "FINANCE", "AUDITORS"), mode="read")
MANUAL_INPUT_KINDS = (
    "LEAVE_ENCASHMENT", "PAYABLE_UNITS",
    "ARREARS", "VARIABLE_PAY", "ADHOC_PAYMENT",
    "REIMBURSEMENT", "LOAN_EMI", "OTHER_DEDUCTION", "RECOVERY", "NOTICE_BUYOUT",
    "PT_OVERRIDE", "ESI_OVERRIDE", "TDS_OVERRIDE", "LWF_OVERRIDE",
)

# Standard earning / deduction component catalog (from the HR components sheet), offered as
# pick-lists in the salary-structure editor and the deductions reference.
PAYROLL_COMPONENT_CATALOG = {
    "earnings": [
        {"code": "BASIC", "name": "Basic"},
        {"code": "HRA", "name": "HRA (House Rent Allowance)"},
        {"code": "LTA", "name": "LTA (Leave Travel Allowance)"},
        {"code": "CONVEYANCE", "name": "Conveyance Allowance"},
        {"code": "MEDICAL", "name": "Medical Allowance"},
        {"code": "EDUCATION", "name": "Children Education Allowance"},
        {"code": "SPECIAL", "name": "Special Allowance"},
        {"code": "TELEPHONE", "name": "Telephone Allowance"},
        {"code": "BOOKS", "name": "Books, Journals & Periodicals"},
        {"code": "CAR_PERQUISITE", "name": "Car Perquisites"},
        {"code": "MEAL", "name": "Meal Card"},
        {"code": "COMMISSION", "name": "Commission"},
        {"code": "BONUS", "name": "Bonus"},
        {"code": "INCENTIVES", "name": "Incentives"},
    ],
    "deductions": [
        {"code": "PT", "name": "Professional Tax", "statutory": True},
        {"code": "PF", "name": "Provident Fund", "statutory": True},
        {"code": "ESIC", "name": "ESIC", "statutory": True},
        {"code": "LWF", "name": "Labour Welfare Fund", "statutory": True},
        {"code": "TDS", "name": "Income Tax (TDS)", "statutory": True},
        {"code": "LOP", "name": "Loss of Pay", "statutory": False},
        {"code": "NOTICE_BUYOUT", "name": "Notice Period Buyout", "statutory": False},
        {"code": "LOAN_EMI", "name": "Loan deduction", "statutory": False},
        {"code": "RECOVERY", "name": "Salary recovery", "statutory": False},
    ],
}

# Payroll-input categories for the inputs interface (holds and stops are in routes/salary_controls.py). Each card lists its kinds;
# only kinds also in MANUAL_INPUT_KINDS can be added by hand (others come from attendance,
# salary revisions, etc.). Mirrored in frontend PayrollPage InputsPanel.
PAYROLL_INPUT_CATEGORIES = [
    {"id": "leave_attendance", "label": "Leave, Attendance & Payable Units",
     "kinds": ["LOP_DAYS", "LEAVE_ENCASHMENT", "PAYABLE_UNITS"]},
    {"id": "joinees_exits", "label": "New Joinees & Exits", "kinds": []},
    {"id": "bonus_ot", "label": "Bonus & Overtime",
     "kinds": ["VARIABLE_PAY", "OVERTIME"]},
    {"id": "reimbursement_adhoc", "label": "Reimbursement, Adhoc Payment, Deduction",
     "kinds": ["REIMBURSEMENT", "ADHOC_PAYMENT", "OTHER_DEDUCTION", "LOAN_EMI", "RECOVERY", "NOTICE_BUYOUT", "INSURANCE_PREMIUM"]},
    {"id": "arrears", "label": "Arrears", "kinds": ["ARREARS"]},
    {"id": "override", "label": "Override (PT, ESI, TDS, LWF)",
     "kinds": ["PT_OVERRIDE", "ESI_OVERRIDE", "TDS_OVERRIDE", "LWF_OVERRIDE"]},
]
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]


def _month(value) -> str:
    m = js_str(value or "")[:7]
    try:
        date.fromisoformat(m + "-01")
    except ValueError:
        raise ApiError(400, "Month must be YYYY-MM.")
    return m


def _month_name(month: str) -> str:
    return f"{MONTHS[int(month[5:7]) - 1]} {month[:4]}"


def _run(month: str) -> dict:
    return modules_store.payrollRuns.get(month) or {"_id": month, "status": "NONE"}


def _payslip_view(user: dict, slip: dict) -> dict:
    return slip


# ------------------------------------------------------------------ payslips

@router.get("/payroll/payslips")
async def payslips(month: Optional[str] = None, employeeId: Optional[str] = None, user: dict = Depends(require_auth)):
    """HR / Finance / Auditors see every payslip; everyone else only their own approved ones."""
    slips = list(modules_store.payslips.values())
    if user.get("role") in READ_ALL:
        if employeeId:
            slips = [p for p in slips if p.get("employeeId") == employeeId]
    else:
        if employeeId and employeeId != my_employee_id(user):
            raise ApiError(403, "Access denied: you can only view your own payslips.")
        slips = [p for p in slips if p.get("employeeId") == my_employee_id(user) and p.get("status") in ("APPROVED", "PAID")]
    if month:
        slips = [p for p in slips if p.get("month") == month]
    slips.sort(key=lambda p: p.get("month") or "", reverse=True)
    summary = {
        "totalSlips": len(slips),
        "totalDisbursed": clean_num(sum(p.get("grossSalary") or 0 for p in slips)),
        "totalDeductions": clean_num(sum(p.get("totalDeductions") or 0 for p in slips)),
        "netPayout": clean_num(sum(p.get("netSalary") or 0 for p in slips)),
    }
    return {"payslips": slips, "summary": summary}


@router.get("/payroll/payslips/{slip_id}")
async def payslip(slip_id: str, user: dict = Depends(require_auth)):
    slip = modules_store.payslips.get(slip_id)
    if not slip:
        raise ApiError(404, "Payslip not found.")
    if user.get("role") not in READ_ALL and (slip.get("employeeId") != my_employee_id(user) or slip.get("status") not in ("APPROVED", "PAID")):
        raise ApiError(403, "Access denied: you can only view your own payslips.")
    emp = db_store.employees.get(slip["employeeId"]) or {}
    # PDF password = first 4 letters of PAN + date of birth (DDMM); employee code if no PAN
    pan = ((emp.get("statutory") or {}).get("panNumber") or "").upper()
    dob = (emp.get("dob") or "")[:10]
    hint = "First 4 letters of your PAN (capitals) followed by your date of birth as DDMM" if pan else "Your employee code followed by your date of birth as DDMM"
    password = (pan[:4] if pan else (emp.get("employeeCode") or "").replace("-", "")) + (dob[8:10] + dob[5:7] if len(dob) == 10 else "")
    out = {"payslip": slip, "pdfPasswordHint": hint, "payslipTemplate": payroll_settings().get("payslipTemplate", "CLASSIC")}
    if slip.get("employeeId") == my_employee_id(user):
        out["pdfPassword"] = password
    return out


def _it_month_label(m: str) -> str:
    y, mm = int(m[:4]), int(m[5:7])
    names = ["", "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
    return f"{names[mm]} {str(y)[-2:]}"


@router.get("/payroll/income-tax-preview/{employee_id}")
async def income_tax_preview(employee_id: str, user: dict = Depends(require_role(READ_ALL))):
    """Annual (Apr->Mar) month-wise salary breakup for an employee, tagging each month as
    actual (processed payroll) or projected, for the income-tax preview."""
    from app.utils.payroll_engine import _fy_months
    emp = db_store.employees.get(employee_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    cur = today_str()[:7]
    months = _fy_months(cur)
    fy = fy_of(cur)
    month_meta, comp_rows = [], {}
    for m in months:
        slip = modules_store.payslips.get(f"pay_{employee_id}_{m.replace('-', '_', 1)}")
        actual = bool(slip and slip.get("status") in ("APPROVED", "PAID"))
        month_meta.append({"month": m, "label": _it_month_label(m), "source": "CURRENT" if actual else "PROJECTED"})
        if actual:
            earnings = [{"code": e.get("code"), "name": e.get("name"), "amount": e.get("amount") or 0} for e in slip.get("earnings") or []]
        else:
            computed = compute_payslip(emp, m, _month_name(m))
            earnings = [{"code": e.get("code"), "name": e.get("name"), "amount": e.get("amount") or 0} for e in (computed or {}).get("earnings") or []]
        for e in earnings:
            row = comp_rows.setdefault(e["code"], {"code": e["code"], "name": e["name"], "values": {}, "total": 0.0})
            row["values"][m] = round(e["amount"])
            row["total"] = round(row["total"] + e["amount"])

    from app.routes.tax_declarations import declaration_for
    decl = declaration_for(employee_id, fy)
    prev_gross = float((decl.get("items") or {}).get("prevEmployer", {}).get("grossSalary") or decl.get("prevEmployerGross") or 0)
    return {
        "employee": {"_id": emp["_id"], "name": f"{emp.get('firstName')} {emp.get('lastName')}", "employeeCode": emp.get("employeeCode"),
                     "pan": ((emp.get("statutory") or {}).get("panNumber") or (emp.get("statutory") or {}).get("panMasked") or "")},
        "fy": fy, "months": month_meta, "components": list(comp_rows.values()),
        "previousEmployerGross": round(prev_gross), "regime": decl.get("regime") or "NEW",
    }


# ------------------------------------------------------------------ settings & structures

@router.get("/payroll/settings")
async def get_settings(user: dict = Depends(require_auth)):
    if user.get("role") not in READ_ALL + ("ACCOUNTS",):
        raise ApiError(403, "Access denied.")
    return {"settings": payroll_settings(), "defaults": DEFAULT_STATUTORY}


@router.put("/payroll/settings")
async def save_settings(request: Request, user: dict = Depends(require_role(MAKER))):
    b = await read_body(request)
    s = payroll_settings()
    st = s["statutory"]
    old = {"pf": dict(st["pf"]), "esic": dict(st["esic"]), "defaultState": st.get("defaultState"), "minimumMonthlyWage": st.get("minimumMonthlyWage")}
    new_st = b.get("statutory") or {}
    for section, fields in (("pf", ("enabled", "eeRate", "erRate", "wageCeiling", "capAtCeiling", "epsRate")),
                            ("esic", ("enabled", "eeRate", "erRate", "grossLimit"))):
        for f in fields:
            if f in (new_st.get(section) or {}):
                v = new_st[section][f]
                if isinstance(st[section].get(f), bool):
                    st[section][f] = bool(v)
                else:
                    try:
                        v = float(v)
                    except (TypeError, ValueError):
                        raise ApiError(400, f"{section}.{f} must be a number.")
                    if v < 0 or (f.endswith("Rate") and v > 50):
                        raise ApiError(400, f"{section}.{f} is out of range.")
                    st[section][f] = v
    for key in ("pt", "lwf"):
        if isinstance(new_st.get(key), dict):
            st[key] = new_st[key]
    if new_st.get("defaultState"):
        st["defaultState"] = js_str(new_st["defaultState"]).upper()
    if "minimumMonthlyWage" in new_st:
        st["minimumMonthlyWage"] = float(new_st["minimumMonthlyWage"] or 0)
    if "variancePct" in b:
        s["variancePct"] = float(b["variancePct"] or 20)
    if "payslipTemplate" in b:
        tmpl = js_str(b["payslipTemplate"]).upper()
        if tmpl not in ("CLASSIC", "DETAILED"):
            raise ApiError(400, "Payslip template must be CLASSIC or DETAILED.")
        s["payslipTemplate"] = tmpl
    new = {"pf": st["pf"], "esic": st["esic"], "defaultState": st.get("defaultState"), "minimumMonthlyWage": st.get("minimumMonthlyWage")}
    audit(user, "PAYROLL_STATUTORY_UPDATED", "PAYROLL", "PayrollSettings", "settings",
          {"changes": [{"field": k, "oldValue": old[k], "newValue": new[k]} for k in old if old[k] != new[k]]})
    return {"settings": s}


@router.get("/payroll/structures")
async def list_structures(user: dict = Depends(require_role(READ_ALL))):
    return {"structures": list(modules_store.salaryStructures.values()), "catalog": PAYROLL_COMPONENT_CATALOG}


@router.post("/payroll/structures")
@router.put("/payroll/structures/{structure_id}")
async def save_structure(request: Request, structure_id: Optional[str] = None, user: dict = Depends(require_role(MAKER))):
    b = await read_body(request)
    existing = modules_store.salaryStructures.get(structure_id) if structure_id else None
    if structure_id and not existing:
        raise ApiError(404, "Structure not found.")
    name = js_str(b.get("name") or "").strip()
    if not name:
        raise ApiError(400, "Structure name is required.")
    comps = []
    for c in b.get("components") or []:
        try:
            value = float(c.get("value") or 0)
        except (TypeError, ValueError):
            value = -1
        comps.append({"code": js_str(c.get("code") or "").strip().upper(), "name": js_str(c.get("name") or "").strip(),
                      "basis": c.get("basis"), "value": value})
    errors = validate_structure(comps)
    if errors:
        raise ApiError(400, errors[0] if len(errors) == 1 else "Please fix the structure.", errors=errors)
    sid = structure_id or f"struct_{now_ms()}_{rand_base36(4)}"
    doc = {"_id": sid, "name": name, "components": comps, "grades": [g.strip().upper() for g in b.get("grades") or [] if g.strip()],
           "employerPfInCtc": b.get("employerPfInCtc", True) is not False, "active": b.get("active", True) is not False,
           "updatedBy": actor_name(user), "updatedAt": now_iso()}
    modules_store.salaryStructures[sid] = doc
    audit(user, "SALARY_STRUCTURE_UPDATED" if existing else "SALARY_STRUCTURE_CREATED", "PAYROLL", "SalaryStructure", sid,
          {"name": name, "grades": doc["grades"],
           "changes": [{"field": "components", "oldValue": (existing or {}).get("components"), "newValue": comps}] if existing else []})
    return {"structure": doc}


@router.put("/payroll/structures/{structure_id}/assign")
async def assign_structure(structure_id: str, request: Request, user: dict = Depends(require_role(MAKER))):
    if structure_id not in modules_store.salaryStructures:
        raise ApiError(404, "Structure not found.")
    b = await read_body(request)
    me = my_employee_id(user)
    ids = [i for i in b.get("employeeIds") or [] if i in db_store.employees]
    if me in ids:
        raise ApiError(403, "You cannot change your own salary structure.")
    for i in ids:
        db_store.employees[i]["salaryStructureId"] = structure_id
    if "grades" in b:
        modules_store.salaryStructures[structure_id]["grades"] = [g.strip().upper() for g in b["grades"] if g.strip()]
    audit(user, "SALARY_STRUCTURE_ASSIGNED", "PAYROLL", "SalaryStructure", structure_id, {"employees": ids, "grades": b.get("grades")})
    return {"structure": modules_store.salaryStructures[structure_id], "assigned": len(ids)}


@router.get("/payroll/structures/preview")
async def preview_structure(ctc: float, structureId: Optional[str] = None, employeeId: Optional[str] = None,
                            user: dict = Depends(require_role(READ_ALL))):
    emp = dict(db_store.employees.get(employeeId or "") or {"_id": "preview", "firstName": "Sample", "lastName": "Employee",
                                                          "joiningDate": "2020-01-01", "location": ""})
    emp["salaryStructureId"] = structureId
    emp["_id"] = "preview"
    month = today_str()[:7]
    slip = compute_payslip(emp, month, _month_name(month), annual_override=ctc)
    return {"payslip": slip}


# ------------------------------------------------------------------ salary revisions (HR proposes, Finance approves)

def _revision_rows(status: Optional[str] = None) -> list:
    rows = []
    for emp in db_store.employees.values():
        for rev in emp.get("salaryRevisions") or []:
            if status and rev.get("status") != status:
                continue
            rows.append({**rev, "employeeId": emp["_id"], "employeeName": employee_name(emp["_id"]), "employeeCode": emp.get("employeeCode")})
    return sorted(rows, key=lambda r: r.get("proposedAt") or r.get("approvedOn") or "", reverse=True)


@router.get("/payroll/salary-revisions")
async def list_revisions(status: Optional[str] = None, user: dict = Depends(require_role(READ_ALL))):
    me = user["_id"]
    rows = _revision_rows(status)
    for r in rows:
        r["canDecide"] = r.get("status") == "PENDING_APPROVAL" and user.get("role") in CHECKER and r.get("proposedByUserId") != me \
            and r["employeeId"] != my_employee_id(user)
    return {"revisions": rows}


def check_revision(user: dict, emp_id: str, new_salary, effective, reason: str) -> dict:
    emp = db_store.employees.get(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    if emp_id == my_employee_id(user):
        raise ApiError(403, "You cannot revise your own salary.")
    try:
        new_salary = float(new_salary)
        effective = date.fromisoformat(js_str(effective)[:10]).isoformat()
    except (TypeError, ValueError):
        raise ApiError(400, "Give the new annual CTC and the effective date (YYYY-MM-DD).")
    if new_salary <= 0:
        raise ApiError(400, "The new annual CTC must be above zero.")
    if not reason:
        raise ApiError(400, "Give the reason for the revision.")
    if any(r.get("status") == "PENDING_APPROVAL" for r in emp.get("salaryRevisions") or []):
        raise ApiError(409, f"{employee_name(emp_id)} already has a revision waiting for approval.")
    return {"employeeId": emp_id, "newSalary": new_salary, "effectiveFrom": effective, "reason": reason}


def save_revision(user: dict, fields: dict) -> dict:
    emp_id, new_salary, effective, reason = (fields[k] for k in ("employeeId", "newSalary", "effectiveFrom", "reason"))
    emp = db_store.employees[emp_id]
    rev = {"_id": f"rev_{now_ms()}_{rand_base36(4)}", "effectiveFrom": effective, "oldSalary": salary_for_month(emp, effective[:7]),
           "newSalary": new_salary, "status": "PENDING_APPROVAL", "source": "PAYROLL", "reason": reason,
           "proposedBy": actor_name(user), "proposedByUserId": user["_id"], "proposedAt": now_iso()}
    emp.setdefault("salaryRevisions", []).append(rev)
    audit(user, "SALARY_REVISION_PROPOSED", "PAYROLL", "Employee", emp_id,
          {"employeeCode": emp.get("employeeCode"), "effectiveFrom": effective, "reason": reason,
           "changes": [{"field": "annualSalary", "oldValue": rev["oldSalary"], "newValue": new_salary}]})
    return rev


def _propose(user: dict, emp_id: str, new_salary, effective, reason: str) -> dict:
    return save_revision(user, check_revision(user, emp_id, new_salary, effective, reason))


@router.post("/payroll/salary-revisions")
async def propose_revision(request: Request, user: dict = Depends(require_role(MAKER))):
    b = await read_body(request)
    rev = _propose(user, b.get("employeeId"), b.get("newAnnualSalary"), b.get("effectiveFrom"), js_str(b.get("reason") or "").strip())
    notify_roles(CHECKER, "Salary revision awaiting approval", f"{employee_name(b.get('employeeId'))}: CTC revision effective {rev['effectiveFrom']}.", "PAYROLL")
    return {"revision": rev}


@router.post("/payroll/bulk-revision")
async def bulk_revision(request: Request, user: dict = Depends(require_role(MAKER))):
    b = await read_body(request)
    revisions = b.get("revisions")
    if not isinstance(revisions, list) or not revisions:
        raise ApiError(400, "Revisions array with target employee IDs and new salaries is required.")
    if any(isinstance(r, dict) and r.get("employeeId") == my_employee_id(user) for r in revisions):
        raise ApiError(403, "You cannot revise your own salary. Remove yourself from the list; another approver must do it.")
    effective = b.get("effectiveDate") or today_str()
    reason = js_str(b.get("reason") or "Bulk salary revision").strip()
    created, skipped = [], []
    for r in revisions:
        try:
            created.append({"employeeId": r["employeeId"], **_propose(user, r["employeeId"], r.get("newAnnualSalary"), effective, reason)})
        except ApiError as err:
            skipped.append({"employeeId": r.get("employeeId"), "reason": err.body.get("error")})
    if created:
        notify_roles(CHECKER, "Salary revisions awaiting approval", f"{len(created)} salary revision(s) effective {effective} need approval.", "PAYROLL")
    return {"success": True, "message": f"{len(created)} revision(s) sent to Finance for approval.", "created": created, "skipped": skipped}


@router.post("/payroll/salary-revisions/{employee_id}/{revision_id}/decide")
async def decide_revision(employee_id: str, revision_id: str, request: Request, user: dict = Depends(require_role(CHECKER))):
    emp = db_store.employees.get(employee_id)
    rev = next((r for r in (emp or {}).get("salaryRevisions") or [] if r.get("_id") == revision_id), None)
    if not rev:
        raise ApiError(404, "Revision not found.")
    if rev.get("status") != "PENDING_APPROVAL":
        raise ApiError(400, "This revision is not waiting for approval.")
    if rev.get("proposedByUserId") == user["_id"] or employee_id == my_employee_id(user):
        raise ApiError(403, "Maker-checker: you cannot approve a revision you proposed or your own salary.")
    b = await read_body(request)
    decision = b.get("decision")
    comment = js_str(b.get("comment") or "").strip()
    if decision not in ("APPROVED", "REJECTED"):
        raise ApiError(400, "Decision must be APPROVED or REJECTED.")
    if decision == "REJECTED" and not comment:
        raise ApiError(400, "Give the reason for rejecting.")
    rev.update({"status": decision, "approvedBy": actor_name(user), "approvedOn": now_iso(), "decisionComment": comment or None})
    apply_due_revisions()
    notify_employee(employee_id, f"Salary revision {decision.lower()}", f"Revision effective {rev['effectiveFrom']} was {decision.lower()}.", "PAYROLL")
    audit(user, f"SALARY_REVISION_{decision}", "PAYROLL", "Employee", employee_id, {
        "effectiveFrom": rev["effectiveFrom"], "comment": comment,
        "changes": [{"field": "annualSalary", "oldValue": rev["oldSalary"], "newValue": rev["newSalary"]}] if decision == "APPROVED" else [],
    })
    return {"revision": rev}


# ------------------------------------------------------------------ inputs

@router.get("/payroll/inputs")
async def list_inputs(month: str, user: dict = Depends(require_role(READ_ALL))):
    month = _month(month)
    from app.utils.pay_schedules import sync_schedules
    sync_schedules(month)
    rows = [{**r, "employeeName": employee_name(r["employeeId"])} for r in modules_store.payrollInputs.values()
            if r.get("month") == month and r.get("status") != "CANCELLED"]
    return {"month": month, "locked": payroll_month_locked(month), "inputs": sorted(rows, key=lambda r: (r["employeeName"], r["kind"])),
            "kinds": {k: {"label": v[0], "earning": v[1]} for k, v in PAYROLL_INPUT_KINDS.items()},
            "manualKinds": MANUAL_INPUT_KINDS, "categories": PAYROLL_INPUT_CATEGORIES}


def check_input(user: dict, b: dict) -> dict:
    month = _month(b.get("month"))
    emp_id = b.get("employeeId")
    if emp_id not in db_store.employees:
        raise ApiError(404, "Employee not found.")
    if emp_id == my_employee_id(user):
        raise ApiError(403, "You cannot add pay inputs for yourself.")
    kind = b.get("kind")
    if kind not in MANUAL_INPUT_KINDS:
        raise ApiError(400, f"Manual inputs can be {', '.join(MANUAL_INPUT_KINDS)}.")
    try:
        amount = float(b.get("amount") or 0)
    except (TypeError, ValueError):
        raise ApiError(400, "Amount must be a number.")
    # A statutory override may legitimately be 0 (to waive it);
    # every other kind needs a positive amount.
    from app.utils.workflow import PAYROLL_SPECIAL_KINDS
    if amount < 0 or (amount == 0 and kind not in PAYROLL_SPECIAL_KINDS):
        raise ApiError(400, "Amount must be above zero.")
    if payroll_month_locked(month):
        raise ApiError(409, f"Payroll for {month} is locked; this change has to go into a later month.")
    label = js_str(b.get("label") or "").strip() or PAYROLL_INPUT_KINDS[kind][0]
    return {"employeeId": emp_id, "month": month, "kind": kind, "amount": amount, "label": label}


def save_input(user: dict, fields: dict) -> dict:
    row = add_payroll_input(fields["employeeId"], fields["month"], fields["kind"], amount=fields["amount"], source="MANUAL",
                            source_id=f"manual_{now_ms()}_{rand_base36(4)}", label=fields["label"], by=user)
    audit(user, "PAYROLL_INPUT_ADDED", "PAYROLL", "PayrollInput", row["_id"], {k: fields[k] for k in ("employeeId", "month", "kind", "amount")})
    return row


@router.post("/payroll/inputs")
async def add_input(request: Request, user: dict = Depends(require_role(MAKER))):
    return {"input": save_input(user, check_input(user, await read_body(request)))}


@router.delete("/payroll/inputs/{input_id}")
async def remove_input(input_id: str, user: dict = Depends(require_role(MAKER))):
    row = modules_store.payrollInputs.get(input_id)
    if not row or row.get("status") == "CANCELLED":
        raise ApiError(404, "Input not found.")
    if payroll_month_locked(row["month"]):
        raise ApiError(423, f"Payroll for {row['month']} is locked.")
    if row.get("source") != "MANUAL":
        raise ApiError(400, "Only manual inputs can be removed here; change the source record (leave, attendance, ...) instead.")
    row["status"] = "CANCELLED"
    audit(user, "PAYROLL_INPUT_REMOVED", "PAYROLL", "PayrollInput", input_id, {"employeeId": row["employeeId"], "month": row["month"], "kind": row["kind"]})
    return {"success": True}


# ------------------------------------------------------------------ arrears, preview, run

def _arrears(emp: dict, month: str, user: dict) -> None:
    """Approved revisions backdated into months already paid: pay the difference now as arrears
    (gross difference; the basic part attracts PF in this month's payslip)."""
    first = month + "-01"
    for rev in emp.get("salaryRevisions") or []:
        if rev.get("status") != "APPROVED" or rev["effectiveFrom"] >= first or rev.get("arrearsMonth") not in (None, month):
            continue
        gross_diff = basic_diff = 0.0
        months = []
        d = date.fromisoformat(rev["effectiveFrom"][:7] + "-01")
        while d.isoformat() < first:
            m = d.isoformat()[:7]
            paid = modules_store.payslips.get(f"pay_{emp['_id']}_{m.replace('-', '_', 1)}")
            if paid and paid.get("status") in ("APPROVED", "PAID") and paid.get("annualCtc") != rev["newSalary"]:
                new = compute_payslip(emp, m, _month_name(m), annual_override=rev["newSalary"]) or {}
                factor = 1.0
                if rev["effectiveFrom"][:7] == m:
                    dim, _, _, _ = employment_window(emp, m)
                    factor = (dim - int(rev["effectiveFrom"][8:10]) + 1) / dim
                base_gross = sum(e["amount"] for e in paid.get("earnings") or [] if "inputId" not in e) or paid.get("grossSalary") or 0
                new_gross = sum(e["amount"] for e in new.get("earnings") or [] if "inputId" not in e)
                gross_diff += (new_gross - base_gross) * factor
                basic_diff += ((new.get("basicSalary") or 0) - (paid.get("basicSalary") or 0)) * factor
                months.append(m)
            d = date(d.year + (d.month == 12), d.month % 12 + 1, 1)
        if months and abs(gross_diff) >= 1:
            row = add_payroll_input(emp["_id"], month, "ARREARS", amount=round(gross_diff, 2), source="SALARY_REVISION",
                                    source_id=f"arrears:{rev['_id']}", label=f"Arrears {months[0]} to {months[-1]} (revision from {rev['effectiveFrom']})", by=user)
            row["basicPart"] = round(basic_diff, 2)
            rev["arrearsMonth"] = month
            rev["arrearsMonths"] = months


def _eligible(emp: dict, month: str) -> bool:
    if emp.get("status") in ("INACTIVE",):
        return False
    _, employed, _, _ = employment_window(emp, month)
    return employed > 0 and not (emp.get("status") in ("TERMINATED", "EXITED") and not emp.get("exitedOn"))


def _build(month: str, user: dict) -> tuple:
    apply_due_revisions()
    adopt_hold_inputs()
    settings = payroll_settings()
    prev = f"{int(month[:4]) - (month[5:7] == '01')}-{12 if month[5:7] == '01' else int(month[5:7]) - 1:02d}"
    rows, exceptions = [], []
    for emp in db_store.employees.values():
        if not _eligible(emp, month):
            continue
        stop = control_for(emp["_id"], month, STOP)
        if stop:
            left = [f"{i.get('label') or PAYROLL_INPUT_KINDS[i['kind']][0]} ₹{i['amount']:,.0f}" for i in payroll_inputs_for(emp["_id"], month) if i.get("amount")]
            exceptions.append({"employeeId": emp["_id"], "employeeName": employee_name(emp["_id"]), "type": "STOPPED", "blocking": False,
                               "message": f"Salary processing is stopped ({stop['reason']}); no payslip." + (f" Not processed: {', '.join(left)}." if left else "")})
            continue
        _arrears(emp, month, user)
        slip = compute_payslip(emp, month, _month_name(month))
        if not slip:
            exceptions.append({"employeeId": emp["_id"], "employeeName": employee_name(emp["_id"]), "type": "ZERO_PAY",
                               "blocking": False, "message": "No CTC on record (or no days employed); no payslip."})
            continue
        rows.append(slip)
        add = lambda t, msg, blocking=False: exceptions.append({"employeeId": emp["_id"], "employeeName": slip["employeeName"],  # noqa: E731
                                                                 "type": t, "blocking": blocking, "message": msg})
        if slip["onHold"]:
            add("ON_HOLD", f"Payslip is prepared but ₹{slip['netSalary']:,.0f} will not be paid ({control_for(emp['_id'], month, HOLD)['reason']}).")
        if slip["netSalary"] < 0:
            add("NEGATIVE_NET", f"Net pay is negative (₹{slip['netSalary']:,.0f}).", True)
        elif slip["netSalary"] == 0:
            add("ZERO_NET", "Net pay is zero.")
        if not (emp.get("bankInfo") or {}).get("accountNumber"):
            add("MISSING_BANK", "No verified bank account: the salary will not be paid at release, only once an account is verified.")
        if not (emp.get("statutory") or {}).get("panNumber"):
            add("MISSING_PAN", "No PAN on record; TDS has to be at 20% under section 206AA.")
        if settings["statutory"]["pf"].get("enabled") and not (emp.get("statutory") or {}).get("uanNumber"):
            add("MISSING_UAN", "No UAN; the PF ECR line cannot be filed.")
        if settings["statutory"].get("minimumMonthlyWage") and sum(e.get("full", 0) for e in slip["earnings"]) < settings["statutory"]["minimumMonthlyWage"]:
            add("BELOW_MINIMUM_WAGE", "Monthly gross is below the configured minimum wage.", True)
        last = modules_store.payslips.get(f"pay_{emp['_id']}_{prev.replace('-', '_', 1)}")
        if last and last.get("netSalary"):
            change = (slip["netSalary"] - last["netSalary"]) / last["netSalary"] * 100
            slip["variancePct"] = round(change, 1)
            slip["previousNet"] = last["netSalary"]
            if abs(change) > float(settings.get("variancePct") or 20):
                add("VARIANCE", f"Net pay changed {change:+.1f}% vs {prev} (₹{last['netSalary']:,.0f} → ₹{slip['netSalary']:,.0f}).")
        elif not last:
            add("NEW_IN_PAYROLL", "No payslip last month (new joiner or first run).")
        if slip["employedDays"] < slip["daysInMonth"]:
            add("PRORATED", f"Paid for {slip['employedDays']} of {slip['daysInMonth']} days ({slip['periodFrom']} to {slip['periodTo']}).")
    totals = {k: round(sum(r[k] for r in rows), 2) for k in ("grossSalary", "totalDeductions", "netSalary", "providentFund", "esic",
                                                               "professionalTax", "lwf", "tds")}
    totals["employerCost"] = round(sum(sum(c["amount"] for c in r["employerContributions"]) for r in rows), 2)
    totals["headcount"] = len(rows)
    return rows, exceptions, totals


@router.post("/payroll/preview")
async def preview(request: Request, user: dict = Depends(require_role(MAKER, CHECKER))):
    month = _month((await read_body(request)).get("month"))
    rows, exceptions, totals = _build(month, user)
    return {"month": month, "monthName": _month_name(month), "rows": rows, "exceptions": exceptions, "totals": totals,
            "run": _run(month), "locked": payroll_month_locked(month)}


@router.post("/payroll/run")
async def run_payroll(request: Request, user: dict = Depends(require_role(MAKER))):
    """Maker step: saves the month's payslips as drafts waiting for Finance approval."""
    month = _month((await read_body(request)).get("month"))
    if payroll_month_locked(month):
        raise ApiError(423, f"Payroll for {month} is approved and locked. Request an unlock first.")
    run = _run(month)
    if run.get("status") == "PAID":
        raise ApiError(409, "Salary for this month has already been released.")
    rows, exceptions, totals = _build(month, user)
    blocking = [e for e in exceptions if e["blocking"]]
    if blocking:
        raise ApiError(400, "Fix the blocking exceptions before preparing the payroll.", exceptions=blocking)
    for key in [k for k, p in modules_store.payslips.items() if p.get("month") == month and p.get("status") in ("PENDING_APPROVAL", "REJECTED", "DRAFT")]:
        modules_store.payslips.pop(key)
    for slip in rows:
        slip.update({"status": "PENDING_APPROVAL", "processedBy": actor_name(user), "processedByUserId": user["_id"], "processedAt": now_iso()})
        modules_store.payslips[slip["_id"]] = slip
    modules_store.payrollRuns[month] = {"_id": month, "monthName": _month_name(month), "status": "PENDING_APPROVAL", "totals": totals,
                                        "exceptions": len(exceptions), "preparedBy": actor_name(user), "preparedByUserId": user["_id"],
                                        "preparedAt": now_iso(), "stopped": stopped_ids(month), "history": run.get("history", []) + [{"action": "PREPARED", "by": actor_name(user), "at": now_iso()}]}
    notify_roles(CHECKER, "Payroll waiting for approval", f"{_month_name(month)} payroll ({len(rows)} employees, net ₹{totals['netSalary']:,.0f}) is ready.", "PAYROLL")
    audit(user, "PAYROLL_RUN_PREPARED", "PAYROLL", "PayrollRun", month, {"payslips": len(rows), "net": totals["netSalary"], "exceptions": len(exceptions)})
    return {"success": True, "generatedCount": len(rows), "totals": totals, "exceptions": exceptions,
            "message": f"Payroll for {_month_name(month)} prepared: {len(rows)} payslips waiting for Finance approval."}


def _stop_changes(run: dict) -> list:
    """Employees whose salary was stopped or resumed after this month was prepared."""
    if run.get("status") != "PENDING_APPROVAL":
        return []
    return sorted(employee_name(e) or e for e in set(run.get("stopped") or []) ^ set(stopped_ids(run["_id"])))


@router.get("/payroll/runs")
async def list_runs(user: dict = Depends(require_auth)):
    if user.get("role") not in READ_ALL + ("ACCOUNTS",):
        raise ApiError(403, "Access denied.")
    out = []
    for run in sorted(modules_store.payrollRuns.values(), key=lambda r: r["_id"], reverse=True):
        lock = modules_store.payrollLocks.get(run["_id"]) or {}
        out.append({**run, "locked": bool(lock.get("locked")), "unlockRequest": lock.get("unlockRequest"), "conflicts": [], "stopChanges": _stop_changes(run),
                    "canApprove": user.get("role") in CHECKER and run.get("status") == "PENDING_APPROVAL"})
    return {"runs": out}


@router.post("/payroll/approve")
async def approve_payroll(request: Request, user: dict = Depends(require_role(CHECKER))):
    """Checker step: approve and lock. Never the preparer, never for an employee you created."""
    b = await read_body(request)
    month = _month(b.get("month"))
    run = _run(month)
    pending = [p for p in modules_store.payslips.values() if p.get("month") == month and p.get("status") == "PENDING_APPROVAL"]
    if run.get("status") != "PENDING_APPROVAL" or not pending:
        raise ApiError(400, "There is no payroll waiting for approval for this month.")
    changed = _stop_changes(run)
    if changed:
        raise ApiError(409, f"Salary processing was stopped or resumed for {', '.join(changed)} after this payroll was prepared. Prepare it again first.")
    # HR and Finance share full payroll access, so the person who processed payroll may also lock it.
    for p in pending:
        p.update({"status": "APPROVED", "approvedBy": actor_name(user), "approvedByUserId": user["_id"], "approvedAt": now_iso()})
        for iid in p.get("inputIds") or []:
            if iid in modules_store.payrollInputs:
                modules_store.payrollInputs[iid]["status"] = "PROCESSED"
    run.update({"status": "APPROVED", "approvedBy": actor_name(user), "approvedAt": now_iso()})
    run.setdefault("history", []).append({"action": "APPROVED_AND_LOCKED", "by": actor_name(user), "at": now_iso()})
    lock = modules_store.payrollLocks.setdefault(month, {"_id": month, "history": []})
    lock.update({"locked": True, "lockedBy": actor_name(user), "lockedAt": now_iso(), "unlockRequest": None})
    lock["history"].append({"action": "LOCKED", "by": actor_name(user), "at": now_iso()})
    modules_store.payrollRuns[month] = run
    audit(user, "PAYROLL_APPROVED", "PAYROLL", "PayrollRun", month, {"payslips": len(pending), "preparedBy": run.get("preparedBy"), "locked": True})
    return {"success": True, "approvedCount": len(pending),
            "message": f"Payroll for {_month_name(month)} approved and locked: {len(pending)} payslips."}


@router.post("/payroll/reject")
async def reject_payroll(request: Request, user: dict = Depends(require_role(CHECKER))):
    b = await read_body(request)
    month = _month(b.get("month"))
    comment = js_str(b.get("comment") or "").strip()
    run = _run(month)
    if run.get("status") != "PENDING_APPROVAL":
        raise ApiError(400, "There is no payroll waiting for approval for this month.")
    if not comment:
        raise ApiError(400, "Say what has to be corrected.")
    for p in modules_store.payslips.values():
        if p.get("month") == month and p.get("status") == "PENDING_APPROVAL":
            p["status"] = "REJECTED"
    run.update({"status": "REJECTED", "rejectedBy": actor_name(user), "rejectionComment": comment})
    run.setdefault("history", []).append({"action": "REJECTED", "by": actor_name(user), "at": now_iso(), "comment": comment})
    notify_roles(MAKER, "Payroll sent back", f"{_month_name(month)} payroll was sent back by {actor_name(user)}: {comment}", "PAYROLL")
    audit(user, "PAYROLL_REJECTED", "PAYROLL", "PayrollRun", month, {"comment": comment})
    return {"success": True}


@router.post("/payroll/unlock-request")
async def request_unlock(request: Request, user: dict = Depends(require_role(MAKER))):
    b = await read_body(request)
    month = _month(b.get("month"))
    reason = js_str(b.get("reason") or "").strip()
    if not payroll_month_locked(month):
        raise ApiError(400, f"Payroll for {month} is not locked.")
    if _run(month).get("status") == "PAID":
        raise ApiError(409, "Salary for this month has been released. Make corrections in a later month (arrears / recovery).")
    if not reason:
        raise ApiError(400, "Give the reason for unlocking.")
    lock = modules_store.payrollLocks[month]
    lock["unlockRequest"] = {"reason": reason, "by": actor_name(user), "byUserId": user["_id"], "at": now_iso()}
    lock["history"].append({"action": "UNLOCK_REQUESTED", "by": actor_name(user), "at": now_iso(), "reason": reason})
    notify_roles(CHECKER, "Payroll unlock needs approval", f"{actor_name(user)} asked to unlock {month}: {reason}", "PAYROLL")
    audit(user, "PAYROLL_UNLOCK_REQUESTED", "PAYROLL", "PayrollRun", month, {"reason": reason})
    return {"lock": lock}


@router.post("/payroll/unlock/{month}/approve")
async def approve_unlock(month: str, user: dict = Depends(require_role(CHECKER))):
    lock = modules_store.payrollLocks.get(month) or {}
    req = lock.get("unlockRequest")
    if not req:
        raise ApiError(400, "There is no unlock request for this month.")
    if req["byUserId"] == user["_id"]:
        raise ApiError(403, "Maker-checker: someone other than the requester must approve the unlock.")
    lock.update({"locked": False, "unlockedBy": actor_name(user), "unlockedAt": now_iso(), "unlockRequest": None})
    lock["history"].append({"action": "UNLOCKED", "by": actor_name(user), "at": now_iso(), "requestedBy": req["by"], "reason": req["reason"]})
    run = _run(month)
    run["status"] = "REOPENED"
    run.setdefault("history", []).append({"action": "UNLOCKED", "by": actor_name(user), "at": now_iso(), "reason": req["reason"]})
    modules_store.payrollRuns[month] = run
    for p in modules_store.payslips.values():
        if p.get("month") == month and p.get("status") == "APPROVED":
            p["status"] = "REJECTED"
    audit(user, "PAYROLL_UNLOCKED", "PAYROLL", "PayrollRun", month, {"requestedBy": req["by"], "reason": req["reason"]})
    return {"lock": lock}


# ------------------------------------------------------------------ register, bank advice, release, statutory files

def _approved(month: str) -> list:
    return sorted([p for p in modules_store.payslips.values() if p.get("month") == month and p.get("status") in ("APPROVED", "PAID")],
                  key=lambda p: p.get("employeeCode") or "")


@router.get("/payroll/register")
async def register(month: str, user: dict = Depends(require_auth)):
    month = _month(month)
    slips = [p for p in modules_store.payslips.values() if p.get("month") == month]
    if user.get("role") == "ACCOUNTS":
        # Accounts: totals per department only, no individual salaries
        by_dept: dict = {}
        for p in slips:
            if p.get("status") not in ("APPROVED", "PAID"):
                continue
            d = by_dept.setdefault(p.get("department") or "Unassigned", {"department": p.get("department") or "Unassigned", "headcount": 0,
                                                                         "gross": 0.0, "deductions": 0.0, "net": 0.0, "employerCost": 0.0})
            d["headcount"] += 1
            d["gross"] += p.get("grossSalary") or 0
            d["deductions"] += p.get("totalDeductions") or 0
            d["net"] += p.get("netSalary") or 0
            d["employerCost"] += sum(c["amount"] for c in p.get("employerContributions") or [])
        return {"month": month, "summaryOnly": True, "departments": list(by_dept.values())}
    if user.get("role") not in READ_ALL:
        raise ApiError(403, "Access denied: the payroll register is for HR, Finance and Auditors.")
    unpaid = [{"slipId": p["_id"], "employeeId": p["employeeId"], "employeeName": p.get("employeeName"), "employeeCode": p.get("employeeCode"),
               "netSalary": p.get("netSalary"), "bankReady": bank_ready(db_store.employees.get(p["employeeId"])),
               "released": p.get("unpaidReason") == NO_BANK}
              for p in slips if p.get("status") == "APPROVED" and not slip_held(p) and (p.get("netSalary") or 0) > 0
              and (awaiting_bank(p) or not bank_ready(db_store.employees.get(p["employeeId"])))]
    return {"month": month, "run": _run(month), "rows": sorted(slips, key=lambda p: p.get("employeeCode") or ""),
            "unpaid": sorted(unpaid, key=lambda u: u.get("employeeCode") or ""),
            "totals": {k: round(sum(p.get(k) or 0 for p in slips), 2) for k in ("grossSalary", "totalDeductions", "netSalary", "tds", "providentFund")}}


@router.get("/payroll/bank-advice")
async def bank_advice(month: str, user: dict = Depends(require_role(CHECKER))):
    month = _month(month)
    if _run(month).get("status") not in ("APPROVED", "PAID"):
        raise ApiError(400, "The bank advice can only be generated after the payroll is approved.")
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["Sr No", "Employee Code", "Beneficiary Name", "Account Number", "IFSC", "Amount", "Payment Mode", "Narration"])
    total, held, n, skipped = 0.0, 0.0, 0, []
    kept_back = []  # on hold, or paid on its own after a hold: never in this file
    payroll_net = 0.0
    for p in _approved(month):
        payroll_net += max(0.0, p["netSalary"])
        if slip_held(p) or p.get("paidAfterHold") or p.get("paidSeparately") or awaiting_bank(p):
            kept_back.append(p)
            continue
        emp = db_store.employees.get(p["employeeId"]) or {}
        bank = emp.get("bankInfo") or {}
        if not bank.get("accountNumber") or not bank.get("ifsc") or p["netSalary"] <= 0:
            # no verified bank account on file: the salary is held, not sent to an unknown account
            skipped.append(p.get("employeeCode"))
            held += max(0.0, p["netSalary"])
            continue
        n += 1
        total += p["netSalary"]
        w.writerow([n, p.get("employeeCode"), bank.get("accountHolder") or p.get("employeeName"), bank["accountNumber"], bank["ifsc"],
                    f"{p['netSalary']:.2f}", "NEFT", f"SALARY {_month_name(month).upper()}"])
    w.writerow([])
    w.writerow(["TOTAL", "", "", "", "", f"{total:.2f}", f"{n} transfers", ""])
    if skipped:
        w.writerow(["HELD - no verified bank account", "", "", "", "", f"{held:.2f}", f"{len(skipped)} employees", " ".join(s for s in skipped if s)])
    for label, rows in (("SALARY ON HOLD - do not pay", [p for p in kept_back if slip_held(p)]),
                        ("NOT PAID at release - no verified bank account", [p for p in kept_back if not slip_held(p) and awaiting_bank(p)]),
                        ("PAID SEPARATELY", [p for p in kept_back if not slip_held(p) and not awaiting_bank(p)])):
        if rows:
            amount = sum(max(0.0, p["netSalary"]) for p in rows)
            held += amount
            w.writerow([label, "", "", "", "", f"{amount:.2f}", f"{len(rows)} employees", " ".join(p.get("employeeCode") or "" for p in rows)])
    w.writerow(["PAYROLL NET (transfers + held)", "", "", "", "", f"{total + held:.2f}", "", "matches payroll register" if abs(total + held - payroll_net) < 0.01 else "MISMATCH"])
    audit(user, "PAYROLL_BANK_ADVICE_GENERATED", "PAYROLL", "PayrollRun", month,
          {"transfers": n, "total": round(total, 2), "held": round(held, 2), "skipped": skipped,
           "onHold": [p.get("employeeCode") for p in kept_back if slip_held(p)]})
    return Response(out.getvalue().encode("utf-8"), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="salary_bank_advice_{month}.csv"'})


@router.post("/payroll/release")
async def release_payment(request: Request, user: dict = Depends(require_role(CHECKER))):
    b = await read_body(request)
    month = _month(b.get("month"))
    run = _run(month)
    if run.get("status") != "APPROVED":
        raise ApiError(400, "Only an approved payroll can be released.")
    reference = js_str(b.get("reference") or "").strip()
    if not reference:
        raise ApiError(400, "Give the bank batch / UTR reference.")
    slips = _approved(month)
    held = [p for p in slips if slip_held(p)]
    paying = [p for p in slips if not slip_held(p)]
    if not paying:
        raise ApiError(400, "Every salary in this month is on hold, so there is nothing to release.")
    no_bank = [p for p in paying if (p.get("netSalary") or 0) > 0 and not bank_ready(db_store.employees.get(p["employeeId"]))]
    paying = [p for p in paying if p not in no_bank]
    if not paying:
        raise ApiError(400, "None of the salaries can be released: they are on hold or the employees have no verified bank account.")
    held_net = round(sum(max(0.0, p["netSalary"]) for p in held), 2)
    unpaid_net = round(sum(p["netSalary"] for p in no_bank), 2)
    for p in paying:
        p.update({"status": "PAID", "payDate": today_str(), "transactionId": reference, "releasedBy": actor_name(user)})
        notify_employee(p["employeeId"], "Salary credited", f"Your salary for {_month_name(month)} has been released.", "PAYROLL")
    for p in no_bank:
        p["unpaidReason"] = NO_BANK
        notify_employee(p["employeeId"], "Salary not paid: bank account needed",
                        f"Your salary for {_month_name(month)} could not be paid because there is no verified bank account on your profile. "
                        "Add your bank details from My Profile; it is paid once HR verifies them.", "PAYROLL")
    run.update({"status": "PAID", "releasedBy": actor_name(user), "releasedAt": now_iso(), "paymentReference": reference,
                "heldCount": len(held), "heldNet": held_net, "unpaidCount": len(no_bank), "unpaidNet": unpaid_net})
    run.setdefault("history", []).append({"action": "PAYMENT_RELEASED", "by": actor_name(user), "at": now_iso(), "reference": reference})
    audit(user, "PAYROLL_PAYMENT_RELEASED", "PAYROLL", "PayrollRun", month, {
        "reference": reference, "paid": len(paying), "onHold": len(held), "onHoldNet": held_net,
        "notPaidNoBank": [p.get("employeeCode") for p in no_bank], "notPaidNoBankNet": unpaid_net})
    return {"success": True, "run": run,
            "message": f"{len(paying)} salaries released." + (f" {len(held)} on hold (₹{held_net:,.0f}) not paid." if held else "")
            + (f" {len(no_bank)} not paid (₹{unpaid_net:,.0f}): no verified bank account." if no_bank else "")}


@router.post("/payroll/payslips/{slip_id}/pay")
async def pay_unpaid_salary(slip_id: str, request: Request, user: dict = Depends(require_role(CHECKER))):
    """Pay a salary that was left unpaid at release because there was no verified bank account."""
    p = modules_store.payslips.get(slip_id)
    if not p or not awaiting_bank(p):
        raise ApiError(404, "There is no unpaid salary waiting for a bank account on this payslip.")
    if p["employeeId"] == my_employee_id(user):
        raise ApiError(403, "You cannot record the payment of your own salary.")
    if slip_held(p):
        raise ApiError(400, "This salary is on hold. Release the hold first.")
    emp = db_store.employees.get(p["employeeId"])
    if not bank_ready(emp):
        raise ApiError(400, f"{p.get('employeeName')} still has no verified bank account. Verify their bank details first.")
    reference = js_str((await read_body(request)).get("reference") or "").strip()
    if not reference:
        raise ApiError(400, "Give the bank payment or UTR reference.")
    account = emp["bankInfo"]["accountNumber"]
    p.pop("unpaidReason", None)
    p.update({"status": "PAID", "payDate": today_str(), "transactionId": reference, "releasedBy": actor_name(user),
              "paidSeparately": True, "paidToAccount": f"XXXX{account[-4:]}"})
    notify_employee(p["employeeId"], "Salary credited", f"Your salary for {_month_name(p['month'])} has been paid to your bank account.", "PAYROLL")
    audit(user, "PAYROLL_UNPAID_SALARY_PAID", "PAYROLL", "Payslip", slip_id,
          {"employeeCode": p.get("employeeCode"), "month": p["month"], "net": p.get("netSalary"), "reference": reference})
    return {"payslip": p, "message": f"{p.get('employeeName')}'s salary for {_month_name(p['month'])} is recorded as paid."}


@router.get("/payroll/statutory/{kind}")
async def statutory_file(kind: str, month: str, user: dict = Depends(require_role(READ_ALL))):
    month = _month(month)
    slips = _approved(month)
    if not slips:
        raise ApiError(400, "No approved payroll for this month.")
    out = io.StringIO()
    if kind == "pf-ecr":
        # EPFO ECR text format: UAN#~#Name#~#Gross#~#EPF wages#~#EPS wages#~#EDLI wages#~#EE share#~#EPS#~#ER (EPF-EPS) diff#~#NCP days#~#Refund
        for r in pf_rows(month, slips)[0]:
            out.write("#~#".join(str(r[k]) for k in ("uan", "name", "gross", "pfWage", "epsWage", "edliWage", "employee", "eps", "employerEpf", "ncpDays", "refund")) + "\n")
        name, mime = f"PF_ECR_{month}.txt", "text/plain"
    else:
        w = csv.writer(out)
        if kind == "pt":
            w.writerow(["State", "Employee Code", "Name", "Gross", "Professional Tax"])
            for p in slips:
                w.writerow([p.get("state"), p.get("employeeCode"), p.get("employeeName"), round(p["grossSalary"], 2), p.get("professionalTax") or 0])
        elif kind == "lwf":
            w.writerow(["State", "Employee Code", "Name", "Employee LWF", "Employer LWF"])
            for p in slips:
                if p.get("lwf"):
                    er = next((c for c in p.get("employerContributions") or [] if c["code"] == "LWF_ER"), {"amount": 0})
                    w.writerow([p.get("state"), p.get("employeeCode"), p.get("employeeName"), p["lwf"], er["amount"]])
        else:
            raise ApiError(400, "File type must be pf-ecr, pt or lwf.")
        name, mime = f"{kind.upper()}_{month}.csv", "text/csv"
    audit(user, "PAYROLL_STATUTORY_FILE", "PAYROLL", "PayrollRun", month, {"file": kind})
    return Response(out.getvalue().encode("utf-8"), media_type=mime, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/payroll/statutory-sheet/{kind}")
async def statutory_sheet(kind: str, month: str, user: dict = Depends(require_role(READ_ALL))):
    """Rows for the PF (EPFO ECR) and ESIC (MC_Template) Excel files; the browser writes the workbook."""
    month = _month(month)
    if kind not in ("pf", "esic"):
        raise ApiError(400, "Sheet must be pf or esic.")
    slips = _approved(month)
    if not slips:
        raise ApiError(400, "No approved payroll for this month.")
    rows, warnings = (pf_rows if kind == "pf" else esic_rows)(month, slips)
    if not rows:
        raise ApiError(400, f"Nobody has {'PF' if kind == 'pf' else 'ESIC'} in this month's payroll.")
    audit(user, "PAYROLL_STATUTORY_FILE", "PAYROLL", "PayrollRun", month, {"file": f"{kind}-excel"})
    return {"month": month, "fy": fy_of(month), "rows": rows, "warnings": warnings}


@router.get("/payroll/form16")
async def form16(fy: Optional[str] = None, employeeId: Optional[str] = None, user: dict = Depends(require_auth)):
    target = employeeId or my_employee_id(user)
    if target != my_employee_id(user) and user.get("role") not in READ_ALL:
        raise ApiError(403, "Access denied: you can only view your own Form 16.")
    emp = db_store.employees.get(target or "")
    if not emp:
        raise ApiError(404, "Employee not found.")
    return form16_data(emp, check_fy(fy), company_identity(user))


@router.get("/payroll/salary-structure")
async def salary_structure(employeeId: Optional[str] = None, user: dict = Depends(require_auth)):
    """CTC breakup shown on the Payroll page. Employees get their own; HR / Finance / Auditors may pick anyone."""
    can_see_all = user.get("role") in READ_ALL
    target = employeeId if can_see_all and employeeId else user.get("employeeId")
    emp = db_store.employees.get(target) if target else None
    if not emp:
        raise ApiError(404, "No employee record found for salary structure.")
    annual_ctc = emp.get("annualSalary") or 0
    payload = {
        "employee": {"_id": emp["_id"], "name": f"{emp.get('firstName')} {emp.get('lastName')}", "employeeCode": emp.get("employeeCode"),
                     "designation": emp.get("designation"), "department": emp.get("department")},
        "annualCtc": annual_ctc,
        "structure": compute_salary_structure(annual_ctc),
        "canEditCtc": False,  # salary changes go through a salary revision (HR proposes, Finance approves)
    }
    if can_see_all:
        payload["employees"] = [{"_id": e["_id"], "name": f"{e.get('firstName')} {e.get('lastName')}", "employeeCode": e.get("employeeCode"),
                                 "annualCtc": e.get("annualSalary") or 0} for e in db_store.employees.values()]
    return payload


# -------------------------------------------------------------------- tax

# Quarterly salary TDS statement (Form 27A / 24Q), built from approved payroll. It lists every
# employee's salary, so only READ_ALL roles see it; Finance records challans and the filing.

@router.get("/tax/form24q")
async def form24q(fy: Optional[str] = None, quarter: str = "Q1", user: dict = Depends(require_role(READ_ALL))):
    return {"statement": quarter_data(check_fy(fy), check_quarter(quarter), company_identity(user))}


def _open_filing(fy: str, quarter: str) -> dict:
    """The quarter's stored record, created on first use. Challans are fixed once the quarter is filed."""
    f = filing(fy, quarter)
    if f["status"] != "Draft":
        raise ApiError(409, "This quarter is already filed. Set the status back to Draft to change its challans.")
    modules_store.tdsFilings[f["_id"]] = f
    return f


@router.post("/tax/form24q/challans")
async def add_challan(request: Request, user: dict = Depends(require_role("FINANCE"))):
    b = await read_body(request)
    fy, quarter = check_fy(js_str(b.get("fy") or "")), check_quarter(b.get("quarter"))
    try:
        paid_on = date.fromisoformat(js_str(b.get("date") or "")).isoformat()
    except ValueError:
        raise ApiError(400, "Enter the challan date.")
    if paid_on > today_str():
        raise ApiError(400, "The challan date cannot be in the future.")
    if paid_on < f"{quarter_months(fy, quarter)[0]}-01":
        raise ApiError(400, "The challan date is before this quarter started.")
    bsr, number = js_str(b.get("bsrCode") or "").strip(), js_str(b.get("challanNumber") or "").strip()
    if not re.fullmatch(r"[0-9]{7}", bsr):
        raise ApiError(400, "The BSR code is 7 digits.")
    if not re.fullmatch(r"[0-9]{1,5}", number):
        raise ApiError(400, "The challan serial number is up to 5 digits.")
    number = number.zfill(5)
    amounts = {}
    for key, label in (("tax", "Income tax"), ("cess", "Cess"), ("interest", "Interest and late fee")):
        value = num(b.get(key) or 0)
        if value is None or not 0 <= value <= 10_000_000_000:
            raise ApiError(400, f"{label} must be 0 or more.")
        amounts[key] = round(value, 2)
    if amounts["tax"] <= 0:
        raise ApiError(400, "Enter the income tax paid.")
    if any((c["date"], c["bsrCode"], c["challanNumber"]) == (paid_on, bsr, number) for f in modules_store.tdsFilings.values() for c in f["challans"]):
        raise ApiError(409, "This challan is already recorded.")
    f = _open_filing(fy, quarter)
    challan = {"id": f"chl_{now_ms()}_{rand_base36(4)}", "date": paid_on, "bsrCode": bsr, "challanNumber": number, **amounts,
               "total": round(sum(amounts.values()), 2), "addedBy": actor_name(user), "addedAt": now_iso()}
    f["challans"].append(challan)
    audit(user, "TDS_CHALLAN_ADDED", "PAYROLL", "TdsFiling", f["_id"], {"challanNumber": number, "date": paid_on, "total": challan["total"]})
    return {"statement": quarter_data(fy, quarter, company_identity(user))}


@router.delete("/tax/form24q/challans/{challan_id}")
async def remove_challan(challan_id: str, fy: str, quarter: str, user: dict = Depends(require_role("FINANCE"))):
    f = _open_filing(check_fy(fy), check_quarter(quarter))
    challan = next((c for c in f["challans"] if c["id"] == challan_id), None)
    if not challan:
        raise ApiError(404, "Challan not found.")
    f["challans"].remove(challan)
    audit(user, "TDS_CHALLAN_REMOVED", "PAYROLL", "TdsFiling", f["_id"], {"challanNumber": challan["challanNumber"], "total": challan["total"]})
    return {"statement": quarter_data(fy, quarter, company_identity(user))}


@router.put("/tax/form24q/status")
async def form24q_status(request: Request, user: dict = Depends(require_role("FINANCE"))):
    b = await read_body(request)
    fy, quarter, status = check_fy(js_str(b.get("fy") or "")), check_quarter(b.get("quarter")), b.get("status")
    if status not in ("Draft", "Filed", "Acknowledged"):
        raise ApiError(400, "Status must be Draft, Filed or Acknowledged.")
    company, ack = company_identity(user), js_str(b.get("acknowledgementNumber") or "").strip()
    if status != "Draft":
        blocks = [c["message"] for c in quarter_data(fy, quarter, company)["checks"] if c["level"] == "block"]
        if blocks:
            raise ApiError(400, "This quarter cannot be marked as filed. " + " ".join(blocks))
    if status == "Acknowledged" and not re.fullmatch(r"[A-Za-z0-9]{6,20}", ack):
        raise ApiError(400, "Enter the acknowledgement number from the filing receipt.")
    f = filing(fy, quarter)
    old = f["status"]
    f.update({"status": status, "acknowledgementNumber": ack if status == "Acknowledged" else "",
              "filedDate": "" if status == "Draft" else f.get("filedDate") or today_str(), "updatedBy": actor_name(user), "updatedAt": now_iso()})
    modules_store.tdsFilings[f["_id"]] = f
    audit(user, "TDS_FILING_STATUS", "PAYROLL", "TdsFiling", f["_id"], {"field": "status", "old": old, "new": status, "acknowledgementNumber": ack})
    return {"statement": quarter_data(fy, quarter, company)}

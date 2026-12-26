import re
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.auth.employee_access import (
    MASTER_WRITE_ROLES,
    can_view_all,
    can_write_master,
    creates_reporting_cycle,
    directory_entry,
    mask_for_log,
    mask_pan,
    mask_tail,
    level_of,
    own_employee_id,
    peer_manager_ids,
    present_employee,
    relation_to,
    reportee_ids,
)
from app.auth.module_access import can_write
from app.auth.security import require_auth, require_role
from app.errors import ApiError
from app.routes.common import DOCUMENTS, EMAIL_RE, audit, issue_invite, read_body, read_fields_and_files, save_upload, stored_file_response, unusable_password_hash
from app.routes.onboarding import ensure_onboarding_submission
from app.stores.db_store import db_store
from app.utils.jsutil import add_months_date, is_finite_number, js_str, now_iso, num, today_str, truthy
from app.auth.module_access import module_guard

router = APIRouter()
require_role = module_guard("core_hr")  # role lists here follow the module's settings in Admin > Roles

require_master_write = require_role(MASTER_WRITE_ROLES)

PAN_RE = re.compile(r"^[A-Z]{5}[0-9]{4}[A-Z]$")
AADHAAR_RE = re.compile(r"^[2-9][0-9]{11}$")
EMPLOYMENT_TYPES = ("FULL_TIME", "PART_TIME", "CONTRACT", "INTERN")
CREATE_STATUSES = ("PROBATION", "ACTIVE", "PERMANENT", "TEMPORARY")
INACTIVE_STATUSES = ("TERMINATED", "EXITED", "INACTIVE")

# Work email is optional: employees sign in with their employee code (the login ID).
REQUIRED_FIELDS = {
    "firstName": "First name",
    "lastName": "Last name",
    "phone": "Mobile number",
    "department": "Department",
    "designation": "Designation",
    "joiningDate": "Date of joining",
    "panNumber": "PAN",
    "aadhaarNumber": "Aadhaar",
}

# Left out of the single-employee forms: the employee enters them during onboarding and they are
# copied to the record when HR approves it (see onboarding.verify_submission).
IDENTITY_FIELDS = ("panNumber", "aadhaarNumber")

SELF_EDITABLE_FIELDS = ("personalEmail", "phone", "alternatePhone", "bio", "emergencyContact")
# Name, date of birth and addresses: the employee asks HR with a proof document; HR verifies and applies it
# (POST /employees/{id}/personal-change). HR edits them directly on other people's records.
PERSONAL_CHANGE_FIELDS = ("firstName", "middleName", "lastName", "dob", "currentAddress", "permanentAddress")
PERSONAL_CHANGE_LABELS = {"firstName": "First name", "middleName": "Middle name", "lastName": "Last name", "dob": "Date of birth",
                          "currentAddress": "Current address", "permanentAddress": "Permanent address"}
PROOF_EXTENSIONS = (".pdf", ".jpg", ".jpeg", ".png")

# Fields HR / admins may change through PUT /employees/{id}. Login e-mail, employee code and
# status have their own flows (status: PATCH /status, exits: F&F).
MASTER_EDITABLE_FIELDS = SELF_EDITABLE_FIELDS + (
    "currentAddress", "firstName", "middleName", "lastName", "gender", "dob", "bloodGroup", "permanentAddress",
    "department", "subdepartment", "designation", "grade", "reportingManagerId", "joiningDate",
    "employmentType", "probationMonths", "probationEndDate", "shift", "location", "annualSalary",
    "extension", "panNumber", "aadhaarNumber", "uanNumber", "esiNumber",
)
# Bank details are not edited directly by anyone: they change through a request that another
# person (HR) verifies before payroll uses it (POST /employees/{id}/bank-change).
IFSC_RE = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")
SELF_CHANGE_DENIED = ("You cannot change your own employment, pay or statutory details. "
                      "Another HR / admin user has to make this change.")
STATUTORY_KEYS = ("panNumber", "aadhaarNumber", "uanNumber", "esiNumber")


# ------------------------------------------------------------------ helpers

def _text(value) -> str:
    return js_str(value).strip() if value is not None else ""


def _valid_date(value: str) -> Optional[date]:
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def _phone_ok(value: str) -> bool:
    digits = re.sub(r"[\s\-()+]", "", value)
    return digits.isdigit() and 10 <= len(digits) <= 13


def _norm_pan(value) -> str:
    return re.sub(r"\s+", "", _text(value)).upper()


def _norm_aadhaar(value) -> str:
    return re.sub(r"[\s\-]", "", _text(value))


def _find_by_name(items, value: str, key: str = "name") -> Optional[dict]:
    wanted = value.strip().lower()
    return next((x for x in items if (x.get(key) or "").strip().lower() == wanted), None)


def _identity_index(exclude_emp_id: Optional[str] = None) -> dict:
    """Existing e-mails / PANs / Aadhaars, for duplicate checks."""
    emails, pans, aadhaars = set(), set(), set()
    for u in db_store.users.values():
        if u.get("email"):
            emails.add(u["email"].strip().lower())
    for e in db_store.employees.values():
        if e["_id"] == exclude_emp_id:
            continue
        if e.get("workEmail"):
            emails.add(e["workEmail"].strip().lower())
        st = e.get("statutory") or {}
        if st.get("panNumber"):
            pans.add(_norm_pan(st["panNumber"]))
        if st.get("aadhaarNumber"):
            aadhaars.add(_norm_aadhaar(st["aadhaarNumber"]))
    return {"emails": emails, "pans": pans, "aadhaars": aadhaars}


def _resolve_manager(value: str) -> Optional[dict]:
    if not value:
        return None
    emp = db_store.get_employee_by_id(value)
    if emp:
        return emp
    code = value.strip().upper()
    return next((e for e in db_store.employees.values() if (e.get("employeeCode") or "").upper() == code), None)


EMPLOYEE_CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9-]{1,18}[A-Z0-9]$")


def normalize_employee_code(value) -> str:
    return re.sub(r"\s+", "", _text(value)).upper()


def employee_code_holder(code: str, exclude_emp_id: Optional[str] = None) -> Optional[dict]:
    """The employee who already has this code (any status: a leaver's code is never reused)."""
    wanted = normalize_employee_code(code)
    return next((e for e in db_store.employees.values()
                 if e["_id"] != exclude_emp_id and normalize_employee_code(e.get("employeeCode")) == wanted), None)


def employee_code_problem(code: str, exclude_emp_id: Optional[str] = None) -> Optional[str]:
    """Why this employee code cannot be used, or None. The code is the employee's login ID, so it must be unique."""
    code = normalize_employee_code(code)
    if not code:
        return "Employee code is required."
    if not EMPLOYEE_CODE_RE.match(code) or "--" in code:
        return "Employee code must be 3 to 20 characters: letters, digits and hyphens (e.g. RHA-045), starting and ending with a letter or digit."
    if not re.search(r"\d", code):
        return "Employee code must contain at least one digit (e.g. RHA-045)."
    holder = employee_code_holder(code, exclude_emp_id)
    if holder:
        name = f"{holder.get('firstName') or ''} {holder.get('lastName') or ''}".strip()
        left = " (a former employee; codes are never reused)" if holder.get("status") in INACTIVE_STATUSES else ""
        return f"Employee code {code} is already used by {name}{left}. Choose another code."
    # Logins without a work / personal e-mail sign in with the lower-case code as their e-mail
    if any((u.get("email") or "").strip().lower() == code.lower() for u in db_store.users.values()):
        return f"Employee code {code} is already used as a login ID. Choose another code."
    return None


def _next_employee_code() -> str:
    used = {(e.get("employeeCode") or "").upper() for e in db_store.employees.values()}
    highest = 0
    for code in used:
        m = re.match(r"^[A-Z]+-(\d+)$", code)
        if m:
            highest = max(highest, int(m.group(1)))
    n = highest + 1
    while f"RHA-{n:03d}" in used:
        n += 1
    return f"RHA-{n:03d}"


def _default_location() -> str:
    locs = list(db_store.locations.values())
    hq = next((loc for loc in locs if loc.get("isHeadquarters")), None) or (locs[0] if locs else None)
    return hq.get("name") if hq else "Head Office"


def _validate_common(body: dict, errors: list, clean: dict) -> None:
    """Checks shared by create and update for whichever of these fields are present."""
    if "personalEmail" in body and _text(body["personalEmail"]):
        v = _text(body["personalEmail"]).lower()
        if not EMAIL_RE.match(v):
            errors.append("Personal email is not a valid e-mail address.")
        clean["personalEmail"] = v
    for key, label in (("phone", "Mobile number"), ("alternatePhone", "Alternate phone")):
        if key in body and _text(body[key]):
            v = _text(body[key])
            if not _phone_ok(v):
                errors.append(f"{label} must have 10 to 13 digits.")
            clean[key] = v
    for key, label in (("dob", "Date of birth"), ("joiningDate", "Date of joining"), ("probationEndDate", "Probation end date")):
        if key in body and _text(body[key]):
            v = _text(body[key])
            if not _valid_date(v):
                errors.append(f"{label} must be a date in YYYY-MM-DD format.")
            clean[key] = v
    if clean.get("dob") and _valid_date(clean["dob"]) and _valid_date(clean["dob"]) >= date.today():
        errors.append("Date of birth must be in the past.")
    if "department" in body and _text(body["department"]):
        v = _text(body["department"])
        depts = list(db_store.departments.values())
        match = _find_by_name(depts, v)
        if depts and not match:
            errors.append(f'Department "{v}" does not exist. Create it under Departments & Org first.')
        clean["department"] = match["name"] if match else v
    if "location" in body and _text(body["location"]):
        v = _text(body["location"])
        locs = list(db_store.locations.values())
        match = _find_by_name(locs, v)
        if locs and not match:
            errors.append(f'Location "{v}" does not exist.')
        clean["location"] = match["name"] if match else v
    if "grade" in body and _text(body["grade"]):
        v = _text(body["grade"])
        grades = list(db_store.grades.values())
        match = _find_by_name(grades, v, "code") or _find_by_name(grades, v, "name")
        if grades and not match:
            errors.append(f'Grade "{v}" does not exist.')
        clean["grade"] = match["code"] if match else v.upper()
    if "employmentType" in body and _text(body["employmentType"]):
        v = _text(body["employmentType"]).upper().replace(" ", "_").replace("-", "_")
        if v not in EMPLOYMENT_TYPES:
            errors.append(f"Employment type must be one of {', '.join(EMPLOYMENT_TYPES)}.")
        clean["employmentType"] = v
    if "annualSalary" in body and body["annualSalary"] not in (None, ""):
        v = num(body["annualSalary"])
        if not is_finite_number(v) or v < 0:
            errors.append("Annual salary must be a positive number.")
        else:
            clean["annualSalary"] = v
    if "panNumber" in body and _text(body["panNumber"]):
        v = _norm_pan(body["panNumber"])
        if not PAN_RE.match(v):
            errors.append("PAN must be 10 characters in the format ABCDE1234F.")
        clean["panNumber"] = v
    if "aadhaarNumber" in body and _text(body["aadhaarNumber"]):
        v = _norm_aadhaar(body["aadhaarNumber"])
        if not AADHAAR_RE.match(v):
            errors.append("Aadhaar must be a 12-digit number (cannot start with 0 or 1).")
        clean["aadhaarNumber"] = v
    for key in ("firstName", "lastName", "middleName", "designation", "subdepartment", "gender",
                "bloodGroup", "extension", "shift", "bio", "uanNumber", "esiNumber"):
        if key in body and body[key] is not None and not isinstance(body[key], (dict, list)):
            clean[key] = _text(body[key])


def _validate_new(body: dict, index: dict, require_identity: bool = False) -> tuple:
    """(clean fields, [error messages]) for a new employee. Adds accepted identities to `index`
    so later rows of a bulk import cannot reuse them."""
    errors: list = []
    clean: dict = {}
    for key, label in REQUIRED_FIELDS.items():
        if key in IDENTITY_FIELDS and not require_identity:
            continue
        if not _text(body.get(key)):
            errors.append(f"{label} is required.")

    code = normalize_employee_code(body.get("employeeCode"))
    if code:
        problem = employee_code_problem(code)
        if not problem and code in index.setdefault("codes", set()):
            problem = f"Employee code {code} is used twice in this upload."
        if problem:
            errors.append(problem)
        else:
            clean["employeeCode"] = code

    work_email = _text(body.get("workEmail")).lower()
    if work_email:
        if not EMAIL_RE.match(work_email):
            errors.append("Work email is not a valid e-mail address.")
        elif work_email in index["emails"]:
            errors.append(f"An employee or login with e-mail {work_email} already exists.")
    clean["workEmail"] = work_email

    _validate_common(body, errors, clean)

    if clean.get("panNumber") and clean["panNumber"] in index["pans"]:
        errors.append(f"PAN {mask_pan(clean['panNumber'])} is already registered to another employee.")
    if clean.get("aadhaarNumber") and clean["aadhaarNumber"] in index["aadhaars"]:
        errors.append(f"Aadhaar {mask_tail(clean['aadhaarNumber'])} is already registered to another employee.")

    manager_ref = _text(body.get("reportingManagerId") or body.get("reportingManagerCode"))
    if manager_ref:
        mgr = _resolve_manager(manager_ref)
        if not mgr:
            errors.append(f'Reporting manager "{manager_ref}" was not found.')
        elif mgr.get("status") in INACTIVE_STATUSES:
            errors.append(f"Reporting manager {mgr.get('firstName')} {mgr.get('lastName')} is no longer active.")
        else:
            clean["reportingManagerId"] = mgr["_id"]

    status = _text(body.get("status")).upper() or "PROBATION"
    if status not in CREATE_STATUSES:
        errors.append(f"Status must be one of {', '.join(CREATE_STATUSES)}.")
    clean["status"] = status

    if body.get("probationMonths") not in (None, ""):
        months = num(body["probationMonths"])
        if not is_finite_number(months) or months < 0 or months > 24:
            errors.append("Probation months must be between 0 and 24.")
        else:
            clean["probationMonths"] = int(months)

    if not errors:
        if clean.get("employeeCode"):
            index.setdefault("codes", set()).add(clean["employeeCode"])
        if work_email:
            index["emails"].add(work_email)
        if clean.get("panNumber"):
            index["pans"].add(clean["panNumber"])
        if clean.get("aadhaarNumber"):
            index["aadhaars"].add(clean["aadhaarNumber"])
    return clean, errors


def _statutory_ids(ids: dict) -> dict:
    """PAN / Aadhaar (whichever are present) as stored under employee.statutory."""
    out: dict = {}
    if ids.get("panNumber"):
        out.update({"panNumber": ids["panNumber"], "panMasked": mask_pan(ids["panNumber"])})
    if ids.get("aadhaarNumber"):
        out.update({"aadhaarNumber": ids["aadhaarNumber"], "aadhaarMasked": mask_tail(ids["aadhaarNumber"])})
    return out


def identity_from_onboarding(emp: dict, tax: dict) -> dict:
    """The employee's `statutory` with the PAN / Aadhaar they gave during onboarding filled in.
    Numbers already on the record are kept. Raises when a new one is invalid or someone else's."""
    current = emp.get("statutory") or {}
    given = {k: tax.get(k) for k in IDENTITY_FIELDS if not current.get(k) and _text(tax.get(k))}
    errors: list = []
    clean: dict = {}
    _validate_common(given, errors, clean)
    index = _identity_index(exclude_emp_id=emp["_id"])
    if clean.get("panNumber") in index["pans"]:
        errors.append(f"PAN {mask_pan(clean['panNumber'])} is already registered to another employee.")
    if clean.get("aadhaarNumber") in index["aadhaars"]:
        errors.append(f"Aadhaar {mask_tail(clean['aadhaarNumber'])} is already registered to another employee.")
    if errors:
        raise ApiError(400, " ".join(errors) + " Request a correction of the Income Tax section before approving.")
    return {**current, **_statutory_ids(clean)}


def _designation_grade(title: Optional[str]) -> Optional[str]:
    """The grade of a designation (its level), when that grade exists in the grade master."""
    wanted = (title or "").strip().lower()
    desig = next((d for d in db_store.designations.values()
                  if (d.get("title") or "").strip().lower() == wanted and d.get("status") != "ENDED"), None)
    code = ((desig or {}).get("level") or "").strip().split(" ")[0].upper()
    return code if code and any(g.get("code") == code for g in db_store.grades.values()) else None


def _manager_label(mgr: Optional[dict]) -> Optional[str]:
    if not mgr:
        return None
    return f"{mgr.get('firstName')} {mgr.get('lastName')} ({mgr.get('designation')})"


def _create_records(actor: dict, clean: dict) -> tuple:
    """Creates the login, employee record and onboarding submission. Returns (user, employee, submission)."""
    # The login ID is the employee code. Work email is optional; when present it is used as the
    # user's e-mail (for notifications / OTP), otherwise we fall back to personal email, then the code.
    employee_code = clean.get("employeeCode") or _next_employee_code()
    problem = employee_code_problem(employee_code)
    if problem:
        # Taken by someone else since the form was checked (e.g. two HR users at once)
        raise ApiError(409, problem, errors=[problem])
    login_email = clean.get("workEmail") or clean.get("personalEmail") or employee_code.lower()
    new_user = db_store.create_user({
        "email": login_email,
        "passwordHash": unusable_password_hash(),
        "passwordPending": True,
        "firstName": clean["firstName"],
        "lastName": clean["lastName"],
        "role": "EMPLOYEE",
        "organizationId": actor.get("organizationId"),
        "onboardingCompleted": False,
        "onboardingStep": 1,
        "isActive": True,
    })

    joining_date = clean.get("joiningDate") or today_str()
    probation_months = clean.get("probationMonths", 6)
    mgr = db_store.get_employee_by_id(clean.get("reportingManagerId"))
    statutory = _statutory_ids(clean)

    record = {
        "userId": new_user["_id"],
        "organizationId": actor.get("organizationId"),
        "createdByUserId": actor["_id"],
        "createdByName": f"{actor.get('firstName')} {actor.get('lastName')} ({actor.get('role')})",
        "createdAt": now_iso(),
        "employeeCode": employee_code,
        "firstName": clean["firstName"],
        "middleName": clean.get("middleName") or None,
        "lastName": clean["lastName"],
        "gender": clean.get("gender") or "Unspecified",
        "dob": clean.get("dob") or None,
        "bloodGroup": clean.get("bloodGroup") or None,
        "personalEmail": clean.get("personalEmail") or clean.get("workEmail") or None,
        "workEmail": clean.get("workEmail") or None,
        "phone": clean["phone"],
        "extension": clean.get("extension") or None,
        "department": clean["department"],
        "subdepartment": clean.get("subdepartment") or None,
        "designation": clean["designation"],
        "grade": clean.get("grade") or _designation_grade(clean["designation"]),
        "reportingManagerId": mgr["_id"] if mgr else None,
        "reportingManagerName": _manager_label(mgr),
        "joiningDate": joining_date,
        "employmentType": clean.get("employmentType") or "FULL_TIME",
        "status": clean.get("status") or "PROBATION",
        "probationMonths": probation_months,
        "probationEndDate": clean.get("probationEndDate") or add_months_date(joining_date, probation_months or 0),
        "shift": clean.get("shift") or "Standard General (09:00 - 18:00)",
        "location": clean.get("location") or _default_location(),
        "annualSalary": clean.get("annualSalary"),
        "statutory": statutory,
    }
    new_emp = db_store.create_employee(record)  # None values are dropped by the store
    db_store.update_user(new_user["_id"], {"employeeId": new_emp["_id"]})

    sub = ensure_onboarding_submission(new_user, new_emp)
    db_store.update_onboarding_submission(sub["_id"], {
        "status": "IN_PROGRESS",
        "sectionsData": {
            **(sub.get("sectionsData") or {}),
            "employmentDetails": {
                "employeeCode": new_emp["employeeCode"],
                "joiningDate": new_emp.get("joiningDate"),
                "employmentType": new_emp.get("employmentType"),
                "department": new_emp.get("department"),
                "designation": new_emp.get("designation"),
                "location": new_emp.get("location"),
                "reportingManagerName": new_emp.get("reportingManagerName") or "",
                "filledBy": f"{actor.get('firstName')} {actor.get('lastName')} ({actor.get('role')})",
            },
        },
    })
    return new_user, new_emp, sub


# ------------------------------------------------------------------ reading

@router.get("/employees")
async def list_employees(
    search: Optional[str] = None,
    department: Optional[str] = None,
    status: Optional[str] = None,
    user: dict = Depends(require_auth),
):
    raw = db_store.get_employees_for_user(user, search=search, department=department, status=status)
    if can_view_all(user):
        scope = "ALL"
        employees = [present_employee(user, e) for e in raw]
    elif user.get("role") == "MANAGER":
        scope = "TEAM"
        team = reportee_ids(own_employee_id(user))
        employees = [{**present_employee(user, e, "TEAM"), "teamRelation": team.get(e["_id"])} for e in raw]
    else:
        scope = "SELF"
        employees = [present_employee(user, e, "SELF") for e in raw]
    return {"total": len(employees), "employees": employees, "userRole": user.get("role"), "scope": scope}


@router.get("/employees/directory")
async def employee_directory(search: Optional[str] = None, department: Optional[str] = None, _: dict = Depends(require_auth)):
    """Company directory for everyone: public contact details only (no DOB, address, pay, IDs or bank)."""
    items = [e for e in db_store.employees.values() if e.get("status") not in INACTIVE_STATUSES]
    if department and department != "ALL":
        items = [e for e in items if (e.get("department") or "").lower() == department.lower()]
    if search:
        q = search.lower()
        items = [
            e for e in items
            if q in f"{e.get('firstName') or ''} {e.get('lastName') or ''}".lower()
            or q in (e.get("department") or "").lower()
            or q in (e.get("designation") or "").lower()
            or q in (e.get("workEmail") or "").lower()
        ]
    items.sort(key=lambda e: f"{e.get('firstName') or ''} {e.get('lastName') or ''}".lower())
    return {"total": len(items), "employees": [directory_entry(e) for e in items]}


@router.get("/employees/peers")
async def peer_managers(search: Optional[str] = None, user: dict = Depends(require_auth)):
    """Managers on the signed-in manager's level (same grade), with their work profile and team size."""
    if user.get("role") != "MANAGER":
        raise ApiError(403, "Only managers have a list of managers on their level.")
    me = db_store.employees.get(own_employee_id(user) or "") or {}
    peers = peer_manager_ids(user)
    rows = []
    for eid, basis in peers.items():
        e = db_store.employees[eid]
        if search and search.lower() not in " ".join(str(e.get(k) or "") for k in ("firstName", "lastName", "employeeCode", "designation", "department", "workEmail")).lower():
            continue
        direct = sum(1 for x in db_store.employees.values() if x.get("reportingManagerId") == eid and x.get("status") not in INACTIVE_STATUSES)
        rows.append({**present_employee(user, e, "PEER"), "peerBasis": basis, "directReports": direct})
    rows.sort(key=lambda r: f"{r.get('firstName') or ''} {r.get('lastName') or ''}".lower())
    level = level_of(me)
    grade = next((g for g in db_store.grades.values() if (g.get("code") or "").upper() == level), None) if level else None
    return {"employees": rows, "total": len(rows),
            "level": {"code": level, "name": (grade or {}).get("name")} if level else None,
            "basis": "GRADE" if level else "REPORTING_MANAGER",
            "reportsTo": me.get("reportingManagerName")}


@router.get("/employees/code-check")
async def check_employee_code(code: Optional[str] = None, actor: dict = Depends(require_master_write)):
    """For the new-employee form: the next free code, and whether a typed code can be used."""
    suggested = _next_employee_code()
    if not _text(code):
        return {"suggested": suggested}
    clean = normalize_employee_code(code)
    problem = employee_code_problem(clean)
    return {"suggested": suggested, "code": clean, "available": problem is None, "problem": problem}


@router.get("/employees/{emp_id}")
async def get_employee(emp_id: str, user: dict = Depends(require_auth)):
    emp = db_store.get_employee_by_id(emp_id)
    if not emp:
        raise ApiError(404, "Employee record not found.")
    relation = relation_to(user, emp)
    if not relation:
        raise ApiError(403, "Access denied: you can only view your own profile" + (" and your team's." if user.get("role") == "MANAGER" else "."))
    master_other = can_write_master(user) and relation != "SELF"
    pending = emp.get("pendingBankChange") or {}
    return {
        "employee": present_employee(user, emp, relation),
        "accessLevel": relation,
        "canEdit": relation == "SELF" or master_other,
        "canEditMaster": master_other,
        "canEditSalary": False,  # salary changes go through Payroll > salary revisions
        "canRequestBankChange": relation == "SELF" or master_other,
        # maker-checker: the person who raised the bank change cannot verify it
        "canReviewBankChange": bool(pending) and pending.get("status") == "PENDING" and master_other
        and pending.get("requestedByUserId") != user["_id"],
        "canReviewPersonalChange": (emp.get("pendingPersonalChange") or {}).get("status") == "PENDING" and master_other
        and (emp.get("pendingPersonalChange") or {}).get("requestedByUserId") != user["_id"],
    }


# ------------------------------------------------------------------ writing

@router.post("/employees")
async def create_employee(request: Request, actor: dict = Depends(require_master_write)):
    body = await read_body(request)
    clean, errors = _validate_new(body, _identity_index())
    if errors:
        raise ApiError(400, errors[0] if len(errors) == 1 else "Please fix the highlighted fields.", errors=errors)

    new_user, new_emp, sub = _create_records(actor, clean)
    audit(actor, "EMPLOYEE_CREATED", "EMPLOYEE", "Employee", new_emp["_id"], {
        "employeeCode": new_emp["employeeCode"],
        "name": f"{new_user['firstName']} {new_user['lastName']}",
        "department": new_emp.get("department"),
        "designation": new_emp.get("designation"),
    })
    # New joiners are enrolled in the group insurance policies they are eligible for
    from app.routes.benefits import auto_enroll
    auto_enroll(new_emp)
    invite = await issue_invite(request, new_user, new_emp, actor, False)
    return JSONResponse(
        {
            "success": True,
            "message": "Employee record created and onboarding invite link sent.",
            "employee": present_employee(actor, new_emp),
            "submissionId": sub["_id"],
            "loginId": new_emp["employeeCode"],
            "loginEmail": clean.get("workEmail") or new_emp["employeeCode"],
            "invite": invite,
        },
        status_code=201,
    )


def _flat_changes(field: str, old, new) -> list:
    if isinstance(old, dict) or isinstance(new, dict):
        old, new = old if isinstance(old, dict) else {}, new if isinstance(new, dict) else {}
        out = []
        for k in sorted(set(old) | set(new)):
            if old.get(k) != new.get(k):
                out.append({"field": f"{field}.{k}", "oldValue": mask_for_log(k, old.get(k)), "newValue": mask_for_log(k, new.get(k))})
        return out
    if old == new:
        return []
    return [{"field": field, "oldValue": mask_for_log(field, old), "newValue": mask_for_log(field, new)}]


@router.put("/employees/{emp_id}")
async def update_employee(emp_id: str, request: Request, user: dict = Depends(require_auth)):
    updates = await read_body(request)
    emp = db_store.get_employee_by_id(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")

    is_self = relation_to(user, emp) == "SELF"
    # HR / admins edit other people's master data; on their own record they are like any employee
    is_master = can_write_master(user) and not is_self
    if not is_master and not is_self:
        raise ApiError(403, "You are not allowed to modify this employee's record.")

    editable = MASTER_EDITABLE_FIELDS if is_master else SELF_EDITABLE_FIELDS
    rejected = [k for k in updates if k not in editable and k not in ("_id", "userId", "sensitiveAccess")]
    if "bankInfo" in rejected:
        raise ApiError(403, "Bank details are changed through a bank change request that HR verifies.")
    if rejected and is_self and can_write_master(user):
        raise ApiError(403, SELF_CHANGE_DENIED)
    if rejected and not is_master:
        personal = [PERSONAL_CHANGE_LABELS[k] for k in rejected if k in PERSONAL_CHANGE_LABELS]
        if personal and len(personal) == len(rejected):
            raise ApiError(403, f"{', '.join(personal)}: raise a change request with a proof document; HR verifies it before it is updated.")
        raise ApiError(403, f"These fields can only be changed by HR: {', '.join(rejected)}.")

    incoming = {k: v for k, v in updates.items() if k in editable}
    # Salary is never edited directly: HR proposes a salary revision with an effective date and
    # Finance approves it (Payroll > Salary revisions); payroll applies it from that date.
    if "annualSalary" in incoming and incoming["annualSalary"] not in (None, "") and num(incoming["annualSalary"]) != emp.get("annualSalary"):
        raise ApiError(403, "Salary changes go through a salary revision: HR proposes it in Payroll and Finance approves it.")
    if not is_master:
        incoming = {k: v for k, v in incoming.items() if truthy(v)}

    errors: list = []
    clean: dict = {}
    for key in ("firstName", "lastName", "department", "designation", "joiningDate", "phone"):
        if key in incoming and not _text(incoming[key]):
            errors.append(f"{REQUIRED_FIELDS.get(key, key)} cannot be empty.")
    _validate_common(incoming, errors, clean)
    for key in ("currentAddress", "permanentAddress", "emergencyContact", "bankInfo"):
        if key in incoming:
            if incoming[key] is not None and not isinstance(incoming[key], dict):
                errors.append(f"{key} must be an object.")
            else:
                clean[key] = incoming[key]
    if "probationMonths" in incoming and incoming["probationMonths"] not in (None, ""):
        months = num(incoming["probationMonths"])
        if not is_finite_number(months) or months < 0 or months > 24:
            errors.append("Probation months must be between 0 and 24.")
        else:
            clean["probationMonths"] = int(months)

    # Unique identifiers (PAN / Aadhaar) must stay unique
    index = _identity_index(exclude_emp_id=emp_id)
    if clean.get("panNumber") and clean["panNumber"] in index["pans"]:
        errors.append("This PAN is already registered to another employee.")
    if clean.get("aadhaarNumber") and clean["aadhaarNumber"] in index["aadhaars"]:
        errors.append("This Aadhaar is already registered to another employee.")

    # Reporting manager: must exist and must not create a circular reporting line
    if "reportingManagerId" in incoming:
        mgr_id = _text(incoming["reportingManagerId"])
        if mgr_id:
            mgr = _resolve_manager(mgr_id)
            if not mgr:
                errors.append("Selected reporting manager was not found.")
            elif creates_reporting_cycle(emp_id, mgr["_id"]):
                errors.append(
                    "Circular reporting is not allowed: "
                    + ("an employee cannot report to themself." if mgr["_id"] == emp_id
                       else f"{mgr.get('firstName')} {mgr.get('lastName')} already reports (directly or indirectly) to {emp.get('firstName')} {emp.get('lastName')}.")
                )
            else:
                clean["reportingManagerId"] = mgr["_id"]
                clean["reportingManagerName"] = _manager_label(mgr)
        else:
            clean["reportingManagerId"] = None
            clean["reportingManagerName"] = None

    if errors:
        raise ApiError(400, errors[0] if len(errors) == 1 else "Please fix the highlighted fields.", errors=errors)

    # Statutory identifiers live under employee.statutory
    statutory_updates = {k: clean.pop(k) for k in STATUTORY_KEYS if k in clean}
    if statutory_updates:
        st = dict(emp.get("statutory") or {})
        st.update(statutory_updates)
        if "panNumber" in statutory_updates:
            st["panMasked"] = mask_pan(statutory_updates["panNumber"])
        if "aadhaarNumber" in statutory_updates:
            st["aadhaarMasked"] = mask_tail(statutory_updates["aadhaarNumber"])
        clean["statutory"] = st

    changes: list = []
    for field, new in clean.items():
        if field == "reportingManagerName":
            continue
        changes.extend(_flat_changes(field, emp.get(field), new))
    applied = {k: v for k, v in clean.items() if emp.get(k) != v}

    if not applied:
        return {"success": True, "employee": present_employee(user, emp), "changes": []}

    before = dict(emp)
    updated = db_store.update_employee(emp_id, applied)
    if emp.get("userId") and ("firstName" in applied or "lastName" in applied):
        db_store.update_user(emp["userId"], {k: applied[k] for k in ("firstName", "lastName") if k in applied})

    # Organisational moves made through the edit form keep their history like lifecycle actions
    actor_label = f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})"
    history = (
        ("department", "TRANSFER"), ("designation", "DESIGNATION_CHANGE"), ("reportingManagerName", "MANAGER_CHANGE"),
    )
    for field, event_type in history:
        if field in applied and before.get(field) != applied.get(field):
            db_store.create_lifecycle_event({
                "employeeId": emp_id,
                "employeeName": f"{updated.get('firstName')} {updated.get('lastName')}",
                "employeeCode": updated.get("employeeCode"),
                "department": updated.get("department"),
                "eventType": event_type,
                "effectiveDate": today_str(),
                "previousValue": before.get(field) or "—",
                "newValue": applied.get(field) or "—",
                "reason": "Updated from the employee record",
                "initiatedBy": actor_label,
                "approvalStatus": "APPROVED",
            })

    audit(user, "EMPLOYEE_UPDATED", "EMPLOYEE", "Employee", emp_id, {
        "employeeCode": emp.get("employeeCode"),
        "employeeName": f"{emp.get('firstName')} {emp.get('lastName')}",
        "updatedFields": sorted({c["field"].split(".")[0] for c in changes}),
        "changes": changes,
    })
    return {"success": True, "employee": present_employee(user, updated), "changes": changes}


@router.patch("/employees/{emp_id}/status")
async def update_employee_status(emp_id: str, request: Request, admin: dict = Depends(require_master_write)):
    body = await read_body(request)
    status = body.get("status")
    is_active = body.get("isActive")

    emp = db_store.get_employee_by_id(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    if emp["_id"] == admin.get("employeeId"):
        raise ApiError(403, SELF_CHANGE_DENIED)

    old_status = emp.get("status")
    user_before = db_store.find_user_by_id(emp.get("userId")) if emp.get("userId") else None
    updated = db_store.update_employee(emp_id, {"status": status or old_status})
    # A move to any inactive status also disables the login, even if isActive wasn't sent,
    # so a deactivated employee can no longer sign in.
    new_status = (updated.get("status") or "").upper()
    if new_status in ("TERMINATED", "EXITED", "INACTIVE", "ABSCONDED", "DEACTIVATED") and is_active is None:
        is_active = False
    if isinstance(is_active, bool) and emp.get("userId"):
        db_store.update_user(emp["userId"], {"isActive": is_active})

    changes = _flat_changes("status", old_status, updated.get("status"))
    if isinstance(is_active, bool) and user_before is not None:
        changes += _flat_changes("loginActive", user_before.get("isActive"), is_active)
    audit(admin, "EMPLOYEE_DEACTIVATED" if is_active is False else "EMPLOYEE_STATUS_CHANGED", "EMPLOYEE", "Employee", emp_id, {
        "employeeCode": emp.get("employeeCode"),
        "employeeName": f"{emp.get('firstName')} {emp.get('lastName')}",
        "changes": changes,
    })
    return {"success": True, "employee": present_employee(admin, updated)}


@router.patch("/employees/{emp_id}/probation")
async def update_probation(emp_id: str, request: Request, admin: dict = Depends(require_master_write)):
    body = await read_body(request)
    probation_months = body.get("probationMonths")
    probation_end_date = body.get("probationEndDate")
    status = body.get("status")

    emp = db_store.get_employee_by_id(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    if emp["_id"] == admin.get("employeeId"):
        raise ApiError(403, SELF_CHANGE_DENIED)

    updates: dict = {}
    if is_finite_number(probation_months):
        updates["probationMonths"] = max(1, probation_months)
        if not probation_end_date and emp.get("joiningDate"):
            updates["probationEndDate"] = add_months_date(emp["joiningDate"], updates["probationMonths"])
    if probation_end_date:
        updates["probationEndDate"] = probation_end_date
    if status:
        updates["status"] = status

    changes = [c for k, v in updates.items() for c in _flat_changes(k, emp.get(k), v)]
    updated = db_store.update_employee(emp_id, updates)
    audit(admin, "EMPLOYEE_PROBATION_ADJUSTED", "EMPLOYEE", "Employee", emp_id, {
        "employeeCode": emp.get("employeeCode"),
        "employeeName": f"{emp.get('firstName')} {emp.get('lastName')}",
        "changes": changes,
    })
    return {"success": True, "employee": present_employee(admin, updated)}


# --------------------------------------------------------- bank change (maker-checker)

def _hr_user_ids(exclude: tuple = ()) -> list:
    return [u["_id"] for u in db_store.users.values()
            if u.get("role") in MASTER_WRITE_ROLES and u.get("isActive", True) and u["_id"] not in exclude]


def _notify(user_ids, title: str, message: str) -> None:
    for i, uid in enumerate(user_ids):
        db_store.notifications.insert(0, {
            "_id": f"notif_bank_{now_iso()}_{i}_{uid}", "recipientUserId": uid, "title": title,
            "message": message, "type": "EMPLOYEE", "isRead": False, "createdAt": now_iso(),
        })


def check_bank_change(emp: dict, b: dict) -> dict:
    if (emp.get("pendingBankChange") or {}).get("status") == "PENDING":
        raise ApiError(409, "A bank change request is already waiting for HR verification.")
    errors = []
    bank_name, holder = _text(b.get("bankName")), _text(b.get("accountHolder"))
    account = re.sub(r"\s+", "", _text(b.get("accountNumber")))
    confirm = re.sub(r"\s+", "", _text(b.get("confirmAccountNumber")))
    ifsc = _text(b.get("ifsc")).upper()
    if not bank_name:
        errors.append("Bank name is required.")
    if not holder:
        errors.append("Account holder name is required.")
    if not re.fullmatch(r"\d{9,18}", account):
        errors.append("Account number must be 9 to 18 digits.")
    elif confirm and confirm != account:
        errors.append("The account numbers do not match.")
    if not IFSC_RE.match(ifsc):
        errors.append("IFSC must be 11 characters, e.g. HDFC0001234.")
    if errors:
        raise ApiError(400, errors[0] if len(errors) == 1 else "Please fix the highlighted fields.", errors=errors)
    return {"bankName": bank_name, "accountHolder": holder, "accountNumber": account, "ifsc": ifsc,
            "branch": _text(b.get("branch")) or None, "reason": _text(b.get("reason")) or None}


def save_bank_change(user: dict, emp: dict, fields: dict) -> None:
    pending = {**{k: v for k, v in fields.items() if v is not None}, "status": "PENDING", "requestedByUserId": user["_id"],
               "requestedByName": f"{user.get('firstName')} {user.get('lastName')}", "requestedAt": now_iso()}
    db_store.update_employee(emp["_id"], {"pendingBankChange": pending})
    audit(user, "BANK_CHANGE_REQUESTED", "EMPLOYEE", "Employee", emp["_id"], {
        "employeeCode": emp.get("employeeCode"),
        "changes": _flat_changes("bankInfo", emp.get("bankInfo") or {},
                                 {k: pending[k] for k in ("bankName", "accountHolder", "accountNumber", "ifsc")}),
    })


@router.post("/employees/{emp_id}/bank-change")
async def request_bank_change(emp_id: str, request: Request, user: dict = Depends(require_auth)):
    """An employee (or HR on their behalf) asks to change the salary bank account. Nothing changes
    for payroll until a different HR / admin user verifies it."""
    emp = db_store.get_employee_by_id(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    is_self = relation_to(user, emp) == "SELF"
    if not is_self and not can_write_master(user):
        raise ApiError(403, "You can only request a bank change for your own account.")
    save_bank_change(user, emp, check_bank_change(emp, await read_body(request)))
    _notify(_hr_user_ids(exclude=(user["_id"], emp.get("userId"))), "Bank change awaiting verification",
            f"{emp.get('firstName')} {emp.get('lastName')} ({emp.get('employeeCode')}) requested a salary account change.")
    return {"success": True, "message": "Bank change submitted. Payroll keeps using the current account until HR verifies it.",
            "employee": present_employee(user, db_store.get_employee_by_id(emp_id))}


@router.post("/employees/{emp_id}/bank-change/review")
async def review_bank_change(emp_id: str, request: Request, user: dict = Depends(require_master_write)):
    emp = db_store.get_employee_by_id(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    pending = emp.get("pendingBankChange") or {}
    if pending.get("status") != "PENDING":
        raise ApiError(400, "There is no bank change waiting for verification.")
    if relation_to(user, emp) == "SELF" or pending.get("requestedByUserId") == user["_id"]:
        raise ApiError(403, "Maker-checker: a bank change must be verified by someone other than the employee "
                            "and the person who raised it.")

    b = await read_body(request)
    decision, comment = b.get("decision"), _text(b.get("comment")) or None
    if decision not in ("APPROVED", "REJECTED"):
        raise ApiError(400, "Decision must be APPROVED or REJECTED.")
    if decision == "REJECTED" and not comment:
        raise ApiError(400, "Please give a reason for rejecting the bank change.")

    reviewed = {**pending, "status": decision, "reviewedByUserId": user["_id"],
                "reviewedByName": f"{user.get('firstName')} {user.get('lastName')}", "reviewedAt": now_iso()}
    if comment:
        reviewed["reviewComment"] = comment
    history = list(emp.get("bankChangeHistory") or [])
    history.append({**{k: v for k, v in reviewed.items() if k != "accountNumber"},
                    "accountNumberMasked": mask_tail(pending.get("accountNumber"))})
    updates = {"pendingBankChange": None, "bankChangeHistory": history}
    changes = []
    if decision == "APPROVED":
        new_bank = {k: pending.get(k) for k in ("bankName", "accountHolder", "accountNumber", "ifsc", "branch") if pending.get(k)}
        new_bank["accountNumberMasked"] = mask_tail(new_bank["accountNumber"])
        new_bank["verifiedBy"] = reviewed["reviewedByName"]
        new_bank["verifiedAt"] = reviewed["reviewedAt"]
        changes = _flat_changes("bankInfo", emp.get("bankInfo") or {}, new_bank)
        updates["bankInfo"] = new_bank
    db_store.update_employee(emp_id, updates)

    if emp.get("userId"):
        _notify([emp["userId"]], f"Bank change {decision.lower()}",
                "Your new salary account is verified and will be used from the next payroll." if decision == "APPROVED"
                else f"Your bank change request was rejected: {comment}")
    audit(user, f"BANK_CHANGE_{decision}", "EMPLOYEE", "Employee", emp_id, {
        "employeeCode": emp.get("employeeCode"), "requestedBy": pending.get("requestedByName"), "comment": comment,
        "changes": changes,
    })
    return {"success": True, "employee": present_employee(user, db_store.get_employee_by_id(emp_id))}


# ------------------------------------------------------------------ personal details change (with proof)

def _clean_personal_change(emp: dict, raw: dict) -> dict:
    """The requested values that differ from the record, validated."""
    out, errors = {}, []
    for key in PERSONAL_CHANGE_FIELDS:
        if key not in raw:
            continue
        val = raw[key]
        if key in ("currentAddress", "permanentAddress"):
            if not isinstance(val, dict):
                errors.append(f"{PERSONAL_CHANGE_LABELS[key]} must be an address.")
                continue
            val = {k: _text(val.get(k)) for k in ("line", "city", "state", "postalCode", "country") if _text(val.get(k))}
            if not val.get("line") or not val.get("city"):
                errors.append(f"{PERSONAL_CHANGE_LABELS[key]}: house / street and city are required.")
                continue
            if val.get("postalCode") and not re.fullmatch(r"\d{6}", val["postalCode"]):
                errors.append(f"{PERSONAL_CHANGE_LABELS[key]}: PIN code must be 6 digits.")
                continue
        elif key == "dob":
            try:
                d = date.fromisoformat(_text(val)[:10])
            except ValueError:
                errors.append("Date of birth must be a valid date.")
                continue
            age = (date.fromisoformat(today_str()) - d).days / 365.25
            if not 18 <= age <= 80:
                errors.append("Date of birth must make the employee between 18 and 80 years old.")
                continue
            val = d.isoformat()
        else:
            val = _text(val)
            if key != "middleName" and not val:
                errors.append(f"{PERSONAL_CHANGE_LABELS[key]} cannot be empty.")
                continue
        if (emp.get(key) or ("" if key == "middleName" else None)) != val:
            out[key] = val
    if errors:
        raise ApiError(400, errors[0] if len(errors) == 1 else "Please fix the highlighted fields.", errors=errors)
    return out


@router.post("/employees/{emp_id}/personal-change")
async def request_personal_change(emp_id: str, request: Request, user: dict = Depends(require_auth)):
    """The employee asks to change their name, date of birth or address, with a proof document
    (e.g. Aadhaar, passport, rent agreement, utility bill). Nothing changes until HR verifies it."""
    import json
    emp = db_store.get_employee_by_id(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    if relation_to(user, emp) != "SELF":
        raise ApiError(403, "You can only request changes to your own details. HR edits other employees' records directly.")
    if (emp.get("pendingPersonalChange") or {}).get("status") == "PENDING":
        raise ApiError(409, "You already have a change request waiting for HR. Wait for it to be verified or rejected.")
    body, files = await read_fields_and_files(request)
    try:
        raw = json.loads(body.get("changes") or "{}") if isinstance(body.get("changes"), str) else (body.get("changes") or {})
    except ValueError:
        raise ApiError(400, "Changes could not be read.")
    changes = _clean_personal_change(emp, raw if isinstance(raw, dict) else {})
    if not changes:
        raise ApiError(400, "Nothing to change: the new details are the same as your current ones.")
    uploads = [f for f in (files.get("proof") or []) if f is not None and (f.filename or "")]
    if not uploads:
        raise ApiError(400, "Attach a proof document (PDF, JPG or PNG), e.g. Aadhaar, passport, rent agreement or utility bill.")
    if len(uploads) > 3:
        raise ApiError(400, "Attach at most 3 proof documents.")
    proofs = []
    for f in uploads:
        ext = ("." + f.filename.rsplit(".", 1)[-1].lower()) if "." in f.filename else ""
        if ext not in PROOF_EXTENSIONS:
            raise ApiError(400, f"{f.filename}: proof must be a PDF, JPG or PNG file.")
        saved = await save_upload(f, DOCUMENTS, lower_ext=True)
        proofs.append({"fileName": f.filename, "storedFileName": saved["storedFileName"]})
    reason = _text(body.get("reason"))[:500]
    pending = {"status": "PENDING", "changes": changes, "previous": {k: emp.get(k) for k in changes}, "proofs": proofs,
               "reason": reason or None, "requestedByUserId": user["_id"],
               "requestedByName": f"{user.get('firstName')} {user.get('lastName')}", "requestedAt": now_iso()}
    db_store.update_employee(emp_id, {"pendingPersonalChange": pending})
    labels = ", ".join(PERSONAL_CHANGE_LABELS[k] for k in changes)
    _notify(_hr_user_ids(exclude=(user["_id"],)), "Personal details change to verify",
            f"{emp.get('firstName')} {emp.get('lastName')} ({emp.get('employeeCode')}) asked to change {labels}, with proof attached.")
    audit(user, "PERSONAL_CHANGE_REQUESTED", "EMPLOYEE", "Employee", emp_id,
          {"employeeCode": emp.get("employeeCode"), "fields": list(changes), "proofs": [p["fileName"] for p in proofs]})
    return {"success": True, "message": f"Request sent to HR ({labels}). Your record changes once HR verifies the proof.",
            "employee": present_employee(user, db_store.get_employee_by_id(emp_id))}


@router.get("/employees/{emp_id}/personal-change/proof/{index}")
async def personal_change_proof(emp_id: str, index: int, user: dict = Depends(require_auth)):
    emp = db_store.get_employee_by_id(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    if relation_to(user, emp) != "SELF" and not can_write_master(user):
        raise ApiError(403, "Access denied.")
    proofs = (emp.get("pendingPersonalChange") or {}).get("proofs") or []
    if not 0 <= index < len(proofs):
        raise ApiError(404, "Proof document not found.")
    resp = await stored_file_response(DOCUMENTS, proofs[index]["storedFileName"], proofs[index]["fileName"], inline=True)
    if not resp:
        raise ApiError(404, "The proof file is missing on the server.")
    return resp


@router.post("/employees/{emp_id}/personal-change/review")
async def review_personal_change(emp_id: str, request: Request, user: dict = Depends(require_master_write)):
    emp = db_store.get_employee_by_id(emp_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    pending = emp.get("pendingPersonalChange") or {}
    if pending.get("status") != "PENDING":
        raise ApiError(400, "There is no change request waiting for verification.")
    if relation_to(user, emp) == "SELF" or pending.get("requestedByUserId") == user["_id"]:
        raise ApiError(403, "Maker-checker: another HR user must verify your own change request.")
    b = await read_body(request)
    decision, comment = b.get("decision"), _text(b.get("comment")) or None
    if decision not in ("APPROVED", "REJECTED"):
        raise ApiError(400, "Decision must be APPROVED or REJECTED.")
    if decision == "REJECTED" and not comment:
        raise ApiError(400, "Give a reason for rejecting the request.")
    reviewed = {**pending, "status": decision, "reviewedByUserId": user["_id"],
                "reviewedByName": f"{user.get('firstName')} {user.get('lastName')}", "reviewedAt": now_iso(), "reviewComment": comment}
    updates = {"pendingPersonalChange": None, "personalChangeHistory": list(emp.get("personalChangeHistory") or []) + [reviewed]}
    changes = []
    if decision == "APPROVED":
        for key, new in pending.get("changes", {}).items():
            changes.extend(_flat_changes(key, emp.get(key), new))
            updates[key] = new
    db_store.update_employee(emp_id, updates)
    if emp.get("userId"):
        _notify([emp["userId"]], f"Personal details change {decision.lower()}",
                "HR verified your proof and updated your details." if decision == "APPROVED" else f"HR rejected your change request: {comment}")
    audit(user, f"PERSONAL_CHANGE_{decision}", "EMPLOYEE", "Employee", emp_id,
          {"employeeCode": emp.get("employeeCode"), "requestedBy": pending.get("requestedByName"), "comment": comment, "changes": changes})
    return {"success": True, "employee": present_employee(user, db_store.get_employee_by_id(emp_id))}

"""Bulk upload from Excel for the masters and transactions people otherwise enter one at a time.

GET  /api/bulk                    the uploads the signed-in user may use
GET  /api/bulk/{kind}/template    an .xlsx template (drop-downs, instructions, reference lists)
POST /api/bulk/{kind}             multipart: file (.xlsx / .csv), dryRun=true|false

Every row goes through the same checks as the single-record form (the check_* / save_* helpers
of each module). A dry run reports every row and saves nothing. A real upload saves the valid
rows, checking each one again just before it is saved, and reports the rest with their errors.
"""
import re
from dataclasses import dataclass
from typing import Callable, Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response

from app.auth.employee_access import MASTER_WRITE_ROLES, mask_pan, mask_tail, relation_to
from app.auth.role_sets import ModuleRoles
from app.auth.security import require_auth
from app.errors import ApiError
from app.routes.common import audit, read_fields_and_files
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import now_ms, today_str
from app.utils.spreadsheet import MAX_ROWS, XLSX, Column, build_template, read_rows
from app.utils.workflow import PAYROLL_INPUT_KINDS, my_employee_id, notify_roles

router = APIRouter()

INACTIVE = ("TERMINATED", "EXITED", "INACTIVE")


@dataclass
class Upload:
    kind: str
    title: str
    module: str
    columns: list
    roles: tuple = ()
    can: Optional[Callable[[dict], bool]] = None        # instead of roles
    check: Optional[Callable] = None                     # (user, values, ctx) -> fields; raises ApiError
    save: Optional[Callable] = None                      # (user, fields, ctx) -> short result text
    label: Callable = lambda v: ""                       # row -> what the row is about, for the results
    unique: Callable = lambda f: []                      # fields -> [(key, description)] unique within the file
    notes: tuple = ()
    lists: Callable = dict                               # -> {sheet: (headers, rows)} reference sheets
    after: Optional[Callable] = None                     # async (request, user, saved fields list) once a real upload is done
    max_rows: int = MAX_ROWS
    options: tuple = ()                                  # extra form switches: ((key, label, default),)
    context: Callable = dict                             # -> per-upload cache shared by check / save

    def allowed(self, user: dict) -> bool:
        if self.can:
            return self.can(user)
        # an upload changes data: a role list bound to a module needs write access there
        if isinstance(self.roles, ModuleRoles):
            return self.roles.allows(user.get("role"), "write")
        return user.get("role") in self.roles


REGISTRY: dict = {}


def register(spec: Upload) -> None:
    REGISTRY[spec.kind] = spec


def _spec(kind: str, user: dict) -> Upload:
    spec = REGISTRY.get(kind)
    if not spec:
        raise ApiError(404, "Unknown upload type.")
    if not spec.allowed(user):
        raise ApiError(403, f"You do not have permission to upload {spec.title.lower()}.")
    return spec


def _fail(err: ApiError) -> list:
    return list(err.body.get("errors") or [err.body.get("error") or "Invalid row."])


# ------------------------------------------------------------------ routes

@router.get("/bulk")
async def list_uploads(user: dict = Depends(require_auth)):
    return {"uploads": [{"kind": s.kind, "title": s.title, "module": s.module} for s in REGISTRY.values() if s.allowed(user) and s.save]}


@router.get("/bulk/{kind}/template")
async def template(kind: str, user: dict = Depends(require_auth)):
    spec = _spec(kind, user)
    body = build_template(spec.title, spec.columns, list(spec.notes), spec.lists(), spec.max_rows)
    name = f"{kind.replace('-', '_')}_template.xlsx"
    return Response(body, media_type=XLSX, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/bulk/{kind}")
async def upload(kind: str, request: Request, user: dict = Depends(require_auth)):
    spec = _spec(kind, user)
    if not spec.save:
        raise ApiError(405, "This template is uploaded from its own page.")
    fields, files = await read_fields_and_files(request)
    file = (files.get("file") or [None])[0]
    if not file:
        raise ApiError(400, "Choose the filled template to upload.")
    rows = read_rows(file.filename or "", await file.read(), spec.columns, max_rows=spec.max_rows)
    dry_run = str(fields.get("dryRun") or "").lower() in ("1", "true", "yes")
    flags = {key: str(fields.get(key) if fields.get(key) is not None else default).lower() in ("1", "true", "yes")
             for key, _, default in spec.options}

    ctx = {**spec.context(), **flags}
    seen: dict = {}
    for item in rows:
        item["label"] = spec.label({**item["values"], **{k: v for k, v in item["clean"].items() if v not in (None, "")}})
        if item["errors"]:
            continue
        try:
            item["fields"] = spec.check(user, item["clean"], ctx)
        except ApiError as err:
            item["errors"] = _fail(err)
            continue
        for key, what in spec.unique(item["fields"]):
            first = seen.setdefault((what, key), item["row"])
            if first != item["row"]:
                item["errors"].append(f"Same {what} as row {first} of this file.")

    saved = []
    if not dry_run:
        ctx = {**spec.context(), **flags}  # fresh: earlier checks may have cached state
        for item in rows:
            if item["errors"]:
                continue
            try:
                fields_now = spec.check(user, item["clean"], ctx)  # data may have changed since the check
                item["result"] = spec.save(user, fields_now, ctx)
                saved.append(fields_now)
            except ApiError as err:
                item["errors"] = _fail(err)
            except Exception as err:  # noqa: BLE001 - one bad row must not lose the report for the rest
                print(f"[bulk:{kind}] row {item['row']} failed:", repr(err))
                item["errors"] = ["This row could not be saved. Please try it again or add it from the form."]

    results = [{
        "row": i["row"], "label": i["label"], "values": i["values"], "errors": i["errors"],
        "status": "FAILED" if i["errors"] else ("VALID" if dry_run else "SAVED"),
        **({"result": i["result"]} if i.get("result") else {}),
    } for i in rows]
    failed = sum(1 for r in results if r["errors"])
    summary = {"total": len(rows), "valid": len(rows) - failed, "failed": failed, "saved": len(saved), "dryRun": dry_run}
    if not dry_run:
        if saved and spec.after:
            await spec.after(request, user, saved, ctx)
        audit(user, "BULK_UPLOAD", spec.module, "BulkUpload", f"bulk_{kind}_{now_ms()}",
              {"kind": kind, "fileName": file.filename, **summary})
    return {"kind": kind, "title": spec.title, "summary": summary, "results": results,
            "columns": [{"key": c.key, "header": c.header} for c in spec.columns]}


# ------------------------------------------------------------------ shared helpers

def _employees() -> list:
    return sorted(db_store.employees.values(), key=lambda e: (e.get("status") in INACTIVE, e.get("employeeCode") or ""))


def _employee_codes() -> list:
    return [e.get("employeeCode") for e in _employees()]


def _employee_list() -> dict:
    return {"Employees": (["Employee code", "Name", "Department", "Designation", "Status"],
                          [[e.get("employeeCode"), f"{e.get('firstName') or ''} {e.get('lastName') or ''}".strip(),
                            e.get("department"), e.get("designation"), e.get("status")] for e in _employees()])}


def _by_code(code: str) -> dict:
    wanted = (code or "").strip().upper()
    found = [e for e in db_store.employees.values() if (e.get("employeeCode") or "").upper() == wanted]
    if not found:
        raise ApiError(400, f'Employee code "{code}" was not found.')
    if len(found) > 1:
        raise ApiError(400, f"Employee code {wanted} belongs to {len(found)} employee records. Correct the employee master before uploading for this code.")
    return found[0]


def _name(emp: dict) -> str:
    return f"{emp.get('firstName') or ''} {emp.get('lastName') or ''}".strip()


def _who(v: dict) -> str:
    code = v.get("employeeCode") or ""
    emp = next((e for e in db_store.employees.values() if (e.get("employeeCode") or "").upper() == code.upper()), None) if code else None
    return f"{_name(emp)} ({emp.get('employeeCode')})" if emp else code


def _not_self(user: dict, emp: dict, what: str) -> None:
    if emp["_id"] == my_employee_id(user):
        raise ApiError(403, f"You cannot {what} for yourself. Another authorised user has to do it.")


def _active(emp: dict) -> None:
    if (emp.get("status") or "").upper() in INACTIVE:
        raise ApiError(400, f"{_name(emp)} is no longer active ({emp.get('status')}).")


def _money(n: Optional[float]) -> str:
    return f"₹{n:,.0f}" if n is not None else ""


EMP_CODE = Column("employeeCode", "Employee code", True, "id", "The employee's code, see the Employees sheet.", "RHA-001", _employee_codes, ("code", "emp code", "employee id"))


def _departments() -> list:
    return [d.get("name") for d in db_store.departments.values()]


def _locations() -> list:
    return [loc.get("name") for loc in db_store.locations.values()]


def _grades() -> list:
    return [g.get("code") for g in sorted(db_store.grades.values(), key=lambda g: g.get("rank") or 0)]


def _org_lists() -> dict:
    return {"Departments": (["Department", "Code", "Sub-departments"],
                            [[d.get("name"), d.get("code"), ", ".join(d.get("subdepartments") or [])] for d in db_store.departments.values()])}


# ------------------------------------------------------------------ employees

def _employees_spec() -> Upload:
    from app.routes import employees as E

    columns = [
        Column("employeeCode", "Employee code", type="id", hint="Optional. Leave blank for the next free code. Must not belong to anyone, past or present.", example="RHA-150"),
        Column("firstName", "First name", True, example="Asha"),
        Column("lastName", "Last name", True, example="Rao"),
        Column("workEmail", "Work email", hint="Optional; must not belong to anyone else.", example="asha.rao@company.com"),
        Column("personalEmail", "Personal email", hint="The setup link is sent here.", example="asha@gmail.com"),
        Column("phone", "Mobile", True, "id", "10 to 13 digits.", "9876543210"),
        Column("gender", "Gender", choices=("Female", "Male", "Other")),
        Column("dob", "Date of birth", type="date", example="1994-05-21"),
        Column("department", "Department", True, choices=_departments),
        Column("subdepartment", "Sub-department", hint="Must belong to the department."),
        Column("designation", "Designation", True, example="Software Engineer"),
        Column("grade", "Grade", choices=_grades),
        Column("reportingManagerCode", "Reporting manager code", type="id", hint="Employee code of the manager.", example="RHA-012"),
        Column("joiningDate", "Date of joining", True, "date", example="2026-04-01"),
        Column("employmentType", "Employment type", choices=E.EMPLOYMENT_TYPES, hint="Blank means FULL_TIME."),
        Column("location", "Location", choices=_locations, hint="Blank means the head office."),
        Column("annualSalary", "Annual CTC (₹)", type="number", example="900000"),
        Column("panNumber", "PAN", True, "id", "10 characters, ABCDE1234F.", "ABCDE1234F"),
        Column("aadhaarNumber", "Aadhaar", True, "id", "12 digits.", "234567890123"),
    ]

    def check(user, v, ctx):
        body = {k: v[k] for k in v if v[k] not in ("", None)}
        if body.get("subdepartment") and body.get("department"):
            dept = next((d for d in db_store.departments.values() if (d.get("name") or "").lower() == body["department"].lower()), None)
            if dept and body["subdepartment"].lower() not in [s.lower() for s in dept.get("subdepartments") or []]:
                raise ApiError(400, f'Sub-department "{body["subdepartment"]}" is not part of {dept.get("name")}.')
        clean, errors = E._validate_new(body, E._identity_index(), require_identity=True)
        if errors:
            raise ApiError(400, errors[0], errors=errors)
        return clean

    def save(user, clean, ctx):
        new_user, new_emp, _ = E._create_records(user, clean)
        from app.routes.benefits import auto_enroll
        auto_enroll(new_emp)
        audit(user, "EMPLOYEE_CREATED", "EMPLOYEE", "Employee", new_emp["_id"], {
            "employeeCode": new_emp["employeeCode"], "name": _name(new_emp), "department": new_emp.get("department"),
            "designation": new_emp.get("designation"), "source": "BULK_UPLOAD",
        })
        ctx.setdefault("created", []).append((new_user, new_emp))
        return f"Created as {new_emp['employeeCode']}"

    async def after(request, user, saved, ctx):
        if ctx.get("sendInvites"):
            import asyncio
            from app.routes.common import issue_invite
            await asyncio.gather(*(issue_invite(request, u, e, user, False) for u, e in ctx.get("created", [])))

    return Upload(
        "employees", "Employees", "EMPLOYEE", columns, roles=MASTER_WRITE_ROLES, check=check, save=save, after=after, max_rows=500,
        label=lambda v: f"{v.get('firstName') or ''} {v.get('lastName') or ''}".strip(),
        unique=lambda f: [(x, w) for x, w in ((f.get("employeeCode"), "employee code"), (f.get("workEmail"), "work email"), (f.get("panNumber"), "PAN"),
                                               (f.get("aadhaarNumber"), "Aadhaar")) if x],
        notes=("Employee code is optional: blank rows get the next free RHA-number. A code already used by any employee (including former ones) is refused.",
               "Departments, locations and grades must already exist (see the Departments sheet)."),
        lists=lambda: {**_org_lists(), **_employee_list()},
        options=(("sendInvites", "E-mail each new employee their account setup link", True),),
    )


def _employee_ids_spec() -> Upload:
    from app.routes import employees as E

    columns = [
        EMP_CODE,
        Column("panNumber", "PAN", type="id", example="ABCDE1234F"),
        Column("aadhaarNumber", "Aadhaar", type="id", example="234567890123"),
        Column("uanNumber", "UAN", type="id", hint="12 digits (PF).", example="100123456789"),
        Column("esiNumber", "ESI number", type="id", hint="10 or 17 digits.", example="3100123456"),
    ]

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        if relation_to(user, emp) == "SELF":
            raise ApiError(403, E.SELF_CHANGE_DENIED)
        given = {k: v[k] for k in ("panNumber", "aadhaarNumber", "uanNumber", "esiNumber") if v[k]}
        if not given:
            raise ApiError(400, "Fill at least one of PAN, Aadhaar, UAN or ESI number.")
        errors, clean = [], {}
        E._validate_common(given, errors, clean)
        if clean.get("uanNumber") and not re.fullmatch(r"\d{12}", clean["uanNumber"]):
            errors.append("UAN must be 12 digits.")
        if clean.get("esiNumber") and not re.fullmatch(r"\d{10}|\d{17}", clean["esiNumber"]):
            errors.append("ESI number must be 10 or 17 digits.")
        index = E._identity_index(exclude_emp_id=emp["_id"])
        if clean.get("panNumber") in index["pans"]:
            errors.append(f"PAN {mask_pan(clean['panNumber'])} is already registered to another employee.")
        if clean.get("aadhaarNumber") in index["aadhaars"]:
            errors.append(f"Aadhaar {mask_tail(clean['aadhaarNumber'])} is already registered to another employee.")
        for key, what in (("uanNumber", "UAN"), ("esiNumber", "ESI number")):
            if clean.get(key) and any((e.get("statutory") or {}).get(key) == clean[key] for e in db_store.employees.values() if e["_id"] != emp["_id"]):
                errors.append(f"This {what} is already registered to another employee.")
        if errors:
            raise ApiError(400, errors[0], errors=errors)
        return {"employeeId": emp["_id"], **{k: clean[k] for k in given}}

    def save(user, f, ctx):
        emp = db_store.employees[f["employeeId"]]
        old = dict(emp.get("statutory") or {})
        st = {**old, **{k: v for k, v in f.items() if k != "employeeId"}}
        if "panNumber" in f:
            st["panMasked"] = mask_pan(f["panNumber"])
        if "aadhaarNumber" in f:
            st["aadhaarMasked"] = mask_tail(f["aadhaarNumber"])
        db_store.update_employee(emp["_id"], {"statutory": st})
        changes = E._flat_changes("statutory", old, st)
        audit(user, "EMPLOYEE_UPDATED", "EMPLOYEE", "Employee", emp["_id"], {
            "employeeCode": emp.get("employeeCode"), "employeeName": _name(emp), "updatedFields": ["statutory"],
            "changes": changes, "source": "BULK_UPLOAD",
        })
        return "No change" if not changes else f"Updated {len([c for c in changes if not c['field'].endswith('Masked')])} field(s)"

    return Upload(
        "employee-ids", "Statutory IDs (PAN, Aadhaar, UAN, ESI)", "EMPLOYEE", columns, roles=MASTER_WRITE_ROLES, check=check, save=save,
        label=_who,
        unique=lambda f: [(f["employeeId"], "employee")] + [(f[k], w) for k, w in (("panNumber", "PAN"), ("aadhaarNumber", "Aadhaar"),
                                                                                    ("uanNumber", "UAN"), ("esiNumber", "ESI number")) if f.get(k)],
        notes=("Fill only the numbers you want to set or correct; a blank cell keeps what is on record.",
               "You cannot change your own record; another HR user has to."),
        lists=_employee_list,
    )


def _bank_spec() -> Upload:
    from app.routes import employees as E

    columns = [
        EMP_CODE,
        Column("bankName", "Bank name", True, example="HDFC Bank"),
        Column("accountHolder", "Account holder name", True, example="Asha Rao"),
        Column("accountNumber", "Account number", True, "id", "9 to 18 digits. Keep the cell formatted as Text.", "50100123456789"),
        Column("ifsc", "IFSC", True, "id", "11 characters.", "HDFC0001234"),
        Column("branch", "Branch", example="Baner, Pune"),
        Column("reason", "Reason", example="Salary account opened by the company"),
    ]

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        return {"employeeId": emp["_id"], **E.check_bank_change(emp, v)}

    def save(user, f, ctx):
        emp = db_store.employees[f["employeeId"]]
        E.save_bank_change(user, emp, {k: v for k, v in f.items() if k != "employeeId"})
        return "Waiting for verification"

    async def after(request, user, saved, ctx):
        E._notify(E._hr_user_ids(exclude=(user["_id"],)), "Bank changes awaiting verification",
                  f"{len(saved)} salary account change(s) were uploaded by {user.get('firstName')} {user.get('lastName')} and need verification.")

    return Upload(
        "employee-bank", "Salary bank accounts", "EMPLOYEE", columns, roles=MASTER_WRITE_ROLES, check=check, save=save, after=after,
        label=_who, unique=lambda f: [(f["employeeId"], "employee"), (f["accountNumber"], "account number")],
        notes=("Each row becomes a bank change request. Payroll keeps using the current account until a different HR user verifies it on the employee's profile.",
               "Account numbers must be typed into Text cells, otherwise Excel rounds long numbers."),
        lists=_employee_list,
    )


# ------------------------------------------------------------------ organisation

def _org_specs() -> list:
    from app.routes import organization as O

    def dept_check(user, v, ctx):
        head = _by_code(v["headCode"])["_id"] if v["headCode"] else None
        return O.check_department({**v, "headEmployeeId": head})

    def sub_check(user, v, ctx):
        dept = next((d for d in db_store.departments.values() if (d.get("name") or "").lower() == v["department"].lower()), None)
        if not dept:
            raise ApiError(400, f'Department "{v["department"]}" was not found.')
        if v["name"].lower() in [s.lower() for s in dept.get("subdepartments") or []]:
            raise ApiError(409, f'{dept.get("name")} already has a sub-department "{v["name"]}".')
        return {"departmentId": dept["_id"], "name": v["name"], "code": v["code"], "description": v["description"]}

    def desig_check(user, v, ctx):
        if v["subdepartment"]:
            dept = next((d for d in db_store.departments.values() if (d.get("name") or "").lower() == (v["department"] or "").lower()), None)
            if not dept or v["subdepartment"].lower() not in [s.lower() for s in dept.get("subdepartments") or []]:
                raise ApiError(400, f'Sub-department "{v["subdepartment"]}" is not part of department "{v["department"] or "(blank)"}".')
        return O.check_designation(v)

    def loc_check(user, v, ctx):
        errors = []
        if (v["country"] or "India").lower() == "india" and not re.fullmatch(r"[1-9]\d{5}", v["zipCode"]):
            errors.append("PIN code must be 6 digits.")
        if errors:
            raise ApiError(400, errors[0], errors=errors)
        return O.check_location({**v, "country": v["country"] or "India"})

    def grade_check(user, v, ctx):
        if v["rank"] is not None and not float(v["rank"]).is_integer():
            raise ApiError(400, "Rank must be a whole number.")
        return O.check_grade({**v, "rank": int(v["rank"]) if v["rank"] is not None else None})

    yes_no = lambda f, key: [("yes", "head office")] if f.get(key) else []  # noqa: E731
    return [
        Upload("departments", "Departments", "ORGANIZATION", [
            Column("name", "Department name", True, example="Finance & Accounts"),
            Column("code", "Code", True, example="FIN"),
            Column("headCode", "Head (employee code)", type="id", choices=_employee_codes),
            Column("description", "Description"),
        ], roles=MASTER_WRITE_ROLES, check=dept_check, save=lambda u, f, c: (O.save_department(u, f), "Created")[1],
            label=lambda v: v.get("name") or "", unique=lambda f: [(f["name"].lower(), "name"), (f["code"], "code")],
            lists=lambda: {**_org_lists(), **_employee_list()}),
        Upload("subdepartments", "Sub-departments", "ORGANIZATION", [
            Column("department", "Department", True, choices=_departments),
            Column("name", "Sub-department name", True, example="Payroll"),
            Column("code", "Code suffix", hint="Optional; the first three letters are used when blank.", example="PAY"),
            Column("description", "Description"),
        ], roles=MASTER_WRITE_ROLES, check=sub_check,
            save=lambda u, f, c: (O.save_subdepartment(u, db_store.departments[f["departmentId"]], f["name"], f["code"], f["description"]), "Created")[1],
            label=lambda v: f"{v.get('name') or ''} ({v.get('department') or ''})", unique=lambda f: [((f["departmentId"], f["name"].lower()), "sub-department")],
            lists=_org_lists),
        Upload("designations", "Designations", "ORGANIZATION", [
            Column("title", "Designation", True, example="Senior Accountant"),
            Column("code", "Code", hint="Optional; the first four letters are used when blank.", example="SACC"),
            Column("level", "Grade", hint="A grade code from Departments & Org > Grades. Blank means L2.", example="L3",
                   choices=lambda: _grades() or None),
            Column("department", "Department", choices=_departments),
            Column("subdepartment", "Sub-department"),
            Column("description", "Description"),
        ], roles=MASTER_WRITE_ROLES, check=desig_check, save=lambda u, f, c: (O.save_designation(u, f), "Created")[1],
            label=lambda v: v.get("title") or "", unique=lambda f: [(f["title"].lower(), "designation")], lists=_org_lists),
        Upload("locations", "Locations", "ORGANIZATION", [
            Column("name", "Location name", True, example="Mumbai Office"),
            Column("street", "Address"),
            Column("city", "City", True, example="Mumbai"),
            Column("state", "State", True, example="Maharashtra"),
            Column("country", "Country", hint="Blank means India.", example="India"),
            Column("zipCode", "PIN code", True, "id", example="400001"),
            Column("isHeadquarters", "Head office", type="yesno", hint="Only one location can be the head office."),
        ], roles=MASTER_WRITE_ROLES, check=loc_check, save=lambda u, f, c: (O.save_location(u, f), "Created")[1],
            label=lambda v: v.get("name") or "", unique=lambda f: [(f["name"].lower(), "location")] + yes_no(f, "isHeadquarters")),
        Upload("grades", "Grades", "ORGANIZATION", [
            Column("code", "Grade code", True, "id", "Letters, digits, - and _, up to 10 characters.", "M1"),
            Column("name", "Grade name", True, example="Manager"),
            Column("rank", "Rank", type="number", hint="Whole number; 1 is the most junior.", example="5"),
            Column("track", "Track", choices=lambda: list(O.GRADE_TRACKS)),
            Column("minCtc", "Minimum CTC (yearly)", type="number", hint="Rupees per year.", example="1400000"),
            Column("maxCtc", "Maximum CTC (yearly)", type="number", hint="Rupees per year.", example="2200000"),
            Column("description", "Description"),
        ], roles=MASTER_WRITE_ROLES, check=grade_check,
            save=lambda u, f, c: (O.save_grade(u, f), "Created")[1],
            label=lambda v: v.get("code") or "", unique=lambda f: [(f["code"], "grade code")]),
    ]


# ------------------------------------------------------------------ holidays

def _holiday_spec() -> Upload:
    from app.routes import policies as P

    def check(user, v, ctx):
        known = {n.lower(): n for n in _locations()}
        wanted = [x.strip() for x in re.split(r"[,;]", v["locations"]) if x.strip()]
        unknown = [x for x in wanted if x.lower() not in known]
        if unknown:
            raise ApiError(400, f"Unknown location(s): {', '.join(unknown)}.")
        return P.check_holiday({**v, "type": {"OPTIONAL": "RESTRICTED", "": "MANDATORY"}.get(v["type"], v["type"]), "locations": [known[x.lower()] for x in wanted]})

    return Upload(
        "holidays", "Holidays", "HOLIDAYS", [
            Column("name", "Holiday", True, example="Diwali"),
            Column("date", "Date", True, "date", example="2026-11-08"),
            Column("type", "Type", choices=("MANDATORY", "RESTRICTED", "OPTIONAL"), hint="Blank means MANDATORY. RESTRICTED and OPTIONAL both mean an optional holiday."),
            Column("locations", "Locations", hint="Blank for every location, or names separated by commas (see the Locations sheet).", example="Pune HQ, Mumbai Office"),
            Column("description", "Description"),
        ], roles=P.HOLIDAY_ADMINS, check=check,
        save=lambda u, f, c: (P.save_holiday(u, f), "Added")[1],
        label=lambda v: f"{v.get('name') or ''} {v.get('date') or ''}".strip(),
        unique=lambda f: [((f["date"], f["name"].lower(), tuple(sorted(f["locations"]))), "holiday")],
        lists=lambda: {"Locations": (["Location"], [[n] for n in _locations()])},
    )


# ------------------------------------------------------------------ assets

def _asset_spec() -> Upload:
    from app.routes import assets as A

    def check(user, v, ctx):
        return A.check_asset({**v, "type": v["type"].upper().replace(" ", "_"), "category": v["category"],
                              "depreciationMethod": v["depreciationMethod"] or "SLM"})

    return Upload(
        "assets", "Assets", "ASSETS", [
            Column("type", "Asset type", True, choices=A.TYPES),
            Column("name", "Name / model", True, example="Dell Latitude 5440"),
            Column("assetTag", "Asset tag", True, "id", "Must be unique.", "IT-LAP-0042"),
            Column("serialNumber", "Serial number", True, "id", example="5CD1234XYZ"),
            Column("vendor", "Vendor", example="Dell India"),
            Column("invoiceNumber", "Invoice number", type="id"),
            Column("cost", "Cost (₹)", True, "number", example="85000"),
            Column("purchaseDate", "Purchase date", True, "date", example="2026-04-15"),
            Column("category", "Category", hint="Optional grouping, e.g. IT or FURNITURE."),
            Column("depreciationMethod", "Depreciation method", choices=("SLM", "WDV"), hint="Blank means SLM (straight line)."),
            Column("usefulLifeYears", "Useful life (years)", type="number", hint="Blank uses the default for the type."),
            Column("wdvRate", "WDV rate %", type="number", hint="Only for WDV. Blank means 40."),
        ], roles=A.ASSET_CREATORS, check=check, save=lambda u, f, c: f"Recorded ({A.save_asset(u, f)['assetTag']})",
        label=lambda v: f"{v.get('assetTag') or ''} {v.get('name') or ''}".strip(),
        unique=lambda f: [(f["assetTag"].lower(), "asset tag"), (f["serialNumber"].lower(), "serial number")],
        notes=("Assets are recorded in stock. Allocate them to employees from the asset page or with the asset allocation upload.",),
    )


def _asset_allocation_spec() -> Upload:
    from app.routes import assets as A

    def by_tag(tag: str) -> dict:
        found = [a for a in modules_store.assets.values() if (a.get("assetTag") or "").lower() == (tag or "").strip().lower()]
        if not found:
            raise ApiError(400, f'Asset tag "{tag}" was not found.')
        return A._norm(found[0])

    def check(user, v, ctx):
        a, emp = by_tag(v["assetTag"]), _by_code(v["employeeCode"])
        req_id = None
        if v.get("useRequest") and v["useRequest"].strip().lower() in ("yes", "y", "true", "1"):
            open_reqs = sorted((r for r in modules_store.assetRequests.values() if r["employeeId"] == emp["_id"] and r["status"] == "PENDING_ISSUE"
                                and r["type"] == a.get("type")), key=lambda r: r["raisedAt"])
            if not open_reqs:
                raise ApiError(400, f"{_name(emp)} has no approved {str(a.get('type')).lower()} request waiting to be fulfilled.")
            req_id = open_reqs[0]["_id"]
        f = A.check_issue(user, a, emp["_id"], req_id, v.get("condition"))
        return {**f, "note": (v.get("note") or "").strip()[:300]}

    def stock() -> dict:
        rows = [[a.get("assetTag"), a.get("name"), a.get("type"), a.get("serialNumber")]
                for a in sorted(modules_store.assets.values(), key=lambda a: a.get("assetTag") or "") if A._norm(a).get("status") == "IN_STOCK"]
        reqs = [[(db_store.employees.get(r["employeeId"]) or {}).get("employeeCode"), r.get("employeeName"), r.get("type"), r.get("reason")]
                for r in modules_store.assetRequests.values() if r["status"] == "PENDING_ISSUE"]
        return {"Assets in stock": (["Asset tag", "Name", "Type", "Serial number"], rows),
                "Approved requests": (["Employee code", "Name", "Asset type", "Reason"], reqs), **_employee_list()}

    return Upload(
        "asset-allocations", "Asset allocation", "ASSETS", [
            Column("assetTag", "Asset tag", True, "id", "An asset that is in stock.", "IT-LAP-0042"),
            EMP_CODE,
            Column("condition", "Condition", choices=A.CONDITIONS, hint="Blank means GOOD."),
            Column("useRequest", "Against approved request", choices=("Yes", "No"),
                   hint="Yes closes the employee's oldest approved request for this asset type."),
            Column("note", "Note", hint="Shown in the asset history, e.g. accessories handed over."),
        ], roles=A.ASSET_ADMIN, check=check, save=lambda u, f, c: f"Allocated ({A.apply_issue(u, f, f['note'])['assetTag']})",
        label=lambda v: f"{v.get('assetTag') or ''} → {_who(v)}",
        unique=lambda f: [(f["asset"]["_id"], "asset tag"), *([(("request", f["request"]["_id"]), "approved request")] if f["request"] else [])],
        notes=("Each row allocates one asset in stock to one employee. The employee is asked to acknowledge receipt.",
               "You cannot allocate an asset to yourself.", "The 'Assets in stock' and 'Approved requests' sheets list what can be allocated."),
        lists=stock,
    )


# ------------------------------------------------------------------ leave

def _leave_spec() -> Upload:
    from app.routes import leave as L

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        _active(emp)
        return L.check_adjustment(user, emp["_id"], v)

    return Upload(
        "leave-balances", "Leave balance adjustments", "LEAVE", [
            EMP_CODE,
            Column("leaveType", "Leave type", True, choices=lambda: [t["code"] for t in L._types() if t.get("active", True) and t.get("paid", True)], hint="Code from the Leave types sheet."),
            Column("days", "Days", True, "number", "Positive to add, negative to reduce. Half days allowed.", "2.5"),
            Column("reason", "Reason", True, example="Opening balance from the old system"),
        ], roles=L.HR_ROLES, check=check,
        save=lambda u, f, c: f"{L.save_adjustment(u, f)['days']:+g} day(s)",
        label=_who, unique=lambda f: [((f["employeeId"], f["leaveType"]), "employee and leave type")],
        notes=("Use this for opening balances and corrections. Each row is added to the entitlement and the employee is notified.",
               "One row per employee and leave type; a balance cannot go below the leave already used.",
               "You cannot adjust your own balance."),
        lists=lambda: {"Leave types": (["Code", "Leave type"], [[t["code"], t["name"]] for t in L._types()]), **_employee_list()},
    )


# ------------------------------------------------------------------ payroll

def _kind_labels() -> dict:
    from app.routes.payroll import MANUAL_INPUT_KINDS
    return {PAYROLL_INPUT_KINDS[k][0]: k for k in MANUAL_INPUT_KINDS}


def _pay_input_spec() -> Upload:
    from app.routes import payroll as PR

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        f = PR.check_input(user, {"month": v["month"], "employeeId": emp["_id"], "kind": _kind_labels()[v["kind"]],
                                   "amount": v["amount"] if v["amount"] is not None else 0, "label": v["label"]})
        if any(r.get("employeeId") == f["employeeId"] and r.get("month") == f["month"] and r.get("kind") == f["kind"]
               and r.get("source") == "MANUAL" and r.get("status") != "CANCELLED" and abs((r.get("amount") or 0) - f["amount"]) < 0.005
               and (r.get("label") or "").lower() == f["label"].lower() for r in modules_store.payrollInputs.values()):
            raise ApiError(409, f"The same input is already added for {f['month']}. Change the description if this is a second payment.")
        return f

    return Upload(
        "pay-inputs", "Pay inputs", "PAYROLL", [
            EMP_CODE,
            Column("month", "Payroll month", True, "month", example="2026-12"),
            Column("kind", "Input type", True, choices=lambda: list(_kind_labels())),
            Column("amount", "Amount (₹)", True, "number", "Above zero; 0 is allowed only for the PT / ESI / TDS / LWF overrides.", "5000"),
            Column("label", "Description", hint="Shown on the payslip. Blank uses the input type.", example="Diwali bonus"),
        ], roles=PR.MAKER, check=check, save=lambda u, f, c: (PR.save_input(u, f), "Added")[1],
        label=_who, unique=lambda f: [((f["employeeId"], f["month"], f["kind"], f["label"].lower()), "employee, month, input type and description")],
        notes=("Inputs go into the payroll of that month; a month that is already locked is refused.",
               "Overrides replace the computed PT, ESI, TDS or LWF for that month.",
               "You cannot add inputs for yourself."),
        lists=_employee_list,
    )


def _pay_schedule_spec() -> Upload:
    from app.routes import pay_schedules as PS
    from app.utils.pay_schedules import SCHEDULE_KINDS

    def labels() -> dict:
        return {PAYROLL_INPUT_KINDS[k][0]: k for k in SCHEDULE_KINDS}

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        f = PS.check_schedule(user, {"employeeId": emp["_id"], "kind": labels()[v["kind"]], "amount": v["amount"],
                                     "startMonth": v["startMonth"], "endMonth": v["endMonth"], "label": v["label"], "notes": v["notes"]})
        if any(s["employeeId"] == f["employeeId"] and s["kind"] == f["kind"] and not s.get("stoppedFrom")
               and (s.get("label") or "").lower() == f["label"].lower() and s["startMonth"] == f["startMonth"]
               for s in modules_store.paySchedules.values()):
            raise ApiError(409, "The same schedule already exists for this employee. Change the description if this is a second one.")
        return f

    return Upload(
        "pay-schedules", "Scheduled deductions and payments", "PAYROLL", [
            EMP_CODE,
            Column("kind", "Type", True, choices=lambda: list(labels())),
            Column("amount", "Amount per month (₹)", True, "number", "Above zero; 0 is allowed only for the PT / ESI / TDS / LWF overrides.", "2500"),
            Column("startMonth", "From month", True, "month", example="2027-01"),
            Column("endMonth", "Till month", type="month", hint="The last month it runs, as YYYY-MM. Blank runs until it is stopped.", example="2027-12"),
            Column("label", "Description", hint="Shown on the payslip. Blank uses the type.", example="Laptop damage recovery"),
            Column("notes", "Notes", hint="Internal note, not shown to the employee."),
        ], roles=PS.MAKER, check=check, save=lambda u, f, c: (PS.save_schedule(u, f), "Scheduled")[1],
        label=_who, unique=lambda f: [((f["employeeId"], f["kind"], f["label"].lower(), f["startMonth"]), "employee, type, description and from month")],
        notes=("Each row repeats the amount every month from the from month to the till month (both included).",
               "Single months can be changed or skipped afterwards in Payroll > Pay inputs > Scheduled.",
               "A locked payroll month cannot be the from month. You cannot schedule inputs for yourself."),
        lists=_employee_list,
    )


def _revision_spec() -> Upload:
    from app.routes import payroll as PR
    from app.utils.salary_revisions import salary_for_month

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        _active(emp)
        f = PR.check_revision(user, emp["_id"], v["newAnnualSalary"], v["effectiveFrom"], v["reason"])
        if abs((salary_for_month(emp, f["effectiveFrom"][:7]) or 0) - f["newSalary"]) < 1:
            raise ApiError(400, "The new CTC is the same as the current CTC.")
        return f

    async def after(request, user, saved, ctx):
        notify_roles(PR.CHECKER, "Salary revisions awaiting approval", f"{len(saved)} salary revision(s) were uploaded and need approval.",
                     "PAYROLL", exclude_user_id=user["_id"])

    return Upload(
        "salary-revisions", "Salary revisions", "PAYROLL", [
            EMP_CODE,
            Column("newAnnualSalary", "New annual CTC (₹)", True, "number", example="1200000"),
            Column("effectiveFrom", "Effective from", True, "date", example="2027-04-01"),
            Column("reason", "Reason", True, example="Annual appraisal 2027"),
        ], roles=PR.MAKER, check=check, save=lambda u, f, c: (PR.save_revision(u, f), "Sent for approval")[1], after=after,
        label=_who, unique=lambda f: [(f["employeeId"], "employee")],
        notes=("Each row is a proposal. The new CTC applies only after a checker approves it in Payroll > Salary revisions; backdated revisions pay arrears.",
               "An employee can have only one revision waiting for approval.", "You cannot revise your own salary."),
        lists=_employee_list,
    )


def _loan_spec() -> Upload:
    from app.routes import finance as F

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        _active(emp)
        if v["startMonth"] and v["startMonth"] < today_str()[:7]:
            raise ApiError(400, "The first EMI month cannot be in the past.")
        if v["tenureMonths"] is not None and not float(v["tenureMonths"]).is_integer():
            raise ApiError(400, "Instalments must be a whole number of months.")
        f = F.check_loan(user, {"employeeId": emp["_id"], "principal": v["principal"], "tenureMonths": v["tenureMonths"],
                                "startMonth": v["startMonth"], "type": "ADVANCE" if v["type"] == "Advance" else "LOAN", "reason": v["reason"]})
        if any(l.get("employeeId") == f["employeeId"] and l.get("status") == "ACTIVE" and l.get("principal") == f["principal"]
               and l.get("startMonth") == f["startMonth"] for l in modules_store.loans.values()):
            raise ApiError(409, f"An active {f['type'].lower()} of the same amount starting {f['startMonth']} already exists.")
        return f

    return Upload(
        "loans", "Loans and salary advances", "FINANCE", [
            EMP_CODE,
            Column("type", "Type", True, choices=("Loan", "Advance")),
            Column("principal", "Amount (₹)", True, "number", example="60000"),
            Column("tenureMonths", "Instalments (months)", True, "number", "1 to 60.", "12"),
            Column("startMonth", "First EMI month", type="month", hint="Blank means this month; a locked month moves to the next one.", example="2027-01"),
            Column("reason", "Reason", example="Medical emergency"),
        ], roles=F.FINANCE, check=check,
        save=lambda u, f, c: (lambda loan: f"EMI {_money(loan['emi'])} from {loan['startMonth']}")(F.save_loan(u, f)),
        label=_who,
        notes=("EMIs are added to payroll automatically for each month of the tenure.", "You cannot sanction a loan to yourself."),
        lists=_employee_list,
    )


# ------------------------------------------------------------------ attendance

def _attendance_spec() -> Upload:
    from app.routes import attendance_mgmt as AM

    def context():
        return {"records": {(r.get("employeeId"), r.get("date")): r for r in db_store.attendanceRecords.values()}}

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        return AM.check_attendance_row(emp, {**v, "status": (v["status"] or "").upper().replace(" ", "_")})

    return Upload(
        "attendance", "Attendance", "ATTENDANCE", [
            EMP_CODE,
            Column("date", "Date", True, "date", example="2026-12-01"),
            Column("checkInTime", "Check-in", type="time", example="09:30"),
            Column("checkOutTime", "Check-out", type="time", example="18:30"),
            Column("status", "Status", choices=("PRESENT", "ABSENT", "HALF_DAY", "WORK_FROM_HOME"), hint="Blank means PRESENT."),
        ], roles=AM.ATT_HR, check=check, context=context, max_rows=5000,
        save=lambda u, f, c: ("Updated" if (f["employeeId"], f["date"]) in c["records"] else "Added", AM.save_attendance_row(u, f, c["records"]))[0],
        label=lambda v: f"{_who(v)} {v.get('date') or ''}".strip(),
        unique=lambda f: [((f["employeeId"], f["date"]), "employee and date")],
        notes=("One row per employee per day. An existing record for that day is replaced.",
               "Late marks and hours are worked out from the employee's shift. Locked months are refused."),
        lists=_employee_list,
    )


def _policy_list_spec(list_id: str) -> Upload:
    """Attendance exception / payroll on attendance: one Yes or No per employee."""
    from app.routes import attendance_mgmt as AM
    field, title = AM.POLICY_LISTS[list_id]
    header, hint, note = {
        "exempt": ("Exempted", "Yes: the employee does not follow the attendance policy (no late marks, no LOP or leave cut from attendance).",
                   "Exempted employees keep punching in and out, but late marks, missed punches and absences are not deducted from their leave or pay."),
        "payroll": ("Salary on attendance", "Yes: absent days, half days and late-mark deductions are loss of pay. No (the default): salary is not reduced for attendance.",
                    "Everyone starts at No. Only people set to Yes have absent days, half days and late marks sent to payroll as loss of pay."),
    }[list_id]

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        _active(emp)
        _not_self(user, emp, f"change the {title.lower()} setting")
        return {"employeeId": emp["_id"], "value": bool(v["value"])}

    def save(user, f, ctx):
        changed = AM.set_policy_flag(user, db_store.employees[f["employeeId"]], list_id, f["value"], "BULK_UPLOAD")
        return ("Set to Yes" if f["value"] else "Set to No") if changed else "No change"

    def employees():
        return {"Employees": (["Employee code", "Name", "Department", "Designation", f"{header} now"],
                              [[e.get("employeeCode"), _name(e), e.get("department"), e.get("designation"), "Yes" if e.get(field) else "No"]
                               for e in _employees() if (e.get("status") or "").upper() not in INACTIVE])}

    return Upload(
        f"attendance-{list_id}", title, "ATTENDANCE", [
            EMP_CODE,
            Column("value", header, True, "yesno", hint, "Yes"),
        ], roles=AM.ATT_HR, check=check, save=save, max_rows=5000,
        label=_who, unique=lambda f: [(f["employeeId"], "employee")],
        notes=("One row per employee. Employees not in the file keep their current setting.", note,
               "You cannot change your own setting; another HR user has to."),
        lists=employees,
    )


# ------------------------------------------------------------------ recruitment

def _job_choices() -> dict:
    jobs = [j for j in modules_store.jobOpenings.values() if j.get("status") == "OPEN"]
    titles = [j.get("title") for j in jobs]
    return {(j.get("title") if titles.count(j.get("title")) == 1 else f"{j.get('title')} [{j['_id']}]"): j["_id"] for j in jobs}


def _candidate_spec() -> Upload:
    from app.routes import recruitment as R

    def check(user, v, ctx):
        f = R.check_candidate({**v, "jobId": _job_choices().get(v["job"]), "experienceYears": v["experienceYears"] if v["experienceYears"] is not None else ""})
        dup = R._find_duplicate(f["email"], f["phone"])
        if dup:
            raise R._duplicate_error(dup)
        return f

    return Upload(
        "candidates", "Candidates", "RECRUITMENT", [
            Column("job", "Job", True, choices=lambda: list(_job_choices()), hint="An open job."),
            Column("fullName", "Candidate name", True, example="Rahul Mehta"),
            Column("email", "E-mail", True, example="rahul.mehta@example.com"),
            Column("phone", "Mobile", True, "id", "At least 10 digits.", "9822012345"),
            Column("experienceYears", "Experience (years)", type="number", example="4"),
            Column("currentCompany", "Current company"),
            Column("currentCtc", "Current CTC (₹)", type="number"),
            Column("noticePeriodDays", "Notice period (days)", type="number"),
            Column("notes", "Notes"),
        ], can=R._is_recruiter, check=check, save=lambda u, f, c: (R.save_candidate(u, f, "BULK_UPLOAD"), "Added to Applied")[1],
        label=lambda v: v.get("fullName") or "",
        unique=lambda f: [(f["email"], "e-mail"), (re.sub(r"\D", "", f["phone"])[-10:], "mobile")],
        notes=("Candidates start in the Applied stage. Attach résumés from the candidate's card afterwards.",
               "A candidate with the same e-mail or mobile as an existing one is refused as a duplicate."),
    )


# ------------------------------------------------------------------ performance

def _pms_specs() -> list:
    from app.routes import performance as PM
    from app.stores.pms_store import pms_store

    def kpi_check(user, v, ctx):
        pms_store.ensure_seeded()
        f = PM.check_kpi({**v, "direction": v["direction"].upper()})
        if any((k.get("department") or "").lower() == f["department"].lower() and (k.get("kpi") or "").lower() == f["kpi"].lower()
               for k in pms_store.pmsKpiLibrary.values()):
            raise ApiError(409, f'"{f["kpi"]}" is already in the library for {f["department"]}.')
        return f

    def comp_check(user, v, ctx):
        pms_store.ensure_seeded()
        f = PM.check_competency({**v, "appliesTo": "MANAGERS" if v["appliesTo"] == "Managers only" else "ALL"})
        if any((c.get("name") or "").lower() == f["name"].lower() for c in pms_store.pmsCompetencies.values()):
            raise ApiError(409, f'Competency "{f["name"]}" already exists.')
        return f

    return [
        Upload("kpi-library", "KPI library", "PERFORMANCE", [
            Column("department", "Department", True, choices=lambda: ["All", *_departments()], hint="All = every department."),
            Column("kra", "KRA", True, example="Business growth"),
            Column("kpi", "KPI", True, example="Gross sales"),
            Column("unit", "Unit", True, example="₹ Cr"),
            Column("direction", "Better when", True, choices=("Higher", "Lower")),
            Column("mandatory", "Mandatory", type="yesno"),
        ], roles=PM.HR_ROLE, check=kpi_check, save=lambda u, f, c: (PM.save_kpi(u, f), "Added")[1],
            label=lambda v: v.get("kpi") or "", unique=lambda f: [((f["department"].lower(), f["kpi"].lower()), "department and KPI")]),
        Upload("competencies", "Competencies", "PERFORMANCE", [
            Column("name", "Competency", True, example="Customer focus"),
            Column("description", "Description"),
            Column("appliesTo", "Applies to", choices=("Everyone", "Managers only"), hint="Blank means everyone."),
        ], roles=PM.HR_ROLE, check=comp_check, save=lambda u, f, c: (PM.save_competency(u, f), "Added")[1],
            label=lambda v: v.get("name") or "", unique=lambda f: [(f["name"].lower(), "competency")]),
    ]


# ----------------------------------------------------- manager-to-manager transfers

def _manager_transfer_spec() -> Upload:
    from app.auth.module_access import can_write
    from app.routes import manager_transfer as MT

    def check(user, v, ctx):
        emp = _by_code(v["employeeCode"])
        from_code = (v["fromManagerCode"] or "").strip()
        from_id = MT.NO_MANAGER if from_code.upper() == MT.NO_MANAGER else _by_code(from_code)["_id"]
        to_mgr = _by_code(v["toManagerCode"])
        MT.check_transfer(user, emp, to_mgr, from_id)
        reason = (v["reason"] or "").strip()
        if not reason:
            raise ApiError(400, "Reason is required.")
        return {"employeeId": emp["_id"], "toManagerId": to_mgr["_id"], "effectiveDate": MT.check_date(v["effectiveDate"]),
                "reason": reason, "notes": (v["notes"] or "").strip() or None}

    def save(user, f, ctx):
        batch = ctx.setdefault("batch", f"mgrxfer_{now_ms()}_upload")
        move = MT.apply_transfer(user, db_store.employees[f["employeeId"]], db_store.employees[f["toManagerId"]],
                                 f["effectiveDate"], f["reason"], f["notes"], batch)
        ctx.setdefault("moves", []).append(move)
        return f"Now reports to {move['toLabel']}"

    async def after(request, user, saved, ctx):
        if ctx.get("moves"):
            await MT.send_transfer_emails(user, ctx["moves"])

    def teams() -> dict:
        rows = []
        for e in _employees():
            if (e.get("status") or "").upper() in INACTIVE:
                continue
            mgr = db_store.employees.get(e.get("reportingManagerId") or "")
            rows.append([e.get("employeeCode"), _name(e), e.get("designation"),
                         (mgr or {}).get("employeeCode") or MT.NO_MANAGER, _name(mgr) if mgr else "(no manager)"])
        return {"Current managers": (["Employee code", "Name", "Designation", "Current manager code", "Current manager"], rows),
                **_employee_list()}

    return Upload("manager-transfers", "Manager-to-manager transfers", "LIFECYCLE", [
        Column("employeeCode", "Employee code", True, "id", "The employee who moves.", "RHA-042", choices=_employee_codes),
        Column("fromManagerCode", "Current manager code", True, "id",
               f"Who the employee reports to today (see the Current managers sheet). Write {MT.NO_MANAGER} if no one.", "RHA-015",
               choices=lambda: [*_employee_codes(), MT.NO_MANAGER]),
        Column("toManagerCode", "New manager code", True, "id", "Who the employee will report to.", "RHA-104", choices=_employee_codes),
        Column("effectiveDate", "Effective date", True, "date", example="2027-01-01"),
        Column("reason", "Reason", True, example="Team restructure"),
        Column("notes", "Notes"),
    ], can=lambda u: can_write(u, "core_hr"), check=check, save=save, after=after,
        label=lambda v: f"{_who(v)} → {v.get('toManagerCode') or ''}",
        unique=lambda f: [(f["employeeId"], "employee")],
        notes=("Each row moves one employee from their current manager to a new one.",
               "The current manager must match who the employee reports to today, so an old sheet cannot undo a later change.",
               "A move that would make a manager report to their own team member is refused.",
               "Each employee, and each old and new manager, is e-mailed once the upload is saved."),
        lists=teams)


for _spec_item in (_employees_spec(), _employee_ids_spec(), _bank_spec(), *_org_specs(), _holiday_spec(), _asset_spec(), _asset_allocation_spec(), _leave_spec(),
                   _pay_input_spec(), _revision_spec(), _loan_spec(), _attendance_spec(), _policy_list_spec("exempt"), _policy_list_spec("payroll"), _candidate_spec(), *_pms_specs(), _manager_transfer_spec(), _pay_schedule_spec()):
    register(_spec_item)


# Bank statements are uploaded on the reconciliation screen (finance.bank_recon); only the template is here.
def _bank_statement_spec() -> Upload:
    from app.routes import finance as F
    return Upload("bank-statement", "Salary bank statement", "FINANCE", F.BANK_STATEMENT_COLUMNS, roles=F.ACCOUNTS, max_rows=F.MAX_STATEMENT_ROWS,
                  notes=("One row per salary credit, as reported by the bank. Upload it from Finance > Bank reconciliation for the salary month.",
                         "Other columns of the bank's file (date, narration, ...) may stay; they are ignored."))


register(_bank_statement_spec())

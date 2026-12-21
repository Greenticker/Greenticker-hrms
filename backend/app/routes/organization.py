import re
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Request, UploadFile
from fastapi.responses import JSONResponse

from app.auth.employee_access import MASTER_WRITE_ROLES
from app.auth.security import require_auth, require_role
from app.errors import ApiError
from app.routes.common import LOGOS, audit, read_body, save_upload
from app.services.mailer import send_mail
from app.stores.db_store import db_store
from app.utils.jsutil import js_str, now_iso, now_ms, rand_base36, truthy
from app.auth.module_access import module_guard
from app.auth.role_sets import fixed

router = APIRouter()
require_role = module_guard("core_hr")  # role lists here follow the module's settings in Admin > Roles

# Org masters (departments, sub-departments, designations, locations, grades)
require_org_write = require_role(MASTER_WRITE_ROLES)


def _encode_uri_component(value: str) -> str:
    return quote(value, safe="-_.!~*'()")


def _subdept_id(dept_id: str, name: str) -> str:
    slug = re.sub(r"\s+", "_", name.lower())  # outside the f-string: Python < 3.12 rejects backslashes there
    return f"subdept_{dept_id}_{_encode_uri_component(slug)}"


# -------------------------------------------------------------- departments

@router.get("/departments")
async def list_departments(_: dict = Depends(require_auth)):
    employees = list(db_store.employees.values())
    out = []
    for d in db_store.departments.values():
        name = (d.get("name") or "").lower()
        count = sum(
            1 for e in employees
            if name in (e.get("department") or "").lower() or (e.get("department") or "").lower() in name
        )
        out.append({**d, "memberCount": count})
    return {"departments": out}


def check_department(body: dict) -> dict:
    name, code = js_str(body.get("name") or "").strip(), js_str(body.get("code") or "").strip().upper()
    head_employee_id = body.get("headEmployeeId")
    if not name or not code:
        raise ApiError(400, "Name and code are required.")
    for d in db_store.departments.values():
        if (d.get("name") or "").strip().lower() == name.lower():
            raise ApiError(409, f'Department "{name}" already exists.')
        if (d.get("code") or "").strip().upper() == code:
            raise ApiError(409, f'Department code "{code}" is already used by {d.get("name")}.')

    head_name = None
    if head_employee_id:
        head = db_store.get_employee_by_id(head_employee_id)
        if head:
            head_name = f"{head.get('firstName')} {head.get('lastName')}"

    return {
        "name": name,
        "code": code,
        "headEmployeeId": head_employee_id,
        "headName": head_name,
        "description": body.get("description") or "",
    }


def save_department(user: dict, fields: dict) -> dict:
    dept_id = f"dept_{now_ms()}_{rand_base36(4)}"
    dept = {"_id": dept_id, **{k: v for k, v in fields.items() if v is not None}, "createdAt": now_iso()}
    db_store.departments[dept_id] = dept
    audit(user, "DEPARTMENT_CREATED", "ORGANIZATION", "Department", dept_id, {"name": dept["name"], "code": dept["code"]})
    return dept


@router.post("/departments")
async def create_department(request: Request, user: dict = Depends(require_org_write)):
    dept = save_department(user, check_department(await read_body(request)))
    return JSONResponse({"success": True, "department": dept}, status_code=201)


@router.get("/subdepartments")
async def list_subdepartments(_: dict = Depends(require_auth)):
    employees = list(db_store.employees.values())
    out = []
    for dept in db_store.departments.values():
        for sub_name in dept.get("subdepartments") or []:
            low = sub_name.lower()
            count = sum(
                1 for e in employees
                if (e.get("subdepartment") and e["subdepartment"].lower() == low)
                or (
                    e.get("department")
                    and e["department"].lower() == (dept.get("name") or "").lower()
                    and (e.get("subdepartment") or "").lower() == low
                )
            )
            suffix = re.sub(r"[^A-Za-z0-9]", "", sub_name)[:3].upper()
            out.append({
                "_id": _subdept_id(dept["_id"], sub_name),
                "name": sub_name,
                "code": f"{dept.get('code')}-{suffix}",
                "departmentId": dept["_id"],
                "departmentName": dept.get("name"),
                "description": f"Subdepartment of {dept.get('name')}",
                "memberCount": count,
            })
    return {"subdepartments": out}


def save_subdepartment(user: dict, target: dict, clean_name: str, code=None, description=None) -> dict:
    if not target.get("subdepartments"):
        target["subdepartments"] = []
    if clean_name not in target["subdepartments"]:
        target["subdepartments"].append(clean_name)

    suffix = js_str(code or re.sub(r"[^A-Za-z0-9]", "", clean_name)[:3]).upper()
    new_sub = {
        "_id": _subdept_id(target["_id"], clean_name),
        "name": clean_name,
        "code": f"{target.get('code')}-{suffix}",
        "departmentId": target["_id"],
        "departmentName": target.get("name"),
        "description": description or f"Subdepartment of {target.get('name')}",
        "memberCount": 0,
    }
    audit(user, "SUBDEPARTMENT_CREATED", "ORGANIZATION", "Subdepartment", new_sub["_id"], {
        "name": clean_name, "department": target.get("name"),
    })
    return new_sub


@router.post("/subdepartments")
async def create_subdepartment(request: Request, user: dict = Depends(require_org_write)):
    body = await read_body(request)
    name = body.get("name")
    department_name = body.get("departmentName")
    department_id = body.get("departmentId")
    if not truthy(name) or (not truthy(department_name) and not truthy(department_id)):
        raise ApiError(400, "Subdepartment name and parent department are required.")

    clean_name = js_str(name).strip()
    target = db_store.departments.get(department_id) if department_id else None
    if not target and department_name:
        wanted = js_str(department_name).strip().lower()
        target = next((d for d in db_store.departments.values() if (d.get("name") or "").lower() == wanted), None)
    if not target:
        # If not found, attach to the first department
        target = next(iter(db_store.departments.values()), None)
    if not target:
        raise ApiError(404, "Parent department not found.")

    new_sub = save_subdepartment(user, target, clean_name, body.get("code"), body.get("description"))
    return JSONResponse({"success": True, "subdepartment": new_sub}, status_code=201)


# ------------------------------------------------------------- designations

@router.get("/designations")
async def list_designations(_: dict = Depends(require_auth)):
    employees = list(db_store.employees.values())
    return {
        "designations": [
            {**d, "memberCount": sum(1 for e in employees if e.get("designation") == d.get("title"))}
            for d in db_store.designations.values()
        ]
    }


def _designation_level(level) -> str:
    """A designation's level is a grade code. With a grade master, it must be one of its codes."""
    code = grade_code_of(level) or "L2"
    codes = [g.get("code") for g in db_store.grades.values()]
    if codes and code not in codes:
        raise ApiError(400, f'Grade "{code}" does not exist. Use one of: {", ".join(sorted(codes))}.')
    return code


def check_designation(body: dict) -> dict:
    title = body.get("title")
    if not truthy(title):
        raise ApiError(400, "Designation title is required.")
    wanted = js_str(title).strip().lower()
    if any((d.get("title") or "").strip().lower() == wanted and d.get("status") != "ENDED" for d in db_store.designations.values()):
        raise ApiError(409, f'Designation "{js_str(title).strip()}" already exists.')
    code, level, department = body.get("code"), body.get("level"), body.get("department")
    subdepartment = body.get("subdepartment")
    clean_title = js_str(title).strip()

    dept_text = js_str(department).strip() if department else "General Assignment"
    subdept_text = js_str(subdepartment).strip() if subdepartment else ""
    return {
        "title": clean_title,
        "code": js_str(code).strip().upper() if code else clean_title[:4].upper(),
        "level": _designation_level(level),
        "departmentName": dept_text,
        "department": dept_text,
        "subdepartment": subdept_text,
        "description": body.get("description") or "",
    }


def save_designation(user: dict, fields: dict) -> dict:
    desig_id = f"desig_{now_ms()}_{rand_base36(4)}"
    desig = {"_id": desig_id, **fields, "status": "ACTIVE", "memberCount": 0, "createdAt": now_iso()}
    db_store.designations[desig_id] = desig
    audit(user, "DESIGNATION_CREATED", "ORGANIZATION", "Designation", desig_id, {"title": desig["title"], "code": desig["code"]})
    return desig


@router.post("/designations")
async def create_designation(request: Request, user: dict = Depends(require_org_write)):
    desig = save_designation(user, check_designation(await read_body(request)))
    return JSONResponse({"success": True, "designation": desig}, status_code=201)


@router.post("/designations/{desig_id}/end")
async def end_designation(desig_id: str, request: Request, user: dict = Depends(require_org_write)):
    body = await read_body(request)
    desig = db_store.designations.get(desig_id)
    if not desig:
        raise ApiError(404, "Designation record not found.")

    end_reason = body.get("endReason")
    desig["status"] = "ENDED"
    desig["endedAt"] = now_iso()
    desig["endedBy"] = f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})"
    desig["endReason"] = js_str(end_reason).strip() if end_reason else "Designation ended/retired by HR or Admin"

    audit(user, "DESIGNATION_ENDED", "ORGANIZATION", "Designation", desig_id, {
        "title": desig.get("title"),
        "endedAt": desig["endedAt"],
        "endedBy": desig["endedBy"],
        "endReason": desig["endReason"],
    })
    return {
        "success": True,
        "designation": desig,
        "message": f'Designation "{desig.get("title")}" ended and moved to historical records.',
    }


# ---------------------------------------------------------------- locations

@router.get("/locations")
async def list_locations(_: dict = Depends(require_auth)):
    return {"locations": list(db_store.locations.values())}


def check_location(body: dict) -> dict:
    if not truthy(body.get("name")):
        raise ApiError(400, "Location name is required.")
    loc_name = js_str(body["name"]).strip()
    if any((loc.get("name") or "").strip().lower() == loc_name.lower() for loc in db_store.locations.values()):
        raise ApiError(409, f'Location "{loc_name}" already exists.')
    return {
        "name": loc_name,
        "street": body.get("street") or "",
        "city": body.get("city") or "Pune",
        "state": body.get("state") or "Maharashtra",
        "country": body.get("country") or "India",
        "zipCode": body.get("zipCode") or "411004",
        "departments": [js_str(d).strip() for d in (body.get("departments") or []) if truthy(d)],
        "subdepartments": [js_str(s).strip() for s in (body.get("subdepartments") or []) if truthy(s)],
        "isHeadquarters": truthy(body.get("isHeadquarters")),
    }


def save_location(user: dict, fields: dict) -> dict:
    loc_id = f"loc_{now_ms()}_{rand_base36(4)}"
    new_loc = {"_id": loc_id, **fields}
    if new_loc["isHeadquarters"]:
        for loc in db_store.locations.values():
            loc["isHeadquarters"] = False
    db_store.locations[loc_id] = new_loc
    audit(user, "LOCATION_CREATED", "ORGANIZATION", "Location", loc_id, {"name": new_loc["name"], "city": new_loc["city"]})
    return new_loc


@router.post("/locations")
async def create_location(request: Request, user: dict = Depends(require_org_write)):
    return JSONResponse({"location": save_location(user, check_location(await read_body(request)))}, status_code=201)


# ------------------------------------------------------------------- grades

GRADE_TRACKS = ("Individual Contributor", "Management", "Leadership")


def grade_code_of(value) -> str:
    """'L5 - Lead' or 'l5' -> 'L5': the grade code at the start of a designation level."""
    return js_str(value or "").strip().split(" ")[0].upper()


def _annual_salary(emp: dict) -> Optional[float]:
    try:
        return float(emp.get("annualSalary")) if emp.get("annualSalary") not in (None, "") else None
    except (TypeError, ValueError):
        return None


@router.get("/grades")
async def list_grades(_: dict = Depends(require_auth)):
    employees = [e for e in db_store.employees.values() if e.get("status") not in ("EXITED", "TERMINATED")]
    designations = [d for d in db_store.designations.values() if d.get("status") != "ENDED"]
    out = []
    for g in sorted(db_store.grades.values(), key=lambda g: (g.get("rank") or 0, g.get("code") or "")):
        members = [e for e in employees if (e.get("grade") or "").upper() == g.get("code")]
        lo, hi = g.get("minCtc"), g.get("maxCtc")
        outside = [e for e in members if (s := _annual_salary(e)) is not None
                   and ((lo is not None and s < lo) or (hi is not None and s > hi))]
        out.append({**g, "memberCount": len(members),
                    "designations": sorted(d.get("title") for d in designations if grade_code_of(d.get("level")) == g.get("code")),
                    "outsideBand": [f"{e.get('firstName')} {e.get('lastName')}".strip() for e in outside]})
    return {"grades": out, "tracks": list(GRADE_TRACKS)}


def _money(body: dict, key: str, label: str):
    v = body.get(key)
    if v in (None, ""):
        return None
    try:
        v = float(js_str(v).replace(",", "").replace("\u20b9", "").strip())
    except ValueError:
        raise ApiError(400, f"{label} must be an amount in rupees.")
    if v < 0:
        raise ApiError(400, f"{label} cannot be negative.")
    return int(v) if v.is_integer() else v


def check_grade(body: dict, existing: Optional[dict] = None) -> dict:
    """Validate a grade. When editing (existing given) the code cannot change: employees refer to it."""
    code = existing["code"] if existing else js_str(body.get("code") or "").strip().upper()
    name = js_str(body.get("name") or "").strip()
    if not code or not name:
        raise ApiError(400, "Grade code and name are required.")
    if not re.match(r"^[A-Z0-9][A-Z0-9_-]{0,9}$", code):
        raise ApiError(400, "Grade code may only use letters, digits, - and _ (max 10 characters), e.g. L3 or M1.")
    if not existing and any(g.get("code") == code for g in db_store.grades.values()):
        raise ApiError(409, f'Grade "{code}" already exists.')
    if any((g.get("name") or "").strip().lower() == name.lower() and g is not existing for g in db_store.grades.values()):
        raise ApiError(409, f'Another grade is already called "{name}".')
    rank = body.get("rank")
    try:
        rank = int(rank) if rank not in (None, "") else (existing or {}).get("rank") or len(db_store.grades) + 1
    except (TypeError, ValueError):
        raise ApiError(400, "Rank must be a whole number.")
    if rank < 1:
        raise ApiError(400, "Rank must be 1 or more (1 is the most junior).")
    track = js_str(body.get("track") or "").strip()
    if track:
        track = next((t for t in GRADE_TRACKS if t.lower() == track.lower()), None)
        if not track:
            raise ApiError(400, f"Track must be one of: {', '.join(GRADE_TRACKS)}.")
    lo, hi = _money(body, "minCtc", "Minimum CTC"), _money(body, "maxCtc", "Maximum CTC")
    if lo is not None and hi is not None and lo > hi:
        raise ApiError(400, "Minimum CTC cannot be more than the maximum CTC.")
    return {"code": code, "name": name, "rank": rank, "track": track or None, "minCtc": lo, "maxCtc": hi,
            "description": js_str(body.get("description") or "").strip()}


def save_grade(user: dict, fields: dict) -> dict:
    grade_id = f"grade_{now_ms()}_{rand_base36(4)}"
    grade = {"_id": grade_id, **fields, "createdAt": now_iso(),
             "createdBy": f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})"}
    db_store.grades[grade_id] = grade
    audit(user, "GRADE_CREATED", "ORGANIZATION", "Grade", grade_id, {"code": grade["code"], "name": grade["name"]})
    return grade


@router.post("/grades")
async def create_grade(request: Request, user: dict = Depends(require_org_write)):
    grade = save_grade(user, check_grade(await read_body(request)))
    return JSONResponse({"success": True, "grade": grade}, status_code=201)


@router.put("/grades/{grade_id}")
async def update_grade(grade_id: str, request: Request, user: dict = Depends(require_org_write)):
    grade = db_store.grades.get(grade_id)
    if not grade:
        raise ApiError(404, "Grade not found.")
    fields = check_grade(await read_body(request), existing=grade)
    changed = {k: {"from": grade.get(k), "to": v} for k, v in fields.items() if grade.get(k) != v}
    updated = {**grade, **fields, "updatedAt": now_iso(),
               "updatedBy": f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})"}
    db_store.grades[grade_id] = updated  # assign a new dict so the change is persisted
    audit(user, "GRADE_UPDATED", "ORGANIZATION", "Grade", grade_id, {"code": updated["code"], "changes": changed})
    return {"success": True, "grade": updated}


@router.delete("/grades/{grade_id}")
async def delete_grade(grade_id: str, user: dict = Depends(require_org_write)):
    grade = db_store.grades.get(grade_id)
    if not grade:
        raise ApiError(404, "Grade not found.")
    code = grade["code"]
    people = sum(1 for e in db_store.employees.values() if (e.get("grade") or "").upper() == code)
    titles = [d.get("title") for d in db_store.designations.values() if d.get("status") != "ENDED" and grade_code_of(d.get("level")) == code]
    if people or titles:
        parts = ([f"{people} employee(s)"] if people else []) + ([f"designation(s) {', '.join(titles)}"] if titles else [])
        raise ApiError(409, f'Grade {code} is still used by {" and ".join(parts)}. Move them to another grade first.')
    del db_store.grades[grade_id]
    audit(user, "GRADE_DELETED", "ORGANIZATION", "Grade", grade_id, {"code": code, "name": grade.get("name")})
    return {"success": True}


# ----------------------------------------------------------------- hierarchy

@router.get("/organization/hierarchy")
async def hierarchy(_: dict = Depends(require_auth)):
    employees = list(db_store.employees.values())
    ids = {e["_id"] for e in employees}

    def has_manager(e: dict) -> bool:
        mgr = e.get("reportingManagerId")
        return bool(mgr) and mgr in ids and mgr != e["_id"]

    # Top of the tree: the Chief Executive, else the first person without a valid manager.
    ceo = next((e for e in employees if "Chief Executive" in (e.get("designation") or "")), None) or next(
        (e for e in employees if not has_manager(e)), None
    )

    placed: set = set()

    def build(emp: dict, seen: frozenset) -> dict:
        seen = seen | {emp["_id"]}
        placed.add(emp["_id"])
        reports = [e for e in employees if e.get("reportingManagerId") == emp["_id"] and e["_id"] not in seen]
        first, last = (emp.get("firstName") or "").strip(), (emp.get("lastName") or "").strip()
        return {
            "employeeId": emp["_id"],
            "employeeCode": emp.get("employeeCode"),
            "name": f"{first} {last}".strip(),
            "designation": emp.get("designation"),
            "department": emp.get("department"),
            "status": emp.get("status"),
            "avatarInitials": (first[:1] + last[:1]).upper() or "?",
            "reports": [build(r, seen) for r in reports],
        }

    tree = build(ceo, frozenset()) if ceo else None

    # Everyone not reachable from the top (no manager set, manager record missing, or a
    # reporting loop) is returned separately so the chart can still show them.
    unassigned = []
    for e in employees:
        if e["_id"] in placed:
            continue
        if has_manager(e) and e["reportingManagerId"] not in placed:
            # Will be picked up under their own (also unplaced) manager below, unless in a loop.
            continue
        unassigned.append(build(e, frozenset()))
    # Anything still missing is part of a reporting loop.
    for e in employees:
        if e["_id"] not in placed:
            unassigned.append(build(e, frozenset()))

    return {"hierarchy": tree, "unassigned": unassigned}


# ------------------------------------------------------- organisation profile

@router.get("/organization/profile")
async def get_profile(user: dict = Depends(require_auth)):
    org = db_store.organizations.get(user.get("organizationId"))
    if not org:
        raise ApiError(404, "Organization not found.")
    return {"organization": org}


@router.put("/organization/profile")
async def update_profile(request: Request, user: dict = Depends(require_role(fixed("ADMIN")))):
    org = db_store.organizations.get(user.get("organizationId"))
    if not org:
        raise ApiError(404, "Organization not found.")
    body = await read_body(request)
    tax_ids = {}
    for key, label, pattern in (("pan", "Company PAN", r"[A-Z]{5}[0-9]{4}[A-Z]"), ("tan", "Company TAN", r"[A-Z]{4}[0-9]{5}[A-Z]")):
        if key in body:
            tax_ids[key] = js_str(body[key] or "").strip().upper()
            if tax_ids[key] and not re.fullmatch(pattern, tax_ids[key]):
                raise ApiError(400, f"{label} is not in the right format.")
    org.update(tax_ids)
    for key in ("name", "code", "domain", "contactEmail", "phone", "taxIdentificationNumber"):
        if truthy(body.get(key)):
            org[key] = js_str(body[key]).strip()
    address = body.get("address")
    if isinstance(address, dict):
        current = org.get("address") or {}
        org["address"] = {
            k: address.get(k) or current.get(k) or ""
            for k in ("street", "city", "state", "country", "zipCode")
        }
    return {"success": True, "organization": org}


@router.post("/organization/logo")
async def upload_logo(logo: Optional[UploadFile] = File(None), user: dict = Depends(require_role(fixed("ADMIN")))):
    org = db_store.organizations.get(user.get("organizationId"))
    if not org:
        raise ApiError(404, "Organization not found.")
    if logo is None or not logo.filename:
        raise ApiError(400, "No logo file uploaded.")
    try:
        saved = await save_upload(logo, LOGOS, 2 * 1024 * 1024)
    except ApiError:
        raise ApiError(400, "Logo file size cannot exceed 2MB.")

    logo_url = f"/uploads/logos/{saved['storedFileName']}"
    org["logoUrl"] = logo_url
    return {"success": True, "logoUrl": logo_url, "organization": org}


@router.post("/organization/complete-setup")
async def complete_setup(user: dict = Depends(require_role(fixed("ADMIN")))):
    user["orgSetupCompleted"] = True
    return {"success": True, "user": {**user, "orgSetupCompleted": True}}


@router.post("/organization/contact-manager")
async def contact_manager(request: Request, user: dict = Depends(require_auth)):
    body = await read_body(request)
    manager_email = body.get("managerEmail")
    manager_name = body.get("managerName")
    message = body.get("message")
    if not truthy(manager_email) or not truthy(message):
        raise ApiError(400, "Manager email and message are required.")

    sender = f"{user.get('firstName')} {user.get('lastName')}"
    label = manager_name or "Manager"
    message_text = js_str(message)
    try:
        result = await send_mail({
            "to": manager_email,
            "subject": body.get("subject") or f"Inquiry regarding vetan.ai HRMS from {sender}",
            "html": f"""<div style="font-family:sans-serif;padding:20px;border:1px solid #e2e8f0;border-radius:12px;">
        <h2 style="color:#023b77;margin-top:0;">Message for {label}</h2>
        <p>{message_text.replace(chr(10), '<br/>')}</p>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;" />
        <p style="font-size:12px;color:#64748b;">Sent via vetan.ai HRMS Enterprise Portal by {sender} ({user.get('email')})</p>
      </div>""",
            "text": f"Message for {label}:\n\n{message_text}\n\nSent by {sender} ({user.get('email')})",
        })
    except Exception as err:  # noqa: BLE001
        raise ApiError(500, "Failed to send email.", details=str(err))
    return {"success": True, "result": result, "message": f"Email successfully sent to {manager_name or manager_email}."}

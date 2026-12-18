"""
Set up the grade master (L1-L8), link every designation to a grade and give every employee a grade
(development and demo data only).

    cd backend
    .venv\\Scripts\\python scripts\\seed_grades.py --dry-run   # show what would change
    .venv\\Scripts\\python scripts\\seed_grades.py             # write it

Data is loaded and saved exactly like the server does (MongoDB when MONGODB_URI is set, else
data/hrms_store.json). Nothing already set is overwritten:
  - a grade whose code already exists is left as it is;
  - a designation keeps its level; "L5 - Lead" is only shortened to the grade code "L5";
  - designations used on profiles but missing from the master are added;
  - an employee who already has a grade keeps it.
An employee gets the grade of their designation; if the designation is unknown, the lowest grade
whose CTC band covers their annual salary. Salaries outside their grade's band are listed.
The original designation and employee records are saved to data/backups/ before writing.
"""

import argparse
import asyncio
import json
import re
import sys
from datetime import date, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import DATA_FILE  # noqa: E402  (also loads .env)
from app.database import persistence  # noqa: E402
from app.stores.db_store import db_store  # noqa: E402
from app.utils.jsutil import now_iso  # noqa: E402

L = 100_000  # one lakh
GRADES = [
    # code, name, track, min CTC, max CTC, description
    ("L1", "Trainee / Entry Level", "Individual Contributor", 3 * L, 6 * L,
     "Graduate trainees and first-job hires (0-1 year). Learn the role and deliver tasks under close guidance."),
    ("L2", "Associate", "Individual Contributor", 6 * L, 10 * L,
     "Delivers well-defined work on their own (1-3 years). Recruiters, associates and junior specialists."),
    ("L3", "Professional", "Individual Contributor", 9 * L, 14 * L,
     "Owns a work area end to end (3-6 years). Engineers, analysts, designers, accountants and partners."),
    ("L4", "Senior Professional", "Individual Contributor", 13 * L, 20 * L,
     "Subject expert who handles complex work and mentors others (6-9 years). Senior engineers and specialists."),
    ("L5", "Lead / Manager", "Management", 14 * L, 22 * L,
     "Leads a team or a function: people, delivery and hiring. Leads, managers and controllers."),
    ("L6", "Principal / Senior Manager", "Management", 20 * L, 30 * L,
     "Sets technical or functional direction across several teams. Principal architects and senior managers."),
    ("L7", "Director", "Leadership", 21 * L, 35 * L,
     "Heads a department and owns its strategy, budget and results."),
    ("L8", "Executive Leadership", "Leadership", 30 * L, 60 * L,
     "CXO roles accountable for company strategy, governance and the board."),
]

# Grade of each designation in the demo data.
DESIGNATION_GRADE = {
    "Chief Executive Officer": "L8",
    "Director of Platform Engineering": "L7",
    "Principal Architect": "L6",
    "Senior HR Operations Lead": "L5",
    "Finance & Payroll Controller": "L5",
    "UI/UX Lead": "L5",
    "Security Operations Lead": "L5",
    "Product Manager": "L5",
    "Growth Marketing Manager": "L5",
    "Senior Frontend Engineer": "L4",
    "DevOps & Cloud Engineer": "L4",
    "Payroll & Tax Specialist": "L4",
    "Enterprise Account Executive": "L4",
    "Corporate Legal Counsel": "L4",
    "IT Asset Administrator": "L4",
    "Product Designer": "L3",
    "Backend Engineer": "L3",
    "Full Stack Engineer": "L3",
    "QA Automation Engineer": "L3",
    "HR Business Partner": "L3",
    "Senior Accountant": "L3",
    "Success Manager": "L3",
    "Financial Analyst": "L3",
    "Technical Recruiter": "L3",
    "Talent Acquisition Recruiter": "L2",
}

ACTOR = {"_id": "system_grade_setup", "email": "system", "role": "SYSTEM"}
STAMP = datetime.now()


def log(action: str, entity: str, entity_id: str, details: dict) -> None:
    db_store.auditLogs.insert(0, {  # own ids: several entries are written in the same millisecond
        "_id": f"aud_gradesetup_{entity_id}_{STAMP:%Y%m%d%H%M%S}", "userId": ACTOR["_id"], "userEmail": ACTOR["email"],
        "role": ACTOR["role"], "action": action, "module": "ORGANIZATION", "entity": entity, "entityId": entity_id,
        "details": {**details, "source": "scripts/seed_grades.py", "date": date.today().isoformat()},
        "ipAddress": "system", "timestamp": now_iso()})


def code_of(level) -> str:
    return str(level or "").strip().split(" ")[0].upper()


def designation_code(title: str, taken: set) -> str:
    words = re.findall(r"[A-Za-z]+", title)
    base = "".join(w[0] for w in words).upper()[:6] or "DESIG"
    code, n = base, 2
    while code in taken:
        code, n = f"{base}{n}", n + 1
    taken.add(code)
    return code


def salary(emp: dict):
    try:
        return float(emp.get("annualSalary")) if emp.get("annualSalary") not in (None, "") else None
    except (TypeError, ValueError):
        return None


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dry-run", action="store_true", help="show what would change, write nothing")
    args = parser.parse_args()

    await persistence.connect()
    target = "MongoDB" if persistence.is_connected() else str(DATA_FILE)
    print("Target:", target)

    # 1. Grades
    existing = {g.get("code"): g for g in db_store.grades.values()}
    new_grades = []
    for rank, (code, name, track, lo, hi, desc) in enumerate(GRADES, start=1):
        if code not in existing:
            new_grades.append({"_id": f"grade_{code.lower()}", "code": code, "name": name, "rank": rank, "track": track,
                               "minCtc": lo, "maxCtc": hi, "description": desc, "createdAt": now_iso(),
                               "createdBy": "Demo data setup"})
    print(f"Grades to add: {', '.join(g['code'] for g in new_grades) or 'none'}")
    grades = {**existing, **{g["code"]: g for g in new_grades}}

    # 2. Designations: level -> grade code; add titles used on profiles
    active = [d for d in db_store.designations.values() if d.get("status") != "ENDED"]
    by_title = {(d.get("title") or "").strip().lower(): d for d in active}
    desig_updates, new_desigs = {}, []
    for d in active:
        level = DESIGNATION_GRADE.get(d.get("title")) if code_of(d.get("level")) not in grades else code_of(d.get("level"))
        if level and d.get("level") != level:
            desig_updates[d["_id"]] = level
    taken = {d.get("code") for d in db_store.designations.values() if d.get("code")}
    employees = sorted(db_store.employees.values(), key=lambda e: e.get("employeeCode") or "")
    for emp in employees:
        title = (emp.get("designation") or "").strip()
        if title and title.lower() not in by_title:
            level = DESIGNATION_GRADE.get(title)
            if not level:
                print(f"  ! No grade known for designation {title!r}; it is not added.")
                continue
            d = {"_id": f"desig_{designation_code(title, set()).lower()}_{len(new_desigs) + 1:02d}", "title": title,
                 "code": designation_code(title, taken), "level": level, "departmentName": emp.get("department") or "",
                 "department": emp.get("department") or "", "subdepartment": "", "description": "",
                 "status": "ACTIVE", "memberCount": 0, "createdAt": now_iso()}
            new_desigs.append(d)
            by_title[title.lower()] = d
    for i, lvl in desig_updates.items():
        print(f"  designation {db_store.designations[i].get('title')!r}: level {db_store.designations[i].get('level')!r} -> {lvl}")
    for d in new_desigs:
        print(f"  designation to add: {d['title']} ({d['level']}, {d['departmentName']})")

    # 3. Employees
    def grade_for(emp):
        d = by_title.get((emp.get("designation") or "").strip().lower())
        code = desig_updates.get(d["_id"], code_of(d.get("level"))) if d else None
        if code in grades:
            return code
        s = salary(emp)
        fits = [g for g in sorted(grades.values(), key=lambda g: g.get("rank") or 0)
                if s is not None and (g.get("minCtc") or 0) <= s <= (g.get("maxCtc") or float("inf"))]
        return fits[0]["code"] if fits else None

    emp_updates, outside = {}, []
    for emp in employees:
        code = (emp.get("grade") or "").strip().upper() or grade_for(emp)
        if not (emp.get("grade") or "").strip() and code:
            emp_updates[emp["_id"]] = code
        g, s = grades.get(code), salary(emp)
        if g and s is not None and not ((g.get("minCtc") or 0) <= s <= (g.get("maxCtc") or float("inf"))):
            outside.append(f"{emp.get('employeeCode')} {emp.get('firstName')} {emp.get('lastName')} ({code}, {s:,.0f})")
        if not code:
            print(f"  ! {emp.get('employeeCode')} {emp.get('firstName')} {emp.get('lastName')}: no grade could be chosen.")
    for emp in employees:
        if emp["_id"] in emp_updates:
            print(f"  {emp.get('employeeCode'):8} {emp.get('firstName')} {emp.get('lastName')}: {emp.get('designation')} -> {emp_updates[emp['_id']]}")
    print(f"{len(new_grades)} grades, {len(desig_updates)} designation levels, {len(new_desigs)} new designations, "
          f"{len(emp_updates)} of {len(employees)} employees to update.")
    if outside:
        print("Salary outside the grade's CTC band:", "; ".join(outside))

    if args.dry_run or not (new_grades or desig_updates or new_desigs or emp_updates):
        await persistence.flush_and_close()
        return

    backup_dir = DATA_FILE.parent / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup = backup_dir / f"before_grade_setup_{STAMP:%Y%m%d_%H%M%S}.json"
    backup.write_text(json.dumps({
        "grades": dict(db_store.grades),
        "designations": {i: db_store.designations[i] for i in desig_updates},
        "employees": {i: db_store.employees[i] for i in emp_updates},
    }, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    print("Backup of the original records:", backup)

    for g in new_grades:
        db_store.grades[g["_id"]] = g
        log("GRADE_CREATED", "Grade", g["_id"], {"code": g["code"], "name": g["name"]})
    for i, lvl in desig_updates.items():
        before = db_store.designations[i].get("level")
        db_store.designations[i] = {**db_store.designations[i], "level": lvl, "updatedAt": now_iso()}
        log("DESIGNATION_GRADE_SET", "Designation", i, {"from": before, "to": lvl})
    for d in new_desigs:
        db_store.designations[d["_id"]] = d
        log("DESIGNATION_CREATED", "Designation", d["_id"], {"title": d["title"], "code": d["code"], "level": d["level"]})
    for i, code in emp_updates.items():
        db_store.update_employee(i, {"grade": code})
        log("EMPLOYEE_GRADE_ASSIGNED", "Employee", i, {"grade": code})
    await persistence.flush_and_close()
    print(f"Saved to {target}.")


if __name__ == "__main__":
    asyncio.run(main())

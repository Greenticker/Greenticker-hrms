"""Employee code (the login ID) in the new-employee / onboarding form: suggested, checked live, never duplicated."""
import io

from openpyxl import Workbook

from app.stores.db_store import db_store
from app.stores.modules_store import modules_store


def _dept() -> str:
    return next(iter(db_store.departments.values()))["name"]


def _form(phone: str, **extra) -> dict:
    return {"firstName": "Asha", "lastName": "Rao", "phone": phone, "department": _dept(),
            "designation": "Analyst", "joiningDate": "2026-12-01", **extra}


def _existing() -> dict:
    return next(e for e in db_store.employees.values() if e.get("employeeCode"))


def test_code_check_suggests_and_spots_duplicates(client, as_role):
    hr = as_role("HR")
    r = client.get("/api/employees/code-check", headers=hr).json()
    assert r["suggested"] and not any(e.get("employeeCode") == r["suggested"] for e in db_store.employees.values())
    taken = _existing()["employeeCode"]
    r = client.get(f"/api/employees/code-check?code= {taken.lower()} ", headers=hr).json()     # case and spaces do not matter
    assert r["available"] is False and "already used by" in r["problem"]
    assert client.get("/api/employees/code-check?code=ABC", headers=hr).json()["available"] is False   # needs a digit
    assert client.get("/api/employees/code-check?code=RHA-9001", headers=hr).json()["available"] is True
    assert client.get("/api/employees/code-check", headers=as_role("EMPLOYEE")).status_code == 403


def test_create_refuses_a_duplicate_code_and_accepts_a_free_one(client, as_role):
    hr = as_role("HR")
    taken = _existing()["employeeCode"]
    res = client.post("/api/employees", json=_form("9876500001", employeeCode=taken.lower(), personalEmail="dup.code@example.com"), headers=hr)
    assert res.status_code == 400 and any("already used by" in m for m in res.json()["errors"])

    res = client.post("/api/employees", json=_form("9876500002", employeeCode="rha-9002", personalEmail="free.code@example.com"), headers=hr)
    assert res.status_code == 201, res.text
    assert res.json()["employee"]["employeeCode"] == "RHA-9002" and res.json()["loginId"] == "RHA-9002"

    again = client.post("/api/employees", json=_form("9876500003", employeeCode="RHA-9002", personalEmail="free.code2@example.com"), headers=hr)
    assert again.status_code == 400


def test_a_former_employees_code_is_not_reused(client, as_role):
    hr = as_role("HR")
    leaver = next((e for e in db_store.employees.values() if e.get("status") in ("EXITED", "TERMINATED") and e.get("employeeCode")), None)
    if leaver is None:
        leaver = _existing()
        old_status = leaver.get("status")
        leaver["status"] = "EXITED"
    else:
        old_status = None
    try:
        res = client.post("/api/employees", json=_form("9876500004", employeeCode=leaver["employeeCode"], personalEmail="old.code@example.com"), headers=hr)
        assert res.status_code == 400 and any("former employee" in m for m in res.json()["errors"])
    finally:
        if old_status is not None:
            leaver["status"] = old_status


def test_convert_candidate_checks_the_code(client, as_role):
    hr = as_role("HR")
    cid = "cand_codecheck"
    modules_store.jobCandidates[cid] = {"_id": cid, "fullName": "Neha Kulkarni", "email": "neha.code@example.com", "phone": "9876500005",
                                        "jobTitle": "Analyst", "offer": {"status": "ACCEPTED"}}
    base = {"department": _dept(), "designation": "Analyst", "joiningDate": "2026-12-01"}
    res = client.post(f"/api/recruitment/candidates/{cid}/convert-to-employee", json={**base, "employeeCode": _existing()["employeeCode"]}, headers=hr)
    assert res.status_code == 400
    res = client.post(f"/api/recruitment/candidates/{cid}/convert-to-employee", json={**base, "employeeCode": "RHA-9006"}, headers=hr)
    assert res.status_code in (200, 201), res.text
    assert db_store.get_employee_by_id(modules_store.jobCandidates[cid]["employeeId"])["employeeCode"] == "RHA-9006"


def test_bulk_import_checks_codes(client, as_role):
    hr = as_role("HR")
    wb = Workbook()
    ws = wb.active
    ws.append(["Employee code", "First name", "Last name", "Mobile", "Department", "Designation", "Date of joining", "PAN", "Aadhaar", "Personal email"])
    ws.append(["RHA-9101", "Ira", "Sen", "9876500011", _dept(), "Analyst", "2026-12-01", "ABCDE9101F", "234567899101", "ira@example.com"])
    ws.append(["rha-9101", "Om", "Sen", "9876500012", _dept(), "Analyst", "2026-12-01", "ABCDE9102F", "234567899102", "om@example.com"])
    ws.append([_existing()["employeeCode"], "Ved", "Sen", "9876500013", _dept(), "Analyst", "2026-12-01", "ABCDE9103F", "234567899103", "ved@example.com"])
    buf = io.BytesIO()
    wb.save(buf)
    res = client.post("/api/bulk/employees", headers=hr, files={"file": ("e.xlsx", buf.getvalue())}, data={"dryRun": "true"})
    assert res.status_code == 200, res.text
    rows = res.json()["results"]
    assert rows[0]["status"] == "VALID"
    assert rows[1]["status"] == "FAILED" and any("RHA-9101" in m or "employee code" in m.lower() for m in rows[1]["errors"])
    assert rows[2]["status"] == "FAILED" and any("already used by" in m for m in rows[2]["errors"])

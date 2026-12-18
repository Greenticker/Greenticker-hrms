"""Bulk upload: templates, row validation, dry run, saving valid rows only, permissions."""
import io

import pytest
from openpyxl import Workbook, load_workbook

from app.stores.db_store import db_store
from app.stores.modules_store import modules_store


def xlsx(headers: list, rows: list) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(headers)
    for r in rows:
        ws.append(r)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def send(client, headers, kind, content, name="upload.xlsx", dry=False, **extra):
    data = {"dryRun": "true" if dry else "false", **extra}
    return client.post(f"/api/bulk/{kind}", headers=headers, files={"file": (name, content)}, data=data)


@pytest.fixture
def people():
    """Two employees with known codes; removed afterwards."""
    ids = []
    for code, first in (("BLK-001", "Asha"), ("BLK-002", "Ravi")):
        eid = f"emp_{code}"
        db_store.employees[eid] = {"_id": eid, "employeeCode": code, "firstName": first, "lastName": "Test", "status": "ACTIVE",
                                   "department": "Engineering", "joiningDate": "2024-01-01", "annualSalary": 600000}
        ids.append(eid)
    yield ids
    for eid in ids:
        db_store.employees.pop(eid, None)


def test_template_is_a_real_workbook_with_dropdowns(client, as_role, people):
    res = client.get("/api/bulk/pay-inputs/template", headers=as_role("HR"))
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("application/vnd.openxmlformats")
    wb = load_workbook(io.BytesIO(res.content))
    assert wb.sheetnames[:2] == ["Data", "Instructions"]
    headers = [c.value for c in wb["Data"][1]]
    assert headers == ["Employee code *", "Payroll month *", "Input type *", "Amount (₹) *", "Description"]
    assert wb["Data"].data_validations.dataValidation  # drop-downs for code and input type
    codes = [r[0] for r in wb["Employees"].iter_rows(min_row=2, values_only=True)]
    assert "BLK-001" in codes


def test_dry_run_reports_each_row_and_saves_nothing(client, as_role, people):
    before = len(modules_store.payrollInputs)
    content = xlsx(["Employee code *", "Payroll month *", "Input type *", "Amount (₹) *", "Description"], [
        ["BLK-001", "2031-01", "Variable pay / bonus", 5000, "Bonus"],
        ["NOPE-9", "2031-01", "Variable pay / bonus", 100, ""],
        ["BLK-002", "13/2031", "Not a kind", "abc", ""],
        [None, None, None, None, None],                       # blank rows are skipped
        ["BLK-001", "2031-01", "Variable pay / bonus", 7000, "bonus"],  # duplicate of row 2 within the file
    ])
    res = send(client, as_role("HR"), "pay-inputs", content, dry=True)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["summary"] == {"total": 4, "valid": 1, "failed": 3, "saved": 0, "dryRun": True}
    by_row = {r["row"]: r for r in body["results"]}
    assert by_row[2]["status"] == "VALID" and by_row[2]["label"] == "Asha Test (BLK-001)"
    assert any('Employee code "NOPE-9"' in e for e in by_row[3]["errors"])
    assert len(by_row[4]["errors"]) == 3                      # month, input type and amount all reported together
    assert "row 2" in by_row[6]["errors"][0]
    assert len(modules_store.payrollInputs) == before


def test_upload_saves_valid_rows_and_skips_bad_ones(client, as_role, people):
    content = xlsx(["Employee code", "Payroll month", "Input type", "Amount (₹)", "Description"], [
        ["BLK-001", "2031-02", "Adhoc payment", 1500, "Relocation"],
        ["BLK-002", "2031-02", "Adhoc payment", -5, ""],
    ])
    res = send(client, as_role("HR"), "pay-inputs", content)
    body = res.json()
    assert body["summary"]["saved"] == 1 and body["summary"]["failed"] == 1
    saved = [r for r in modules_store.payrollInputs.values() if r["employeeId"] == people[0] and r["month"] == "2031-02"]
    assert len(saved) == 1 and saved[0]["amount"] == 1500 and saved[0]["label"] == "Relocation"
    # The same file again: the identical input is refused instead of paying twice
    again = send(client, as_role("HR"), "pay-inputs", content).json()
    assert again["summary"]["saved"] == 0
    assert "already added" in again["results"][0]["errors"][0]


def test_csv_and_flexible_dates_are_accepted(client, as_role, people):
    csv_text = "Employee code,Leave type,Days,Reason\nBLK-001,CL,2.5,Opening balance\nBLK-002,XX,1,\n"
    res = send(client, as_role("HR"), "leave-balances", csv_text.encode(), name="bal.csv", dry=True)
    body = res.json()
    assert body["summary"]["valid"] == 1
    bad = body["results"][1]["errors"]
    assert any("Leave type" in e for e in bad) and any("Reason is required" in e for e in bad)


def test_file_level_problems_are_refused(client, as_role, people):
    hr = as_role("HR")
    missing = xlsx(["Employee code", "Amount"], [["BLK-001", 5]])
    res = send(client, hr, "pay-inputs", missing)
    assert res.status_code == 400 and "Missing column(s)" in res.json()["error"]
    unknown = xlsx(["Employee code", "Payroll month", "Input type", "Amount", "Bonus %"], [["BLK-001", "2031-01", "Adhoc payment", 5, 1]])
    assert "Unknown column" in send(client, hr, "pay-inputs", unknown).json()["error"]
    assert "not supported" in send(client, hr, "pay-inputs", b"x", name="old.xls").json()["error"]
    assert "could not be read" in send(client, hr, "pay-inputs", b"not a zip", name="bad.xlsx").json()["error"]
    empty = xlsx(["Employee code", "Payroll month", "Input type", "Amount"], [])
    assert "no filled rows" in send(client, hr, "pay-inputs", empty).json()["error"]


def test_roles_are_the_same_as_the_forms(client, as_role, people):
    assert client.get("/api/bulk/pay-inputs/template", headers=as_role("EMPLOYEE")).status_code == 403
    assert client.get("/api/bulk/loans/template", headers=as_role("HR")).status_code == 403
    kinds = {u["kind"] for u in client.get("/api/bulk", headers=as_role("FINANCE")).json()["uploads"]}
    assert {"loans", "pay-inputs", "salary-revisions"} <= kinds and "employees" not in kinds


def test_long_numbers_rounded_by_excel_are_caught(client, as_role, people):
    content = xlsx(["Employee code", "Bank name", "Account holder name", "Account number", "IFSC"], [
        ["BLK-001", "HDFC Bank", "Asha Test", 1.23456789012345e17, "HDFC0001234"],
        ["BLK-002", "HDFC Bank", "Ravi Test", "50100123456789", "hdfc0001234"],
    ])
    body = send(client, as_role("HR"), "employee-bank", content).json()
    assert "shortened by Excel" in body["results"][0]["errors"][0]
    assert body["results"][1]["status"] == "SAVED"
    assert db_store.employees[people[1]]["pendingBankChange"]["ifsc"] == "HDFC0001234"
    assert db_store.employees[people[1]]["pendingBankChange"]["status"] == "PENDING"


def test_departments_rows_checked_against_store_and_each_other(client, as_role):
    content = xlsx(["Department name", "Code", "Head (employee code)", "Description"], [
        ["Bulk Dept A", "BDA", None, ""],
        ["Bulk Dept B", "BDA", None, ""],     # same code as row 2
        ["Bulk Dept C", None, None, ""],      # code missing
    ])
    body = send(client, as_role("HR"), "departments", content).json()
    assert [r["status"] for r in body["results"]] == ["SAVED", "FAILED", "FAILED"]
    created = [d for d in db_store.departments.values() if d.get("code") == "BDA"]
    assert len(created) == 1
    db_store.departments.pop(created[0]["_id"])


def test_attendance_upload_with_excel_times(client, as_role, people):
    from datetime import time
    content = xlsx(["Employee code", "Date", "Check-in", "Check-out", "Status"], [
        ["BLK-001", "15-01-2025", time(9, 30), time(18, 30), ""],
        ["BLK-002", "2025-01-15", "", "", "absent"],
        ["BLK-002", "2023-01-15", "09:00", "18:00", ""],      # before joining
        ["BLK-001", "2025-01-16", "09:00", "", ""],            # check-out missing
    ])
    body = send(client, as_role("HR"), "attendance", content).json()
    assert [r["status"] for r in body["results"]] == ["SAVED", "SAVED", "FAILED", "FAILED"]
    rec = next(r for r in db_store.attendanceRecords.values() if r.get("employeeId") == people[0] and r.get("date") == "2025-01-15")
    assert rec["checkInTime"] == "09:30" and rec["source"] == "BULK_UPLOAD"
    for r in [r for r in db_store.attendanceRecords.values() if r.get("employeeId") in people]:
        db_store.attendanceRecords.pop(r["_id"])


def test_bank_statement_rows_are_validated(client, as_role):
    content = xlsx(["Account number", "Amount", "Status", "Narration"], [["50100123456789", "abc", "SUCCESS", "x"], ["12", 100, "Paid", ""]])
    res = client.post("/api/finance/bank-recon", headers=as_role("ACCOUNTS"), files={"file": ("s.xlsx", content)}, data={"month": "2031-01"})
    assert res.status_code == 400
    errors = res.json()["errors"]
    assert errors[0].startswith("Row 2:") and "Amount must be a number" in errors[0]
    assert errors[1].startswith("Row 3:") and "6 to 20 digits" in errors[1]
    ok = xlsx(["Account number", "Amount", "Status"], [["50100123456789", 1000, "SUCCESS"]])
    res = client.post("/api/finance/bank-recon", headers=as_role("ACCOUNTS"), files={"file": ("s.xlsx", ok)}, data={"month": "2031-01"})
    assert res.status_code == 200 and res.json()["recon"]["summary"]["unexpected"] == 1


def test_every_template_downloads(client, as_role):
    from app.routes.bulk_upload import REGISTRY
    for kind, spec in REGISTRY.items():
        role = next(r for r in ("HR", "FINANCE", "ACCOUNTS", "ADMIN") if spec.allowed({"role": r, "_id": "x"}))
        res = client.get(f"/api/bulk/{kind}/template", headers=as_role(role))
        assert res.status_code == 200, (kind, res.text)
        load_workbook(io.BytesIO(res.content))


def test_employee_import_creates_valid_rows_only(client, as_role, people):
    dept = next(iter(db_store.departments.values()), None) or {"name": "Engineering"}
    headers = ["First name", "Last name", "Mobile", "Department", "Designation", "Date of joining", "PAN", "Aadhaar", "Reporting manager code"]
    content = xlsx(headers, [
        ["Neha", "Bulk", "9876500011", dept["name"], "Analyst", "01/04/2031", "AAAPB1234C", "234567890199", "BLK-001"],
        ["Bad", "Row", "12", dept["name"], "Analyst", "2031-04-01", "AAAPB1234C", "123", "ZZZ"],
    ])
    before = set(db_store.employees)
    body = send(client, as_role("HR"), "employees", content, sendInvites="false").json()
    assert [r["status"] for r in body["results"]] == ["SAVED", "FAILED"]
    errors = " ".join(body["results"][1]["errors"])
    assert "Mobile number" in errors and "Aadhaar" in errors and "Reporting manager" in errors
    new = [db_store.employees[i] for i in set(db_store.employees) - before]
    assert len(new) == 1 and new[0]["joiningDate"] == "2031-04-01" and new[0]["reportingManagerId"] == people[0]
    for e in new:
        db_store.employees.pop(e["_id"])
        db_store.users.pop(e["userId"], None)

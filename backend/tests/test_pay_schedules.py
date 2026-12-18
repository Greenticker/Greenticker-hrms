"""Scheduled deductions / payments: repeat every month till a month, single-month overrides and skips, stop, locks, Excel upload."""
import io

import pytest
from openpyxl import Workbook

from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.workflow import payroll_inputs_for

EMP = "emp_ps_1"


@pytest.fixture
def emp():
    db_store.employees[EMP] = {"_id": EMP, "employeeCode": "PS-1", "firstName": "Sched", "lastName": "Test", "status": "ACTIVE"}
    before_s, before_i, before_l = set(modules_store.paySchedules), set(modules_store.payrollInputs), dict(modules_store.payrollLocks)
    yield EMP
    db_store.employees.pop(EMP, None)
    for k in set(modules_store.paySchedules) - before_s:
        modules_store.paySchedules.pop(k)
    for k in set(modules_store.payrollInputs) - before_i:
        modules_store.payrollInputs.pop(k)
    modules_store.payrollLocks.clear()
    modules_store.payrollLocks.update(before_l)


def deductions(month):
    return [(r["kind"], r["amount"]) for r in payroll_inputs_for(EMP, month) if r.get("source") == "SCHEDULE"]


def lock(month):
    """What approving a month does to its inputs."""
    for r in payroll_inputs_for(EMP, month):
        r["status"] = "PROCESSED"
    modules_store.payrollLocks[month] = {"locked": True}


def create(client, hr, **extra):
    body = {"employeeId": EMP, "kind": "RECOVERY", "amount": 2000, "startMonth": "2031-01", "endMonth": "2031-06", "label": "Laptop", **extra}
    return client.post("/api/payroll/schedules", headers=hr, json=body)


def test_runs_every_month_till_the_end_month(client, as_role, emp):
    hr = as_role("HR")
    res = create(client, hr)
    assert res.status_code == 201, res.text
    s = res.json()["schedule"]
    assert s["progress"]["monthsPlanned"] == 6 and s["progress"]["amountPlanned"] == 12000
    assert deductions("2030-12") == [] and deductions("2031-07") == []
    assert deductions("2031-01") == [("RECOVERY", 2000)] and deductions("2031-06") == [("RECOVERY", 2000)]
    # the pay inputs screen shows it, once
    rows = client.get("/api/payroll/inputs?month=2031-03", headers=hr).json()["inputs"]
    assert [r["amount"] for r in rows if r.get("scheduleId") == s["_id"]] == [2000]


def test_override_skip_and_reset_a_month(client, as_role, emp):
    hr = as_role("HR")
    sid = create(client, hr).json()["schedule"]["_id"]
    assert client.put(f"/api/payroll/schedules/{sid}/months/2031-02", headers=hr, json={"amount": 500, "note": "Half month"}).status_code == 200
    assert client.put(f"/api/payroll/schedules/{sid}/months/2031-03", headers=hr, json={"skip": True}).status_code == 200
    assert deductions("2031-02") == [("RECOVERY", 500)] and deductions("2031-03") == []
    s = client.get(f"/api/payroll/schedules/{sid}", headers=hr).json()
    assert s["schedule"]["progress"]["amountPlanned"] == 2000 * 4 + 500
    assert [m["amount"] for m in s["months"]] == [2000, 500, None, 2000, 2000, 2000]
    assert client.delete(f"/api/payroll/schedules/{sid}/months/2031-03", headers=hr).status_code == 200
    assert deductions("2031-03") == [("RECOVERY", 2000)]
    # outside the period
    assert client.put(f"/api/payroll/schedules/{sid}/months/2031-09", headers=hr, json={"amount": 1}).status_code == 400


def test_locked_months_keep_what_was_paid(client, as_role, emp):
    hr = as_role("HR")
    sid = create(client, hr).json()["schedule"]["_id"]
    lock("2031-01")
    # change the amount and shorten it: January stays 2000, from February 3000, till April
    res = client.put(f"/api/payroll/schedules/{sid}", headers=hr, json={"amount": 3000, "startMonth": "2031-01", "endMonth": "2031-04", "label": "Laptop"})
    assert res.status_code == 200, res.text
    assert [r["amount"] for r in payroll_inputs_for(EMP, "2031-01")] == [2000]
    assert deductions("2031-02") == [("RECOVERY", 3000)] and deductions("2031-05") == []
    assert res.json()["schedule"]["progress"]["monthsPaid"] == 1
    assert client.put(f"/api/payroll/schedules/{sid}/months/2031-01", headers=hr, json={"skip": True}).status_code == 409
    assert client.put(f"/api/payroll/schedules/{sid}", headers=hr, json={"amount": 1, "startMonth": "2031-02"}).status_code == 400
    assert client.delete(f"/api/payroll/schedules/{sid}", headers=hr).status_code == 409   # paid: stop instead
    # stop from March: February stays, March onwards go
    res = client.post(f"/api/payroll/schedules/{sid}/stop", headers=hr, json={"fromMonth": "2031-03"})
    assert res.status_code == 200 and res.json()["schedule"]["status"] == "STOPPED"
    assert deductions("2031-02") == [("RECOVERY", 3000)] and deductions("2031-03") == []


def test_open_ended_validation_and_rules(client, as_role, emp):
    hr = as_role("HR")
    res = create(client, hr, endMonth=None, kind="TDS_OVERRIDE", amount=0)
    assert res.status_code == 201 and res.json()["schedule"]["lastMonth"] is None
    assert deductions("2035-08") == [("TDS_OVERRIDE", 0)]
    bad = create(client, hr, startMonth="2031-05", endMonth="2031-02", amount=-1)
    assert bad.status_code == 400 and len(bad.json()["errors"]) == 2
    assert create(client, hr, kind="SALARY_HOLD").status_code == 400
    modules_store.payrollLocks["2031-01"] = {"locked": True}
    assert "locked" in create(client, hr).json()["error"]
    assert create(client, as_role("EMPLOYEE")).status_code == 403
    # a schedule nothing has been paid from can be deleted, and its open rows go
    sid = create(client, hr, startMonth="2032-01", endMonth="2032-02").json()["schedule"]["_id"]
    assert client.delete(f"/api/payroll/schedules/{sid}", headers=hr).status_code == 200
    assert ("RECOVERY", 2000) not in deductions("2032-01")


def test_excel_upload(client, as_role, emp):
    hr = as_role("HR")
    assert client.get("/api/bulk/pay-schedules/template", headers=hr).status_code == 200
    wb = Workbook()
    ws = wb.active
    ws.append(["Employee code *", "Type *", "Amount per month (₹) *", "From month *", "Till month", "Description", "Notes"])
    ws.append(["PS-1", "Salary recovery", 1500, "2031-01", "2031-03", "Advance", ""])
    ws.append(["PS-1", "Other deduction", 100, "2031-04", "2031-01", "", ""])     # till before from
    ws.append(["PS-404", "Salary recovery", 100, "2031-01", "", "", ""])
    ws.append(["PS-1", "Loan / advance EMI", 999, "2031-01", "", "", "until stopped"])
    out = io.BytesIO()
    wb.save(out)
    files = {"file": ("s.xlsx", out.getvalue())}
    res = client.post("/api/bulk/pay-schedules", headers=hr, files=files, data={"dryRun": "false"}).json()
    assert [r["status"] for r in res["results"]] == ["SAVED", "FAILED", "FAILED", "SAVED"], res["results"]
    assert sorted(deductions("2031-02")) == [("LOAN_EMI", 999), ("RECOVERY", 1500)]
    assert deductions("2031-04") == [("LOAN_EMI", 999)]

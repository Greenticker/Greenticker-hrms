"""Attendance exception and payroll-on-attendance lists, missed punches (PL, then LOP), and honest punching."""
import io
from datetime import date, timedelta

import pytest
from openpyxl import Workbook

from app.auth.security import generate_token
from app.routes.leave import _balance_doc
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import office_today_str

GPS = {"latitude": 12.9716, "longitude": 77.5946, "accuracy": 20}


@pytest.fixture
def emp(client):
    """An active employee who manages nobody, with a login, cleaned up afterwards."""
    managers = {x.get("reportingManagerId") for x in db_store.employees.values()}
    e = next(x for x in db_store.employees.values() if x.get("status") not in ("EXITED", "TERMINATED") and x["_id"] not in managers)
    saved = {k: e.get(k) for k in ("attendanceExempt", "payrollOnAttendance")}
    saved_bal = dict(_balance_doc(e["_id"])["earned"])
    uid = "u_att_policy"
    db_store.users[uid] = {"_id": uid, "email": "ap@example.com", "firstName": "A", "lastName": "P", "role": "EMPLOYEE",
                           "organizationId": "org1", "isActive": True, "employeeId": e["_id"]}
    before = set(db_store.attendanceRecords)
    yield e, {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}
    for rid in set(db_store.attendanceRecords) - before:
        db_store.attendanceRecords.pop(rid, None)
    for k, v in saved.items():
        e.pop(k, None) if v is None else e.__setitem__(k, v)
    _balance_doc(e["_id"])["earned"].clear()
    _balance_doc(e["_id"])["earned"].update(saved_bal)


def _past_working_days(emp: dict, n: int) -> list:
    """`n` past working days of one month (no weekend, holiday or leave), all before today."""
    from app.routes.leave import holidays_for
    hols, today = holidays_for(emp), date.fromisoformat(office_today_str())
    on_leave = {lr["startDate"] for lr in modules_store.leaveRequests.values() if lr.get("employeeId") == emp["_id"]}
    for back in range(1, 4):  # a month with enough working days, a few months back so it is not locked
        first = (today.replace(day=1) - timedelta(days=1)).replace(day=1)
        for _ in range(back - 1):
            first = (first - timedelta(days=1)).replace(day=1)
        month = first.strftime("%Y-%m")
        if (modules_store.attendanceLocks.get(month) or {}).get("locked"):
            continue
        days = [d.isoformat() for d in (first + timedelta(days=i) for i in range(28)) if d.weekday() < 5 and d.isoformat() not in hols
                and d.isoformat() not in on_leave][:n]
        if len(days) == n:
            return days
    pytest.skip("no unlocked month with enough working days")


def _punch(emp: dict, day: str, cin, cout) -> dict:
    rid = f"att_pol_{emp['_id']}_{day}"
    for r in [r for r in db_store.attendanceRecords.values() if r.get("employeeId") == emp["_id"] and r.get("date") == day]:
        db_store.attendanceRecords.pop(r["_id"], None)
    rec = {"_id": rid, "employeeId": emp["_id"], "date": day, "checkInTime": cin, "checkOutTime": cout, "status": "PRESENT", "breakMinutes": 60}
    if cin and cout:
        db_store.apply_shift_hours(rec)
    db_store.attendanceRecords[rid] = rec
    return rec


def _row(rows: list, emp_id: str) -> dict:
    return next(r for r in rows if r["employeeId"] == emp_id)


def test_punching_in_and_out_once_a_day(client, emp):
    e, head = emp
    today = office_today_str()
    for r in [r for r in db_store.attendanceRecords.values() if r.get("employeeId") == e["_id"] and r.get("date") == today]:
        db_store.attendanceRecords.pop(r["_id"])
    out_first = client.post("/api/attendance/check-out", headers=head, json={"location": GPS, "clientTime": "18:00"})
    assert out_first.status_code == 409 and "not checked in" in out_first.json()["error"]
    res = client.post("/api/attendance/check-in", headers=head, json={"location": GPS, "clientTime": "24:05"})
    assert res.status_code == 200, res.text
    rec = res.json()["record"]
    assert rec["date"] == today and rec["checkInTime"] == "00:05"       # browsers that write midnight as 24:05
    again = client.post("/api/attendance/check-in", headers=head, json={"location": GPS, "clientTime": "09:30"})
    assert again.status_code == 409 and "already checked in" in again.json()["error"]
    assert client.post("/api/attendance/check-out", headers=head, json={"location": GPS, "clientTime": "09:10"}).status_code == 200
    twice = client.post("/api/attendance/check-out", headers=head, json={"location": GPS, "clientTime": "09:20"})
    assert twice.status_code == 409 and "already checked out" in twice.json()["error"]
    back_in = client.post("/api/attendance/check-in", headers=head, json={"location": GPS, "clientTime": "09:30"})
    assert back_in.status_code == 409
    stored = next(r for r in db_store.attendanceRecords.values() if r.get("employeeId") == e["_id"] and r.get("date") == today)
    assert (stored["checkInTime"], stored["checkOutTime"]) == ("00:05", "09:10")


def test_policy_lists_screen(client, emp, as_role):
    e, head = emp
    hr = as_role("HR")
    res = client.get("/api/attendance/policy-lists/payroll", headers=hr)
    assert res.status_code == 200 and res.json()["canEdit"]
    e.pop("payrollOnAttendance", None)
    assert _row(res.json()["rows"], e["_id"])["value"] is False or e.get("payrollOnAttendance") is None  # default No
    assert client.get("/api/attendance/policy-lists/exempt", headers=head).status_code == 403        # employees cannot see it
    assert client.get("/api/attendance/policy-lists/nope", headers=hr).status_code == 404
    res = client.put("/api/attendance/policy-lists/exempt", headers=hr, json={"changes": [{"employeeId": e["_id"], "value": True}]})
    assert res.status_code == 200 and res.json()["changed"] == 1 and e["attendanceExempt"] is True
    assert client.put("/api/attendance/policy-lists/exempt", headers=hr, json={"changes": [{"employeeId": e["_id"], "value": True}]}).json()["changed"] == 0
    assert client.put("/api/attendance/policy-lists/exempt", headers=as_role("FINANCE"), json={"changes": [{"employeeId": e["_id"], "value": False}]}).status_code == 403
    # HR cannot change their own setting
    hr_emp = next(x for x in db_store.employees.values() if x["_id"] != e["_id"] and x.get("status") not in ("EXITED", "TERMINATED"))
    db_store.users["u_HR_org1"]["employeeId"] = hr_emp["_id"]
    hr_self = {"Authorization": f"Bearer {generate_token(db_store.users['u_HR_org1'])}"}
    own = client.put("/api/attendance/policy-lists/payroll", headers=hr_self, json={"changes": [{"employeeId": hr_emp["_id"], "value": True}]})
    db_store.users["u_HR_org1"].pop("employeeId", None)
    assert own.status_code == 400 and "own" in own.json()["error"]


def test_policy_list_excel_import(client, emp, as_role):
    e, _ = emp
    hr = as_role("HR")
    tpl = client.get("/api/bulk/attendance-payroll/template", headers=hr)
    assert tpl.status_code == 200 and tpl.content[:2] == b"PK"
    wb = Workbook()
    ws = wb.active
    ws.append(["Employee code", "Salary on attendance"])
    ws.append([e["employeeCode"], "Yes"])
    ws.append(["NOPE-999", "Yes"])
    ws.append([e["employeeCode"], "Maybe"])
    buf = io.BytesIO()
    wb.save(buf)
    res = client.post("/api/bulk/attendance-payroll", headers=hr, files={"file": ("p.xlsx", buf.getvalue())}, data={"dryRun": "false"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert e["payrollOnAttendance"] is True
    errors = " ".join(" ".join(r.get("errors") or []) for r in body["results"])
    assert "NOPE-999" in errors and "Yes or No" in errors


def test_missed_punch_takes_privilege_leave_then_loss_of_pay(client, emp, as_role):
    e, _ = emp
    hr = as_role("HR")
    e.pop("attendanceExempt", None)
    e.pop("payrollOnAttendance", None)
    d1, d2, d3 = _past_working_days(e, 3)
    month = d1[:7]
    modules_store.attendanceSummaries.pop(month, None)
    _punch(e, d1, "09:30", None)          # forgot to check out, never asked to regularize
    _punch(e, d2, "09:30", None)          # forgot, but raised a regularization
    _punch(e, d3, "09:30", "18:30")
    rid = "attreq_pol_test"
    modules_store.attendanceRequests[rid] = {"_id": rid, "kind": "REGULARIZATION", "employeeId": e["_id"], "date": d2, "status": "PENDING",
                                             "reason": "forgot", "raisedAt": "2026-01-01T00:00:00Z", "checkInTime": "09:30", "checkOutTime": "18:30"}
    try:
        pl = _balance_doc(e["_id"])["earned"]
        pl.update({"total": 10, "used": 9.5})                # half a day of PL left
        res = client.post("/api/attendance/finalize", headers=hr, json={"month": month, "dryRun": True})
        assert res.status_code == 200, res.text
        row = _row(res.json()["rows"], e["_id"])
        assert row["missedPunches"] == 1 and row["missedPunchDates"] == [d1]
        assert row["plDeducted"] == 0.5 and row["missedPunchLopDays"] == 0.5 and row["lopDays"] >= 0.5
        assert pl["used"] == 9.5                             # a dry run takes nothing

        assert client.post("/api/attendance/finalize", headers=hr, json={"month": month}).status_code == 200
        assert pl["used"] == 10
        lop = [i for i in modules_store.payrollInputs.values()
               if i.get("employeeId") == e["_id"] and i.get("sourceId") == f"attendance:{month}:{e['_id']}" and i.get("status") != "CANCELLED"]
        assert lop and lop[0]["days"] == row["lopDays"] and "missed punches" in lop[0]["label"]
        # finalising again does not take the leave twice
        assert client.post("/api/attendance/finalize", headers=hr, json={"month": month}).status_code == 200
        assert pl["used"] == 10
        adj = modules_store.leaveAdjustments[f"ladj_missedpunch_{month}_{e['_id']}"]
        assert adj["days"] == -0.5 and d1 in adj["reason"]

        # exempted: nothing taken, and the earlier deduction is given back on re-finalising
        e["attendanceExempt"] = True
        row = _row(client.post("/api/attendance/finalize", headers=hr, json={"month": month}).json()["rows"], e["_id"])
        assert row["plDeducted"] == 0 and row["lopDays"] == 0 and pl["used"] == 9.5
    finally:
        modules_store.attendanceRequests.pop(rid, None)
        modules_store.leaveAdjustments.pop(f"ladj_missedpunch_{month}_{e['_id']}", None)
        modules_store.attendanceSummaries.pop(month, None)
        for i in [i for i in modules_store.payrollInputs.values() if i.get("sourceId") == f"attendance:{month}:{e['_id']}"]:
            modules_store.payrollInputs.pop(i["_id"], None)


def test_absence_costs_pay_only_when_salary_is_on_attendance(client, emp, as_role):
    e, _ = emp
    hr = as_role("HR")
    e.pop("attendanceExempt", None)
    d1, d2 = _past_working_days(e, 2)
    month = d1[:7]
    for day in (d1, d2):
        for r in [r for r in db_store.attendanceRecords.values() if r.get("employeeId") == e["_id"] and r.get("date") == day]:
            db_store.attendanceRecords.pop(r["_id"])
    e["payrollOnAttendance"] = False
    row = _row(client.post("/api/attendance/finalize", headers=hr, json={"month": month, "dryRun": True}).json()["rows"], e["_id"])
    assert row["absentDays"] >= 2 and row["attendanceLopDays"] == 0
    e["payrollOnAttendance"] = True
    row = _row(client.post("/api/attendance/finalize", headers=hr, json={"month": month, "dryRun": True}).json()["rows"], e["_id"])
    assert row["attendanceLopDays"] >= 2 and row["lopDays"] >= 2


def test_calendar_shows_work_on_an_off_day_and_missed_punches(client, emp):
    e, head = emp
    d1, = _past_working_days(e, 1)
    _punch(e, d1, "09:30", None)
    first = date.fromisoformat(d1).replace(day=1)
    sat = next(first + timedelta(days=i) for i in range(7) if (first + timedelta(days=i)).weekday() == 5)
    _punch(e, sat.isoformat(), "10:00", "14:00")
    body = client.get(f"/api/attendance/my-month?month={d1[:7]}", headers=head).json()
    by_day = {d["date"]: d for d in body["days"]}
    assert by_day[d1]["kind"] == "MISSED_PUNCH" and body["totals"]["missedPunches"] >= 1
    assert by_day[sat.isoformat()]["kind"] == "WORKED_OFF_DAY" and by_day[sat.isoformat()]["checkIn"] == "10:00"
    assert any("privilege leave" in line for line in body["rules"]["lines"])

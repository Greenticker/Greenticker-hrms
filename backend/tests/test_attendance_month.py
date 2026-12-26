"""Attendance > My month: calendar, overtime / short time against the shift, when the employee can leave, and the rules."""
from datetime import date, timedelta

import pytest

from app.auth.security import generate_token
from app.routes.attendance_mgmt import leave_times, shift_window
from app.stores.db_store import db_store
from app.utils.jsutil import office_today_str as today_str


@pytest.fixture
def emp(client):
    managers = {x.get("reportingManagerId") for x in db_store.employees.values()}
    e = next(x for x in db_store.employees.values() if x.get("status") not in ("EXITED", "TERMINATED") and x["_id"] not in managers)
    uid = "u_att_month"
    db_store.users[uid] = {"_id": uid, "email": "am@example.com", "firstName": "A", "lastName": "M", "role": "EMPLOYEE",
                           "organizationId": "org1", "isActive": True, "employeeId": e["_id"]}
    added = []

    def punch(day: str, cin: str, cout=None, **extra):
        rid = f"att_test_{day}"
        rec = {"_id": rid, "employeeId": e["_id"], "date": day, "checkInTime": cin, "checkOutTime": cout, "status": "PRESENT", "breakMinutes": 60, **extra}
        db_store.apply_shift_hours(rec)
        db_store.attendanceRecords[rid] = rec
        added.append(rid)
    yield e, {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}, punch
    for rid in added:
        db_store.attendanceRecords.pop(rid, None)


def test_leave_time_is_shift_length_from_check_in():
    win = shift_window({"name": "General", "startTime": "09:00", "endTime": "18:00", "breakMinutes": 60, "gracePeriodMinutes": 15})
    assert win["lengthMinutes"] == 540 and win["graceMinutes"] == 15
    t = leave_times("09:40", win)
    assert t["fullDayAt"] == "18:40" and t["shiftEndsAt"] == "18:00"
    assert t["halfDayAt"] == "14:40"            # 4 h work + 1 h break
    night = shift_window({"startTime": "22:00", "endTime": "06:00", "breakMinutes": 60})
    assert night["lengthMinutes"] == 480 and leave_times("22:10", night)["fullDayAt"] == "06:10"


def test_month_calendar_and_time_balance(client, emp):
    e, head, punch = emp
    month = today_str()[:7]
    # two working days earlier this month (or last month when today is early in the month)
    from app.routes.leave import holidays_for
    hols = holidays_for(e)
    days = [d for d in (date.fromisoformat(today_str()) - timedelta(days=i) for i in range(1, 25))
            if d.weekday() < 5 and d.isoformat()[:7] == month and d.isoformat() not in hols][:2]
    if len(days) < 2:
        pytest.skip("too early in the month for two past working days")
    win = shift_window(db_store.resolve_shift(e.get("shift")))
    start = win["startTime"]
    h, m = (int(x) for x in start.split(":"))
    late_in = f"{h + 1:02d}:{m:02d}"                                # an hour late
    long_out = f"{(h * 60 + m + win['lengthMinutes'] + 90) // 60 % 24:02d}:{(m + 90) % 60:02d}"
    punch(days[0].isoformat(), start, long_out)                     # full shift + 90 min
    punch(days[1].isoformat(), late_in, win["endTime"], isLate=True, status="LATE")  # 60 min short
    res = client.get(f"/api/attendance/my-month?month={month}", headers=head)
    assert res.status_code == 200, res.text
    body = res.json()
    by_day = {d["date"]: d for d in body["days"]}
    assert by_day[days[0].isoformat()]["overtimeMinutes"] == 90
    assert by_day[days[1].isoformat()]["shortMinutes"] == 60 and by_day[days[1].isoformat()]["isLate"]
    t = body["totals"]
    assert t["overtimeMinutes"] >= 90 and t["shortMinutes"] >= 60 and t["lateMarks"] >= 1
    assert any(d["kind"] == "WEEKLY_OFF" for d in body["days"])
    assert body["rules"]["graceMinutes"] == win["graceMinutes"] and len(body["rules"]["lines"]) >= 6


def test_today_shows_when_to_leave(client, emp):
    e, head, punch = emp
    punch(today_str(), "09:30")
    body = client.get("/api/attendance/my-month", headers=head).json()
    win = shift_window(db_store.resolve_shift(e.get("shift")))
    expected = leave_times("09:30", win)["fullDayAt"]
    assert body["today"]["leaveAt"]["fullDayAt"] == expected


def test_only_self_team_or_hr(client, emp, as_role):
    e, head, _ = emp
    from app.utils.workflow import is_in_team
    other = next(x for x in db_store.employees.values() if x["_id"] != e["_id"] and not is_in_team(e["_id"], x["_id"]))
    assert client.get(f"/api/attendance/my-month?employeeId={other['_id']}", headers=head).status_code == 403
    assert client.get(f"/api/attendance/my-month?employeeId={other['_id']}", headers=as_role("HR")).status_code in (200, 400)

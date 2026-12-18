"""Scheduled reports: quarterly and yearly frequencies, the period each run covers, automatic sending."""
import asyncio
from datetime import date

import pytest

from app.routes import reports as R
from app.stores.modules_store import modules_store
from app.utils.report_schedule_dates import next_run, period_for


def test_quarterly_and_yearly_dates():
    assert next_run("QUARTERLY", date(2027, 2, 14)) == date(2027, 4, 1)
    assert next_run("QUARTERLY", date(2027, 4, 1)) == date(2027, 7, 1)
    assert next_run("QUARTERLY", date(2027, 11, 30)) == date(2028, 1, 1)
    assert next_run("YEARLY", date(2027, 2, 14)) == date(2027, 4, 1)
    assert next_run("YEARLY", date(2027, 4, 1)) == date(2028, 4, 1)
    assert next_run("YEARLY", date(2027, 4, 1), "CALENDAR") == date(2028, 1, 1)
    q = period_for("QUARTERLY", date(2027, 4, 1))
    assert (q["from"], q["to"], q["label"]) == ("2027-01-01", "2027-03-31", "Q4 FY 2026-27 (Jan-Mar 2027)")
    assert period_for("QUARTERLY", date(2027, 7, 1))["label"].startswith("Q1 FY 2027-28")
    y = period_for("YEARLY", date(2027, 4, 1))
    assert (y["from"], y["to"], y["fy"]) == ("2026-04-01", "2027-03-31", "2026-27")
    c = period_for("YEARLY", date(2027, 1, 1), "CALENDAR")
    assert (c["from"], c["to"], c["label"]) == ("2026-01-01", "2026-12-31", "Calendar year 2026")


@pytest.fixture
def mails(monkeypatch):
    sent = []

    async def fake_send(mail):
        sent.append(mail)
        return {"simulated": True}

    monkeypatch.setattr(R, "send_mail", fake_send)
    before = set(modules_store.reportSchedules)
    yield sent
    for k in set(modules_store.reportSchedules) - before:
        modules_store.reportSchedules.pop(k)


def test_schedule_quarterly_and_send_when_due(client, as_role, mails):
    hr = as_role("HR")
    from app.stores.db_store import db_store
    email = next(u["email"] for u in db_store.users.values() if u["_id"] == "u_HR_org1")
    res = client.post("/api/reports-schedules", headers=hr, json={"reportKey": "headcount", "frequency": "QUARTERLY", "recipients": [email]})
    assert res.status_code == 201, res.text
    s = res.json()["schedule"]
    assert s["nextRunOn"] == next_run("QUARTERLY", date.today()).isoformat() and s["nextPeriod"].startswith("Q")
    y = client.post("/api/reports-schedules", headers=hr, json={"reportKey": "headcount", "frequency": "YEARLY", "yearBasis": "CALENDAR", "recipients": [email]}).json()["schedule"]
    assert y["nextRunOn"].endswith("-01-01") and y["yearBasis"] == "CALENDAR"
    assert client.post("/api/reports-schedules", headers=hr, json={"reportKey": "headcount", "frequency": "HOURLY", "recipients": [email]}).status_code == 400
    assert client.delete(f"/api/reports-schedules/{y['_id']}", headers=hr).status_code == 200

    # nothing is due today; on the due date it goes out once, for the quarter just ended, and moves on
    assert asyncio.run(R.run_due_schedules(date.today()))["sent"] == 0
    due = date.fromisoformat(s["nextRunOn"])
    others = {k: v for k, v in modules_store.reportSchedules.items() if k != s["_id"]}
    for v in others.values():
        v["_paused"], v["active"] = v.get("active", True), False
    try:
        assert asyncio.run(R.run_due_schedules(due))["sent"] == 1
        assert len(mails) == 1 and "Q" in mails[0]["subject"] and "FY" in mails[0]["subject"]
        assert modules_store.reportSchedules[s["_id"]]["nextRunOn"] == next_run("QUARTERLY", due).isoformat()
        assert asyncio.run(R.run_due_schedules(due))["sent"] == 0       # not twice
    finally:
        for v in others.values():
            v["active"] = v.pop("_paused")
    assert client.delete(f"/api/reports-schedules/{s['_id']}", headers=hr).json()["schedule"]["active"] is False

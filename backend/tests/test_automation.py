"""Autopilot: each automation is off until switched on, does a day's work once, and never decides for a person."""
from datetime import date, datetime, timedelta, timezone

import pytest

from app.auth.security import generate_token
from app.services import automation as auto
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import today_str

TODAY = date.fromisoformat(today_str())


def _iso(days_ago: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days_ago)).isoformat().replace("+00:00", "Z")


def _user(uid, role, emp_id=None, email=None):
    db_store.users[uid] = {"_id": uid, "email": email or f"{uid}@example.com", "firstName": uid, "lastName": "T", "role": role,
                           "organizationId": "org1", "isActive": True, **({"employeeId": emp_id} if emp_id else {})}
    if emp_id and emp_id in db_store.employees:
        db_store.employees[emp_id]["userId"] = uid
    return {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}


def _emp(eid, first, manager=None, **extra):
    db_store.employees[eid] = {"_id": eid, "firstName": first, "lastName": "Test", "employeeCode": eid.upper(), "status": "ACTIVE",
                               "organizationId": "org1", "department": "QA", "designation": "Tester", "reportingManagerId": manager,
                               "joiningDate": "2024-01-15", **extra}
    return db_store.employees[eid]


@pytest.fixture
def box(client, monkeypatch):
    """Clean Autopilot state, captured emails, daytime office hour."""
    sent = []

    async def fake_send(m):
        sent.append(m)
        return {"simulated": True}
    monkeypatch.setattr(auto, "send_mail", fake_send)
    monkeypatch.setattr(auto, "_office_hour", lambda: 10)
    saved = dict(modules_store.automation)
    modules_store.automation.clear()
    made = {"emps": [], "users": []}
    yield {"sent": sent, "made": made}
    modules_store.automation.clear()
    modules_store.automation.update(saved)
    for k in [k for k in db_store.employees if k.startswith("emp_ap_")]:
        db_store.employees.pop(k)
    for k in [k for k in db_store.users if k.startswith("u_ap_")]:
        db_store.users.pop(k)
    for store in (modules_store.leaveRequests, modules_store.autopilotTasks, modules_store.issuedLetters, modules_store.payslips,
                  modules_store.assetRequests, modules_store.tickets, modules_store.fullFinalSettlements):
        for k in [k for k, v in store.items() if "ap_" in k or (isinstance(v, dict) and str(v.get("employeeId") or "").startswith("emp_ap_"))]:
            store.pop(k)


def _enable(key, **conf):
    auto.settings()[key].update({"enabled": True, **conf})


def _to(sent, addr):
    return [m for m in sent if m["to"] == addr]


def _team():
    _emp("emp_ap_boss", "Boss")
    _emp("emp_ap_mgr", "Manager", "emp_ap_boss")
    _emp("emp_ap_me", "Asha", "emp_ap_mgr")
    return {"boss": _user("u_ap_boss", "MANAGER", "emp_ap_boss"), "mgr": _user("u_ap_mgr", "MANAGER", "emp_ap_mgr"),
            "me": _user("u_ap_me", "EMPLOYEE", "emp_ap_me")}


def _leave(lid, days_ago, start=None):
    start = start or (TODAY + timedelta(days=10)).isoformat()
    modules_store.leaveRequests[lid] = {"_id": lid, "employeeId": "emp_ap_me", "employeeName": "Asha Test", "employeeCode": "EMP_AP_ME",
                                        "leaveType": "CL", "startDate": start, "endDate": start, "daysCount": 1, "paidDays": 1, "lopDays": 0,
                                        "status": "PENDING", "approverId": "emp_ap_mgr", "appliedAt": _iso(days_ago), "reason": "Family",
                                        "history": [{"action": "APPLIED", "by": "Asha Test", "at": _iso(days_ago)}]}


def test_everything_is_off_until_switched_on(client, box, as_role):
    _team()
    _leave("leave_ap_1", 9)
    out = client.post("/api/automation/run", json={}, headers=as_role("ADMIN")).json()
    assert out["emails"] == 0 and out["counts"] == {}
    view = client.get("/api/automation", headers=as_role("HR")).json()
    assert all(not view["settings"][j["key"]]["enabled"] for j in view["jobs"])
    assert client.get("/api/automation", headers=as_role("EMPLOYEE")).status_code == 403
    assert client.put("/api/automation/settings/dailyDigest", json={"enabled": True}, headers=as_role("FINANCE")).status_code == 403
    bad = client.put("/api/automation/settings/approvalReminders", json={"enabled": True, "remindAfterDays": 5, "escalateAfterDays": 3},
                     headers=as_role("HR"))
    assert bad.status_code == 400


def test_reminder_then_escalation_once_each(client, box, as_role):
    _team()
    _enable("approvalReminders", remindAfterDays=2, escalateAfterDays=4)
    _leave("leave_ap_r", 3)
    _leave("leave_ap_e", 6)
    _leave("leave_ap_new", 0.5)
    client.post("/api/automation/run", json={"only": "approvalReminders"}, headers=as_role("ADMIN"))
    mgr_mails = _to(box["sent"], "u_ap_mgr@example.com")
    assert any("Reminder" in m["subject"] for m in mgr_mails)              # 3 days: reminded
    assert any("Escalated" in m["subject"] for m in mgr_mails)             # 6 days: told it was escalated
    overdue = [m for m in box["sent"] if m["subject"].startswith("Overdue")]
    assert overdue and not any(m["to"] in ("u_ap_mgr@example.com", "u_ap_boss@example.com") for m in overdue)  # ... and the next level is told
    assert not any("new" in m["text"] for m in mgr_mails if "leave_ap_new" in m["text"])
    n = len(box["sent"])
    client.post("/api/automation/run", json={"only": "approvalReminders"}, headers=as_role("ADMIN"))
    assert len(box["sent"]) == n                                            # nothing twice


def test_daily_digest_and_approve_from_email(client, box, as_role):
    _team()
    _enable("dailyDigest")
    _enable("emailApprovals", hours=72)
    auto.remember_urls("http://app.test", "http://api.test")
    _leave("leave_ap_d", 1)
    client.post("/api/automation/run", json={"only": "dailyDigest"}, headers=as_role("ADMIN"))
    digest = _to(box["sent"], "u_ap_mgr@example.com")
    assert digest and digest[0]["subject"].startswith("You have 1 approval")
    assert "/api/workflow/email-action?t=" in digest[0]["html"]
    from app.services.email_actions import read_token
    tokens = [t for t in (l.split("t=", 1)[1] for l in digest[0]["text"].split() if "email-action?t=" in l) if read_token(t)]
    approve = next(t for t in tokens if read_token(t)["a"] == "APPROVE")
    reject = next(t for t in tokens if read_token(t)["a"] == "REJECT")
    page = client.get(f"/api/workflow/email-action?t={approve}")
    assert page.status_code == 200 and "Confirm" in page.text                  # opening the link changes nothing
    assert modules_store.leaveRequests["leave_ap_d"]["status"] == "PENDING"
    assert client.post("/api/workflow/email-action", data={"t": reject}).status_code == 400   # reject needs a comment
    done = client.post("/api/workflow/email-action", data={"t": approve, "comment": "ok"})
    assert done.status_code == 200, done.text
    assert modules_store.leaveRequests["leave_ap_d"]["status"] == "APPROVED"
    assert client.post("/api/workflow/email-action", data={"t": approve}).status_code == 410  # works once
    assert client.post("/api/workflow/email-action", data={"t": reject, "comment": "x"}).status_code == 409  # request moved on
    assert client.get("/api/workflow/email-action?t=garbage").status_code == 410


def test_payroll_autopilot_prepares_and_reports(client, box, as_role, monkeypatch):
    from app.routes import ai_assist, payroll
    calls = []

    def fake_prepare(month, user, by_label=None):
        calls.append((month, user["_id"], by_label))
        modules_store.payrollRuns[month] = {"_id": month, "status": "PENDING_APPROVAL"}
        return {"generatedCount": 3, "totals": {"netSalary": 150000}, "exceptions": []}
    monkeypatch.setattr(payroll, "prepare_run", fake_prepare)
    monkeypatch.setattr(ai_assist, "payroll_anomalies", lambda m: [{"employeeName": "X", "severity": "HIGH", "check": "Zero pay", "detail": "net 0"}])
    month = auto._prev_month(TODAY.isoformat()[:7])
    saved_run = modules_store.payrollRuns.pop(month, None)
    as_role("FINANCE")
    _enable("payrollAutopilot", prepareDay=1, finaliseAttendance=False)
    try:
        client.post("/api/automation/run", json={"only": "payrollAutopilot"}, headers=as_role("ADMIN"))
        assert calls == [(month, "system", "Payroll autopilot")]
        mail = _to(box["sent"], "u_FINANCE_org1@example.com")
        assert mail and "ready for approval" in mail[0]["subject"] and "Zero pay" in mail[0]["text"]
        client.post("/api/automation/run", json={"only": "payrollAutopilot"}, headers=as_role("ADMIN"))
        assert len(calls) == 1
    finally:
        modules_store.payrollRuns.pop(month, None)
        if saved_run:
            modules_store.payrollRuns[month] = saved_run


def test_compliance_calendar_and_marking_done(client, box, as_role):
    _emp("emp_ap_p", "Payee", panNumber="ABCDE1234F")
    month = auto._prev_month(TODAY.isoformat()[:7])
    modules_store.payslips["pay_ap_1"] = {"_id": "pay_ap_1", "employeeId": "emp_ap_p", "employeeName": "Payee Test", "month": month, "status": "PAID",
                                          "grossSalary": 100000, "netSalary": 80000, "tds": 9000, "providentFund": 1800, "esic": 0,
                                          "professionalTax": 200, "earnings": [], "deductions": []}
    items = client.get("/api/automation/compliance", headers=as_role("FINANCE")).json()["items"]
    keys = {i["key"]: i for i in items}
    assert f"pf|{month}" in keys and keys[f"pf|{month}"]["amount"] >= 1800
    assert f"pt|{month}" in keys
    assert f"esi|{month}" not in keys or keys[f"esi|{month}"]["amount"] > 0
    assert client.post(f"/api/automation/compliance/pf|{month}/done", json={}, headers=as_role("FINANCE")).status_code == 400
    assert client.post(f"/api/automation/compliance/pf|{month}/done", json={"reference": "TRRN123"}, headers=as_role("AUDITORS")).status_code == 403
    after = client.post(f"/api/automation/compliance/pf|{month}/done", json={"reference": "TRRN123"}, headers=as_role("FINANCE")).json()["items"]
    assert next(i for i in after if i["key"] == f"pf|{month}")["status"] == "DONE"
    client.delete(f"/api/automation/compliance/pf|{month}/done", headers=as_role("FINANCE"))
    auto.state()["compliance"].pop(f"pf|{month}", None)


def test_joiner_kit_and_welcome_email(client, box, as_role):
    _emp("emp_ap_mgr", "Manager")
    _user("u_ap_mgr", "MANAGER", "emp_ap_mgr")
    join = (TODAY + timedelta(days=2)).isoformat()
    emp = _emp("emp_ap_new", "Neha", "emp_ap_mgr", joiningDate=join, personalEmail="neha.personal@example.com")
    _enable("joinerAutopilot", welcomeDaysBefore=3)
    done = auto.on_employee_hired(emp, db_store.users.get("u_HR_org1") or {"_id": "x", "role": "HR"})
    assert any("laptop" in d for d in done) and any("ticket" in d for d in done)
    assert any(r["employeeId"] == "emp_ap_new" and r["type"] == "LAPTOP" and r["status"] == "PENDING_ISSUE" for r in modules_store.assetRequests.values())
    assert any("emp_ap_new" == t.get("aboutEmployeeId") and t["queue"] == "IT_ADMIN" for t in modules_store.tickets.values())
    tasks = [t for t in modules_store.autopilotTasks.values() if t["employeeId"] == "emp_ap_new"]
    assert {t["ownerRole"] for t in tasks} == {"HR", "IT", "MANAGER"}
    assert auto.on_employee_hired(emp, {"_id": "x"}) == []                 # once only
    mine = client.get("/api/automation/tasks", headers=_user("u_ap_mgr", "MANAGER", "emp_ap_mgr")).json()["tasks"]
    assert mine and all(t["ownerRole"] == "MANAGER" for t in mine)
    other = _user("u_ap_other", "EMPLOYEE")
    assert client.post(f"/api/automation/tasks/{mine[0]['_id']}/done", json={}, headers=other).status_code == 403
    assert client.post(f"/api/automation/tasks/{mine[0]['_id']}/done", json={}, headers=_user("u_ap_mgr", "MANAGER", "emp_ap_mgr")).json()["task"]["status"] == "DONE"
    client.post("/api/automation/run", json={"only": "joinerAutopilot"}, headers=as_role("ADMIN"))
    assert any(m["subject"].startswith("Welcome") for m in _to(box["sent"], "neha.personal@example.com"))


def test_offer_acceptance_creates_the_employee(client, box, as_role, monkeypatch):
    from app.routes import recruitment
    _enable("joinerAutopilot", autoCreateEmployee=True)
    called = []

    async def fake_convert(cid, request, user):
        called.append(cid)
        return {"message": "Neha is now employee E1.", "employee": {"_id": "emp_x"}}
    monkeypatch.setattr(recruitment, "convert_to_employee", fake_convert)
    out = __import__("asyncio").run(auto.on_offer_accepted({"_id": "cand_ap", "fullName": "Neha"}, None, {"_id": "h", "role": "HR"}))
    assert called == ["cand_ap"] and out["created"]
    out = __import__("asyncio").run(auto.on_offer_accepted({"_id": "cand_ap"}, None, {"_id": "m", "role": "MANAGER"}))
    assert out["created"] is False


def test_exit_kit_and_letters(client, box, as_role):
    _emp("emp_ap_mgr", "Manager")
    _emp("emp_ap_leaver", "Ravi", "emp_ap_mgr")
    lwd = (TODAY - timedelta(days=1)).isoformat()
    sep = {"_id": "sep_ap_1", "employeeId": "emp_ap_leaver", "employeeName": "Ravi Test", "employeeCode": "EMP_AP_LEAVER", "status": "HR_APPROVED",
           "lastWorkingDay": lwd, "fnf": {"status": "INITIATED"}, "clearances": {}}
    modules_store.fullFinalSettlements["sep_ap_1"] = sep
    _enable("exitAutopilot", prepareSettlement=False, accessRemoval=True, experienceLetter=True)
    import asyncio
    done = asyncio.run(auto.on_exit_approved(sep, {"_id": "h", "role": "HR", "firstName": "H"}))
    assert any("access-removal" in d for d in done)
    assert {t["ownerRole"] for t in modules_store.autopilotTasks.values() if t["employeeId"] == "emp_ap_leaver"} == {"HR", "IT", "ADMIN", "MANAGER"}
    client.post("/api/automation/run", json={"only": "exitAutopilot"}, headers=as_role("ADMIN"))
    kinds = {l["kind"] for l in modules_store.issuedLetters.values() if l["employeeId"] == "emp_ap_leaver"}
    assert kinds == {"EXPERIENCE", "RELIEVING"}
    letter = next(l for l in modules_store.issuedLetters.values() if l["employeeId"] == "emp_ap_leaver" and l["kind"] == "EXPERIENCE")
    assert "Ravi" in letter["content"] and letter["status"] == "DRAFT"
    hr = as_role("HR")
    assert client.get("/api/automation/letters", headers=as_role("EMPLOYEE")).status_code == 403
    edited = client.put(f"/api/automation/letters/{letter['_id']}", json={"content": "<p>Hello Ravi</p><script>alert(1)</script>"}, headers=hr).json()["letter"]
    assert "script" not in edited["content"]
    db_store.employees["emp_ap_leaver"]["personalEmail"] = "ravi.home@example.com"
    issued = client.post(f"/api/automation/letters/{letter['_id']}/issue", headers=hr).json()["letter"]
    assert issued["status"] == "ISSUED" and issued["sentTo"] == "ravi.home@example.com"
    assert client.post(f"/api/automation/letters/{letter['_id']}/issue", headers=hr).status_code == 409


def test_confirmation_and_increment_letters(client, box, as_role):
    _emp("emp_ap_prob", "Priya", probationEndDate=(TODAY + timedelta(days=5)).isoformat(),
         salaryRevisions=[{"_id": "rev_ap", "status": "APPROVED", "oldSalary": 600000, "newSalary": 660000, "effectiveFrom": "2027-01-01",
                           "approvedOn": _iso(1)}])
    _enable("eventLetters", confirmationDaysBefore=7, increment=True)
    client.post("/api/automation/run", json={"only": "eventLetters"}, headers=as_role("ADMIN"))
    letters = {l["kind"]: l for l in modules_store.issuedLetters.values() if l["employeeId"] == "emp_ap_prob"}
    assert set(letters) == {"CONFIRMATION", "INCREMENT"}
    assert "₹6,60,000" in letters["INCREMENT"]["content"] and "10.0%" in letters["INCREMENT"]["content"]
    client.post("/api/automation/run", json={"only": "eventLetters"}, headers=as_role("ADMIN"))
    assert sum(1 for l in modules_store.issuedLetters.values() if l["employeeId"] == "emp_ap_prob") == 2


def test_birthday_expiry_data_quality(client, box, as_role):
    _emp("emp_ap_bday", "Kiran", dob=f"1990-{TODAY.month:02d}-{TODAY.day:02d}", statutory={"panNumber": "ABCDE1234F"})
    _emp("emp_ap_dup", "Copy", statutory={"panNumber": "ABCDE1234F"})
    _user("u_ap_bday", "EMPLOYEE", "emp_ap_bday")
    _enable("celebrations")
    client.post("/api/automation/run", json={"only": "celebrations"}, headers=as_role("ADMIN"))
    assert any("birthday" in m["subject"].lower() for m in _to(box["sent"], "u_ap_bday@example.com"))
    db_store.documents["doc_ap_pass"] = {"_id": "doc_ap_pass", "employeeId": "emp_ap_bday", "title": "Passport", "category": "IDENTITY",
                                         "expiryDate": (TODAY + timedelta(days=7)).isoformat(), "status": "VERIFIED"}
    _enable("expiryReminders", firstDays=30, secondDays=7)
    try:
        client.post("/api/automation/run", json={"only": "expiryReminders"}, headers=as_role("ADMIN"))
        assert any("Passport" in m["subject"] for m in _to(box["sent"], "u_ap_bday@example.com"))
    finally:
        db_store.documents.pop("doc_ap_pass", None)
    dq = client.get("/api/automation/data-quality", headers=as_role("HR")).json()
    dup = next(d for d in dq["duplicates"] if d["field"] == "PAN" and any(e["employeeId"] == "emp_ap_dup" for e in d["employees"]))
    assert dup["value"] == "XXXXXX234F"                                    # masked
    assert any(m["employeeId"] == "emp_ap_dup" and "bank details" in m["missing"] for m in dq["missing"])
    assert client.get("/api/automation/data-quality", headers=as_role("FINANCE")).status_code == 403


def test_missed_punch_and_team_clash(client, box, as_role):
    team = _team()
    day = TODAY - timedelta(days=1)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    modules_store.holidays.pop(day.isoformat(), None)
    db_store.attendanceRecords["att_ap_1"] = {"_id": "att_ap_1", "employeeId": "emp_ap_me", "date": day.isoformat(), "checkInTime": "09:40", "status": "PRESENT"}
    try:
        days = client.get("/api/attendance/missed-punches", headers=team["me"]).json()["days"]
        assert any(d["date"] == day.isoformat() and d["kind"] == "MISSED_CHECK_OUT" for d in days)
        _enable("missedPunch")
        client.post("/api/automation/run", json={"only": "missedPunch"}, headers=as_role("ADMIN"))
        assert any("missed a punch" in m["subject"] for m in _to(box["sent"], "u_ap_me@example.com"))
    finally:
        db_store.attendanceRecords.pop("att_ap_1", None)
    _emp("emp_ap_peer", "Peer", "emp_ap_mgr")
    start = (TODAY + timedelta(days=20)).isoformat()
    modules_store.leaveRequests["leave_ap_peer"] = {"_id": "leave_ap_peer", "employeeId": "emp_ap_peer", "status": "APPROVED", "startDate": start, "endDate": start}
    out = client.get(f"/api/leave/team-overlap?start={start}&end={start}", headers=team["me"]).json()
    assert [p["employeeId"] for p in out["people"]] == ["emp_ap_peer"]


def test_assistant_proposes_actions_without_doing_them(client, box):
    team = _team()
    before = len(modules_store.leaveRequests)
    res = client.post("/api/ai/chat", json={"prompt": "Apply sick leave tomorrow"}, headers=team["me"]).json()
    assert res["action"]["kind"] == "APPLY_LEAVE" and res["action"]["params"]["leaveType"] == "SL"
    assert res["action"]["params"]["startDate"] == (TODAY + timedelta(days=1)).isoformat()
    assert len(modules_store.leaveRequests) == before                       # only proposed
    res = client.post("/api/ai/chat", json={"prompt": "Raise a ticket: my laptop is not working"}, headers=team["me"]).json()
    assert res["action"]["kind"] == "RAISE_TICKET" and res["action"]["params"]["category"] == "IT"
    modules_store.payslips["pay_ap_me"] = {"_id": "pay_ap_me", "employeeId": "emp_ap_me", "month": "2026-11", "monthName": "November 2026", "status": "PAID",
                                           "grossSalary": 50000, "totalDeductions": 5000, "netSalary": 45000, "earnings": [], "deductions": []}
    res = client.post("/api/ai/chat", json={"prompt": "email my payslip for november"}, headers=team["me"]).json()
    assert res["action"]["kind"] == "EMAIL_PAYSLIP" and res["action"]["params"]["month"] == "2026-11"
    sent = client.post("/api/ai/actions/email-payslip", json={"month": "2026-11"}, headers=team["me"]).json()
    assert sent["to"] == "u_ap_me@example.com"
    assert client.post("/api/ai/actions/email-payslip", json={"month": "2026-11"}, headers=team["mgr"]).status_code == 404  # only your own


def test_cron_needs_the_secret(client):
    assert client.get("/api/automation/cron").status_code == 401
    assert client.get("/api/automation/cron", headers={"Authorization": "Bearer cron"}).status_code == 200


def test_compliance_due_days_on_the_card(client, box, as_role):
    """PF, ESI and PT share one due day; TDS has its own; there is no 'Payroll for' choice and no 'ECR' wording."""
    jobs = {j["key"]: j for j in auto.JOBS}
    assert "monthOffset" not in [f["key"] for f in jobs["payrollAutopilot"]["fields"]]
    assert [f["key"] for f in jobs["compliance"]["fields"]] == ["remindDaysBefore", "statutoryDueDay", "tdsDueDay"]
    assert "ECR" not in jobs["compliance"]["description"]
    month = "2026-01"
    _emp("emp_ap_d", "Dues", panNumber="ABCDE1234F")
    modules_store.payslips["pay_ap_d"] = {"_id": "pay_ap_d", "employeeId": "emp_ap_d", "employeeName": "Dues Test", "month": month, "status": "PAID",
                                          "grossSalary": 100000, "netSalary": 80000, "tds": 9000, "providentFund": 1800, "esic": 300,
                                          "professionalTax": 200, "earnings": [], "deductions": []}
    _enable("compliance", statutoryDueDay=20, tdsDueDay=10)
    try:
        keys = {i["key"]: i for i in auto.compliance_items(date(2026, 2, 1))}
        assert keys[f"pf|{month}"]["dueDate"] == keys[f"esi|{month}"]["dueDate"] == keys[f"pt|{month}"]["dueDate"] == "2026-02-20"
        assert "ECR" not in keys[f"pf|{month}"]["title"] + keys[f"pf|{month}"]["detail"]
        assert keys[f"tds|{month}"]["dueDate"] == "2026-02-10"
        # the old settings are dropped
        auto.settings()["compliance"]["ptDueDay"] = 30
        assert "ptDueDay" not in auto.settings()["compliance"]
        # the save checks the new fields
        bad = client.put("/api/automation/settings/compliance", json={"tdsDueDay": 40}, headers=as_role("ADMIN"))
        assert bad.status_code == 400 and "TDS payment due" in bad.text
    finally:
        modules_store.payslips.pop("pay_ap_d", None)
        auto.settings()["compliance"].update({"statutoryDueDay": 15, "tdsDueDay": 7})

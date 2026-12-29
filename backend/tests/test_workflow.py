"""Workflow: Review (waiting for me) and Monitor (what I may see) across every approval in the HRMS."""
from datetime import date, timedelta

import pytest

from app.auth.security import generate_token
from app.routes.workflow import FLOWS
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store


def _login(uid: str, role: str, emp_id=None) -> dict:
    db_store.users[uid] = {"_id": uid, "email": f"{uid}@example.com", "firstName": uid, "lastName": "T", "role": role,
                           "organizationId": "org1", "isActive": True, **({"employeeId": emp_id} if emp_id else {})}
    return {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}


@pytest.fixture
def people(client):
    """An employee, their manager and an unrelated employee, each with a login."""
    def person(eid, first, mgr_id=None):
        db_store.employees[eid] = {"_id": eid, "firstName": first, "lastName": "Wf", "employeeCode": eid.upper(), "email": f"{eid}@example.com",
                                   "status": "ACTIVE", "organizationId": "org1", "department": "QA", "designation": "Tester",
                                   **({"reportingManagerId": mgr_id} if mgr_id else {})}
        return db_store.employees[eid]
    mgr = person("wf_mgr", "Manager")
    emp = person("wf_emp", "Member", mgr["_id"])
    other = person("wf_other", "Other")
    before_req, before_docs = set(modules_store.attendanceRequests), set(db_store.documents)
    yield {"emp": emp, "mgr": mgr, "h_emp": _login("u_wf_emp", "EMPLOYEE", emp["_id"]), "h_mgr": _login("u_wf_mgr", "MANAGER", mgr["_id"]),
           "h_other": _login("u_wf_other", "EMPLOYEE", other["_id"])}
    for k in set(modules_store.attendanceRequests) - before_req:
        modules_store.attendanceRequests.pop(k, None)
    for k in set(db_store.documents) - before_docs:
        db_store.documents.pop(k, None)
    for k in ("wf_mgr", "wf_emp", "wf_other"):
        db_store.employees.pop(k, None)


def _regularization(emp, mgr, day_offset=3) -> str:
    day = (date.today() - timedelta(days=day_offset)).isoformat()
    rid = f"attreq_wf_{day_offset}"
    modules_store.attendanceRequests[rid] = {
        "_id": rid, "kind": "REGULARIZATION", "employeeId": emp["_id"], "employeeName": f"{emp['firstName']} {emp['lastName']}",
        "employeeCode": emp.get("employeeCode"), "date": day, "reason": "Forgot to punch", "checkInTime": "09:30", "checkOutTime": "18:30",
        "previous": {}, "status": "PENDING", "approverId": mgr["_id"], "raisedAt": f"{day}T10:00:00.000Z"}
    return rid


def ids(res) -> set:
    assert res.status_code == 200, res.text
    return {(i["type"], i["id"]) for i in res.json()["items"]}


def test_review_and_monitor_follow_who_may_act_and_see(client, as_role, people):
    rid = _regularization(people["emp"], people["mgr"])
    key = ("regularization", rid)
    assert key in ids(client.get("/api/workflow/items?view=review", headers=people["h_mgr"]))
    assert key not in ids(client.get("/api/workflow/items?view=review", headers=people["h_emp"]))          # never your own
    assert key in ids(client.get("/api/workflow/items?view=monitor&state=PENDING", headers=people["h_emp"]))  # but you can track it
    assert key not in ids(client.get("/api/workflow/items?view=monitor&state=PENDING", headers=people["h_other"]))
    assert key in ids(client.get("/api/workflow/items?view=monitor&state=PENDING&type=regularization", headers=as_role("HR")))
    item = client.get(f"/api/workflow/items/regularization/{rid}", headers=people["h_mgr"]).json()["item"]
    assert item["canAct"] and item["capacity"] == "Manager" and item["currentlyWith"] and item["timeline"][0]["action"] == "Submitted the request"
    assert client.get(f"/api/workflow/items/regularization/{rid}", headers=people["h_other"]).status_code == 403
    types = client.get("/api/workflow/types", headers=people["h_mgr"]).json()
    assert next(t for t in types["types"] if t["id"] == "regularization")["review"] >= 1 and types["review"] >= 1


def test_acting_uses_the_modules_own_rules(client, as_role, people):
    rid = _regularization(people["emp"], people["mgr"])
    # someone who is not the approver cannot act
    assert client.post(f"/api/workflow/items/regularization/{rid}/act", json={"action": "APPROVE"}, headers=people["h_other"]).status_code == 403
    # rejecting needs a comment
    assert client.post(f"/api/workflow/items/regularization/{rid}/act", json={"action": "REJECT"}, headers=people["h_mgr"]).status_code == 400
    res = client.post(f"/api/workflow/items/regularization/{rid}/act", json={"action": "APPROVE", "comment": "ok"}, headers=people["h_mgr"])
    assert res.status_code == 200, res.text
    assert res.json()["item"]["state"] == "COMPLETED" and modules_store.attendanceRequests[rid]["status"] == "APPROVED"
    rec = next(r for r in db_store.attendanceRecords.values()
               if r["employeeId"] == people["emp"]["_id"] and r["date"] == modules_store.attendanceRequests[rid]["date"])
    assert rec["checkInTime"] == "09:30" and rec.get("isRegularized")
    assert ("regularization", rid) in ids(client.get("/api/workflow/items?view=monitor&state=COMPLETED", headers=people["h_emp"]))
    # a second decision is refused
    assert client.post(f"/api/workflow/items/regularization/{rid}/act", json={"action": "APPROVE"}, headers=people["h_mgr"]).status_code == 403


def test_bulk_actions_report_each_request(client, as_role, people):
    a = _regularization(people["emp"], people["mgr"], 4)
    b = _regularization(people["emp"], people["mgr"], 5)
    res = client.post("/api/workflow/act", json={"items": [{"type": "regularization", "id": a}, {"type": "regularization", "id": b},
                                                           {"type": "regularization", "id": "nope"}], "action": "REJECT", "comment": "Not needed"},
                      headers=people["h_mgr"])
    assert res.status_code == 200 and res.json()["done"] == 2 and res.json()["failed"] == 1
    assert modules_store.attendanceRequests[a]["status"] == modules_store.attendanceRequests[b]["status"] == "REJECTED"
    assert client.post("/api/workflow/act", json={"items": [], "action": "APPROVE"}, headers=people["h_mgr"]).status_code == 400


def test_documents_are_verified_by_hr(client, as_role, people):
    did = "doc_wf_1"
    db_store.documents[did] = {"_id": did, "employeeId": people["emp"]["_id"], "employeeName": "x", "title": "PAN card", "category": "ID",
                               "status": "PENDING", "uploadedAt": "2026-12-01T10:00:00.000Z", "fileName": "pan.pdf"}
    hr = as_role("HR")
    assert ("document", did) in ids(client.get("/api/workflow/items?view=review&type=document", headers=hr))
    assert ("document", did) not in ids(client.get("/api/workflow/items?view=review&type=document", headers=people["h_mgr"]))
    res = client.post(f"/api/workflow/items/document/{did}/act", json={"action": "APPROVE"}, headers=hr)
    assert res.status_code == 200, res.text
    assert db_store.documents[did]["status"] == "VERIFIED"


def test_every_workflow_lists_without_errors(client, as_role):
    sa = as_role("SUPER_ADMIN")
    types = client.get("/api/workflow/types", headers=sa).json()["types"]
    assert {t["id"] for t in types} == set(FLOWS) and len(FLOWS) >= 20
    for state in ("PENDING", "COMPLETED"):
        res = client.get(f"/api/workflow/items?view=monitor&state={state}", headers=sa)
        assert res.status_code == 200
        for i in res.json()["items"]:
            assert i["title"] and i["status"] and i["typeLabel"]
    assert client.get("/api/workflow/items?view=other", headers=sa).status_code == 400
    assert client.get("/api/workflow/items?type=bogus", headers=sa).status_code == 404
    assert client.get("/api/workflow/items?view=review", headers=as_role("EMPLOYEE")).status_code == 200


def test_workflow_reports_follow_what_each_user_may_see(client, as_role, people):
    rid = _regularization(people["emp"], people["mgr"], day_offset=4)
    period = f"from={date.today().replace(day=1) - timedelta(days=40)}&to={date.today()}"

    keys = {r["key"] for r in client.get("/api/reports", headers=as_role("HR")).json()["reports"]}
    assert {"workflow-summary", "workflow-register"} <= keys

    reg = client.get(f"/api/reports/workflow-register?{period}&workflow=regularization", headers=people["h_mgr"])
    assert reg.status_code == 200, reg.text
    row = next(r for r in reg.json()["rows"] if r["employeeCode"] == "WF_EMP")
    assert row["outcome"] == "Pending" and row["currentlyWith"]
    assert row["days"] >= 3 and row["completedOn"] == ""

    summ = client.get(f"/api/reports/workflow-summary?{period}", headers=as_role("ADMIN")).json()
    assert summ["columns"][0] == "workflow" and any(r["pending"] >= 1 for r in summ["rows"])

    # an employee without a team has no workflow reports
    assert client.get(f"/api/reports/workflow-register?{period}", headers=people["h_other"]).status_code == 403
    assert client.get(f"/api/reports/workflow-register?{period}&workflow=nope", headers=as_role("ADMIN")).status_code == 400
    assert rid in modules_store.attendanceRequests


def test_finance_verifies_claims_and_requests_show_their_date(client, as_role, people):
    from app.stores.modules_store import modules_store as ms
    cid = "exp_wf_verify"
    ms.expenseClaims[cid] = {"_id": cid, "employeeId": people["emp"]["_id"], "employeeName": "Member Wf", "title": "Taxi", "category": "TRAVEL",
                             "amount": 450, "status": "PENDING_FINANCE", "submittedAt": "2026-12-20T10:00:00.000Z", "history": []}
    try:
        res = client.get("/api/workflow/items/expense/" + cid, headers=as_role("FINANCE"))
        assert res.status_code == 200, res.text
        assert [a["label"] for a in res.json()["item"]["actions"]] == ["Verify", "Reject"]
    finally:
        ms.expenseClaims.pop(cid, None)
    rid = _regularization(people["emp"], people["mgr"], 6)
    it = client.get(f"/api/workflow/items/regularization/{rid}", headers=people["h_mgr"]).json()["item"]
    assert it["summary"].startswith(modules_store.attendanceRequests[rid]["date"]) and "Forgot to punch" in it["summary"]


def test_manager_and_it_give_their_own_exit_clearances(client, as_role, people):
    pending = {"cleared": False, "remarks": "", "clearedBy": ""}
    sid = "fnf_wf_clear"
    modules_store.fullFinalSettlements[sid] = {
        "_id": sid, "employeeId": people["emp"]["_id"], "employeeName": "Member Wf", "employeeCode": "WF_EMP", "department": "QA",
        "separationType": "RESIGNATION", "resignationDate": "2026-12-01", "lastWorkingDay": "2027-01-15", "noticePeriodDays": 45,
        "noticeServedDays": 45, "status": "INITIATED", "clearances": {k: dict(pending) for k in ("department", "itAssets", "finance", "admin")},
        "settlementComponents": {}, "initiatedOn": "2026-12-01T10:00:00.000Z"}
    rid = f"exit~{sid}"
    h_it = _login("u_wf_it", "IT")
    try:
        # The manager sees it waiting for them, with only the department clearance, and no link to Exit Management
        it = client.get(f"/api/workflow/items/resignation/{rid}", headers=people["h_mgr"]).json()["item"]
        assert it["canAct"] and [a["id"] for a in it["actions"]] == ["CLEAR_DEPARTMENT"] and it["link"] is None
        assert "manager Manager Wf" in it["currentlyWith"]
        # IT may not give the department clearance, and an unrelated employee may not act at all
        bad = client.post(f"/api/workflow/items/resignation/{rid}/act", json={"action": "CLEAR_DEPARTMENT", "comment": "x"}, headers=h_it)
        assert bad.status_code == 400
        assert client.get(f"/api/workflow/items/resignation/{rid}", headers=people["h_other"]).status_code == 403
        assert client.put(f"/api/full-final/{sid}/clearances/department", json={"remarks": "x"}, headers=people["h_other"]).status_code == 403
        # A comment is required, then the clearance is given in the manager's name
        assert client.post(f"/api/workflow/items/resignation/{rid}/act", json={"action": "CLEAR_DEPARTMENT"}, headers=people["h_mgr"]).status_code == 400
        res = client.post(f"/api/workflow/items/resignation/{rid}/act", json={"action": "CLEAR_DEPARTMENT", "comment": "Handover done"}, headers=people["h_mgr"])
        assert res.status_code == 200, res.text
        c = modules_store.fullFinalSettlements[sid]["clearances"]["department"]
        assert c["cleared"] and c["remarks"] == "Handover done"
        assert not client.get(f"/api/workflow/items/resignation/{rid}", headers=people["h_mgr"]).json()["item"]["canAct"]
        # IT gives the IT-assets clearance (no assets with the employee)
        res = client.post(f"/api/workflow/items/resignation/{rid}/act", json={"action": "CLEAR_IT", "comment": "Laptop returned"}, headers=h_it)
        assert res.status_code == 200, res.text
        assert modules_store.fullFinalSettlements[sid]["clearances"]["itAssets"]["cleared"]
        # IT can't touch Finance's clearance directly
        assert client.put(f"/api/full-final/{sid}/clearances/finance", json={"remarks": "x"}, headers=h_it).status_code == 403
    finally:
        modules_store.fullFinalSettlements.pop(sid, None)
        db_store.users.pop("u_wf_it", None)


def test_intimation_emails_go_to_approvers_then_the_employee(client, as_role, people):
    from app.services import intimations
    from app.services.mailer import outbox
    before = intimations.begin()
    rid = _regularization(people["emp"], people["mgr"], 7)
    actor = db_store.users["u_wf_emp"]
    mails = intimations.collect(before, actor)
    mine = [m for m in mails if m["_meta"]["id"] == rid]
    # The manager is asked to act; the employee raised it themselves, so gets nothing
    assert [(m["to"], m["_meta"]["audience"]) for m in mine] == [("u_wf_mgr@example.com", "approvers")]
    assert "Action needed: Regularization" in mine[0]["subject"] and "Forgot to punch" in mine[0]["html"]
    # Nothing new on a second look
    assert not [m for m in intimations.collect(intimations.begin(), actor) if m["_meta"]["id"] == rid]

    # The manager approves through the API: the employee is told, the manager (who acted) is not
    sent = len(outbox)
    res = client.post(f"/api/workflow/items/regularization/{rid}/act", json={"action": "APPROVE"}, headers=people["h_mgr"])
    assert res.status_code == 200, res.text
    told = [e for e in intimations.sent_log if e["id"] == rid]
    assert told and told[0]["to"] == "u_wf_emp@example.com" and told[0]["audience"] == "requester" and told[0]["status"] == "APPROVED"
    assert all(e["to"] != "u_wf_mgr@example.com" for e in told if e["audience"] == "requester")
    import time
    for _ in range(50):  # the email itself is sent in the background
        if any(m.get("to") == "u_wf_emp@example.com" and "Regularization" in (m.get("subject") or "") for m in outbox[:len(outbox) - sent + 1]):
            break
        time.sleep(0.05)
    assert any(m.get("to") == "u_wf_emp@example.com" and "Regularization" in (m.get("subject") or "") for m in outbox)


def test_modules_that_email_themselves_are_not_emailed_twice():
    from app.services import intimations
    from app.routes.workflow import FLOWS
    assert set(intimations.ALREADY_EMAILED) <= set(FLOWS)


def test_notifications_are_emailed_once_per_person(client, people):
    import asyncio
    from app.services import intimations
    from app.services.mailer import send_mail
    from app.utils.workflow import notify_user
    before = intimations.begin()
    notify_user("u_wf_emp", "Salary credited", "Your salary for December 2026 has been released.", "PAYROLL")
    notify_user("u_wf_emp", "Leave balance adjusted", "CL: +1 day(s).", "LEAVE")
    notify_user("u_wf_mgr", "Asset request to approve", "Member Wf requested a laptop.", "ASSETS")
    asyncio.run(send_mail({"to": "u_wf_mgr@example.com", "subject": "Module's own email", "html": "<p>x</p>", "text": "x"}))
    mails = [m for m in intimations.collect(before, None) if m["_meta"]["audience"] == "notification"]
    # The employee gets one email listing both updates; the manager already had the module's own email
    assert [m["to"] for m in mails] == ["u_wf_emp@example.com"]
    assert "2 updates" in mails[0]["subject"] and "Salary credited" in mails[0]["html"] and "Leave balance adjusted" in mails[0]["html"]

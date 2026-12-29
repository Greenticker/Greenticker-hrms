"""AI features: what reaches the model, who may use each feature, and the rule-based answers without an AI key."""
import pytest

from app.auth.security import generate_token
from app.services import ai
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store


def _login(uid: str, role: str, emp_id=None) -> dict:
    db_store.users[uid] = {"_id": uid, "email": f"{uid}@example.com", "firstName": uid, "lastName": "T", "role": role,
                           "organizationId": "org1", "isActive": True, **({"employeeId": emp_id} if emp_id else {})}
    return {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}


@pytest.fixture
def fake_ai(monkeypatch):
    """AI switched on, with canned answers; records every prompt it is sent."""
    calls = {"prompts": [], "json": None, "text": "You have 5 casual leaves left (Leave Policy)."}
    monkeypatch.setattr(ai, "available", lambda: True)

    async def ask_json(prompt, attachments=None, system=None):
        calls["prompts"].append(prompt)
        calls["attachments"] = attachments
        return calls["json"]

    async def ask_text(prompt, system=None):
        calls["prompts"].append(prompt)
        return calls["text"]
    monkeypatch.setattr(ai, "ask_json", ask_json)
    monkeypatch.setattr(ai, "ask_text", ask_text)
    return calls


@pytest.fixture
def me(client):
    eid = "emp_ai_01"
    db_store.employees[eid] = {"_id": eid, "firstName": "Asha", "lastName": "Rao", "employeeCode": "AI001", "status": "ACTIVE",
                               "organizationId": "org1", "department": "QA", "designation": "Tester", "panNumber": "ABCDE1234F"}
    db_store.employees["emp_ai_02"] = {"_id": "emp_ai_02", "firstName": "Other", "lastName": "Person", "employeeCode": "AI002", "status": "ACTIVE",
                                       "organizationId": "org1"}
    slips = {"pay_ai_11": ("2026-11", 50000, 4000, 46000, 0), "pay_ai_12": ("2026-12", 50000, 6500, 43500, 1)}
    for sid, (month, gross, ded, net, lop) in slips.items():
        modules_store.payslips[sid] = {"_id": sid, "employeeId": eid, "employeeName": "Asha Rao", "month": month, "status": "PAID",
                                       "grossSalary": gross, "totalDeductions": ded, "netSalary": net, "lopDays": lop,
                                       "earnings": [{"code": "BASIC", "name": "Basic", "amount": gross}],
                                       "deductions": [{"code": "PF", "name": "Provident Fund", "amount": 1800},
                                                      {"code": "TDS", "name": "Income tax (TDS)", "amount": ded - 1800}]}
    modules_store.payslips["pay_ai_other"] = {"_id": "pay_ai_other", "employeeId": "emp_ai_02", "month": "2026-12", "status": "PAID",
                                              "grossSalary": 90000, "totalDeductions": 9000, "netSalary": 81000}
    modules_store.policies["pol_ai_pub"] = {"_id": "pol_ai_pub", "title": "Leave Policy AI", "category": "LEAVE", "status": "PUBLISHED",
                                            "summary": "Leave rules", "content": "Casual leave: 12 days a year. FULLTEXTMARKER"}
    modules_store.policies["pol_ai_draft"] = {"_id": "pol_ai_draft", "title": "Secret Draft AI", "category": "HR", "status": "DRAFT",
                                              "summary": "x", "content": "DRAFTMARKER"}
    yield {"h": _login("u_ai_me", "EMPLOYEE", eid), "h_other": _login("u_ai_other", "EMPLOYEE", "emp_ai_02"), "h_hr": _login("u_ai_hr", "HR")}
    for k in ("pay_ai_11", "pay_ai_12", "pay_ai_other"):
        modules_store.payslips.pop(k, None)
    for k in ("pol_ai_pub", "pol_ai_draft"):
        modules_store.policies.pop(k, None)
    for k in ("emp_ai_01", "emp_ai_02"):
        db_store.employees.pop(k, None)
    for k in ("u_ai_me", "u_ai_other", "u_ai_hr"):
        db_store.users.pop(k, None)


def test_masking():
    assert ai.mask("PAN ABCDE1234F, Aadhaar 1234 5678 9012, a/c 123456789012345") == \
        "PAN XXXXXX234F, Aadhaar XXXX XXXX 9012, a/c XXXXXXXXXXX2345"


def test_assistant_uses_published_policy_text_and_only_my_records(client, me, fake_ai):
    res = client.post("/api/ai/chat", json={"prompt": "How many casual leaves do I have? My PAN is ABCDE1234F"}, headers=me["h"])
    assert res.status_code == 200, res.text
    assert res.json()["reply"].startswith("You have 5")
    prompt = fake_ai["prompts"][-1]
    assert "FULLTEXTMARKER" in prompt and "DRAFTMARKER" not in prompt        # full text of published policies, never drafts
    assert "Asha Rao" in prompt and "₹43,500" in prompt                       # my own records ...
    assert "Other Person" not in prompt and "81,000" not in prompt            # ... and nobody else's
    assert "ABCDE1234F" not in prompt and "XXXXXX234F" in prompt               # PAN masked


def test_assistant_without_ai_key_says_so(client, me):
    res = client.post("/api/ai/chat", json={"prompt": "hi"}, headers=me["h"])
    assert res.status_code == 503 and "not set up" in res.json()["error"]


def test_payslip_explanation_works_without_ai_and_is_private(client, me):
    res = client.post("/api/ai/payslips/pay_ai_12/explain", headers=me["h"])
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["source"] == "RULES" and body["previousMonth"] == "2026-11"
    text = " ".join(body["points"])
    assert "₹43,500" in text and "₹2,500 lower" in text and "Income tax (TDS) went up by ₹2,500" in text and "1 day(s) were unpaid" in text
    assert client.post("/api/ai/payslips/pay_ai_12/explain", headers=me["h_other"]).status_code == 404
    assert client.post("/api/ai/payslips/pay_ai_12/explain", headers=me["h_hr"]).status_code == 200


def test_payslip_explanation_uses_ai_when_set_up(client, me, fake_ai):
    fake_ai["json"] = {"points": ["Your TDS rose by ₹2,500."]}
    body = client.post("/api/ai/payslips/pay_ai_12/explain", headers=me["h"]).json()
    assert body == {**body, "points": ["Your TDS rose by ₹2,500."], "source": "AI"}
    assert "ABCDE1234F" not in fake_ai["prompts"][-1]


def test_receipt_reading_fills_fields_and_checks_them(client, me, fake_ai, monkeypatch):
    from app.routes import finance
    limits = finance.settings()["claimLimits"]
    cat = next(iter(limits))
    fake_ai["json"] = {"merchant": "Uber", "billNumber": "INV-77", "expenseDate": "2026-12-20", "amount": limits[cat] + 1, "currency": "INR",
                       "category": cat, "title": "Taxi", "confidence": 0.9}
    modules_store.expenseClaims["exp_ai_dup"] = {"_id": "exp_ai_dup", "employeeId": "x", "billNumber": "inv-77", "status": "SUBMITTED", "title": "Old"}
    try:
        res = client.post("/api/ai/expenses/read-receipt", files={"receipt": ("bill.jpg", b"\xff\xd8 fake", "image/jpeg")}, headers=me["h"])
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["fields"] == {"amount": limits[cat] + 1, "expenseDate": "2026-12-20", "category": cat, "billNumber": "INV-77",
                                  "merchant": "Uber", "title": "Taxi"}
        assert any("already on claim" in w for w in body["warnings"]) and any("above the" in w for w in body["warnings"])
        assert fake_ai["attachments"][0][1] == "image/jpeg"
    finally:
        modules_store.expenseClaims.pop("exp_ai_dup", None)
    bad = client.post("/api/ai/expenses/read-receipt", files={"receipt": ("bill.exe", b"MZ", "application/octet-stream")}, headers=me["h"])
    assert bad.status_code == 400


def test_receipt_reading_needs_ai(client, me):
    res = client.post("/api/ai/expenses/read-receipt", files={"receipt": ("bill.jpg", b"x", "image/jpeg")}, headers=me["h"])
    assert res.status_code == 503


def test_letter_draft_is_cleaned_and_limited_to_hr(client, me, fake_ai):
    fake_ai["json"] = {"title": "Warning letter", "html": '<p onclick="steal()">{{letter_date}}</p><script>alert(1)</script>'
                                                          '<p>Dear {{ employee_name }}, your {{bonus_amount}} ...</p>'}
    assert client.post("/api/ai/letters/draft", json={"instructions": "warning letter for late arrival"}, headers=me["h"]).status_code == 403
    res = client.post("/api/ai/letters/draft", json={"instructions": "warning letter for late arrival", "tone": "Firm"}, headers=me["h_hr"])
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["html"] == "<p>{{letter_date}}</p><p>Dear {{employee_name}}, your [bonus amount] ...</p>"
    assert body["unknownFields"] == ["bonus_amount"]


def test_ticket_triage_by_rules_and_ai(client, me, fake_ai, monkeypatch):
    monkeypatch.setattr(ai, "available", lambda: False)
    r = client.post("/api/ai/helpdesk/triage", json={"subject": "Laptop not starting", "description": "Urgent, cannot work"}, headers=me["h"]).json()
    assert (r["category"], r["priority"], r["source"]) == ("IT", "HIGH", "RULES")
    r = client.post("/api/ai/helpdesk/triage", json={"subject": "Complaint", "description": "My colleague keeps harassing me"}, headers=me["h"]).json()
    assert r["category"] == "POSH" and r["confidential"]
    monkeypatch.setattr(ai, "available", lambda: True)
    fake_ai["json"] = {"category": "PAYROLL", "priority": "LOW", "reason": "About salary."}
    r = client.post("/api/ai/helpdesk/triage", json={"subject": "Question", "description": "When is salary credited?"}, headers=me["h"]).json()
    assert (r["category"], r["priority"], r["source"]) == ("PAYROLL", "LOW", "AI")


def test_ticket_assist_for_agents_only_and_never_confidential(client, me, fake_ai):
    fake_ai["json"] = {"summary": "Asks about leave.", "suggestedReply": "You have 12 casual leaves a year.", "policiesUsed": ["Leave Policy AI"],
                       "nextStep": "Close after reply."}
    base = {"employeeId": "emp_ai_01", "raisedByUserId": "u_ai_me", "subject": "Leave count", "description": "How many CL?", "status": "OPEN",
            "priority": "MEDIUM", "comments": [], "history": [], "ticketNumber": "HR-TKT-9"}
    modules_store.tickets["tkt_ai_hr"] = {"_id": "tkt_ai_hr", **base, "category": "LEAVE", "queue": "HR", "confidential": False}
    modules_store.tickets["tkt_ai_icc"] = {"_id": "tkt_ai_icc", **base, "category": "POSH", "queue": "ICC", "confidential": True}
    try:
        assert client.post("/api/ai/helpdesk/tickets/tkt_ai_hr/assist", headers=me["h"]).status_code == 404   # the raiser is not an agent
        res = client.post("/api/ai/helpdesk/tickets/tkt_ai_hr/assist", headers=me["h_hr"])
        assert res.status_code == 200, res.text
        assert res.json()["suggestedReply"].startswith("You have 12")
        sent = len(fake_ai["prompts"])
        from app.routes.helpdesk import settings as hd
        hd()["iccMemberUserIds"].append("u_ai_hr")
        try:
            assert client.post("/api/ai/helpdesk/tickets/tkt_ai_icc/assist", headers=me["h_hr"]).status_code == 403
        finally:
            hd()["iccMemberUserIds"].remove("u_ai_hr")
        assert len(fake_ai["prompts"]) == sent  # nothing confidential was sent
    finally:
        modules_store.tickets.pop("tkt_ai_hr", None)
        modules_store.tickets.pop("tkt_ai_icc", None)


# ------------------------------------------------------------------ 6 to 13

def test_approval_insight_gives_facts_to_whoever_may_see_the_request(client, me):
    modules_store.expenseClaims["exp_ai_old"] = {"_id": "exp_ai_old", "employeeId": "emp_ai_01", "amount": 500, "status": "PAID", "title": "Old",
                                                 "submittedAt": "2026-10-01T10:00:00Z", "category": "TRAVEL"}
    modules_store.expenseClaims["exp_ai_new"] = {"_id": "exp_ai_new", "employeeId": "emp_ai_01", "employeeName": "Asha Rao", "amount": 2000,
                                                 "status": "PENDING_FINANCE", "title": "Taxi", "category": "TRAVEL", "submittedAt": "2026-12-20T10:00:00Z", "history": []}
    try:
        fin = _login("u_ai_fin", "FINANCE")
        res = client.post("/api/ai/workflow/expense/exp_ai_new/insight", headers=fin)
        assert res.status_code == 200, res.text
        text = " ".join(res.json()["points"])
        assert "average claim of ₹500" in text and "4.0× higher" in text and "No bill file" in text
        assert client.post("/api/ai/workflow/expense/exp_ai_new/insight", headers=me["h_other"]).status_code == 403
    finally:
        modules_store.expenseClaims.pop("exp_ai_old", None)
        modules_store.expenseClaims.pop("exp_ai_new", None)
        db_store.users.pop("u_ai_fin", None)


def test_payroll_anomalies(client, me):
    db_store.employees["emp_ai_02"]["bankAccountNumber"] = "50100200300400"
    modules_store.payslips["pay_ai_12"]["bankAccountNumber"] = "50100200300400"
    modules_store.payslips["pay_ai_other"].update({"bankAccountNumber": "50100200300400", "employeeName": "Other Person"})
    modules_store.payslips["pay_ai_12"]["deductions"] = [{"code": "TDS", "name": "Income tax (TDS)", "amount": 6500}]  # PF dropped
    db_store.employees["emp_ai_01"]["bankChangeHistory"] = [{"status": "APPROVED", "reviewedAt": "2026-12-10T10:00:00Z"}]
    assert client.get("/api/ai/payroll/2026-12/anomalies", headers=me["h"]).status_code == 403
    res = client.get("/api/ai/payroll/2026-12/anomalies", headers=me["h_hr"])
    assert res.status_code == 200, res.text
    checks = {(a["employeeCode"] or a["employeeName"], a["check"]) for a in res.json()["anomalies"]}
    assert {("Asha Rao", "PF missing"), ("Asha Rao", "Bank account changed recently"), ("Asha Rao", "Shared bank account"),
            ("Other Person", "Shared bank account")} <= {(a["employeeName"], a["check"]) for a in res.json()["anomalies"]}, checks


def test_people_signals_are_hr_only_and_explain_themselves(client, me):
    db_store.employees["emp_ai_01"]["joiningDate"] = "2022-01-10"
    assert client.get("/api/ai/people/signals", headers=me["h"]).status_code == 403
    rows = client.get("/api/ai/people/signals", headers=me["h_hr"]).json()["people"]
    mine = next(r for r in rows if r["employeeId"] == "emp_ai_01")
    assert any("no salary revision for" in r for r in mine["reasons"])


def test_writing_review_flags_biased_and_vague_words(client, me):
    r = client.post("/api/ai/writing/review", json={"text": "She is too emotional and aggressive in meetings. Good job overall.", "kind": "manager"},
                    headers=me["h"]).json()
    assert {f["phrase"] for f in r["flags"]} >= {"emotional", "aggressive", "good job"} and r["improved"] is None


def test_report_question_runs_the_right_report_with_my_access(client, me):
    r = client.post("/api/ai/reports/ask", json={"question": "headcount by department"}, headers=me["h_hr"])
    assert r.status_code == 200, r.text
    assert r.json()["key"] == "headcount" and isinstance(r.json()["rows"], list)


def test_recruitment_ranking_is_for_recruiters(client, me):
    modules_store.jobOpenings["job_ai"] = {"_id": "job_ai", "title": "QA Engineer", "skillsRequired": ["Selenium", "Python"], "experienceRequired": "2-5 years"}
    modules_store.jobCandidates["cand_ai_1"] = {"_id": "cand_ai_1", "jobId": "job_ai", "fullName": "Strong Fit", "skills": ["Selenium", "Python"], "experienceYears": 3, "stage": "APPLIED"}
    modules_store.jobCandidates["cand_ai_2"] = {"_id": "cand_ai_2", "jobId": "job_ai", "fullName": "Weak Fit", "skills": ["Photoshop"], "experienceYears": 0, "stage": "APPLIED"}
    try:
        assert client.get("/api/ai/recruitment/jobs/job_ai/ranking", headers=me["h"]).status_code == 403
        r = client.get("/api/ai/recruitment/jobs/job_ai/ranking", headers=me["h_hr"])
        assert r.status_code == 200, r.text
        assert [c["name"] for c in r.json()["candidates"]] == ["Strong Fit", "Weak Fit"]
    finally:
        modules_store.jobOpenings.pop("job_ai", None)
        modules_store.jobCandidates.pop("cand_ai_1", None)
        modules_store.jobCandidates.pop("cand_ai_2", None)


def test_policy_and_document_helpers_need_the_right_role(client, me, fake_ai):
    fake_ai["json"] = {"content": "1. Purpose ...", "summary": "Short."}
    assert client.post("/api/ai/policies/draft", json={"title": "Remote work"}, headers=me["h"]).status_code == 403
    assert client.post("/api/ai/policies/draft", json={"title": "Remote work"}, headers=me["h_hr"]).json()["content"] == "1. Purpose ..."
    fake_ai["json"] = {"summary": "s", "conflicts": [{"policy": "Leave Policy AI", "issue": "12 vs 10 days"}], "gaps": [], "unclear": []}
    r = client.post("/api/ai/policies/review", json={"title": "Leave v2", "content": "Casual leave is 10 days a year for every employee."}, headers=me["h_hr"])
    assert r.json()["conflicts"][0]["policy"] == "Leave Policy AI"
    assert "FULLTEXTMARKER" in fake_ai["prompts"][-1] and "DRAFTMARKER" not in fake_ai["prompts"][-1]
    assert client.post("/api/ai/documents/nope/check", headers=me["h"]).status_code == 403


def test_tax_proof_check_compares_with_the_claim(client, me, fake_ai, monkeypatch):
    from app.services import file_store

    async def fake_read(kind, name):
        return (b"%PDF-1.4 rent", "application/pdf")
    monkeypatch.setattr(file_store, "read", fake_read)
    key = "emp_ai_01:2026-27"
    modules_store.investmentDeclarations[key] = {"_id": key, "employeeId": "emp_ai_01", "fy": "2026-27", "items": {"HRA": {"declared": 240000, "proofs": [
        {"_id": "proof_ai_1", "amount": 240000, "fileName": "rent.pdf", "storedFileName": "rent.pdf", "status": "SUBMITTED"}]}}}
    fake_ai["json"] = {"documentType": "Rent receipt", "amount": 180000, "periodFrom": "2026-04-01", "periodTo": "2027-03-31",
                       "payerName": "Asha Rao", "payeeName": "Landlord", "payeePan": None, "readable": True}
    try:
        assert client.post("/api/ai/tax-proofs/emp_ai_01/proof_ai_1/check", headers=me["h"]).status_code == 403   # employees can't
        res = client.post("/api/ai/tax-proofs/emp_ai_01/proof_ai_1/check", headers=me["h_hr"])
        assert res.status_code == 200, res.text
        checks = {c["label"]: c["status"] for c in res.json()["checks"]}
        assert checks == {"Amount": "MISMATCH", "Paid by": "MATCH", "Period": "MATCH", "Landlord PAN": "MISMATCH"}
    finally:
        modules_store.investmentDeclarations.pop(key, None)

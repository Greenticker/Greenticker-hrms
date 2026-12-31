"""Onboarding sends one email: nothing while the joiner fills in the steps and uploads documents,
then a single email to HR when the whole form is submitted."""
import pytest

from app.auth.security import generate_token
from app.services import intimations
from app.stores.db_store import db_store

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


@pytest.fixture
def joiner(client, as_role):
    as_role("HR")  # an HR login that can verify onboarding
    uid, emp = "u_onb_mail", "emp_onb_mail"
    db_store.employees[emp] = {"_id": emp, "firstName": "Jo", "lastName": "Iner", "employeeCode": "ONB-1", "status": "ONBOARDING",
                               "userId": uid, "organizationId": "org1"}
    db_store.users[uid] = {"_id": uid, "email": "joiner@example.com", "firstName": "Jo", "lastName": "Iner", "role": "EMPLOYEE",
                           "organizationId": "org1", "isActive": True, "employeeId": emp, "onboardingCompleted": False, "onboardingStep": 1}
    yield {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}, emp
    db_store.users.pop(uid, None)
    db_store.employees.pop(emp, None)
    for k in [k for k, s in db_store.onboardingSubmissions.items() if s.get("employeeId") == emp]:
        db_store.onboardingSubmissions.pop(k)
    for k in [k for k, d in db_store.documents.items() if d.get("employeeId") == emp]:
        db_store.documents.pop(k)


def _mine(start: int, emp: str) -> list:
    ids = {k for k, d in db_store.documents.items() if d.get("employeeId") == emp}
    ids |= {k for k, s in db_store.onboardingSubmissions.items() if s.get("employeeId") == emp}
    return [e for e in intimations.sent_log[: len(intimations.sent_log) - start] if e["id"] in ids]


def test_one_email_for_the_whole_onboarding(client, joiner):
    head, emp = joiner
    start = len(intimations.sent_log)
    steps = {1: {"firstName": "Jo", "lastName": "Iner", "dob": "2000-01-01", "gender": "F", "phone": "9876543210",
                 "personalEmail": "jo@example.com"},
             2: {"name": "Pa", "relation": "Parent", "phone": "9876500000"}, 3: {}, 4: {"accountNumber": "123456789"},
             5: {"uan": "100000000001"}, 6: {"pan": "ABCDE1234F"}, 7: {"nominee": "Pa"}}
    uploaded = []
    for step, data in steps.items():
        assert client.post("/api/onboarding/step", json={"step": step, "data": data}, headers=head).status_code == 200
        res = client.post("/api/documents", data={"title": f"Doc {step}", "category": "IDENTITY"},
                          files={"file": (f"doc{step}.png", PNG, "image/png")}, headers=head)
        assert res.status_code == 201, res.text
        assert res.json()["document"]["source"] == "ONBOARDING"
        uploaded.append(res.json()["document"]["_id"])
    assert _mine(start, emp) == []  # no email during the steps or for the uploads

    res = client.post("/api/onboarding/complete", headers=head, json={"data": {"documents": [
        {"key": "passportPhoto", "documentId": uploaded[0], "documentName": "Passport-size Photograph", "category": "IDENTITY"},
        *({"key": "other", "documentId": d, "documentName": f"Doc {i}", "category": "IDENTITY"} for i, d in enumerate(uploaded[1:], 2))]}})
    assert res.status_code == 200, res.text
    sent = _mine(start, emp)
    assert sent and {e["type"] for e in sent} == {"onboarding"}               # only the onboarding email
    assert len(sent) == len({e["to"] for e in sent})                          # once per person
    assert all(e["audience"] == "approvers" for e in sent)                    # to HR, who verifies it


def test_documents_after_onboarding_still_email_hr(client, joiner):
    head, emp = joiner
    db_store.users["u_onb_mail"]["onboardingCompleted"] = True
    head = {"Authorization": f"Bearer {generate_token(db_store.users['u_onb_mail'])}"}
    start = len(intimations.sent_log)
    res = client.post("/api/documents", data={"title": "Later doc", "category": "IDENTITY"},
                      files={"file": ("later.png", PNG, "image/png")}, headers=head)
    assert res.status_code == 201 and "source" not in res.json()["document"]
    assert any(e["type"] == "document" and e["audience"] == "approvers" for e in _mine(start, emp))

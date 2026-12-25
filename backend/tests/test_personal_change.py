"""Employees cannot change their name, date of birth or address directly: they ask HR with a proof document."""
import json

import pytest

from app.auth.security import generate_token
from app.stores.db_store import db_store


@pytest.fixture
def me(client):
    emp = next(e for e in db_store.employees.values() if e.get("status") not in ("EXITED", "TERMINATED"))
    saved = {k: emp.get(k) for k in ("dob", "currentAddress", "pendingPersonalChange", "personalChangeHistory")}
    uid = "u_personal_change"
    db_store.users[uid] = {"_id": uid, "email": "pc@example.com", "firstName": "Pat", "lastName": "C", "role": "EMPLOYEE",
                           "organizationId": "org1", "isActive": True, "employeeId": emp["_id"], "onboardingCompleted": True}
    yield emp, {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}
    db_store.update_employee(emp["_id"], saved)


ADDRESS = {"line": "12 MG Road", "city": "Pune", "state": "Maharashtra", "postalCode": "411001", "country": "India"}


def test_direct_edit_of_address_or_dob_is_refused(client, me):
    emp, head = me
    res = client.put(f"/api/employees/{emp['_id']}", json={"currentAddress": ADDRESS}, headers=head)
    assert res.status_code == 403 and "proof" in res.json()["error"]
    assert client.put(f"/api/employees/{emp['_id']}", json={"dob": "1990-01-01"}, headers=head).status_code == 403
    assert client.put(f"/api/employees/{emp['_id']}", json={"phone": "9876543210"}, headers=head).status_code == 200  # contact details stay self-service


def test_change_request_needs_proof_and_hr_verification(client, me, as_role):
    emp, head = me
    url = f"/api/employees/{emp['_id']}/personal-change"
    body = {"changes": json.dumps({"dob": "1991-02-03", "currentAddress": ADDRESS}), "reason": "Moved house"}
    assert client.post(url, data=body, headers=head).status_code == 400                                 # no proof
    assert client.post(url, data=body, files={"proof": ("a.exe", b"MZ")}, headers=head).status_code == 400
    res = client.post(url, data=body, files={"proof": ("aadhaar.pdf", b"%PDF-1.4 test")}, headers=head)
    assert res.status_code == 200, res.text
    stored = db_store.employees[emp["_id"]]
    assert stored["pendingPersonalChange"]["status"] == "PENDING" and stored["dob"] != "1991-02-03"     # nothing applied yet
    assert client.post(url, data=body, files={"proof": ("b.pdf", b"%PDF")}, headers=head).status_code == 409  # one at a time
    assert client.get(f"{url}/proof/0", headers=as_role("HR")).status_code == 200

    review = f"{url}/review"
    assert client.post(review, json={"decision": "APPROVED"}, headers=head).status_code == 403          # not HR
    assert client.post(review, json={"decision": "REJECTED"}, headers=as_role("HR")).status_code == 400  # reason needed
    assert client.post(review, json={"decision": "APPROVED"}, headers=as_role("HR")).status_code == 200
    stored = db_store.employees[emp["_id"]]
    assert stored["dob"] == "1991-02-03" and stored["currentAddress"]["city"] == "Pune"
    assert not stored.get("pendingPersonalChange") and stored["personalChangeHistory"][-1]["status"] == "APPROVED"


def test_submitted_onboarding_cannot_rewrite_the_record(client, me):
    emp, head = me
    res = client.post("/api/onboarding/step", json={"step": 1, "data": {"firstName": "X", "lastName": "Y", "dob": "2001-01-01"}}, headers=head)
    assert res.status_code == 403
    assert db_store.employees[emp["_id"]].get("dob") != "2001-01-01"

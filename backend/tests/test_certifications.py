"""Professional certifications in Document Management: issuer, credential and dates, validity state, edits."""
from datetime import date, timedelta

import pytest

from app.auth.security import generate_token
from app.stores.db_store import db_store

PDF = b"%PDF-1.4\n%test\n"


@pytest.fixture
def me():
    eid, uid = "emp_cert_1", "usr_cert_1"
    db_store.employees[eid] = {"_id": eid, "userId": uid, "employeeCode": "CER-1", "firstName": "Cert", "lastName": "Test", "status": "ACTIVE"}
    db_store.users[uid] = {"_id": uid, "email": "cert@example.com", "role": "EMPLOYEE", "employeeId": eid, "isActive": True, "firstName": "Cert"}
    before = set(db_store.documents)
    yield {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}
    for i in set(db_store.documents) - before:
        db_store.documents.pop(i, None)
    db_store.users.pop(uid, None)
    db_store.employees.pop(eid, None)


def upload(client, headers, **fields):
    data = {"category": "CERTIFICATION", "title": "AWS Solutions Architect", **fields}
    return client.post("/api/documents", headers=headers, files={"file": ("aws.pdf", PDF, "application/pdf")}, data=data)


def test_certification_details_and_state(client, me):
    soon = (date.today() + timedelta(days=30)).isoformat()
    res = upload(client, me, issuer="Amazon Web Services", credentialId="AWS-123", issueDate="2025-01-10", expiryDate=soon,
                 credentialUrl="https://aws.example.com/verify/AWS-123")
    assert res.status_code == 201, res.text
    cert = res.json()["document"]["certification"]
    assert cert["issuer"] == "Amazon Web Services" and cert["expiryDate"] == soon and cert["name"] == "AWS Solutions Architect"
    docs = client.get("/api/documents?category=CERTIFICATION", headers=me).json()["documents"]
    assert next(d for d in docs if d["_id"] == res.json()["document"]["_id"])["certificationState"] == "EXPIRING"

    # correct it: no expiry any more
    doc_id = res.json()["document"]["_id"]
    res = client.put(f"/api/documents/{doc_id}/certification", headers=me, json={"issuer": "AWS", "issueDate": "2025-01-10"})
    assert res.status_code == 200 and res.json()["document"]["certificationState"] == "VALID"
    assert res.json()["document"]["certification"]["noExpiry"] is True


def test_certification_validation(client, me):
    res = upload(client, me, issueDate="2030-01-01", expiryDate="2020-01-01", credentialUrl="aws.com")
    assert res.status_code == 400
    assert len(res.json()["errors"]) == 4      # issuer, future issue date, expiry before issue, link
    expired = upload(client, me, issuer="PMI", issueDate="2020-01-01", expiryDate="2023-01-01").json()["document"]
    docs = client.get("/api/documents", headers=me).json()["documents"]
    assert next(d for d in docs if d["_id"] == expired["_id"])["certificationState"] == "EXPIRED"
    # other categories need none of this
    other = client.post("/api/documents", headers=me, files={"file": ("pan.pdf", PDF, "application/pdf")}, data={"category": "TAX", "title": "PAN"})
    assert other.status_code == 201 and "certification" not in other.json()["document"]
    assert client.put(f"/api/documents/{other.json()['document']['_id']}/certification", headers=me, json={"issuer": "x"}).status_code == 400

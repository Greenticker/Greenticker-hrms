"""Re-uploading a document HR sent back: linked to the old one, HR is e-mailed; onboarding resubmission."""
import pytest

from app.auth.security import generate_token
from app.services import document_alerts
from app.stores.db_store import db_store

PDF = b"%PDF-1.4\n%test\n"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


@pytest.fixture
def employee(client, monkeypatch):
    """An employee who can sign in, an HR user to receive mail, and a captured outbox."""
    sent = []

    async def fake_send(mail):
        sent.append(mail)
        return {"simulated": True}

    monkeypatch.setattr(document_alerts, "send_mail", fake_send)
    monkeypatch.delenv("HR_NOTIFICATIONS_EMAIL", raising=False)
    eid, uid, hid = "emp_reup_1", "usr_reup_1", "usr_reup_hr"
    db_store.employees[eid] = {"_id": eid, "userId": uid, "employeeCode": "REU-1", "firstName": "Meera", "lastName": "Test",
                               "status": "ACTIVE", "department": "Finance", "workEmail": "meera@example.com"}
    db_store.users[uid] = {"_id": uid, "email": "meera@example.com", "firstName": "Meera", "lastName": "Test",
                           "role": "EMPLOYEE", "employeeId": eid, "isActive": True, "onboardingCompleted": True}
    db_store.users[hid] = {"_id": hid, "email": "people.team@example.com", "firstName": "Hema", "lastName": "HR",
                           "role": "HR", "isActive": True}
    before = set(db_store.documents)
    yield {"id": eid, "headers": {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}, "sent": sent}
    for i in set(db_store.documents) - before:
        db_store.documents.pop(i, None)
    for k in (uid, hid):
        db_store.users.pop(k, None)
    db_store.employees.pop(eid, None)
    for s in [s for s in db_store.get_onboarding_submissions() if s.get("userId") == uid]:
        db_store.onboardingSubmissions.pop(s["_id"], None)


def upload(client, headers, **fields):
    return client.post("/api/documents", headers=headers, files={"file": ("pan.pdf", PDF, "application/pdf")},
                       data={"category": "TAX", "title": "PAN Card", **fields})


def test_reupload_replaces_the_rejected_document_and_mails_hr(client, as_role, employee):
    me = employee["headers"]
    first = upload(client, me).json()["document"]
    hr = as_role("HR")
    assert client.post(f"/api/documents/{first['_id']}/reject", headers=hr, json={"reason": "Scan is blurred"}).status_code == 200
    employee["sent"].clear()

    res = upload(client, me, replacesId=first["_id"])
    assert res.status_code == 201, res.text
    new = res.json()["document"]
    assert new["replacesId"] == first["_id"] and new["previousRejectionReason"] == "Scan is blurred"
    assert db_store.documents[first["_id"]]["replacedById"] == new["_id"]

    to = sorted(m["to"] for m in employee["sent"])
    assert "people.team@example.com" in to
    mail = next(m for m in employee["sent"] if m["to"] == "people.team@example.com")
    assert "Meera Test (REU-1)" in mail["subject"] and "Scan is blurred" in mail["html"]

    # once replaced, it cannot be replaced again; a document that was not rejected cannot be "re-uploaded"
    assert upload(client, me, replacesId=first["_id"]).status_code == 409
    assert upload(client, me, replacesId=new["_id"]).status_code == 400
    # HR cannot re-upload on the employee's behalf
    assert client.post("/api/documents", headers=hr, files={"file": ("x.pdf", PDF, "application/pdf")},
                       data={"category": "TAX", "title": "PAN", "employeeId": employee["id"], "replacesId": new["_id"]}).status_code == 400


def test_onboarding_resubmission_keeps_files_resets_flags_and_mails_hr(client, as_role, employee):
    me, uid = employee["headers"], db_store.employees[employee["id"]]["userId"]
    sections = {k: {"x": 1} for k in ("core", "emergencyDetails", "banking", "pfEsi", "incomeTax", "insuranceNominee")}
    pan = upload(client, me).json()["document"]
    aadhaar = client.post("/api/documents", headers=me, files={"file": ("aadhaar.pdf", PDF, "application/pdf")},
                          data={"category": "IDENTITY", "title": "Aadhaar Card"}).json()["document"]
    photo = client.post("/api/documents", headers=me, files={"file": ("me.jpg", PNG, "image/jpeg")},
                        data={"category": "IDENTITY", "title": "Passport-size Photograph"}).json()["document"]
    photo_row = {"key": "passportPhoto", "documentName": "Passport-size Photograph", "category": "PHOTO", "documentId": photo["_id"]}
    from app.routes.onboarding import ensure_onboarding_submission
    sub = ensure_onboarding_submission(db_store.users[uid], db_store.employees[employee["id"]])
    db_store.update_onboarding_submission(sub["_id"], {"sectionsData": sections})
    payload = [{"key": "panCard", "documentName": "PAN Card", "category": "TAX", "documentId": pan["_id"]},
               {"key": "aadhaarCard", "documentName": "Aadhaar Card", "category": "IDENTITY", "documentId": aadhaar["_id"]}]
    # the passport-size photo is required, and must be an image
    res = client.post("/api/onboarding/complete", headers=me, json={"data": {"documents": payload}})
    assert res.status_code == 400 and "passport-size photograph" in res.json()["error"]
    as_pdf = {**photo_row, "documentId": aadhaar["_id"]}
    assert "JPG or PNG" in client.post("/api/onboarding/complete", headers=me, json={"data": {"documents": payload + [as_pdf]}}).json()["error"]
    payload.append(photo_row)
    assert client.post("/api/onboarding/complete", headers=me, json={"data": {"documents": payload}}).status_code == 200
    sub = db_store.get_onboarding_submission_by_id(sub["_id"])
    assert [d["repoId"] for d in sub["documents"]] == [pan["_id"], aadhaar["_id"], photo["_id"]]
    assert not employee["sent"]  # a first submission is not a re-upload

    # HR verifies Aadhaar, flags banking and the PAN card
    hr = as_role("HR")
    client.post(f"/api/documents/{aadhaar['_id']}/verify", headers=hr)
    client.post(f"/api/documents/{pan['_id']}/reject", headers=hr, json={"reason": "Name does not match"})
    res = client.post(f"/api/onboarding/submissions/{sub['_id']}/send-revisions", headers=hr,
                      json={"revisions": [{"sectionKey": "banking", "remarks": "IFSC is wrong"}]})
    assert res.status_code == 200, res.text
    employee["sent"].clear()

    me_view = client.get("/api/onboarding/me", headers=me).json()
    shown = {d["documentName"]: d for d in me_view["documents"]}
    assert shown["Aadhaar Card"]["status"] == "VERIFIED" and shown["PAN Card"]["rejectionReason"] == "Name does not match"

    # resubmit: a new PAN file, Aadhaar kept as it was
    new_pan = upload(client, me).json()["document"]
    payload = [{"key": "panCard", "documentName": "PAN Card", "category": "TAX", "documentId": new_pan["_id"]},
               {"key": "aadhaarCard", "documentName": "Aadhaar Card", "category": "IDENTITY", "documentId": aadhaar["_id"]}, photo_row]
    assert client.post("/api/onboarding/complete", headers=me, json={"data": {"documents": payload}}).status_code == 200

    sub = db_store.get_onboarding_submission_by_id(sub["_id"])
    assert sub["status"] == "SUBMITTED" and sub["resubmissionCount"] == 1
    assert sub["sectionReviews"]["banking"]["status"] == "PENDING"
    assert sub["sectionReviews"]["banking"]["previousRemarks"] == "IFSC is wrong"
    assert db_store.documents[aadhaar["_id"]]["status"] == "VERIFIED"           # kept file keeps HR's verdict
    assert db_store.documents[pan["_id"]]["replacedById"] == new_pan["_id"]
    mail = next(m for m in employee["sent"] if m["to"] == "people.team@example.com")
    assert "PAN Card" in mail["html"] and "Name does not match" in mail["html"] and "Aadhaar" not in mail["html"]


def test_placeholder_is_a_real_pdf(client, as_role):
    db_store.documents["doc_placeholder_t"] = {"_id": "doc_placeholder_t", "employeeId": "x", "title": "Offer (letter)",
                                               "fileName": "offer.png", "status": "PENDING", "category": "LEGAL"}
    try:
        res = client.get("/api/documents/doc_placeholder_t/download", headers=as_role("HR"))
        assert res.status_code == 200 and res.headers["content-type"] == "application/pdf"
        body = res.content
        assert body.startswith(b"%PDF-1.4") and body.rstrip().endswith(b"%%EOF")
        xref = int(body.rsplit(b"startxref", 1)[1].split()[0])
        assert body[xref:xref + 4] == b"xref"
        assert 'filename="offer.pdf"' in res.headers["content-disposition"]
    finally:
        db_store.documents.pop("doc_placeholder_t", None)

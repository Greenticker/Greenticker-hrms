"""Add Employee and Convert to employee take an optional middle name."""
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store


def _dept() -> str:
    return next(iter(db_store.departments.values()))["name"]


def _form(**extra) -> dict:
    return {"firstName": "Asha", "lastName": "Rao", "phone": "9876543210", "department": _dept(),
            "designation": "Analyst", "joiningDate": "2026-12-01", **extra}


def test_add_employee_with_and_without_middle_name(client, as_role):
    hr = as_role("HR")
    res = client.post("/api/employees", json=_form(middleName="Kumari", personalEmail="asha.k@example.com"), headers=hr)
    assert res.status_code in (200, 201), res.text
    emp = db_store.get_employee_by_id(res.json()["employee"]["_id"])
    assert (emp["firstName"], emp.get("middleName"), emp["lastName"]) == ("Asha", "Kumari", "Rao")

    res = client.post("/api/employees", json=_form(middleName="", personalEmail="asha.r@example.com", phone="9876543211"), headers=hr)
    assert res.status_code in (200, 201), res.text
    assert db_store.get_employee_by_id(res.json()["employee"]["_id"]).get("middleName") is None


def test_convert_candidate_keeps_middle_name(client, as_role):
    hr = as_role("HR")
    for name, body, expected in (
        ("Meera Devi Nair", {}, ("Meera", "Devi", "Nair")),                       # split from the full name
        ("Kiran Bala Shah", {"middleName": ""}, ("Kiran", None, "Shah")),          # cleared in the form
        ("Ravi Shankar", {"middleName": "Kumar"}, ("Ravi", "Kumar", "Shankar")),   # typed in the form
    ):
        cid = f"cand_{name.split()[0].lower()}"
        modules_store.jobCandidates[cid] = {"_id": cid, "fullName": name, "email": f"{cid}@example.com",
                                            "phone": "98765" + str(abs(hash(cid)))[:5].rjust(5, "1"),
                                            "jobTitle": "Analyst", "offer": {"status": "ACCEPTED"}}
        payload = {"department": _dept(), "designation": "Analyst", "joiningDate": "2026-12-01", **body}
        res = client.post(f"/api/recruitment/candidates/{cid}/convert-to-employee", json=payload, headers=hr)
        assert res.status_code in (200, 201), res.text
        emp = db_store.get_employee_by_id(modules_store.jobCandidates[cid]["employeeId"])
        assert (emp["firstName"], emp.get("middleName"), emp["lastName"]) == expected

"""Expense claims get a unique claim number, and a rejected claim can be corrected and resubmitted."""
import re

import pytest

from app.auth.security import generate_token
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store


@pytest.fixture
def staff(client):
    """Headers for two employees (their own logins); their test claims are removed afterwards."""
    emps = [e for e in db_store.employees.values() if e.get("status") != "EXITED"][:2]
    heads = []
    for i, e in enumerate(emps):
        uid = f"u_claims_{i}"
        db_store.users[uid] = {"_id": uid, "email": f"{uid}@example.com", "firstName": "Claim", "lastName": str(i), "role": "EMPLOYEE",
                               "organizationId": "org1", "isActive": True, "employeeId": e["_id"]}
        heads.append({"Authorization": f"Bearer {generate_token(db_store.users[uid])}"})
    before = set(modules_store.expenseClaims)
    yield heads
    for cid in set(modules_store.expenseClaims) - before:
        modules_store.expenseClaims.pop(cid, None)


def _claim(client, head, bill, attach=True, **extra):
    body = {"title": "Cab to client", "category": "TRAVEL", "amount": "500", "expenseDate": "2026-12-01", "billNumber": bill, **extra}
    files = {"receipt": ("bill.pdf", b"%PDF-1.4 bill", "application/pdf")} if attach else None
    return client.post("/api/expenses", data=body, files=files, headers=head)


def test_the_bill_must_be_attached(client, staff):
    res = _claim(client, staff[0], "T-NOBILL", attach=False)
    assert res.status_code == 400 and "Attach the bill" in res.json()["error"]
    bad = client.post("/api/expenses", data={"title": "x", "category": "TRAVEL", "amount": "10", "expenseDate": "2026-12-01", "billNumber": "B1"},
                      files={"receipt": ("bill.exe", b"MZ")}, headers=staff[0])
    assert bad.status_code == 400


def test_every_new_claim_gets_a_unique_number(client, staff):
    numbers = []
    for i in range(3):
        res = _claim(client, staff[i % 2], f"T-NUM-{i}")
        assert res.status_code == 201, res.text
        numbers.append(res.json()["claim"]["claimNumber"])
    assert all(re.fullmatch(r"CLM-\d{4}-\d{4,}", n) for n in numbers)
    assert len(set(numbers)) == 3
    listed = client.get("/api/expenses?scope=mine", headers=staff[0]).json()["claims"]
    assert listed and all(c.get("claimNumber") for c in listed)
    every = [c["claimNumber"] for c in modules_store.expenseClaims.values()]
    assert len(every) == len(set(every))                       # older claims were numbered too, without clashes


def test_rejected_claim_can_be_corrected_and_resubmitted(client, staff):
    mine, other = staff
    claim = _claim(client, mine, "T-RESUB-1").json()["claim"]
    # Not rejected yet: nothing to resubmit
    assert client.put(f"/api/expenses/{claim['_id']}/resubmit", json={}, headers=mine).status_code == 409

    stored = modules_store.expenseClaims[claim["_id"]]
    stored["status"] = "REJECTED"
    stored["history"].append({"action": "MANAGER_REJECTED", "by": "Manager", "at": "2026-12-02T10:00:00", "comment": "Wrong amount"})
    assert client.get(f"/api/expenses/{claim['_id']}", headers=mine).json()["claim"]["canResubmit"]

    fixed = {"title": "Cab to client", "category": "TRAVEL", "amount": 450, "expenseDate": "2026-12-01", "billNumber": "T-RESUB-1",
             "note": "Corrected the amount"}
    assert client.put(f"/api/expenses/{claim['_id']}/resubmit", json=fixed, headers=other).status_code == 403   # not theirs
    assert client.put(f"/api/expenses/{claim['_id']}/resubmit", json={**fixed, "amount": 0}, headers=mine).status_code == 400

    res = client.put(f"/api/expenses/{claim['_id']}/resubmit", json=fixed, headers=mine)
    assert res.status_code == 200, res.text
    again = res.json()["claim"]
    assert again["claimNumber"] == claim["claimNumber"]          # same claim, same number
    assert again["amount"] == 450 and again["status"] in ("PENDING_MANAGER", "PENDING_FINANCE")
    assert again["resubmissionCount"] == 1 and not again["canResubmit"]
    assert again["history"][-1]["action"] == "RESUBMITTED" and again["history"][-1]["comment"] == "Corrected the amount"
    assert not again.get("duplicateFlag")                         # its own bill is not a duplicate of itself

"""The IT head records and allocates assets: single issue, against an approved request, and the Excel upload."""
import io

import pytest
from openpyxl import Workbook

from app.stores.db_store import db_store
from app.stores.modules_store import modules_store


@pytest.fixture
def people():
    ids = {}
    for key in ("worker", "other", "gone"):
        eid = f"emp_aa_{key}"
        ids[key] = eid
        db_store.employees[eid] = {"_id": eid, "employeeCode": f"AA-{key.upper()}", "firstName": key.title(), "lastName": "Test",
                                   "status": "EXITED" if key == "gone" else "ACTIVE"}
    before_a, before_r = set(modules_store.assets), set(modules_store.assetRequests)
    yield ids
    for eid in ids.values():
        db_store.employees.pop(eid, None)
    for k in set(modules_store.assets) - before_a:
        modules_store.assets.pop(k)
    for k in set(modules_store.assetRequests) - before_r:
        modules_store.assetRequests.pop(k)


def record(client, headers, tag, a_type="LAPTOP"):
    res = client.post("/api/assets", headers=headers, json={"type": a_type, "name": "Dell 5440", "assetTag": tag, "serialNumber": f"SN-{tag}",
                                                            "cost": 80000, "purchaseDate": "2026-04-01"})
    assert res.status_code == 201, res.text
    return res.json()["asset"]


def test_it_head_allocates_what_they_recorded(client, as_role, people):
    it = as_role("IT")
    a = record(client, it, "AA-LAP-1")
    assert a["canIssue"] is True
    res = client.post(f"/api/assets/{a['_id']}/issue", headers=it, json={"employeeId": people["worker"], "condition": "NEW", "note": "With charger"})
    assert res.status_code == 200, res.text
    got = res.json()["asset"]
    assert got["status"] == "ALLOCATED" and got["employeeId"] == people["worker"] and got["ackStatus"] == "PENDING" and got["issueCondition"] == "NEW"
    # cannot allocate twice, nor to an exited employee
    assert client.post(f"/api/assets/{a['_id']}/issue", headers=it, json={"employeeId": people["other"]}).status_code == 409
    b = record(client, it, "AA-LAP-2")
    assert client.post(f"/api/assets/{b['_id']}/issue", headers=it, json={"employeeId": people["gone"]}).status_code == 400
    # other admins still need a second person for what they recorded
    admin = as_role("ADMIN")
    c = record(client, admin, "AA-LAP-3")
    assert c["canIssue"] is False
    assert client.post(f"/api/assets/{c['_id']}/issue", headers=admin, json={"employeeId": people["worker"]}).status_code == 403
    assert client.post(f"/api/assets/{c['_id']}/issue", headers=it, json={"employeeId": people["worker"]}).status_code == 200


def test_fulfils_an_approved_request(client, as_role, people):
    it = as_role("IT")
    rid = "areq_aa_1"
    modules_store.assetRequests[rid] = {"_id": rid, "employeeId": people["worker"], "employeeName": "Worker Test", "type": "LAPTOP", "reason": "New joiner",
                                        "status": "PENDING_ISSUE", "raisedAt": "2026-12-01T00:00:00", "history": []}
    reqs = client.get("/api/assets/requests", headers=it).json()["requests"]
    assert next(r for r in reqs if r["_id"] == rid)["canFulfil"] is True
    a = record(client, it, "AA-LAP-4")
    assert client.post(f"/api/assets/{a['_id']}/issue", headers=it, json={"employeeId": people["other"], "requestId": rid}).status_code == 400
    assert client.post(f"/api/assets/{a['_id']}/issue", headers=it, json={"employeeId": people["worker"], "requestId": rid}).status_code == 200
    assert modules_store.assetRequests[rid]["status"] == "FULFILLED" and modules_store.assetRequests[rid]["assetId"] == a["_id"]


def test_excel_allocation(client, as_role, people):
    it = as_role("IT")
    a1, a2 = record(client, it, "AA-LAP-5"), record(client, it, "AA-MON-6", "MONITOR")
    assert client.get("/api/bulk/asset-allocations/template", headers=it).status_code == 200
    wb = Workbook()
    ws = wb.active
    ws.append(["Asset tag *", "Employee code *", "Condition", "Against approved request", "Note"])
    ws.append(["AA-LAP-5", "AA-WORKER", "New", "", "Bag included"])
    ws.append(["AA-MON-6", "AA-WORKER", "Broken", "", ""])          # bad condition
    ws.append(["AA-NOPE", "AA-OTHER", "", "", ""])                  # unknown tag
    ws.append(["AA-MON-6", "AA-OTHER", "", "Yes", ""])              # no approved request
    out = io.BytesIO()
    wb.save(out)
    res = client.post("/api/bulk/asset-allocations", headers=it, files={"file": ("a.xlsx", out.getvalue())}, data={"dryRun": "false"}).json()
    assert [r["status"] for r in res["results"]] == ["SAVED", "FAILED", "FAILED", "FAILED"], res["results"]
    assert modules_store.assets[a1["_id"]]["employeeId"] == people["worker"]
    assert modules_store.assets[a2["_id"]]["status"] == "IN_STOCK"
    assert client.post("/api/bulk/asset-allocations", headers=as_role("EMPLOYEE"), files={"file": ("a.xlsx", out.getvalue())}).status_code == 403

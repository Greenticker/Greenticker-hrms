"""Manager-to-manager transfer: single / bulk endpoint, the Excel upload, and the rules they share."""
import io

import pytest
from openpyxl import Workbook, load_workbook

from app.routes import manager_transfer as MT
from app.stores.db_store import db_store

HEAD = ["Employee code *", "Current manager code *", "New manager code *", "Effective date *", "Reason *", "Notes"]


@pytest.fixture
def org(monkeypatch):
    """boss <- m1 <- (a, b, c);  boss <- m2;  loner has no manager."""
    sent = []

    async def fake_send(mail):
        sent.append(mail)
        return {"simulated": True}

    monkeypatch.setattr("app.services.mailer.send_mail", fake_send)
    people = {
        "boss": None, "m1": "boss", "m2": "boss", "a": "m1", "b": "m1", "c": "m1", "loner": None,
    }
    ids = {}
    for key, mgr in people.items():
        eid = f"emp_mt_{key}"
        ids[key] = eid
        db_store.employees[eid] = {"_id": eid, "employeeCode": f"MT-{key.upper()}", "firstName": key.title(), "lastName": "Test",
                                   "designation": "Engineer", "status": "ACTIVE", "workEmail": f"{key}@example.com",
                                   "reportingManagerId": f"emp_mt_{mgr}" if mgr else None,
                                   "reportingManagerName": f"{mgr.title()} Test" if mgr else None}
    before = len(db_store.lifecycleEvents)
    yield {"ids": ids, "sent": sent}
    for eid in ids.values():
        db_store.employees.pop(eid, None)
    del db_store.lifecycleEvents[: len(db_store.lifecycleEvents) - before]


def mgr_of(org, key):
    return db_store.employees[org["ids"][key]]["reportingManagerId"]


def move(client, headers, org, frm, to, who=None, **extra):
    body = {"fromManagerId": MT.NO_MANAGER if frm == "NONE" else org["ids"][frm], "toManagerId": org["ids"][to],
            "employeeIds": [org["ids"][w] for w in (who or [])], "effectiveDate": "2027-01-01", "reason": "Restructure", **extra}
    return client.post("/api/lifecycle/manager-transfer", headers=headers, json=body)


def test_moves_the_whole_team_and_mails_once_per_manager(client, as_role, org):
    res = move(client, as_role("HR"), org, "m1", "m2")
    assert res.status_code == 201, res.text
    assert res.json()["moved"] == 3
    assert all(mgr_of(org, k) == org["ids"]["m2"] for k in "abc")
    events = [e for e in db_store.lifecycleEvents if e.get("transferBatchId") == res.json()["batchId"]]
    assert len(events) == 3 and len({e["_id"] for e in events}) == 3
    assert all(e["eventType"] == "MANAGER_CHANGE" and e["fromManagerId"] == org["ids"]["m1"] for e in events)
    to = [m["to"] for m in org["sent"]]
    assert to.count("m2@example.com") == 1 and to.count("m1@example.com") == 1    # one summary each
    assert {"a@example.com", "b@example.com", "c@example.com"} <= set(to)


def test_selected_people_only_and_all_or_nothing(client, as_role, org):
    hr = as_role("HR")
    assert move(client, hr, org, "m1", "m2", who=["a"]).status_code == 201
    assert mgr_of(org, "a") == org["ids"]["m2"] and mgr_of(org, "b") == org["ids"]["m1"]

    # "a" no longer reports to m1: the whole request is refused and nobody moves
    res = move(client, hr, org, "m1", "boss", who=["a", "b"])
    assert res.status_code == 400 and "Nothing was moved" in res.json()["error"]
    assert mgr_of(org, "b") == org["ids"]["m1"]


def test_loops_inactive_and_no_manager(client, as_role, org):
    hr = as_role("HR")
    # m1 cannot move under "a", who reports to m1
    res = move(client, hr, org, "boss", "a", who=["m1"])
    assert res.status_code == 400 and "loop" in res.json()["error"]
    db_store.employees[org["ids"]["m2"]]["status"] = "EXITED"
    assert move(client, hr, org, "m1", "m2").status_code == 400
    # employees with no manager yet
    res = move(client, hr, org, "NONE", "boss", who=["loner"])
    assert res.status_code == 201 and mgr_of(org, "loner") == org["ids"]["boss"]
    assert move(client, as_role("EMPLOYEE"), org, "m1", "boss").status_code == 403


def xlsx(rows) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(HEAD)
    for r in rows:
        ws.append(r)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def test_excel_template_and_upload(client, as_role, org):
    hr = as_role("HR")
    res = client.get("/api/bulk/manager-transfers/template", headers=hr)
    assert res.status_code == 200
    wb = load_workbook(io.BytesIO(res.content))
    assert [c.value for c in wb["Data"][1]] == HEAD
    current = {r[0]: r[3] for r in wb["Current managers"].iter_rows(min_row=2, values_only=True)}
    assert current["MT-A"] == "MT-M1" and current["MT-LONER"] == "NONE"

    content = xlsx([
        ["MT-A", "MT-M1", "MT-M2", "2027-01-01", "Restructure", ""],
        ["MT-B", "MT-M2", "MT-BOSS", "2027-01-01", "Restructure", ""],      # b reports to m1, not m2
        ["MT-M1", "MT-BOSS", "MT-C", "2027-01-01", "Restructure", ""],      # loop: c reports to m1
        ["MT-LONER", "NONE", "MT-M1", "01-01-2027", "New joiner", "HR ticket 12"],
        ["MT-A", "MT-M1", "MT-BOSS", "2027-01-01", "Again", ""],            # same employee twice
    ])
    files = {"file": ("moves.xlsx", content)}
    dry = client.post("/api/bulk/manager-transfers", headers=hr, files=files, data={"dryRun": "true"}).json()
    status = [r["status"] for r in dry["results"]]
    assert status == ["VALID", "FAILED", "FAILED", "VALID", "FAILED"], dry["results"]
    assert "not to" in dry["results"][1]["errors"][0] and "loop" in dry["results"][2]["errors"][0]
    assert mgr_of(org, "a") == org["ids"]["m1"]                           # dry run changes nothing

    real = client.post("/api/bulk/manager-transfers", headers=hr, files=files, data={"dryRun": "false"}).json()
    assert [r["status"] for r in real["results"]].count("SAVED") == 2
    assert mgr_of(org, "a") == org["ids"]["m2"] and mgr_of(org, "loner") == org["ids"]["m1"]
    assert "m2@example.com" in [m["to"] for m in org["sent"]]

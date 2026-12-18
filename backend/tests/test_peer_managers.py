"""Managers on the same level (grade) see each other's work profile in the directory, nothing more."""
import pytest

from app.auth.security import generate_token
from app.stores.db_store import db_store

#           head (L8)
#     m1 (L6)   m2 (L6)   m3 (L5)   ic (L6, manages nobody)
#     a         b         c
PEOPLE = {"head": ("L8", None), "m1": ("L6", "head"), "m2": ("L6", "head"), "m3": ("L5", "head"), "ic": ("L6", "head"),
          "a": ("L3", "m1"), "b": ("L3", "m2"), "c": ("L3", "m3")}


@pytest.fixture
def org():
    ids = {}
    for key, (grade, mgr) in PEOPLE.items():
        eid = f"emp_pm_{key}"
        ids[key] = eid
        db_store.employees[eid] = {"_id": eid, "employeeCode": f"PM-{key.upper()}", "firstName": key.title(), "lastName": "Peer", "grade": grade,
                                   "status": "ACTIVE", "designation": "Lead", "department": "Engineering", "workEmail": f"{key}@example.com",
                                   "reportingManagerId": f"emp_pm_{mgr}" if mgr else None, "annualSalary": 2400000, "dob": "1990-01-01",
                                   "bankInfo": {"accountNumber": "1234567890"}, "personalEmail": f"{key}@home.example.com", "phone": "9999999999"}
    users = {}
    for key in ("m1", "m2", "m3"):
        uid = f"u_pm_{key}"
        db_store.users[uid] = {"_id": uid, "email": f"{key}@example.com", "role": "MANAGER", "employeeId": ids[key], "isActive": True, "firstName": key}
        db_store.employees[ids[key]]["userId"] = uid
        users[key] = {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}
    yield ids, users
    for eid in ids.values():
        db_store.employees.pop(eid, None)
    for key in ("m1", "m2", "m3"):
        db_store.users.pop(f"u_pm_{key}", None)


def test_same_grade_managers_see_each_other(client, org):
    ids, users = org
    res = client.get("/api/employees/peers", headers=users["m1"])
    assert res.status_code == 200, res.text
    body = res.json()
    got = {e["_id"] for e in body["employees"]}
    assert ids["m2"] in got                                   # same grade, manages someone
    assert ids["m3"] not in got and ids["ic"] not in got      # other grade / not a manager
    assert ids["m1"] not in got and body["level"]["code"] == "L6"
    peer = next(e for e in body["employees"] if e["_id"] == ids["m2"])
    assert peer["directReports"] == 1 and peer["peerBasis"] == "GRADE"
    for hidden in ("annualSalary", "bankInfo", "dob", "personalEmail", "phone"):
        assert hidden not in peer
    # and the other way round; m3 (L5) has no peers
    assert ids["m1"] in {e["_id"] for e in client.get("/api/employees/peers", headers=users["m2"]).json()["employees"]}
    assert ids["m1"] not in {e["_id"] for e in client.get("/api/employees/peers", headers=users["m3"]).json()["employees"]}


def test_peer_profile_is_work_details_only(client, org, as_role):
    ids, users = org
    res = client.get(f"/api/employees/{ids['m2']}", headers=users["m1"])
    assert res.status_code == 200 and res.json()["accessLevel"] == "PEER" and res.json()["canEdit"] is False
    emp = res.json()["employee"]
    assert emp["designation"] == "Lead" and "annualSalary" not in emp and "bankInfo" not in emp
    # a peer's team stays private, and so does a manager on another level
    assert client.get(f"/api/employees/{ids['b']}", headers=users["m1"]).status_code == 403
    assert client.get(f"/api/employees/{ids['m3']}", headers=users["m1"]).status_code == 403
    # the team list is unchanged: peers are not team members
    team = {e["_id"] for e in client.get("/api/employees", headers=users["m1"]).json()["employees"]}
    assert team == {ids["a"]}
    assert client.get("/api/employees/peers", headers=as_role("EMPLOYEE")).status_code == 403


def test_without_a_grade_peers_share_the_reporting_manager(client, org):
    ids, users = org
    for key in ("m1", "m2", "m3"):
        db_store.employees[ids[key]]["grade"] = None
    body = client.get("/api/employees/peers", headers=users["m1"]).json()
    assert body["basis"] == "REPORTING_MANAGER"
    assert {ids["m2"], ids["m3"]} <= {e["_id"] for e in body["employees"]}


def test_my_own_team_is_never_listed_as_peers(client, org):
    ids, users = org
    # m2 moves under m1 (still L6, still manages b): m2 is now m1's team, not a peer
    db_store.employees[ids["m2"]]["reportingManagerId"] = ids["m1"]
    got = {e["_id"] for e in client.get("/api/employees/peers", headers=users["m1"]).json()["employees"]}
    assert ids["m2"] not in got
    assert client.get(f"/api/employees/{ids['m2']}", headers=users["m1"]).json()["accessLevel"] == "TEAM"

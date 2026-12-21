"""People with a role (HR, Finance, ...) are also employees and can switch to the Employee view."""
from app.auth.security import generate_token
from app.stores.db_store import db_store


def _person(role: str, uid: str, emp_id: str | None) -> dict:
    db_store.users[uid] = {"_id": uid, "email": f"{uid}@example.com", "firstName": role, "lastName": "Person",
                           "role": role, "organizationId": "org1", "isActive": True, "employeeId": emp_id}
    if emp_id:
        db_store.employees[emp_id] = {"_id": emp_id, "userId": uid, "firstName": role, "lastName": "Person",
                                      "employeeCode": emp_id.upper(), "status": "ACTIVE", "department": "HR"}
    return {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}


def _bearer(res) -> dict:
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['accessToken']}"}


def test_hr_switches_to_employee_view_and_back(client):
    hr = _person("HR", "u_hr_view", "emp_hr_view")
    assert client.get("/api/tax/declarations", headers=hr).status_code == 200          # HR may list everyone's

    me = client.get("/api/auth/me", headers=hr).json()["user"]
    assert (me["role"], me["actingAs"], me["canSwitchView"]) == ("HR", "ROLE", True)

    res = client.post("/api/auth/view", json={"view": "EMPLOYEE"}, headers=hr)
    emp = _bearer(res)
    assert (res.json()["user"]["role"], res.json()["user"]["baseRole"], res.json()["user"]["actingAs"]) == ("EMPLOYEE", "HR", "EMPLOYEE")
    assert client.get("/api/tax/declarations", headers=emp).status_code == 403         # no HR access now
    assert client.get("/api/tax/declarations/me", headers=emp).status_code == 200      # own tax as an employee

    # A refresh keeps the view; the stored role never changes
    refreshed = _bearer(client.post("/api/auth/refresh", headers=emp))
    assert client.get("/api/auth/me", headers=refreshed).json()["user"]["actingAs"] == "EMPLOYEE"
    assert db_store.users["u_hr_view"]["role"] == "HR"

    back = _bearer(client.post("/api/auth/view", json={"view": "ROLE"}, headers=refreshed))
    assert client.get("/api/tax/declarations", headers=back).status_code == 200


def test_changes_in_employee_view_reach_the_account(client):
    _person("FINANCE", "u_fin_view", "emp_fin_view")
    from app.auth.security import ActingUser
    acting = ActingUser(db_store.users["u_fin_view"])
    acting["mustChangePassword"] = True
    acting.pop("mustChangePassword")
    acting["lastSeen"] = "today"
    assert db_store.users["u_fin_view"]["lastSeen"] == "today"
    assert "mustChangePassword" not in db_store.users["u_fin_view"]
    assert db_store.users["u_fin_view"]["role"] == "FINANCE"


def test_who_cannot_switch(client):
    for role, uid, emp in (("SUPER_ADMIN", "u_sa_view", "emp_sa_view"), ("EMPLOYEE", "u_e_view", "emp_e_view"), ("HR", "u_hr_noemp", None)):
        h = _person(role, uid, emp)
        assert "canSwitchView" not in client.get("/api/auth/me", headers=h).json()["user"]
        assert client.post("/api/auth/view", json={"view": "EMPLOYEE"}, headers=h).status_code == 403

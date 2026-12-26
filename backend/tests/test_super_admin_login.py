"""The Super Admin login can always be brought back by the owners, and an exit never locks everyone out of it."""
import pytest

from app.auth.security import generate_token
from app.routes.admin import disable_login_on_exit
from app.stores.db_store import db_store


@pytest.fixture
def sa_setup(client):
    """Only one Super Admin login, linked to an employee who has left (as in the live data)."""
    saved_users = {k: dict(v) for k, v in db_store.users.items()}
    for u in db_store.users.values():
        if u.get("role") == "SUPER_ADMIN":
            u["role"] = "ADMIN_1"
    emp = next(e for e in db_store.employees.values() if e.get("status") not in ("EXITED", "TERMINATED"))
    saved_emp = dict(emp)
    db_store.users["u_sa_only"] = {"_id": "u_sa_only", "email": "superadmin@example.com", "firstName": "Super", "lastName": "Admin",
                                   "role": "SUPER_ADMIN", "organizationId": "org1", "isActive": False, "employeeId": emp["_id"]}
    emp.update(status="EXITED", userId="u_sa_only")
    owner = {"_id": "u_owner", "email": "owner@example.com", "firstName": "Main", "lastName": "Admin", "role": "ADMIN",
             "organizationId": "org1", "isActive": True}
    db_store.users["u_owner"] = owner
    yield emp, {"Authorization": f"Bearer {generate_token(owner)}"}
    db_store.users.clear()
    db_store.users.update(saved_users)
    db_store.employees[emp["_id"]] = saved_emp


def test_main_admin_reactivates_the_super_admin_login(client, sa_setup, as_role):
    emp, owner = sa_setup
    assert client.put("/api/admin/users/u_sa_only/status", json={"isActive": True}, headers=as_role("ADMIN_1")).status_code == 403
    res = client.put("/api/admin/users/u_sa_only/status", json={"isActive": True}, headers=owner)
    assert res.status_code == 200, res.text
    assert "system login" in res.json()["message"]
    login = db_store.users["u_sa_only"]
    assert login["isActive"] and "employeeId" not in login and login["detachedEmployeeId"] == emp["_id"]
    # and it can be used again
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {generate_token(login)}"})
    assert me.status_code == 200 and me.json()["user"]["role"] == "SUPER_ADMIN"
    # the only Super Admin cannot be switched off
    assert client.put("/api/admin/users/u_sa_only/status", json={"isActive": False}, headers=owner).status_code == 409


def test_an_exit_keeps_the_last_super_admin(client, sa_setup):
    emp, _ = sa_setup
    login = db_store.users["u_sa_only"]
    login.update(isActive=True, employeeId=emp["_id"])
    assert disable_login_on_exit(login, {"_id": "system", "firstName": "System", "lastName": ""}) is False
    assert login["isActive"] and "employeeId" not in login
    other = {"_id": "u_plain", "role": "EMPLOYEE", "isActive": True}
    assert disable_login_on_exit(other, {"_id": "system"}) is True and other["isActive"] is False

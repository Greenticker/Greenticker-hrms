"""The Super Admin role was retired: its logins become Admin logins. The last Admin login can always be
brought back by another Admin, and an exit never locks everyone out of it."""
import pytest

from app.auth.security import generate_token
from app.routes.admin import disable_login_on_exit
from app.stores.db_store import db_store


@pytest.fixture
def sa_setup(client):
    """One old Super Admin login, linked to an employee who has left (as in the live data), and one other Admin."""
    saved_users = {k: dict(v) for k, v in db_store.users.items()}
    for u in db_store.users.values():
        if u.get("role") in ("SUPER_ADMIN", "ADMIN"):
            u["role"] = "ADMIN_1"
    emp = next(e for e in db_store.employees.values() if e.get("status") not in ("EXITED", "TERMINATED"))
    saved_emp = dict(emp)
    db_store.users["u_sa_only"] = {"_id": "u_sa_only", "email": "superadmin@example.com", "firstName": "Super", "lastName": "Admin",
                                   "role": "SUPER_ADMIN", "organizationId": "org1", "isActive": False, "employeeId": emp["_id"]}
    emp.update(status="EXITED", userId="u_sa_only")
    owner = {"_id": "u_owner", "email": "owner@example.com", "firstName": "Main", "lastName": "Admin", "role": "ADMIN",
             "organizationId": "org1", "isActive": True}
    db_store.users["u_owner"] = owner
    yield emp, owner
    db_store.users.clear()
    db_store.users.update(saved_users)
    db_store.employees[emp["_id"]] = saved_emp


def test_old_super_admin_login_becomes_admin(client, sa_setup, as_role):
    emp, owner = sa_setup
    owner_h = {"Authorization": f"Bearer {generate_token(owner)}"}
    client.get("/api/auth/me", headers=owner_h)
    login = db_store.users["u_sa_only"]
    assert login["role"] == "ADMIN" and login["isActive"] is False          # still deactivated, now an Admin login
    roles = client.get("/api/admin/users", headers=owner_h).json()["roles"]
    assert "SUPER_ADMIN" not in roles and "ADMIN" in roles

    assert client.put("/api/admin/users/u_sa_only/status", json={"isActive": True}, headers=as_role("ADMIN_1")).status_code == 403
    res = client.put("/api/admin/users/u_sa_only/status", json={"isActive": True}, headers=owner_h)
    assert res.status_code == 200, res.text
    assert "system login" in res.json()["message"]
    assert login["isActive"] and "employeeId" not in login and login["detachedEmployeeId"] == emp["_id"]
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {generate_token(login)}"})
    assert me.status_code == 200 and me.json()["user"]["role"] == "ADMIN"


def test_an_admin_switches_off_another_admin(client, sa_setup):
    _, owner = sa_setup
    db_store.users["u_sa_only"]["isActive"] = True
    db_store.retire_super_admin()
    owner_h = {"Authorization": f"Bearer {generate_token(owner)}"}
    other = {"Authorization": f"Bearer {generate_token(db_store.users['u_sa_only'])}"}
    assert client.put("/api/admin/users/u_sa_only/status", json={"isActive": False}, headers=owner_h).status_code == 200
    assert client.put("/api/admin/users/u_owner/status", json={"isActive": False}, headers=other).status_code == 401  # switched off


def test_an_exit_keeps_the_last_admin(client, sa_setup):
    emp, owner = sa_setup
    owner["isActive"] = False
    db_store.retire_super_admin()
    login = db_store.users["u_sa_only"]
    login.update(isActive=True, employeeId=emp["_id"])
    assert disable_login_on_exit(login, {"_id": "system", "firstName": "System", "lastName": ""}) is False
    assert login["isActive"] and "employeeId" not in login
    other = {"_id": "u_plain", "role": "EMPLOYEE", "isActive": True}
    assert disable_login_on_exit(other, {"_id": "system"}) is True and other["isActive"] is False

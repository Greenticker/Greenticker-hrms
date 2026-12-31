"""Role permissions set in Admin > Roles take effect across the app, within fixed safety rules."""
import pytest

from app.routes.admin import system_settings


@pytest.fixture(autouse=True)
def clean_settings(client):  # inside the client, so the cleared settings are what it saves
    system_settings()["rolePermissions"].clear()
    yield
    system_settings()["rolePermissions"].clear()


def _set(client, editor: dict, role: str, **modules):
    return client.put(f"/api/admin/roles/{role}/permissions", json=modules, headers=editor)


def test_read_only_and_no_access_change_what_a_role_can_do(client, as_role):
    sa, accounts, hr = as_role("ADMIN"), as_role("ACCOUNTS"), as_role("HR")
    assert client.get("/api/tax/declarations", headers=accounts).status_code == 403   # payroll module, not Accounts by default

    assert _set(client, sa, "ACCOUNTS", payroll="READ_ONLY").status_code == 200
    assert client.get("/api/tax/declarations", headers=accounts).status_code == 200   # may view now
    assert client.put("/api/tax/windows", json={}, headers=accounts).status_code == 403  # but not change

    assert _set(client, sa, "HR", payroll="NO_ACCESS").status_code == 200
    assert client.get("/api/tax/declarations", headers=hr).status_code == 403
    assert client.get("/api/tax/declarations/me", headers=hr).status_code != 403      # own records stay

    assert _set(client, sa, "HR", payroll="DEFAULT").status_code == 200
    assert client.get("/api/tax/declarations", headers=hr).status_code == 200


def test_settings_reach_checks_inside_routes_and_other_modules(client, as_role):
    sa, hr = as_role("ADMIN"), as_role("HR")
    assert client.put("/api/leave/settings", json={}, headers=hr).status_code != 403
    _set(client, sa, "HR", leave="READ_ONLY")
    assert client.put("/api/leave/settings", json={}, headers=hr).status_code == 403
    assert client.get("/api/leave/requests", headers=hr).status_code == 200

    it = as_role("IT")
    assert client.post("/api/performance/kpi-library", json={}, headers=it).status_code == 403
    _set(client, sa, "IT", performance="READ_WRITE")
    assert client.post("/api/performance/kpi-library", json={}, headers=it).status_code != 403


def test_approval_steps_are_never_granted(client, as_role):
    sa, accounts = as_role("ADMIN"), as_role("ACCOUNTS")
    _set(client, sa, "ACCOUNTS", payroll="READ_WRITE")
    # may prepare (maker) ...
    assert client.post("/api/payroll/salary-controls", json={}, headers=accounts).status_code != 403
    # ... but approving / releasing stays with the approver roles
    assert client.post("/api/payroll/salary-controls/nope/release", json={}, headers=accounts).status_code == 403


def test_who_may_change_what(client, as_role):
    sa, admin, hr = as_role("ADMIN"), as_role("ADMIN_1"), as_role("HR")
    assert _set(client, admin, "HR", leave="READ_ONLY").status_code == 200            # admins may change roles
    assert _set(client, admin, "ADMIN_2", leave="READ_ONLY").status_code == 403       # but not admin roles
    assert _set(client, admin, "FINANCE", payroll="READ_ONLY").status_code == 403     # nor salary access
    assert _set(client, admin, "HR", audit_log="NO_ACCESS").status_code == 403        # nor the audit trail
    assert _set(client, admin, "ADMIN", leave="NO_ACCESS").status_code == 403         # nor the Admin
    assert _set(client, admin, "SUPER_ADMIN", leave="NO_ACCESS").status_code == 400   # the retired role is unknown
    # The owner (Admin) may change every cell
    owner = as_role("ADMIN")
    assert _set(client, sa, "ADMIN_2", payroll="READ_WRITE").status_code == 200
    assert _set(client, sa, "HR", system_config="READ_WRITE").status_code == 200
    assert _set(client, owner, "AUDITORS", leave="READ_WRITE").status_code == 200
    assert _set(client, owner, "ADMIN_1", payroll="READ_ONLY").status_code == 200
    for role, module in (("ADMIN_2", "payroll"), ("HR", "system_config"), ("AUDITORS", "leave"), ("ADMIN_1", "payroll")):
        assert _set(client, sa, role, **{module: "DEFAULT"}).status_code == 200
    assert _set(client, sa, "MANAGER", leave="READ_ONLY").status_code == 400
    assert _set(client, hr, "FINANCE", leave="READ_ONLY").status_code == 403          # not an editor

    data = client.get("/api/admin/roles", headers=admin).json()
    leave = next(m for m in data["matrix"] if m["module"] == "leave")
    assert data["canEdit"] and leave["access"]["HR"] == "READ_ONLY" and leave["defaults"]["HR"] == "READ_WRITE"
    assert leave["editable"]["HR"] and not leave["editable"]["ADMIN_2"] and not leave["editable"]["ADMIN"] and "SUPER_ADMIN" not in leave["access"]

    me = client.get("/api/auth/me", headers=hr).json()["user"]
    assert me["roleSettings"] == {"leave": "READ_ONLY"}

    res = client.post("/api/admin/roles/HR/reset", headers=admin)
    assert res.status_code == 200 and res.json()["reset"] == 1
    assert client.get("/api/auth/me", headers=hr).json()["user"]["roleSettings"] == {}

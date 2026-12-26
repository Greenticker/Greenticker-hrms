"""When Admin > Roles takes access away, the refusal says so (instead of listing roles that include the caller's)."""
from app.stores.modules_store import modules_store


def test_refusal_names_the_role_setting(client, as_role):
    settings = modules_store.systemSettings.setdefault("settings", {})
    perms = settings.setdefault("rolePermissions", {})
    saved = {k: dict(v) for k, v in perms.items()}
    try:
        res = client.put("/api/admin/roles/HR/permissions", json={"leave": "NO_ACCESS"}, headers=as_role("ADMIN"))
        assert res.status_code == 200, res.text
        res = client.post("/api/leave/balance/emp_emp_01/adjust", json={"leaveType": "CL", "days": 1, "reason": "x"}, headers=as_role("HR"))
        assert res.status_code == 403
        msg = res.json()["error"]
        assert "no access" in msg and "Roles & permissions" in msg and "Current role" not in msg
        res = client.put("/api/admin/roles/HR/permissions", json={"leave": "READ_ONLY"}, headers=as_role("ADMIN"))
        res = client.post("/api/leave/balance/emp_emp_01/adjust", json={"leaveType": "CL", "days": 1, "reason": "x"}, headers=as_role("HR"))
        assert res.status_code == 403 and "read-only access" in res.json()["error"]
        # a role never listed still gets the plain refusal
        res = client.post("/api/leave/balance/emp_emp_01/adjust", json={"leaveType": "CL", "days": 1, "reason": "x"}, headers=as_role("IT"))
        assert res.status_code == 403 and "Requires one of" in res.json()["error"]
    finally:
        perms.clear()
        perms.update(saved)

"""Admin 1, Admin 2, HR and Finance can report a system issue; it goes to the Admin only."""
import pytest

from app.stores.modules_store import modules_store

ISSUE = {"category": "SYSTEM", "subject": "Payroll page shows an error", "description": "Clicking Run gives a 500 error.", "priority": "HIGH"}


@pytest.mark.parametrize("role", ["ADMIN_1", "ADMIN_2", "HR", "FINANCE"])
def test_reporters_reach_the_admin(client, as_role, role):
    admin = as_role("ADMIN")
    res = client.post("/api/helpdesk/tickets", json=ISSUE, headers=as_role(role))
    assert res.status_code == 201, res.text
    t = res.json()["ticket"]
    try:
        assert t["queue"] == "SYSTEM" and "routed to the Admin" in res.json()["acknowledgement"]
        # the Admin handles it; the other reporter roles do not see it
        assert client.get(f"/api/helpdesk/tickets/{t['_id']}", headers=admin).json()["ticket"]["isAgent"]
        other = next(r for r in ("HR", "FINANCE") if r != role)
        assert client.get(f"/api/helpdesk/tickets/{t['_id']}", headers=as_role(other)).status_code == 403
        assert client.get("/api/helpdesk/settings", headers=as_role(role)).json()["canReportSystemIssue"]
    finally:
        modules_store.tickets.pop(t["_id"], None)


@pytest.mark.parametrize("role", ["EMPLOYEE", "MANAGER", "ACCOUNTS"])
def test_others_cannot(client, as_role, role):
    res = client.post("/api/helpdesk/tickets", json=ISSUE, headers=as_role(role))
    assert res.status_code == 403, res.text
    assert not client.get("/api/helpdesk/settings", headers=as_role(role)).json()["canReportSystemIssue"]

"""Attendance requests (regularization and the rest) can be viewed for a date range and a type."""
from app.auth.security import generate_token
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store


def test_date_range_and_kind_filters(client):
    uid, emp = "u_att_filter", "emp_att_filter"
    db_store.users[uid] = {"_id": uid, "email": "attfilter@example.com", "firstName": "Att", "lastName": "Filter", "role": "EMPLOYEE",
                           "organizationId": "org1", "isActive": True, "employeeId": emp}
    db_store.employees[emp] = {"_id": emp, "firstName": "Att", "lastName": "Filter", "status": "ACTIVE", "userId": uid}
    rows = {"ar_f1": ("REGULARIZATION", "2026-11-03"), "ar_f2": ("REGULARIZATION", "2026-11-20"), "ar_f3": ("OVERTIME", "2026-11-10"),
            "ar_f4": ("REGULARIZATION", "2026-12-02")}
    for rid, (kind, day) in rows.items():
        modules_store.attendanceRequests[rid] = {"_id": rid, "employeeId": emp, "employeeName": "Att Filter", "kind": kind, "date": day,
                                                 "status": "APPROVED", "raisedAt": f"{day}T10:00:00Z", "approverId": None, "reason": "x"}
    h = {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}
    try:
        def ids(q=""):
            res = client.get(f"/api/attendance/requests?scope=mine{q}", headers=h)
            assert res.status_code == 200, res.text
            return {r["_id"] for r in res.json()["requests"]}

        assert ids() == set(rows)
        assert ids("&dateFrom=2026-11-01&dateTo=2026-11-30") == {"ar_f1", "ar_f2", "ar_f3"}
        assert ids("&dateFrom=2026-11-01&dateTo=2026-11-30&kind=REGULARIZATION") == {"ar_f1", "ar_f2"}
        assert ids("&dateFrom=2026-11-15") == {"ar_f2", "ar_f4"}
        assert ids("&dateTo=2026-11-03") == {"ar_f1"}
        assert client.get("/api/attendance/requests?dateFrom=2026-12-01&dateTo=2026-11-01", headers=h).status_code == 400
        assert client.get("/api/attendance/requests?dateFrom=31-12-2026", headers=h).status_code == 400
    finally:
        for rid in rows:
            modules_store.attendanceRequests.pop(rid, None)
        db_store.users.pop(uid, None)
        db_store.employees.pop(emp, None)

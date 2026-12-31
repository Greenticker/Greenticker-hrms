"""TDS challans (Form 138 / ITNS 281): challans per payroll month, employee allocation, year -> quarter -> month view."""
import pytest

from app.routes.tds_challans import due_date, fy_of, quarter_of
from app.stores.modules_store import modules_store

FY = "2024-25"          # a past year, so every date is allowed


@pytest.fixture
def slips(client):
    added = []
    for month, rows in {"2024-04": [("e1", "A One", 1000), ("e2", "B Two", 2500.5), ("e4", "D Four", 0)], "2024-05": [("e1", "A One", 1200)],
                        "2025-01": [("e2", "B Two", 3000)]}.items():
        for emp, name, tds in rows:
            key = f"pay_test_{emp}_{month}"
            modules_store.payslips[key] = {"_id": key, "employeeId": emp, "employeeName": name, "employeeCode": emp.upper(),
                                           "month": month, "status": "APPROVED", "tds": tds, "grossSalary": 50000}
            added.append(key)
    modules_store.payslips["pay_test_draft"] = {"_id": "pay_test_draft", "employeeId": "e3", "month": "2024-04", "status": "DRAFT", "tds": 999}
    added.append("pay_test_draft")
    saved = {k: dict(v, challans=list(v["challans"])) for k, v in modules_store.tdsFilings.items()}
    yield
    for k in added:
        modules_store.payslips.pop(k, None)
    for cid in [c for c, v in modules_store.tdsChallans.items() if v.get("fy") == FY]:
        modules_store.tdsChallans.pop(cid)
    modules_store.tdsFilings.clear()
    modules_store.tdsFilings.update(saved)


def challan(month="2024-04", **over):
    body = {"month": month, "challanSerialNo": "17268", "bsrCode": "6390009", "bankName": "ICICI Bank", "voucherDate": "2024-05-05",
            "paymentDate": "2024-05-05", "deductionDate": "2024-04-30", "minorHead": "200", "tds": 3300, "surcharge": 100,
            "educationCess": 100.5, "totalAmount": 3500.5}
    body.update(over)
    return body


def test_year_helpers():
    assert fy_of("2025-03") == "2024-25" and fy_of("2025-04") == "2025-26"
    assert quarter_of("2024-04") == "Q1" and quarter_of("2025-02") == "Q4"
    assert due_date("2024-04") == "2024-05-07" and due_date("2025-03") == "2025-04-30" and due_date("2024-12") == "2025-01-07"


def test_add_view_and_drill_down(client, as_role, slips):
    fin = as_role("FINANCE")
    view = client.get(f"/api/payroll/challans?fy={FY}", headers=fin).json()
    april = next(m for m in view["months"] if m["month"] == "2024-04")
    assert april["tdsDeducted"] == 3500.5 and april["status"] == "OVERDUE" and april["employees"] == 2
    assert len(view["tree"]) == 12 and FY in view["years"]

    res = client.post("/api/payroll/challans", headers=fin, json=challan())
    assert res.status_code == 200, res.text
    d = res.json()
    ch = d["challan"]
    # optional fields left out; everyone with tax is allocated, the zero-tax row is listed but not allocated
    assert ch["challanSerialNo"] == "17268" and ch["lateFee"] == 0 and ch["ackNumber"] is None and ch["chequeDdNumber"] is None
    assert ch["allocatedCount"] == 2 and ch["allocatedTax"] == 3500.5 and ch["challanTax"] == 3500.5 and ch["inForm24Q"]
    assert len(d["rows"]) == 3 and next(r for r in d["rows"] if r["employeeId"] == "e4")["allocatedTo"] is None
    assert next(r for r in d["rows"] if r["employeeId"] == "e1")["taxable"] == 50000

    late = client.post("/api/payroll/challans", headers=fin, json=challan(
        "2024-05", challanSerialNo="12005", paymentDate="2024-06-20", voucherDate="2024-06-20", deductionDate="2024-05-31",
        tds=1200, surcharge=0, educationCess=0, lateFee=200, interest=18, chequeDdNumber="123456", ackNumber="ACK-2024-05",
        totalAmount=1418, minorHead="400"))
    assert late.status_code == 200, late.text
    assert late.json()["challan"]["lateByDays"] == 13 and late.json()["challan"]["minorHeadLabel"].endswith("(400)")

    q1 = client.get(f"/api/payroll/challans?fy={FY}&quarter=Q1", headers=fin).json()
    assert [m["month"] for m in q1["months"]] == ["2024-04", "2024-05", "2024-06"]
    assert {m["month"]: m["status"] for m in q1["months"]} == {"2024-04": "DEPOSITED", "2024-05": "DEPOSITED_LATE", "2024-06": "NO_PAYROLL"}
    assert q1["totals"]["tdsDeposited"] == 4700.5 and q1["totals"]["lateFee"] == 200 and q1["totals"]["pending"] == 0
    e1 = next(e for e in q1["employees"] if e["employeeId"] == "e1")
    assert e1["tdsDeducted"] == 2200 and e1["tdsDeposited"] == 2200 and e1["months"]["2024-05"]["challan"] == "12005"
    tree_may = next(t for t in q1["tree"] if t["month"] == "2024-05")
    assert tree_may["challans"][0]["challanSerialNo"] == "12005"

    one = client.get(f"/api/payroll/challans?fy={FY}&quarter=Q4&month=2025-01", headers=fin).json()
    assert [m["month"] for m in one["months"]] == ["2025-01"] and one["employees"][0]["pending"] == 3000
    assert client.get(f"/api/payroll/challans?fy={FY}&quarter=Q1&month=2025-01", headers=fin).status_code == 400


def test_allocate_and_unallocate(client, as_role, slips):
    fin = as_role("FINANCE")
    first = client.post("/api/payroll/challans", headers=fin, json=challan()).json()["challan"]
    # a second challan for the same month starts empty: everyone is on the first one
    second = client.post("/api/payroll/challans", headers=fin, json=challan(challanSerialNo="17269", tds=10, surcharge=0, educationCess=0,
                                                                             totalAmount=10)).json()
    assert second["challan"]["allocatedCount"] == 0
    sid = second["challan"]["_id"]
    clash = client.post(f"/api/payroll/challans/{sid}/allocate", headers=fin, json={"keys": ["e1|pay"]})
    assert clash.status_code == 400 and "17268" in clash.text
    assert client.post(f"/api/payroll/challans/{first['_id']}/unallocate", headers=fin, json={"keys": ["e1|pay"]}).json()["challan"]["allocatedTax"] == 2500.5
    moved = client.post(f"/api/payroll/challans/{sid}/allocate", headers=fin, json={"keys": ["e1|pay", "e4|pay"]}).json()
    assert moved["challan"]["allocatedTax"] == 1000 and moved["challan"]["allocatedCount"] == 2
    assert client.post(f"/api/payroll/challans/{sid}/allocate", headers=fin, json={"keys": []}).status_code == 400
    assert client.post(f"/api/payroll/challans/{sid}/allocate", headers=as_role("AUDITORS"), json={"keys": ["e2|pay"]}).status_code == 403
    # deleting a challan frees its employees
    client.delete(f"/api/payroll/challans/{sid}", headers=fin)
    april = next(m for m in client.get(f"/api/payroll/challans?fy={FY}&quarter=Q1", headers=fin).json()["months"] if m["month"] == "2024-04")
    assert april["status"] == "PART_ALLOCATED" and april["notAllocated"] == 1


def test_checks_and_access(client, as_role, slips):
    fin = as_role("FINANCE")
    bad = client.post("/api/payroll/challans", headers=fin, json=challan(
        challanSerialNo="", bsrCode="12", bankName="", paymentDate="2024-03-01", chequeDdNumber="12", lateFee=-5, totalAmount=99))
    errs = " ".join(bad.json()["errors"])
    for text in ("serial", "BSR", "Bank name", "before the payroll month", "6 digits", "negative", "does not match"):
        assert text in errs, text
    assert client.post("/api/payroll/challans", headers=fin, json=challan(tds="")).status_code == 400
    assert client.post("/api/payroll/challans", headers=fin, json=challan("2024-06")).status_code == 400  # paid before the payroll month
    assert client.get(f"/api/payroll/challans?fy={FY}", headers=as_role("EMPLOYEE")).status_code == 403
    assert client.get(f"/api/payroll/challans?fy={FY}", headers=as_role("AUDITORS")).status_code == 200
    assert client.post("/api/payroll/challans", headers=as_role("AUDITORS"), json=challan()).status_code == 403
    ch = client.post("/api/payroll/challans", headers=fin, json=challan()).json()["challan"]
    assert client.post("/api/payroll/challans", headers=fin, json=challan()).status_code == 400  # same BSR + serial + date
    res = client.put(f"/api/payroll/challans/{ch['_id']}", headers=fin, json=challan(paymentDate="2024-05-10", lateFee=50, totalAmount=3550.5))
    assert res.status_code == 200 and res.json()["challan"]["lateByDays"] == 3 and res.json()["challan"]["totalAmount"] == 3550.5
    assert client.put(f"/api/payroll/challans/{ch['_id']}", headers=fin, json=challan("2024-05")).status_code == 400  # month is fixed
    assert client.get("/api/payroll/challans?fy=2024-26", headers=fin).status_code == 400


def test_linked_to_form_24q(client, as_role, slips):
    fin = as_role("FINANCE")
    key = f"{FY}:Q1"
    ch = client.post("/api/payroll/challans", headers=fin, json=challan(lateFee=100, totalAmount=3600.5)).json()["challan"]
    q = client.get(f"/api/tax/form24q?fy={FY}&quarter=Q1", headers=fin).json()["statement"]
    linked = [c for c in q["challans"] if c.get("monthlyId") == ch["_id"]]
    assert len(linked) == 1 and linked[0]["challanNumber"] == "17268" and linked[0]["tax"] == 3400 and linked[0]["cess"] == 100.5
    assert linked[0]["interest"] == 100 and linked[0]["total"] == 3600.5
    assert client.delete(f"/api/tax/form24q/challans/{linked[0]['id']}?fy={FY}&quarter=Q1", headers=fin).status_code == 409
    modules_store.tdsFilings[key]["status"] = "Filed"
    assert client.delete(f"/api/payroll/challans/{ch['_id']}", headers=fin).status_code == 409
    assert client.post(f"/api/payroll/challans/{ch['_id']}/unallocate", headers=fin, json={"keys": ["e1|pay"]}).status_code == 409
    modules_store.tdsFilings[key]["status"] = "Draft"
    assert client.delete(f"/api/payroll/challans/{ch['_id']}", headers=fin).status_code == 200
    assert not [c for c in modules_store.tdsFilings[key]["challans"] if c.get("monthlyId") == ch["_id"]]


def test_receipt_details_and_bank_receipt(client, as_role, slips):
    fin = as_role("FINANCE")
    # Mode of payment and bank reference are kept; the CIN is BSR + date of deposit (DDMMYY) + serial no.
    ch = client.post("/api/payroll/challans", headers=fin, json=challan(paymentMode="RTGS/NEFT", bankReference="2064445220")).json()["challan"]
    assert ch["paymentMode"] == "RTGS/NEFT" and ch["bankReference"] == "2064445220" and ch["cin"] == "639000905052417268"
    assert ch["receipt"] is None
    d = client.get(f"/api/payroll/challans/{ch['_id']}", headers=fin).json()
    assert "tan" in d["deductor"] and "name" in d["deductor"]
    bad = client.post("/api/payroll/challans", headers=fin, json=challan(challanSerialNo="1", paymentMode="Cash"))
    assert bad.status_code == 400 and "Mode of payment" in bad.json()["error"]

    # Attach the bank's receipt: only PDF / JPG / PNG, only the payroll maker; everyone who sees challans can download it
    url = f"/api/payroll/challans/{ch['_id']}/receipt"
    assert client.post(url, headers=fin, files={"file": ("receipt.exe", b"MZ", "application/octet-stream")}).status_code == 400
    assert client.post(url, headers=as_role("AUDITORS"), files={"file": ("r.pdf", b"%PDF-1.4", "application/pdf")}).status_code == 403
    res = client.post(url, headers=fin, files={"file": ("Challan 17268.pdf", b"%PDF-1.4 test", "application/pdf")})
    assert res.status_code == 200, res.text
    r = res.json()["challan"]["receipt"]
    assert r["fileName"] == "Challan 17268.pdf" and "storedFileName" not in r
    got = client.get(url, headers=as_role("AUDITORS"))
    assert got.status_code == 200 and got.content == b"%PDF-1.4 test"
    assert client.delete(url, headers=fin).json()["challan"]["receipt"] is None
    assert client.get(url, headers=fin).status_code == 404


def test_challan_without_payroll(client, as_role, slips):
    """A challan can be recorded for a month whose payroll has not been run; the month then counts as deposited."""
    fin = as_role("FINANCE")
    res = client.post("/api/payroll/challans", headers=fin, json=challan("2024-06", paymentDate="2024-07-05", voucherDate="2024-07-05",
                                                                         deductionDate="2024-06-30", challanSerialNo="00511"))
    assert res.status_code == 200, res.text
    d = res.json()
    assert d["challan"]["allocatedCount"] == 0 and d["rows"] == []
    june = next(m for m in client.get(f"/api/payroll/challans?fy={FY}&quarter=Q1", headers=fin).json()["months"] if m["month"] == "2024-06")
    assert june["status"] == "DEPOSITED" and len(june["challans"]) == 1
    # a future month is still refused
    assert client.post("/api/payroll/challans", headers=fin, json=challan("2099-01")).status_code == 400


def test_receipt_fields(client, as_role, slips):
    """Major head, section / payment code, tender date and penalty, as on the bank's challan receipt."""
    fin = as_role("FINANCE")
    view = client.get(f"/api/payroll/challans?fy={FY}", headers=fin).json()
    assert {m["id"] for m in view["majorHeads"]} == {"0020", "0021"} and {c["id"] for c in view["sectionCodes"]} == {"1002", "92B"}
    assert "tan" in view["deductor"]
    ch = client.post("/api/payroll/challans", headers=fin, json=challan()).json()["challan"]
    # defaults for this (pre-2026) year: income tax other than companies, section 192 / 92B, no tender date, no penalty
    assert (ch["majorHead"], ch["sectionCode"], ch["section"], ch["tenderDate"], ch["penalty"]) == ("0021", "92B", "192", None, 0)
    res = client.put(f"/api/payroll/challans/{ch['_id']}", headers=fin, json=challan(
        majorHead="0020", sectionCode="1002", tenderDate="2024-05-04", penalty=50, totalAmount=3550.5))
    assert res.status_code == 200, res.text
    ch = res.json()["challan"]
    assert (ch["majorHead"], ch["majorHeadLabel"], ch["section"], ch["tenderDate"], ch["penalty"], ch["totalAmount"]) == (
        "0020", "Corporation Tax (Companies) (0020)", "392", "2024-05-04", 50, 3550.5)
    bad = client.put(f"/api/payroll/challans/{ch['_id']}", headers=fin, json=challan(majorHead="9999", tenderDate="2024-05-09", totalAmount=3500.5)).json()
    assert any("Major head" in e for e in bad["errors"]) and any("Tender date cannot be after" in e for e in bad["errors"])

"""Hold salary and stop salary processing, through the payroll API."""
import csv
import io

import pytest

from app.stores.db_store import db_store
from app.stores.modules_store import modules_store

MONTH, NEXT = "2026-10", "2026-11"


@pytest.fixture
def pay(client, as_role):
    for store in (modules_store.payslips, modules_store.payrollRuns, modules_store.payrollLocks, modules_store.payrollInputs,
                  modules_store.salaryControls, modules_store.loans, db_store.employees):
        store.clear()
    for n in (1, 2):
        db_store.employees[f"e{n}"] = {
            "_id": f"e{n}", "employeeCode": f"E{n}", "firstName": f"Emp{n}", "lastName": "Test", "status": "ACTIVE", "joiningDate": "2020-01-01",
            "annualSalary": 600000, "department": "Ops", "statutory": {"panNumber": "ABCDE1234F", "uanNumber": "123456789012"},
            "bankInfo": {"accountNumber": f"99{n}", "ifsc": "HDFC0000001"}}

    class Pay:
        hr, finance = as_role("HR"), as_role("FINANCE")

        def post(self, path, body=None, status=200, by=None):
            r = client.post(f"/api/payroll/{path}", json=body or {}, headers=by or self.hr)
            assert r.status_code == status, r.text
            return r.json()

        def get(self, path, by=None):
            return client.get(f"/api/payroll/{path}", headers=by or self.hr)

        def control(self, kind, emp="e1", start=MONTH, status=200, **more):
            r = self.post("salary-controls", {"employeeId": emp, "type": kind, "fromMonth": start, "reason": "Absconding", **more}, status)
            return r.get("control")

        def approve(self, month=MONTH):
            self.post("run", {"month": month})
            self.post("approve", {"month": month}, by=self.finance)

        def release(self, month=MONTH, status=200):
            return self.post("release", {"month": month, "reference": "UTR1"}, status, by=self.finance)

        def slip(self, emp="e1", month=MONTH):
            return modules_store.payslips.get(f"pay_{emp}_{month.replace('-', '_')}")

        def bank_codes(self, month=MONTH):
            rows = list(csv.reader(io.StringIO(self.get(f"bank-advice?month={month}").text)))
            assert any("matches payroll register" in r for r in rows)
            return [r[1] for r in rows[1:] if r and r[0].isdigit()]
    return Pay()


def test_hold_keeps_the_money_back_until_it_is_released(pay):
    c = pay.control("HOLD")
    pay.approve()
    assert pay.slip()["onHold"] and pay.slip()["providentFund"] > 0
    assert pay.bank_codes() == ["E2"]
    assert "1 on hold" in pay.release()["message"]
    assert (pay.slip()["status"], pay.slip("e2")["status"]) == ("APPROVED", "PAID")

    pay.post(f"salary-controls/{c['_id']}/release", {}, 400)          # a bank reference is needed
    done = pay.post(f"salary-controls/{c['_id']}/release", {"reference": "UTR2"})["control"]
    assert done["paidAmount"] == pay.slip()["netSalary"] and done["paidMonths"] == [MONTH]
    assert pay.slip()["status"] == "PAID" and pay.slip()["transactionId"] == "UTR2"
    assert pay.bank_codes() == ["E2"]                                 # still not in the batch file
    pay.post(f"salary-controls/{c['_id']}/release", {"reference": "UTR3"}, 409)
    pay.approve(NEXT)
    assert not pay.slip(month=NEXT)["onHold"]


def test_hold_after_approval_and_release_before_payment(pay):
    pay.approve()
    c = pay.control("HOLD")
    assert pay.bank_codes() == ["E2"]
    pay.post(f"salary-controls/{c['_id']}/release")                   # nothing paid yet, so no reference
    assert pay.bank_codes() == ["E1", "E2"]
    pay.release()
    assert pay.slip()["status"] == "PAID"
    pay.control("HOLD", status=409)                                   # already paid


def test_hold_continues_into_later_months_unless_an_end_is_given(pay):
    pay.control("HOLD", toMonth=MONTH)
    pay.control("HOLD", emp="e2")
    pay.approve()
    pay.release(status=400)                                           # nobody left to pay
    pay.approve(NEXT)
    assert not pay.slip("e1", NEXT)["onHold"] and pay.slip("e2", NEXT)["onHold"]


def test_stop_leaves_the_employee_out_and_resume_brings_them_back(pay):
    c = pay.control("STOP")
    r = pay.post("preview", {"month": MONTH})
    assert [x["employeeId"] for x in r["rows"]] == ["e2"]
    assert any(x["type"] == "STOPPED" and not x["blocking"] for x in r["exceptions"])
    pay.approve()
    assert pay.slip() is None
    pay.post(f"salary-controls/{c['_id']}/resume", {"fromMonth": MONTH}, 409)   # locked without them
    pay.post(f"salary-controls/{c['_id']}/resume", {"fromMonth": NEXT})
    pay.approve(NEXT)
    assert pay.slip(month=NEXT) and pay.slip() is None


def test_stop_after_prepare_needs_a_new_preparation(pay):
    pay.post("run", {"month": MONTH})
    c = pay.control("STOP")
    assert pay.get("runs").json()["runs"][0]["stopChanges"] == ["Emp1 Test"]
    pay.post("approve", {"month": MONTH}, 409, by=pay.finance)
    pay.approve()
    assert pay.slip() is None
    assert pay.get("salary-controls").json()["controls"][0]["_id"] == c["_id"]


def test_stop_is_refused_for_a_locked_month(pay):
    pay.approve()
    pay.control("STOP", status=409)
    pay.control("STOP", start=NEXT)


def test_stopped_month_does_not_count_as_a_recovered_emi(pay):
    from app.routes.finance import _loan_view
    loan = {"employeeId": "e1", "principal": 1000, "schedule": [{"month": MONTH, "emi": 1000}]}
    pay.control("STOP")
    pay.approve()
    assert _loan_view(loan)["outstanding"] == 1000
    assert _loan_view({**loan, "employeeId": "e2"})["outstanding"] == 0


def test_rules(pay, as_role):
    pay.control("HOLD", reason="", status=400)
    pay.control("HOLD", toMonth="2026-09", status=400)
    pay.control("HOLD")
    pay.control("HOLD", start=NEXT, status=409)                       # one at a time
    pay.control("STOP", start=NEXT)                                   # but a hold can be followed by a stop
    body = {"employeeId": "e2", "type": "HOLD", "fromMonth": MONTH, "reason": "x"}
    pay.post("salary-controls", body, 403, by=as_role("AUDITORS"))
    assert pay.get("salary-controls", by=as_role("AUDITORS")).status_code == 200
    assert pay.get("salary-controls", by=as_role("ACCOUNTS")).status_code == 403
    db_store.users["u_HR_org1"]["employeeId"] = "e2"
    pay.post("salary-controls", body, 403)                            # not your own salary


def test_old_hold_inputs_now_really_hold(pay):
    modules_store.payrollInputs["p1"] = {"_id": "p1", "employeeId": "e1", "month": MONTH, "kind": "SALARY_HOLD", "amount": 0, "status": "OPEN", "label": "Docs pending"}
    pay.approve()
    assert pay.bank_codes() == ["E2"]
    c = pay.get("salary-controls").json()["controls"][0]
    assert (c["reason"], c["fromMonth"], c["toMonth"], c["held"][0]["month"]) == ("Docs pending", MONTH, MONTH, MONTH)


def test_no_bank_account_means_not_paid_at_release(pay):
    db_store.employees["e1"].pop("bankInfo")
    pay.approve()
    assert pay.get(f"register?month={MONTH}").json()["unpaid"][0]["employeeId"] == "e1"
    res = pay.release()
    assert "1 not paid" in res["message"]
    assert (pay.slip()["status"], pay.slip()["unpaidReason"]) == ("APPROVED", "NO_BANK_ACCOUNT")
    assert pay.slip("e2")["status"] == "PAID"
    assert pay.bank_codes() == ["E2"]                                 # left out of the batch file
    slip_id = pay.slip()["_id"]
    pay.post(f"payslips/{slip_id}/pay", {"reference": "UTR9"}, 400, by=pay.finance)   # account still missing
    db_store.employees["e1"]["bankInfo"] = {"accountNumber": "50100123456789", "ifsc": "HDFC0000001"}
    pay.post(f"payslips/{slip_id}/pay", {}, 400, by=pay.finance)                       # reference needed
    pay.post(f"payslips/{slip_id}/pay", {"reference": "UTR9"}, by=pay.finance)
    assert (pay.slip()["status"], pay.slip()["transactionId"], pay.slip()["paidToAccount"]) == ("PAID", "UTR9", "XXXX6789")
    assert "unpaidReason" not in pay.slip() and pay.bank_codes() == ["E2"]
    pay.post(f"payslips/{slip_id}/pay", {"reference": "UTR9"}, 404, by=pay.finance)    # not twice


def test_release_refused_when_nobody_can_be_paid(pay):
    for e in ("e1", "e2"):
        db_store.employees[e].pop("bankInfo")
    pay.approve()
    pay.release(status=400)


def test_hold_released_without_bank_account_stays_unpaid(pay):
    c = pay.control("HOLD")
    pay.approve()
    pay.release()
    db_store.employees["e1"].pop("bankInfo")
    done = pay.post(f"salary-controls/{c['_id']}/release", {})["control"]
    assert done["paidMonths"] == [] and done["unpaidNoBankMonths"] == [MONTH]
    assert (pay.slip()["status"], pay.slip()["unpaidReason"], pay.slip()["onHold"]) == ("APPROVED", "NO_BANK_ACCOUNT", False)

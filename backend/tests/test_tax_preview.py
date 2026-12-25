"""Income tax preview: the working from salary to tax still to be paid."""
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.tax_preview import tax_on


def test_slabs_surcharge_and_cess_match_the_reference_statement():
    t = tax_on(9686012, "OLD", "BELOW_60")
    assert [r["amount"] for r in t["slabs"]] == [0, 12500, 100000, 2605803]
    assert t["slabs"][3]["label"] == "30% Tax on income above 1000000"
    assert (t["grossTax"], t["surcharge"], t["marginalRelief"], t["cess"]) == (2718303, 271830, 0, 119605)
    assert t["surchargeAndCess"] == 391435 and t["total"] == 3109738
    assert t["surchargeLabel"] == "10% Tax on Gross Income Tax, if income between 5000001 and 10000000"


def test_marginal_relief_rebate_and_senior_slabs():
    just_above = tax_on(5010000, "OLD", "BELOW_60")      # surcharge capped at the income above 50 lakh
    assert just_above["marginalRelief"] == 124550 and just_above["surcharge"] - just_above["marginalRelief"] == 7000
    new = tax_on(1210000, "NEW", "BELOW_60")             # 87A marginal relief just above 12 lakh
    assert new["taxAfterRebate"] == 10000
    assert tax_on(1200000, "NEW", "BELOW_60")["total"] == 0
    very_senior = [r["label"] for r in tax_on(700000, "OLD", "SUPER_SENIOR")["slabs"]]
    assert very_senior[0] == "0% Tax on income up to 500000" and not any(l.startswith("5%") for l in very_senior)


def test_preview_for_an_old_regime_employee(client, as_role):
    emp_id = "emp_tax_preview"
    db_store.employees[emp_id] = {"_id": emp_id, "firstName": "Tara", "lastName": "Shah", "employeeCode": "TP-1", "status": "ACTIVE",
                                  "annualSalary": 2400000, "dob": "1968-06-01", "joiningDate": "2020-01-01", "location": "Pune"}
    modules_store.investmentDeclarations[f"{emp_id}:2026-27"] = {
        "employeeId": emp_id, "fy": "2026-27", "regime": "OLD",
        "items": {"80C": {"declared": 60000}, "80CCD2": {"declared": 50000}, "80D_SELF": {"declared": 30000}, "HRA": {"declared": 300000}}}
    res = client.get(f"/api/payroll/income-tax-preview/{emp_id}?fy=2026-27", headers=as_role("HR"))
    assert res.status_code == 200, res.text
    d = res.json()
    assert d["regime"] == "OLD" and d["employee"]["age"] == 58 and len(d["months"]) == 12
    assert d["totalEarnings"]["total"] == sum(c["total"] for c in d["components"])
    labels = [s["label"] for s in d["section19"]]
    assert labels == ["Professional/Employment Tax", "Standard Deduction"]
    assert d["exemptions"] and d["exemptions"][0]["label"] == "House Rent Allowance"
    c80 = d["deductions80C"]
    assert c80["rows"][0]["label"] == "EPF (Deducted from Salary)" and c80["total"] <= 150000
    other = {r["label"]: r for r in d["otherDeductions"]["rows"]}
    assert other["Health Insurance - Self, Spouse, Children"]["deductible"] == 25000   # capped
    assert "NPS Employer Contribution" in other
    assert d["totalTaxable"] == d["grossAllHeads"] - c80["total"] - d["otherDeductions"]["total"]
    assert d["cumulative"]["remaining"] == d["tax"]["rounded"] - d["cumulative"]["paid"]
    assert client.get(f"/api/payroll/income-tax-preview/{emp_id}", headers=as_role("EMPLOYEE")).status_code == 403


def test_rounding_follows_section_288b():
    from app.utils.tax_preview import round_to_ten
    # paise are ignored, then a last digit of 5 or more goes up (Python's round() would give 75,740)
    assert round_to_ten(75745.28) == 75750
    assert round_to_ten(85556.22) == 85560
    assert round_to_ten(1234.99) == 1230

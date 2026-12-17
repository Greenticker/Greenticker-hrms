"""
Figures behind the Provisional Full & Final Settlement statement.

- `final_month`    : days paid in the exit month
- `fnf_statutory`  : PF, ESIC and Professional Tax on that final salary (same rules as payroll)
- `cumulative`     : month-wise salary of the exit's financial year. Earlier months come only from
                     approved payslips; months without one are reported, never estimated
- `tax_computation`: the provisional income tax form (rows 1 to 21)
"""

import math
from datetime import date
from typing import Optional

from app.stores.modules_store import modules_store
from app.utils.income_tax import PARAMETERS as TAX
from app.utils.jsutil import num, today_str
from app.utils.payroll_engine import (_fy_months, _pt, _slab_tax, employment_window, fy_of, monthly_components,
                                      payroll_settings, pf_contribution, structure_for)
from app.utils.salary_structure import compute_salary_structure
from app.utils.workflow import PAYROLL_INPUT_KINDS, payroll_inputs_for

_MON = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
_HEAD = ["BASIC", "HRA"]  # first rows; the rest keep the salary structure's order
_TAIL = ["PF_ER", "OTHER", "FINAL", "GRATUITY", "LEAVE_ENC"]


def month_label(month: str, sep: str = " ", full_year: bool = False) -> str:
    return f"{_MON[int(month[5:7])]}{sep}{month[:4] if full_year else month[2:4]}" if month else ""


def _joined(emp: dict) -> Optional[date]:
    try:
        return date.fromisoformat((emp.get("joiningDate") or "")[:10])
    except ValueError:
        return None


def approved_slip(emp_id: str, month: str) -> Optional[dict]:
    p = modules_store.payslips.get(f"pay_{emp_id}_{month.replace('-', '_', 1)}")
    return p if p and p.get("status") in ("APPROVED", "PAID") else None


def salary_lines(emp: dict) -> list:
    """[(code, name, full monthly amount)], adding up to the monthly gross."""
    ctc = float(num(emp.get("annualSalary")) or 0)
    if ctc <= 0:
        return []
    if structure_for(emp):
        rows = monthly_components(emp, ctc)["earnings"]
    else:
        s = compute_salary_structure(ctc)
        rows = [(line["key"].upper(), line["label"], float(line["monthly"])) for line in s["wages"] + s["allowances"]]
    rows = [(code, "HRA" if code == "HRA" else name, amount) for code, name, amount in rows if amount]
    return sorted(rows, key=lambda r: _HEAD.index(r[0]) if r[0] in _HEAD else len(_HEAD))


def monthly_basic(emp: dict) -> float:
    return next((v for code, _, v in salary_lines(emp) if code == "BASIC"), 0)


def final_month(emp: dict, sep: dict) -> dict:
    """Exit month: days in the month, days worked, loss of pay and the share of a month's salary due."""
    lwd = date.fromisoformat(sep["lastWorkingDay"])
    month = lwd.isoformat()[:7]
    dim, worked, _, _ = employment_window({"joiningDate": emp.get("joiningDate"), "lastWorkingDay": lwd.isoformat()}, month)
    inputs = payroll_inputs_for(emp["_id"], month) if emp.get("_id") else []
    lop = min(float(worked), sum(i.get("days") or 0 for i in inputs if i["kind"] == "LOP_DAYS"))
    return {"lwd": lwd, "month": month, "daysInMonth": dim, "workedDays": worked, "lopDays": lop, "ratio": (worked - lop) / dim}


def fnf_statutory(emp: dict, fm: dict, unpaid: float) -> dict:
    """Deductions on the final salary, by the payroll rules and settings."""
    out = {"pfEmployee": 0, "esicEmployee": 0, "professionalTax": 0}
    if unpaid <= 0:
        return out
    st = payroll_settings()["statutory"]
    if st["pf"].get("enabled") and not emp.get("pfOptOut"):
        out["pfEmployee"] = pf_contribution(monthly_basic(emp) * fm["ratio"], fm["month"])["ee"]
    if st["esic"].get("enabled") and sum(v for _, _, v in salary_lines(emp)) <= st["esic"]["grossLimit"]:
        out["esicEmployee"] = math.ceil(unpaid * st["esic"]["eeRate"] / 100)
    out["professionalTax"] = round(_pt(emp, unpaid, fm["month"]))
    return out


def final_salary_rows(emp: dict, fm: dict, unpaid: float) -> list:
    """The final-month salary split by component. HR can change the suggested amount, so any
    difference from the pro-rata split is its own row and the rows always add up to what was saved."""
    if not unpaid:
        return []
    rows = [{"code": c, "name": n, "amount": round(v * fm["ratio"], 2)} for c, n, v in salary_lines(emp)]
    if not rows:
        return [{"code": "SALARY", "name": "Salary for days worked", "amount": round(unpaid, 2)}]
    diff = round(unpaid - sum(r["amount"] for r in rows), 2)
    if abs(diff) < 1:  # paise lost when the settlement was rounded to rupees
        rows[-1]["amount"] = round(rows[-1]["amount"] + diff, 2)
    else:
        rows.append({"code": "SALARY_ADJ", "name": "Salary Adjustment", "amount": diff})
    return rows


def gratuity_due(emp: dict, lwd: date) -> tuple:
    """(days of service or None, completed years, 15/26 formula amount within the statutory limit)."""
    joined = _joined(emp)
    if not joined:
        return None, 0, 0.0
    days = (lwd - joined).days
    years = days / 365.25
    completed = int(years) + (1 if years - int(years) >= 0.5 else 0)
    return days, completed, min(15 * monthly_basic(emp) * completed / 26, TAX["gratuityCeiling"])


# ------------------------------------------------------------------ cumulative salary

def cumulative(emp: dict, fm: dict, comps: dict) -> dict:
    last = fm["month"]
    months = [m for m in _fy_months(last) if m <= last]
    joined = _joined(emp)
    employed_months = [m for m in months if not (joined and m < joined.isoformat()[:7])]
    rows: dict = {}
    tds: dict = {}
    missing = []

    def add(code: str, name: str, month: str, amount: float) -> None:
        if amount:
            row = rows.setdefault(code, {"code": code, "name": "HRA" if code == "HRA" else name, "values": {}, "total": 0.0})
            row["values"][month] = round(row["values"].get(month, 0) + amount, 2)
            row["total"] = round(row["total"] + amount, 2)

    for m in months:
        slip = approved_slip(emp.get("_id") or "", m)
        if not slip:
            if m != last and m in employed_months:
                missing.append(m)
            continue
        for e in slip.get("earnings") or []:
            if e.get("inputId") or e.get("code") in PAYROLL_INPUT_KINDS:
                add("OTHER", "Other Earnings", m, e.get("amount") or 0)
            else:
                add(e.get("code"), e.get("name"), m, e.get("amount") or 0)
        for c in slip.get("employerContributions") or []:
            if c.get("code") == "PF_ER":
                add("PF_ER", "PF - Employer", m, c.get("amount") or 0)
        tds[m] = slip.get("tds") or 0

    for r in final_salary_rows(emp, fm, comps.get("unpaidSalary") or 0):
        add(r["code"], r["name"], last, r["amount"])
    pf = payroll_settings()["statutory"]["pf"]
    if comps.get("pfEmployee") and pf.get("eeRate"):
        add("PF_ER", "PF - Employer", last, round(comps["pfEmployee"] * pf["erRate"] / pf["eeRate"]))
    add("FINAL", "Final Settlement", last, comps.get("bonusOrIncentive") or 0)
    add("GRATUITY", "Gratuity", last, comps.get("gratuity") or 0)
    add("LEAVE_ENC", "Leave Encashment", last, comps.get("leaveEncashmentAmount") or 0)
    tds[last] = (tds.get(last) or 0) + (comps.get("incomeTax") or 0)

    def position(row: dict) -> int:
        code = row["code"]
        return _HEAD.index(code) if code in _HEAD else 50 + _TAIL.index(code) if code in _TAIL else 10

    ordered = sorted(rows.values(), key=position)
    totals = {m: round(sum(r["values"].get(m, 0) for r in ordered), 2) for m in months}
    start = int(fy_of(last)[:4])
    return {
        "fy": f"{start}-{start + 1}",
        "months": [{"month": m, "label": month_label(m) + (" *" if m == last else "")} for m in months],
        "employedMonths": len(employed_months),
        "components": ordered,
        "totals": {"values": totals, "total": round(sum(totals.values()), 2)},
        "missingMonths": [month_label(m) for m in missing],
        "tds": {"values": {m: round(tds.get(m) or 0, 2) for m in months}, "total": round(sum(tds.values()), 2)},
    }


# ------------------------------------------------------------------ income tax form

def _tax_parts(income: float, regime: str) -> dict:
    """Tax, rebate (with marginal relief), surcharge and cess as separate figures."""
    old = regime == "OLD"
    slabs = [(250000 if start is None else start, rate) for start, rate in TAX["oldSlabs"]] if old else TAX["newSlabs"]
    tax = _slab_tax(income, slabs)
    if old:
        rebate = min(tax, TAX["rebateOldMax"]) if income <= TAX["rebateOldIncomeLimit"] else 0.0
    else:
        limit = TAX["rebateNewIncomeLimit"]
        rebate = tax if income <= limit else max(0.0, tax - (income - limit))
    after = tax - rebate
    col = 1 if old else 2
    bands = [b for b in TAX["surcharge"] if b[0] < income] or TAX["surcharge"][:1]
    threshold = bands[-1][0]
    surcharge = after * bands[-1][col]
    if threshold:  # marginal relief: extra tax cannot exceed the income above the threshold
        at_threshold = _slab_tax(threshold, slabs) * (1 + bands[-2][col])
        surcharge = max(0.0, min(surcharge, at_threshold + (income - threshold) - after))
    return {"tax": round(tax), "rebate": round(rebate), "surcharge": round(surcharge), "cess": round((after + surcharge) * TAX["cessRate"])}


def tax_computation(emp: dict, fm: dict, comps: dict, cum: dict) -> dict:
    """Rows 1 to 21 of the provisional computation, in rupees, on what was actually paid this year."""
    from app.routes.tax_declarations import SECTIONS, _amount, declaration_for, is_metro  # local: avoids a cycle
    decl = declaration_for(emp.get("_id") or "", fy_of(fm["month"]))
    regime = decl.get("regime") or "NEW"
    old = regime == "OLD"
    items = decl.get("items") or {}
    until = (payroll_settings().get("proofWindow") or {}).get("until")
    verified_only = bool(until) and today_str() > until

    def row_total(code: str) -> float:
        return next((r["total"] for r in cum["components"] if r["code"] == code), 0)

    def declared(code: str) -> float:
        return _amount(items.get(code) or {}, verified_only) if regime in SECTIONS[code][2] else 0.0

    def pair(*codes: str) -> list:
        """[gross, deductible] for the Chapter VI-A columns."""
        caps = [SECTIONS[c][1] for c in codes]
        return [round(sum(declared(c) for c in codes)),
                round(sum(declared(c) if cap is None else min(declared(c), cap) for c, cap in zip(codes, caps)))]

    slips = [s for s in (approved_slip(emp.get("_id") or "", m["month"]) for m in cum["months"]) if s]
    gross = round(cum["totals"]["total"] - row_total("PF_ER"))
    prev_item = items.get("prevEmployer") or {}
    prev_gross = round(float(prev_item.get("grossSalary") or decl.get("prevEmployerGross") or 0))

    # 2. Section 10 exemptions
    ex_gratuity = round(min(comps.get("gratuity") or 0, gratuity_due(emp, fm["lwd"])[2]))
    ex_leave = round(min(comps.get("leaveEncashmentAmount") or 0, TAX["leaveEncashmentCeiling"], 10 * monthly_basic(emp)))
    ex_travel = round(min(declared("LTA"), row_total("LTA")))
    ex_hra = 0
    if declared("HRA"):  # declared as the full year's rent
        rent = declared("HRA") * cum["employedMonths"] / 12
        basic = row_total("BASIC")
        share = TAX["hraMetroPct"] if is_metro(decl, emp) else TAX["hraOtherPct"]
        ex_hra = round(max(0, min(row_total("HRA"), rent - TAX["hraRentExcessPct"] * basic, share * basic)))
    exempt = ex_travel + ex_gratuity + ex_leave + ex_hra
    current = gross - exempt

    # 4. Section 16
    std = min(TAX["stdDeductionOld"] if old else TAX["stdDeductionNew"], max(0, current + prev_gross))
    pt = round(sum(s.get("professionalTax") or 0 for s in slips) + (comps.get("professionalTax") or 0)) if old else 0
    salary_income = max(0, current + prev_gross - std - pt)
    house = -pair("24B")[1]
    gti = max(0, salary_income + house)

    # 10. Chapter VI-A
    own_pf = sum(s.get("providentFund") or 0 for s in slips) + (comps.get("pfEmployee") or 0) if old else 0
    lic_gross = round(declared("80C") + own_pf)
    lic = [lic_gross, min(lic_gross, TAX["limit80C"])]
    nps, employer_nps, health, loan = pair("80CCD1B"), pair("80CCD2"), pair("80D_SELF", "80D_PARENTS"), pair("80E")
    donations, savings, other = pair("80G"), pair("80TTA", "80TTB"), pair("80DD", "80DDB", "80EEA", "80GG", "80U")
    other_total = donations[1] + savings[1] + other[1]
    aggregate = min(gti, lic[1] + nps[1] + employer_nps[1] + health[1] + loan[1] + other_total)

    income = gti - aggregate
    t = _tax_parts(income, regime)
    payable = t["tax"] + t["surcharge"] + t["cess"] - t["rebate"]
    paid = round(cum["tds"]["total"])
    return {
        "regime": regime, "grossSalary": gross, "previousEmployerSalary": prev_gross,
        "exemptTravel": ex_travel, "exemptGratuity": ex_gratuity, "exemptLeaveEncashment": ex_leave, "exemptHra": ex_hra,
        "exemptTotal": exempt, "currentEmployerSalary": current,
        "standardDeduction": std, "professionalTax": pt, "section16Total": std + pt,
        "salaryIncome": salary_income, "houseProperty": house, "grossTotalIncome": gti,
        "chapterVIA": {"lic": lic, "nps": nps, "employerNps": employer_nps, "health": health, "educationLoan": loan,
                       "donations": donations, "savings": savings, "other": other, "otherTotal": other_total},
        "aggregateDeductions": aggregate, "taxableIncome": income,
        **t, "taxPayable": payable, "netTaxPayable": payable, "taxPaid": paid, "remainingTax": payable - paid,
    }

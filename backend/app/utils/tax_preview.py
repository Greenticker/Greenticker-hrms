"""
Income tax preview for one employee and financial year: the salary month by month (previous
employer, processed payroll, projected), then the working from income under the head "Salaries"
to the tax still to be deducted.

Section numbers follow the Income-tax Act, 2025 (in force from 1 April 2026), with the 1961 Act
section in brackets, e.g. "123 (Formerly 80C)". Figures are in rupees, rounded.
"""

from datetime import date
from typing import Optional

from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.income_tax import BASIC_EXEMPTION_OLD, PARAMETERS as TAX
from app.utils.jsutil import today_str
from app.utils.payroll_engine import _fy_months, _slab_tax, compute_payslip, fy_of, payroll_settings

MONTH_NAMES = ["", "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
FULL_MONTHS = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

# Chapter VIII (formerly VI-A) deductions other than the 1.5 lakh group: (code, section, label)
OTHER_DEDUCTIONS = [
    ("80CCD2", "124 (Formerly 80CCD(2))", "NPS Employer Contribution"),
    ("80CCD1B", "124 (Formerly 80CCD(1B))", "NPS Own Contribution (over 1.5 lakh)"),
    ("80D_SELF", "126 (Formerly 80D)", "Health Insurance - Self, Spouse, Children"),
    ("80D_PARENTS", "126 (Formerly 80D)", "Health Insurance - Parents"),
    ("80DD", "127 (Formerly 80DD)", "Disabled Dependant"),
    ("80DDB", "128 (Formerly 80DDB)", "Treatment of Specified Diseases"),
    ("80E", "129 (Formerly 80E)", "Interest on Education Loan"),
    ("80EEA", "131 (Formerly 80EEA)", "Interest on Affordable Housing Loan"),
    ("80G", "133 (Formerly 80G)", "Donations"),
    ("80GG", "134 (Formerly 80GG)", "Rent Paid (no HRA received)"),
    ("80TTA", "153 (Formerly 80TTA)", "Savings Account Interest"),
    ("80TTB", "153 (Formerly 80TTB)", "Deposit Interest (Senior Citizens)"),
    ("80U", "154 (Formerly 80U)", "Person with Disability"),
]


def round_to_ten(x: float) -> int:
    """Sections 288A / 288B: ignore paise, then round to the nearest multiple of 10, a last digit of 5 or more going up
    (75,745.28 -> 75,750; 85,556.22 -> 85,560). Python's round() would send 75,745 down to 75,740."""
    n = int(x) if x >= 0 else -int(-x)
    last = abs(n) % 10
    return n - last + 10 if last >= 5 else n - last


def _r(x: float) -> int:
    return int(round(x or 0))


def _inr(x: float) -> str:
    """Indian digit grouping: 1,85,220."""
    n = str(abs(int(round(x or 0))))
    head, tail = n[:-3], n[-3:]
    groups = []
    while len(head) > 2:
        groups.insert(0, head[-2:])
        head = head[:-2]
    out = ",".join(([head] if head else []) + groups + [tail])
    return ("-" if (x or 0) < 0 else "") + out


def _label(month: str) -> str:
    return f"{MONTH_NAMES[int(month[5:7])]} {month[2:4]}"


def _age_on(dob: str, on: date) -> Optional[int]:
    try:
        d = date.fromisoformat((dob or "")[:10])
    except ValueError:
        return None
    return on.year - d.year - ((on.month, on.day) < (d.month, d.day))


def age_category(age: Optional[int]) -> str:
    if age is None or age < 60:
        return "BELOW_60"
    return "SENIOR" if age < 80 else "SUPER_SENIOR"


def _previous_employer(emp: dict, decl: dict, fy: str) -> dict:
    """Salary and TDS from an employer earlier this year: the declaration if it has them, else the
    onboarding form (only when the employee joined during this financial year)."""
    item = (decl.get("items") or {}).get("prevEmployer") or {}
    gross = float(item.get("grossSalary") or decl.get("prevEmployerGross") or 0)
    tds = float(item.get("tds") or decl.get("prevEmployerTds") or 0)
    if gross or tds:
        return {"gross": gross, "tds": tds}
    start = f"{fy[:4]}-04-01"
    if (emp.get("joiningDate") or "")[:10] < start:
        return {"gross": 0.0, "tds": 0.0}
    for sub in db_store.get_onboarding_submissions():
        if sub.get("employeeId") != emp.get("_id"):
            continue
        tax = (sub.get("sectionsData") or {}).get("incomeTax") or {}
        try:
            return {"gross": float(tax.get("prevEmployerGrossSalary") or 0), "tds": float(tax.get("prevEmployerTds") or 0)}
        except (TypeError, ValueError):
            break
    return {"gross": 0.0, "tds": 0.0}


def _bands(regime: str, age_cat: str) -> list:
    """[(from, to or None, rate)] in absolute rates, as the slabs are printed."""
    if regime == "OLD":
        incremental = [(BASIC_EXEMPTION_OLD[age_cat] if s is None else s, r) for s, r in TAX["oldSlabs"]]
    else:
        incremental = list(TAX["newSlabs"])
    starts = [0] + [s for s, _ in incremental]
    rates, acc = [0.0], 0.0
    for _, r in incremental:
        acc += r
        rates.append(acc)
    out = []
    for i, start in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else None
        if end is not None and end <= start:
            continue  # e.g. the 5% band does not exist for very senior citizens
        out.append((start, end, round(rates[i], 4)))
    return out


def _band_text(start: float, end: Optional[float], rate: float) -> str:
    pct = f"{rate * 100:g}%"
    if start == 0:
        return f"{pct} Tax on income up to {int(end)}"
    if end is None:
        return f"{pct} Tax on income above {int(start)}"
    return f"{pct} Tax on income between {int(start) + 1} and {int(end)}"


def tax_on(income: float, regime: str, age_cat: str) -> dict:
    """Slab-wise tax, rebate, surcharge with marginal relief, cess, rounded total."""
    old = regime == "OLD"
    bands = _bands(regime, age_cat)
    rows = []
    for start, end, rate in bands:
        portion = max(0.0, min(income, end if end is not None else income) - start)
        rows.append({"label": _band_text(start, end, rate), "amount": int(portion * rate)})  # paise dropped per slab
    gross_tax = sum(r["amount"] for r in rows)
    if old:
        rebate = min(gross_tax, TAX["rebateOldMax"]) if income <= TAX["rebateOldIncomeLimit"] else 0
    else:
        limit = TAX["rebateNewIncomeLimit"]
        rebate = gross_tax if income <= limit else max(0, gross_tax - (income - limit))  # marginal relief above the limit
    after = gross_tax - rebate

    col = 1 if old else 2
    table = TAX["surcharge"]
    band = max((b for b in table if b[0] < income), key=lambda b: b[0], default=table[0])
    rate, threshold = band[col], band[0]
    surcharge_gross = after * rate
    relief = 0.0
    if threshold and rate:
        below = max((b for b in table if b[0] < threshold), key=lambda b: b[0])[col]
        slabs = [(BASIC_EXEMPTION_OLD[age_cat] if s is None else s, r) for s, r in TAX["oldSlabs"]] if old else TAX["newSlabs"]
        at_threshold = _slab_tax(threshold, slabs) * (1 + below)
        relief = max(0.0, min(surcharge_gross, after + surcharge_gross - (at_threshold + (income - threshold))))
    surcharge = surcharge_gross - relief
    nxt = next((b[0] for b in table if b[0] > threshold), None)
    if rate:
        surcharge_label = (f"{rate * 100:g}% Tax on Gross Income Tax, if income between {int(threshold) + 1} and {int(nxt)}" if nxt
                           else f"{rate * 100:g}% Tax on Gross Income Tax, if income above {int(threshold)}")
    else:
        surcharge_label = f"No surcharge: income up to {int(table[1][0])}"
    # Each figure is shown in whole rupees and the totals add up what is shown
    after, surcharge_gross, relief = _r(after), _r(surcharge_gross), _r(relief)
    surcharge = surcharge_gross - relief
    cess = _r((after + surcharge) * TAX["cessRate"])
    total = after + surcharge + cess
    return {
        "slabs": rows, "grossTax": _r(gross_tax), "rebate": _r(rebate), "taxAfterRebate": after,
        "surchargeRate": rate, "surchargeLabel": surcharge_label, "surcharge": surcharge_gross, "marginalRelief": relief,
        "cess": cess, "cessLabel": f"Health and Education Cess - {TAX['cessRate'] * 100:g}% of Gross Income Tax and Surcharge",
        "surchargeAndCess": surcharge + cess, "total": total, "rounded": round_to_ten(total),
    }


def tax_preview(emp: dict, fy: Optional[str] = None) -> dict:
    from app.routes.tax_declarations import SECTIONS, _amount, declaration_for, employer_nps_cap, is_metro  # local: avoids a cycle

    fy = fy or fy_of(today_str()[:7])
    months = _fy_months(f"{fy[:4]}-04")
    decl = declaration_for(emp["_id"], fy)
    regime = decl.get("regime") or "NEW"
    old = regime == "OLD"
    fy_end = date(int(fy[:4]) + 1, 3, 31)
    age = _age_on(emp.get("dob") or "", fy_end)
    age_cat = age_category(age)

    # ------------------------------------------------ A. salary month by month
    month_meta, comps, pf, pt, pf_er, tds = [], {}, {}, {}, {}, {}
    for m in months:
        slip = modules_store.payslips.get(f"pay_{emp['_id']}_{m.replace('-', '_', 1)}")
        actual = bool(slip and slip.get("status") in ("APPROVED", "PAID"))
        if not actual:
            slip = compute_payslip(emp, m, f"{FULL_MONTHS[int(m[5:7])]} {m[:4]}")
        month_meta.append({"month": m, "label": _label(m), "source": "CURRENT" if actual else "PROJECTED"})
        if not slip:
            continue
        for e in slip.get("earnings") or []:
            row = comps.setdefault(e.get("code"), {"code": e.get("code"), "name": e.get("name"), "values": {}, "notes": {}, "total": 0})
            row["values"][m] = row["values"].get(m, 0) + _r(e.get("amount"))
            row["total"] += _r(e.get("amount"))
            if e.get("code") == "ARREARS":
                row["notes"][m] = e.get("name") or "Arrears"
        ded = {d.get("code"): d.get("amount") or 0 for d in slip.get("deductions") or []}
        pf[m], pt[m] = _r(ded.get("PF")), _r(ded.get("PT"))
        tds[m] = _r(ded.get("TDS")) if actual else 0
        pf_er[m] = _r(sum(c.get("amount") or 0 for c in slip.get("employerContributions") or [] if c.get("code") == "PF_ER"))

    prev = _previous_employer(emp, decl, fy)
    prev_gross = _r(prev["gross"])
    total_by_month = {m["month"]: sum(c["values"].get(m["month"], 0) for c in comps.values()) for m in month_meta}
    current_total = sum(total_by_month.values())

    # ------------------------------------------------ B. income from salaries
    until = (payroll_settings().get("proofWindow") or {}).get("until")
    verified_only = bool(until) and today_str() > until
    items = decl.get("items") or {}

    def declared(code: str) -> int:
        return _r(_amount(items.get(code) or {}, verified_only))

    employer_nps = min(declared("80CCD2"), employer_nps_cap(emp, regime))
    retirement = sum(pf_er.values()) + employer_nps
    above_cap = max(0, retirement - TAX["retirementContribCap"])
    total_salary = current_total + prev_gross + above_cap

    def comp_total(code: str) -> int:
        return (comps.get(code) or {}).get("total", 0)

    exemptions = []
    if old:
        rent = declared("HRA")
        if rent:
            basic, hra = comp_total("BASIC"), comp_total("HRA")
            share = TAX["hraMetroPct"] if is_metro(decl, emp) else TAX["hraOtherPct"]
            ex = _r(max(0, min(hra, rent - TAX["hraRentExcessPct"] * basic, share * basic)))
            if ex:
                exemptions.append({"section": "Sch III (Formerly 10(13A))", "label": "House Rent Allowance", "amount": ex,
                                   "detail": f"Least of HRA received {_inr(hra)}, rent paid {_inr(rent)} less 10% of Basic, and {int(share * 100)}% of Basic {_inr(basic)}"})
        lta = min(declared("LTA"), comp_total("LTA"))
        if lta:
            exemptions.append({"section": "Sch III (Formerly 10(5))", "label": "Leave Travel Allowance", "amount": lta, "detail": "Travel claimed, up to the LTA received"})
    exempt_total = sum(e["amount"] for e in exemptions)

    std = min(TAX["stdDeductionOld"] if old else TAX["stdDeductionNew"], max(0, total_salary - exempt_total))
    pt_total = sum(pt.values()) if old else 0
    section19 = [{"section": "19 (Formerly 16(ia))", "label": "Standard Deduction", "amount": std}]
    if old:
        section19.insert(0, {"section": "19 (Formerly 16(iii))", "label": "Professional/Employment Tax", "amount": pt_total,
                             "details": [{"label": _label(m), "amount": a} for m, a in pt.items() if a]})
    section19_total = sum(s["amount"] for s in section19)
    salaries_taxable = max(0, total_salary - exempt_total - section19_total)

    other_heads = []
    if old and declared("24B"):
        other_heads.append({"label": "Income from House Property: interest on home loan (Formerly 24(b))", "amount": -min(declared("24B"), TAX["homeLoanInterestCap"])})
    gross_all = max(0, salaries_taxable + sum(h["amount"] for h in other_heads))

    # ------------------------------------------------ deductions
    epf = sum(pf.values())
    c80_rows = []
    if old:
        room = TAX["limit80C"]
        for label, amount, tip in (("EPF (Deducted from Salary)", epf, "Employee PF for the year: paid months plus projected"),
                                   ("Investments declared (PPF, ELSS, LIC, tuition fees, ...)", declared("80C"), "As declared or verified in Tax proofs")):
            if amount:
                take = min(amount, room)
                room -= take
                c80_rows.append({"section": "123 (Formerly 80C)", "label": label, "declared": amount, "deductible": take, "detail": tip})
    c80_total = sum(r["deductible"] for r in c80_rows)

    other_rows = []
    for code, section, label in OTHER_DEDUCTIONS:
        if regime not in SECTIONS[code][2]:
            continue
        amount = declared(code)
        if not amount:
            continue
        cap = employer_nps_cap(emp, regime) if code == "80CCD2" else SECTIONS[code][1]
        detail = (f"Up to {int((TAX['pct80CCD2New'] if not old else TAX['pct80CCD2OldNonGovt']) * 100)}% of Basic ({_inr(cap)})" if code == "80CCD2"
                  else (f"Limit {_inr(cap)}" if cap else ""))
        other_rows.append({"section": section, "label": label, "declared": amount, "deductible": min(amount, cap) if cap else amount, "detail": detail})
    other_total = sum(r["deductible"] for r in other_rows)

    total_taxable = max(0, gross_all - c80_total - other_total)
    net_taxable = round_to_ten(total_taxable)  # section 288A

    # ------------------------------------------------ tax
    tax = tax_on(net_taxable, regime, age_cat)
    paid_here = sum(tds.values())
    paid = paid_here + _r(prev["tds"])

    return {
        "employee": {"_id": emp["_id"], "name": f"{emp.get('firstName', '')} {emp.get('lastName', '')}".strip(), "employeeCode": emp.get("employeeCode"),
                     "pan": (emp.get("statutory") or {}).get("panNumber") or (emp.get("statutory") or {}).get("panMasked") or "",
                     "age": age, "ageCategory": age_cat},
        "fy": fy, "regime": regime,
        "months": month_meta,
        "previousEmployerGross": prev_gross,
        "components": list(comps.values()),
        "totalEarnings": {"total": current_total + prev_gross, "values": total_by_month},
        "salaries": {"received": current_total + prev_gross, "employerContributionAboveCap": above_cap, "retirementContributions": retirement,
                     "cap": TAX["retirementContribCap"], "total": total_salary},
        "exemptions": exemptions, "exemptionsTotal": exempt_total,
        "section19": section19, "section19Total": section19_total,
        "taxableSalaries": salaries_taxable,
        "otherHeads": other_heads, "grossAllHeads": gross_all,
        "deductions80C": {"rows": c80_rows, "total": c80_total, "limit": TAX["limit80C"], "allowed": old},
        "otherDeductions": {"rows": other_rows, "total": other_total},
        "totalTaxable": total_taxable, "netTaxable": net_taxable,
        "slabHeading": ("Taxable income slabs (new regime)" if not old else
                        {"BELOW_60": "Taxable income slabs (for employees aged under 60 years)",
                         "SENIOR": "Taxable income slabs (for employees aged 60 to 79 years)",
                         "SUPER_SENIOR": "Taxable income slabs (for employees aged 80 years and above)"}[age_cat]),
        "tax": tax,
        "cumulative": {"paidThisEmployer": paid_here, "previousEmployerTds": _r(prev["tds"]), "paid": paid,
                       "remaining": max(0, tax["rounded"] - paid), "excess": max(0, paid - tax["rounded"]),
                       "monthsLeft": sum(1 for m in month_meta if m["source"] == "PROJECTED"),
                       "byMonth": [{"label": _label(m), "amount": a} for m, a in tds.items() if a]},
    }

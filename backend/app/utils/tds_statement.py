"""
Salary TDS figures for Form 16 and the quarterly statement (Form 27A / 24Q).

Everything comes from approved payslips and paid Full & Final settlements. Challans and the
filing status are what Finance records for the quarter (modules_store.tdsFilings, 'FY:Qn').
A payslip belongs to its payroll month; a settlement to the date it was paid.
"""

import re
from datetime import date
from typing import Optional

from app.errors import ApiError
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.income_tax import PARAMETERS as TAX
from app.utils.jsutil import js_str, today_str
from app.utils.payroll_engine import _fy_months, annual_tax, fy_of

QUARTERS = {"Q1": "Apr-Jun", "Q2": "Jul-Sep", "Q3": "Oct-Dec", "Q4": "Jan-Mar"}
PAN = re.compile(r"[A-Z]{5}[0-9]{4}[A-Z]")  # older records hold only a masked PAN, which cannot be filed
FNF_EARNINGS = ("unpaidSalary", "bonusOrIncentive", "gratuity", "leaveEncashmentAmount")


def company_identity(user: dict) -> dict:
    org = db_store.organizations.get(user.get("organizationId") or "") or next(iter(db_store.organizations.values()), {})
    address = org.get("address") or ""
    if isinstance(address, dict):
        address = ", ".join(x for x in (address.get(k) for k in ("street", "city", "state", "zipCode")) if x)
    tax_id = js_str(org.get("taxIdentificationNumber") or "").strip().upper()  # this field used to hold the TAN
    return {"name": org.get("name") or "", "address": address, "logoUrl": org.get("logoUrl") or "", "pan": org.get("pan") or "",
            "tan": org.get("tan") or (tax_id if re.fullmatch(r"[A-Z]{4}[0-9]{5}[A-Z]", tax_id) else "")}


def check_fy(fy: Optional[str]) -> str:
    fy = fy or fy_of(today_str())
    if not re.fullmatch(r"20\d\d-\d\d", fy) or int(fy[5:]) != (int(fy[:4]) + 1) % 100:
        raise ApiError(400, "Financial year must look like 2026-27.")
    return fy


def check_quarter(quarter: Optional[str]) -> str:
    if quarter not in QUARTERS:
        raise ApiError(400, "Quarter must be Q1, Q2, Q3 or Q4.")
    return quarter


def fy_months(fy: str) -> list:
    return _fy_months(f"{fy[:4]}-04")


def quarter_months(fy: str, quarter: str) -> list:
    i = int(quarter[1]) - 1
    return fy_months(fy)[i * 3:i * 3 + 3]


def month_end(month: str) -> str:
    y, m = int(month[:4]), int(month[5:7])
    first_of_next = date(y + (m == 12), m % 12 + 1, 1)
    return date.fromordinal(first_of_next.toordinal() - 1).isoformat()


def payments(months: list, employee_id: Optional[str] = None) -> list:
    """Salary payments with their TDS: one row per approved payslip and per paid settlement."""
    rows = []
    for p in modules_store.payslips.values():
        if p.get("month") in months and p.get("status") in ("APPROVED", "PAID") and employee_id in (None, p.get("employeeId")):
            rows.append({"employeeId": p["employeeId"], "name": p.get("employeeName"), "code": p.get("employeeCode"), "month": p["month"], "fnf": None,
                         "gross": p.get("grossSalary") or 0, "tds": p.get("tds") or 0, "pf": p.get("providentFund") or 0,
                         "pt": p.get("professionalTax") or 0, "from": p.get("periodFrom") or f"{p['month']}-01", "to": p.get("periodTo") or month_end(p["month"])})
    for s in modules_store.fullFinalSettlements.values():
        paid_on = (s.get("fnf") or {}).get("paidOn") or ""
        if s.get("status") == "DISBURSED" and paid_on[:7] in months and employee_id in (None, s.get("employeeId")):
            c = s.get("settlementComponents") or {}
            last = s.get("lastWorkingDay") or paid_on
            rows.append({"employeeId": s.get("employeeId"), "name": s.get("employeeName"), "code": s.get("employeeCode"), "month": paid_on[:7], "fnf": s,
                         "gross": sum(c.get(k) or 0 for k in FNF_EARNINGS), "tds": c.get("incomeTax") or 0, "pf": c.get("pfEmployee") or 0,
                         "pt": c.get("professionalTax") or 0, "from": f"{last[:7]}-01", "to": last})
    return rows


def total(rows: list, key: str) -> float:
    return round(sum(r[key] for r in rows), 2)


def available_years() -> list:
    """Financial years with approved payroll, plus the current one, newest first."""
    years = {fy_of(p["month"]) for p in modules_store.payslips.values() if p.get("month") and p.get("status") in ("APPROVED", "PAID")}
    return sorted(years | {fy_of(today_str())}, reverse=True)


def filing(fy: str, quarter: str) -> dict:
    return modules_store.tdsFilings.get(f"{fy}:{quarter}") or {"_id": f"{fy}:{quarter}", "fy": fy, "quarter": quarter, "status": "Draft", "challans": []}


# ------------------------------------------------------------------ Form 16

def form16_data(emp: dict, fy: str, company: dict) -> dict:
    from app.routes.tax_declarations import declaration_for, deduction_total  # local: avoids a cycle
    from app.utils.fnf_statement import cumulative, final_month, tax_computation
    rows = payments(fy_months(fy), emp["_id"])
    gross, pf, pt, tds = (total(rows, k) for k in ("gross", "pf", "pt", "tds"))
    exempt = 0
    for r in rows:
        if r["fnf"]:  # gratuity and leave encashment within the section 10 limits
            comps, fm = r["fnf"].get("settlementComponents") or {}, final_month(emp, r["fnf"])
            t = tax_computation(emp, fm, comps, cumulative(emp, fm, comps))
            exempt += t["exemptGratuity"] + t["exemptLeaveEncashment"]
    decl = declaration_for(emp["_id"], fy)
    regime = decl.get("regime") or "NEW"
    old = regime == "OLD"
    std = min(TAX["stdDeductionOld"] if old else TAX["stdDeductionNew"], max(0, gross - exempt))
    before_ch6 = max(0.0, gross - exempt - std - (pt if old else 0))
    chapter6 = min(before_ch6, deduction_total(decl, regime, pf))
    taxable = before_ch6 - chapter6
    quarters = []
    for q, label in QUARTERS.items():
        qr = [r for r in rows if r["month"] in quarter_months(fy, q)]
        f = filing(fy, q)
        quarters.append({"quarter": f"{q} ({label})", "gross": total(qr, "gross"), "tds": total(qr, "tds"),
                         "filingStatus": f["status"], "acknowledgementNumber": f.get("acknowledgementNumber") or ""})
    stat = emp.get("statutory") or {}
    return {"fy": fy, "years": available_years(), "company": company, "yearComplete": today_str() > month_end(f"{int(fy[:4]) + 1}-03"),
            "employee": {"name": f"{emp.get('firstName') or ''} {emp.get('lastName') or ''}".strip(), "employeeCode": emp.get("employeeCode"),
                         "pan": stat.get("panNumber") or stat.get("panMasked"), "designation": emp.get("designation")},
            "months": len([r for r in rows if not r["fnf"]]), "includesFnf": any(r["fnf"] for r in rows),
            "periodFrom": min((r["from"] for r in rows), default=""), "periodTo": max((r["to"] for r in rows), default=""),
            "partA": {"quarters": quarters, "totalTds": tds},
            "partB": {"grossSalary": gross, "exemptIncome": round(exempt, 2), "standardDeduction": std, "professionalTax": pt, "regime": regime,
                      "chapterVIA": round(chapter6, 2), "taxableIncome": round(taxable), "taxOnIncome": annual_tax(taxable, regime),
                      "tdsDeducted": tds, "providentFund": pf}}


# ------------------------------------------------------------------ quarterly statement

def _money(x: float) -> str:
    """Indian digit grouping: 1,23,456."""
    s = str(abs(round(x)))
    head, tail = s[:-3], s[-3:]
    while len(head) > 2:
        tail, head = f"{head[-2:]},{tail}", head[:-2]
    return f"₹{head + ',' if head else ''}{tail}"


def quarter_data(fy: str, quarter: str, company: dict) -> dict:
    months = quarter_months(fy, quarter)
    by_emp: dict = {}
    for r in payments(months):
        by_emp.setdefault(r["employeeId"], []).append(r)
    employees = []
    for emp_id, rows in by_emp.items():
        stat = (db_store.employees.get(emp_id) or {}).get("statutory") or {}
        employees.append({"employeeId": emp_id, "name": rows[0]["name"], "employeeCode": rows[0]["code"], "pan": stat.get("panNumber") or stat.get("panMasked") or "",
                          "salaryPaid": total(rows, "gross"), "tdsDeducted": total(rows, "tds"),
                          "periodFrom": min(r["from"] for r in rows), "periodTo": max(r["to"] for r in rows)})
    employees.sort(key=lambda e: (e["employeeCode"] or "", e["name"] or ""))

    f = filing(fy, quarter)
    challans = sorted(f["challans"], key=lambda c: c["date"])
    deducted = total(employees, "tdsDeducted")
    deposited = round(sum(c["tax"] + c["cess"] for c in challans), 2)
    ended = today_str() > month_end(months[2])
    done = {p["month"] for p in modules_store.payslips.values() if p.get("status") in ("APPROVED", "PAID") and p.get("month") in months}
    pending = [m for m in months if m not in done and m <= today_str()[:7]]

    # 'block' stops the quarter being marked as filed; 'warn' does not
    checks = []
    if not company["tan"]:
        checks.append({"level": "block", "message": "The company TAN is missing. Add it in Company Setup."})
    if not employees:
        checks.append({"level": "block", "message": "There is no approved payroll in this quarter."})
    if not ended:
        checks.append({"level": "block", "message": "This quarter has not ended yet, so the figures can still change."})
    if deposited < deducted:
        checks.append({"level": "block", "message": f"Challans recorded in Payroll & Finance > Challan Payments are {_money(deducted - deposited)} short of the TDS deducted from employees."})
    elif deposited > deducted:
        checks.append({"level": "warn", "message": f"Challans recorded in Payroll & Finance > Challan Payments are {_money(deposited - deducted)} more than the TDS deducted from employees."})
    if not company["pan"]:
        checks.append({"level": "warn", "message": "The company PAN is missing. Add it in Company Setup."})
    if employees and pending:
        names = ", ".join(date(int(m[:4]), int(m[5:7]), 1).strftime("%B %Y") for m in pending)
        checks.append({"level": "warn", "message": f"No approved payroll for {names}, so it is not included."})
    no_pan = [e["name"] for e in employees if not PAN.fullmatch(e["pan"])]
    if no_pan:
        checks.append({"level": "warn", "message": f"The full PAN is not recorded for {len(no_pan)} employee{'' if len(no_pan) == 1 else 's'}: {', '.join(no_pan)}."})

    return {"fy": fy, "quarter": quarter, "quarterLabel": QUARTERS[quarter], "periodFrom": f"{months[0]}-01", "periodTo": month_end(months[2]),
            "years": available_years(), "company": company, "employees": employees, "challans": challans, "checks": checks,
            "totals": {"deductees": len(employees), "amountPaid": total(employees, "salaryPaid"), "tdsDeducted": deducted, "taxDeposited": deposited,
                       "interest": round(sum(c["interest"] for c in challans), 2), "challanTotal": round(sum(c["total"] for c in challans), 2)},
            "filing": {"status": f["status"], "acknowledgementNumber": f.get("acknowledgementNumber") or "", "filedDate": f.get("filedDate") or "",
                       "updatedBy": f.get("updatedBy") or ""}}

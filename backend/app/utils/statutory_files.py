"""
Monthly PF and ESIC returns.

`pf_rows`   : members for the EPFO ECR (text file and Excel sheet)
`esic_rows` : insured persons for the ESIC monthly contribution template (MC_Template)

Both use approved payslips, plus leavers whose last salary was paid through Full & Final instead
of payroll. Each returns (rows, warnings); a warning names anything that needs checking before upload.
"""

import math
import re
from datetime import date
from typing import Iterator

from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.payroll_engine import eps_share, payroll_settings, pf_contribution

# ESIC reason codes for a month with no paid days
ON_LEAVE, LEFT_SERVICE, RETIRED = "1", "2", "3"


def _clean_name(name) -> str:
    return " ".join(str(name or "").split())


def _previous(month: str) -> str:
    y, m = int(month[:4]), int(month[5:7])
    return f"{y - (m == 1)}-{(m - 2) % 12 + 1:02d}"


def _names(people: list) -> str:
    return ", ".join(people)


def _leavers(month: str, slips: list) -> Iterator[tuple]:
    """(settlement, employee, final-month figures) for people who left in the month and had no payslip for it."""
    from app.utils.fnf_statement import final_month  # local: avoids a cycle
    on_payroll = {p["employeeId"] for p in slips}
    for s in modules_store.fullFinalSettlements.values():
        emp = db_store.employees.get(s.get("employeeId") or "")
        if emp and (s.get("lastWorkingDay") or "")[:7] == month and emp["_id"] not in on_payroll and s.get("status") in ("HR_APPROVED", "DISBURSED"):
            yield s, emp, final_month(emp, s)


def pf_rows(month: str, slips: list) -> tuple:
    from app.utils.fnf_statement import monthly_basic
    rows, warnings, unpaid = [], [], []
    for p in slips:
        pf = next((d for d in p.get("deductions") or [] if d["code"] == "PF"), None)
        er = next((c for c in p.get("employerContributions") or [] if c["code"] == "PF_ER"), None)
        if not pf or not er:
            continue
        # The EPS split follows the ceiling in force that month, also for payslips approved before
        # the app's ceiling was updated. The PF amounts themselves don't change.
        eps_wage, eps = eps_share(pf["wage"], month)
        rows.append({"uan": p.get("pfUan") or "", "employeeCode": p.get("employeeCode") or "", "name": _clean_name(p.get("employeeName")),
                     "gross": round(p["grossSalary"]), "pfWage": round(pf["wage"]), "epsWage": round(eps_wage), "edliWage": round(eps_wage),
                     "employee": round(pf["amount"]), "eps": eps, "employerEpf": round(er["amount"]) - eps, "ncpDays": round(p.get("lopDays") or 0), "refund": 0})
    for s, emp, fm in _leavers(month, slips):
        comps = s.get("settlementComponents") or {}
        if s["status"] != "DISBURSED":
            unpaid.append(_clean_name(s.get("employeeName")))
        elif comps.get("pfEmployee"):
            pf = payroll_settings()["statutory"]["pf"]
            c = pf_contribution(monthly_basic(emp) * fm["ratio"], month)
            employer = round(comps["pfEmployee"] * pf["erRate"] / pf["eeRate"]) if pf.get("eeRate") else 0
            stat = emp.get("statutory") or {}
            rows.append({"uan": stat.get("uanNumber") or stat.get("uanMasked") or "", "employeeCode": emp.get("employeeCode") or "", "name": _clean_name(s.get("employeeName")),
                         "gross": round(comps.get("unpaidSalary") or 0), "pfWage": round(c["wage"]), "epsWage": round(c["epsWage"]), "edliWage": round(c["epsWage"]),
                         "employee": round(comps["pfEmployee"]), "eps": c["eps"], "employerEpf": employer - c["eps"], "ncpDays": round(fm["lopDays"]), "refund": 0})
    bad = [r["name"] for r in rows if not re.fullmatch(r"[0-9]{12}", r["uan"])]
    if bad:
        warnings.append(f"UAN is missing or not 12 digits for: {_names(bad)}.")
    if unpaid:
        warnings.append(f"Left this month but the Full & Final is not paid yet, so not included: {_names(unpaid)}.")
    return rows, warnings


def esic_rows(month: str, slips: list) -> tuple:
    rows, warnings, unpaid, on_leave = [], [], [], []

    def add(ip, name, days: float, wages: float, reason: str = "0", last_day: str = "") -> None:
        # The template takes text only, whole days (rounded up) and letters and spaces in names
        rows.append({"ipNumber": str(ip or "").strip(), "name": _clean_name(re.sub(r"[^A-Za-z ]", " ", str(name or ""))), "days": str(math.ceil(days)),
                     "wages": str(round(wages)), "reason": reason, "lastWorkingDay": last_day})

    def covered(p: dict) -> dict:
        return next((d for d in p.get("deductions") or [] if d["code"] == "ESIC"), None)

    for p in slips:
        ee = covered(p)
        if ee:
            days = p.get("workedDays") or 0
            if days <= 0:
                on_leave.append(_clean_name(p.get("employeeName")))
            add(p.get("esicNumber"), p.get("employeeName"), days, ee.get("wage", p["grossSalary"]), "0" if days > 0 else ON_LEAVE)
    for s, emp, fm in _leavers(month, slips):
        comps = s.get("settlementComponents") or {}
        if s["status"] != "DISBURSED":
            unpaid.append(_clean_name(s.get("employeeName")))
        elif comps.get("esicEmployee"):
            add((emp.get("statutory") or {}).get("esiNumber"), s.get("employeeName"), fm["workedDays"] - fm["lopDays"], comps.get("unpaidSalary") or 0)
    # Someone who left last month stays on the ESIC list until one return reports them with 0 days
    before = _previous(month)
    present = {p["employeeId"] for p in slips}
    for s in modules_store.fullFinalSettlements.values():
        last, emp = s.get("lastWorkingDay") or "", db_store.employees.get(s.get("employeeId") or "")
        if not emp or last[:7] != before or emp["_id"] in present or s.get("status") not in ("HR_APPROVED", "DISBURSED"):
            continue
        slip = modules_store.payslips.get(f"pay_{emp['_id']}_{before.replace('-', '_', 1)}") or {}
        if (slip.get("status") in ("APPROVED", "PAID") and covered(slip)) or (s.get("settlementComponents") or {}).get("esicEmployee"):
            add((emp.get("statutory") or {}).get("esiNumber"), s.get("employeeName"), 0, 0,
                RETIRED if s.get("separationType") == "RETIREMENT" else LEFT_SERVICE, date.fromisoformat(last[:10]).strftime("%d/%m/%Y"))

    bad = [r["name"] for r in rows if not re.fullmatch(r"[0-9]{10}", r["ipNumber"])]
    if bad:
        warnings.append(f"ESIC number (IP number) is missing or not 10 digits for: {_names(bad)}.")
    if on_leave:
        warnings.append(f"No paid days this month, so the reason is set to 1 (On Leave). Change it if it was something else: {_names(on_leave)}.")
    if unpaid:
        warnings.append(f"Left this month but the Full & Final is not paid yet, so not included: {_names(unpaid)}.")
    return rows, warnings

"""Reports and audit.

Standard reports (headcount, attrition, joiners / leavers, leave, attendance, payroll register,
payroll cost, own statement) scoped by role: HR and Auditors everything, Managers their team,
employees only their own statement, Finance / Accounts the payroll reports. Exports apply the same
scope and mask sensitive fields for roles that may not see them; every export is logged. Bulk
salary / PII exports are restricted to HR and Finance.

The audit trail (old / new value, user, time, IP) and login history are read-only for everyone;
Auditors sign off reviews of the log (independent reviewer).

Custom reports (utils/custom_reports.py) are built by the user and then run, exported and
scheduled through the same routes as the standard ones, under the key "crep_..."."""

import csv
import io
import re
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response

from app.auth.security import require_auth, require_role
from app.errors import ApiError
from app.routes.common import audit, read_body
from app.services.mailer import send_mail
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils import custom_reports
from app.utils.custom_reports import ALL_SCOPE, INACTIVE, PII_ROLES, SALARY_ROLES
from app.utils.jsutil import js_str, now_iso, now_ms, rand_base36, today_str
from app.utils.report_schedule_dates import FREQUENCIES, YEAR_BASES, next_run, period_filters, period_for
from app.utils.workflow import actor_name, is_in_team, my_employee_id
from app.auth.module_access import module_guard
from app.auth.role_sets import fixed, module_roles, role_setting

router = APIRouter()
require_role = module_guard("report_analytics")  # role lists here follow the module's settings in Admin > Roles

# report -> roles allowed ("TEAM" = managers see their team)
REPORTS = {
    "headcount": {"title": "Headcount", "roles": ALL_SCOPE + ("ADMIN_1", "ADMIN_2", "FINANCE", "TEAM")},
    "attrition": {"title": "Attrition", "roles": ALL_SCOPE + ("ADMIN_1",)},
    "joiners-leavers": {"title": "Joiners and leavers", "roles": ALL_SCOPE + ("ADMIN_1", "TEAM")},
    "leave": {"title": "Leave summary", "roles": ALL_SCOPE + ("ADMIN_1", "TEAM")},
    "attendance": {"title": "Attendance summary", "roles": ALL_SCOPE + ("ADMIN_1", "FINANCE", "TEAM")},
    "payroll-register": {"title": "Salary register", "roles": ("HR", "FINANCE", "AUDITORS")},
    "payroll-cost": {"title": "Payroll cost by department", "roles": ("HR", "FINANCE", "ACCOUNTS", "AUDITORS")},
    "ctc": {"title": "CTC report", "roles": ("HR", "FINANCE", "AUDITORS")},
    "pf-monthly": {"title": "PF monthly report", "roles": ("HR", "FINANCE", "ACCOUNTS", "AUDITORS")},
    "professional-tax": {"title": "Profession tax report", "roles": ("HR", "FINANCE", "ACCOUNTS", "AUDITORS")},
    "leave-transaction": {"title": "Leave transaction report", "roles": ALL_SCOPE + ("ADMIN_1", "TEAM")},
    "income-tax-monthly": {"title": "Income tax - monthly statement", "roles": ("HR", "FINANCE", "AUDITORS")},
    "income-tax-declaration": {"title": "Income tax declaration report", "roles": ("HR", "FINANCE", "AUDITORS")},
    "employee-master": {"title": "Employee master (PII)", "roles": ALL_SCOPE + ("ADMIN_1", "ADMIN_2", "FINANCE")},
    "workflow-summary": {"title": "Workflow summary", "roles": ALL_SCOPE + ("ADMIN_1", "ADMIN_2", "FINANCE", "ACCOUNTS", "IT", "TEAM")},
    "workflow-register": {"title": "Workflow request register", "roles": ALL_SCOPE + ("ADMIN_1", "ADMIN_2", "FINANCE", "ACCOUNTS", "IT", "TEAM")},
    "my-statement": {"title": "My statement", "roles": ("*",)},
}
WORKFLOW_REPORTS = ("workflow-summary", "workflow-register")
BULK_SENSITIVE_EXPORT = module_roles("core_hr", ("HR", "FINANCE"), mode="read", grant=False)  # may export unmasked salary / PII in bulk
LOG_READERS = module_roles("audit_log", ("SUPER_ADMIN", "AUDITORS", "ADMIN", "ADMIN_1", "ADMIN_2"), mode="read")
# Each report follows the settings of its module: salary reports Payroll, the rest Reports & Analytics
_SALARY_REPORTS = ("payroll-register", "payroll-cost", "ctc", "pf-monthly", "professional-tax", "income-tax-monthly", "income-tax-declaration")
for _key, _conf in REPORTS.items():
    _conf["roles"] = module_roles("payroll" if _key in _SALARY_REPORTS else "report_analytics", _conf["roles"], mode="read",
                                  grant=_key != "employee-master")


def _mask(v, keep: int = 4) -> str:
    v = js_str(v or "")
    return ("X" * max(0, len(v) - keep) + v[-keep:]) if v else ""


def _allowed(user: dict, key: str) -> str:
    """'' if not allowed, else the scope: ALL | TEAM | SELF."""
    custom = modules_store.customReports.get(key)
    if custom:
        return _custom_scope(user, custom)
    conf = REPORTS.get(key)
    if not conf:
        raise ApiError(404, "Unknown report.")
    return _scope(user, conf["roles"])


def _scope(user: dict, roles: tuple) -> str:
    if "*" in roles:
        return "SELF"
    if user.get("role") in roles:
        return "ALL"
    me = my_employee_id(user)
    if "TEAM" in roles and me and any(is_in_team(me, e["_id"]) for e in db_store.employees.values()):
        return "TEAM"
    return ""


def _custom_scope(user: dict, report: dict) -> str:
    """A saved report opens for its owner, and for others once it is shared, if they may see every field it uses."""
    d = report["definition"]
    if report["ownerUserId"] != user["_id"] and not report.get("shared"):
        return ""
    if not custom_reports.used_fields(d) <= set(custom_reports.fields_for(user.get("role"), d["source"])):
        return ""
    return _scope(user, custom_reports.SOURCES[d["source"]]["roles"])


def _title(key: str) -> str:
    return (modules_store.customReports.get(key) or {}).get("name") or REPORTS[key]["title"]


def _run_custom(user: dict, key: str, title: str, d: dict, scope: str) -> dict:
    out = custom_reports.run(user.get("role"), d, _people(user, scope, {}), scope == "ALL")
    period = {"from": out.pop("from"), "to": out.pop("to")}
    return {"key": key, "title": title, "scope": scope, **out, "masked": [], "filters": period if d["period"] else {}, "generatedAt": now_iso()}


def _file_name(key: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", _title(key)).strip("_") or "report" if key in modules_store.customReports else key


def _csv(data: dict) -> str:
    labels, out = data.get("labels") or {}, io.StringIO()
    w = csv.writer(out)
    w.writerow([labels.get(c, c) for c in data["columns"]])
    for r in data["rows"]:
        w.writerow([custom_reports.csv_cell(r.get(c)) for c in data["columns"]])
    return out.getvalue()


def _people(user: dict, scope: str, filters: dict) -> list:
    me = my_employee_id(user)
    rows = list(db_store.employees.values())
    if scope == "TEAM":
        rows = [e for e in rows if is_in_team(me, e["_id"])]
    elif scope == "SELF":
        rows = [e for e in rows if e["_id"] == me]
    for f in ("department", "location"):
        if filters.get(f):
            rows = [e for e in rows if (e.get(f) or "") == filters[f]]
    if filters.get("status"):
        rows = [e for e in rows if (e.get("status") or "ACTIVE") == filters["status"]]
    return rows


def _period(filters: dict) -> tuple:
    frm = filters.get("from") or f"{today_str()[:4]}-01-01"
    to = filters.get("to") or today_str()
    return frm, to


def _day(v) -> Optional[date]:
    try:
        return date.fromisoformat(str(v)[:10])
    except (TypeError, ValueError):
        return None


def _outcome(it: dict) -> str:
    if it["state"] == "PENDING":
        return "Pending"
    s = (it.get("status") or "").upper()
    if "REJECT" in s or "SEND_BACK" in s or "SENT_BACK" in s or "CHANGES" in s or "DECLIN" in s:
        return "Rejected"
    if "CANCEL" in s or "WITHDRAW" in s or "REVOKED" in s:
        return "Cancelled"
    return "Approved"


def _workflow_report(user: dict, key: str, frm: str, to: str, filters: dict) -> tuple:
    """Requests the user may see in Workflow > Monitor, submitted in the period."""
    from app.routes.workflow import FLOWS, _all
    wanted = filters.get("workflow") or "ALL"
    if wanted != "ALL" and wanted not in FLOWS:
        raise ApiError(400, "Unknown workflow.")
    today = date.fromisoformat(today_str())
    items = []
    for it in _all(user, wanted):
        sub = _day(it.get("submittedAt") or it.get("completedAt"))
        if filters.get("department") and it.get("department") != filters["department"]:
            continue
        if sub and frm[:10] <= sub.isoformat() <= to[:10]:
            it["_sub"], it["_done"] = sub, _day(it.get("completedAt"))
            items.append(it)
    if key == "workflow-register":
        cols = ["workflow", "employeeCode", "name", "department", "request", "outcome", "status", "currentlyWith",
                "submittedOn", "completedOn", "days"]
        rows = [{"workflow": i["typeLabel"], "employeeCode": i["employeeCode"], "name": i["employeeName"], "department": i["department"],
                 "request": " - ".join(x for x in (i["title"], i["summary"]) if x), "outcome": _outcome(i), "status": i["statusLabel"],
                 "currentlyWith": i.get("currentlyWith") or "", "submittedOn": i["_sub"].isoformat(),
                 "completedOn": i["_done"].isoformat() if i["_done"] and i["state"] == "COMPLETED" else "",
                 # days taken to close, or days waiting so far
                 "days": max(0, ((i["_done"] if i["state"] == "COMPLETED" and i["_done"] else today) - i["_sub"]).days)}
                for i in items]
        rows.sort(key=lambda r: (r["submittedOn"], r["workflow"]), reverse=True)
        return cols, rows
    cols = ["workflow", "total", "pending", "approved", "rejected", "cancelled", "pendingOver7Days", "oldestPendingDays", "avgDaysToClose"]
    rows = []
    for f in FLOWS.values():
        mine = [i for i in items if i["type"] == f.id]
        if not mine:
            continue
        waiting = [(today - i["_sub"]).days for i in mine if i["state"] == "PENDING"]
        closed = [(i["_done"] - i["_sub"]).days for i in mine if i["state"] == "COMPLETED" and i["_done"]]
        count = lambda o: sum(1 for i in mine if _outcome(i) == o)  # noqa: E731
        rows.append({"workflow": f.label, "total": len(mine), "pending": len(waiting), "approved": count("Approved"),
                     "rejected": count("Rejected"), "cancelled": count("Cancelled"), "pendingOver7Days": sum(1 for d in waiting if d > 7),
                     "oldestPendingDays": max(waiting) if waiting else 0,
                     "avgDaysToClose": round(sum(max(0, d) for d in closed) / len(closed), 1) if closed else ""})
    rows.sort(key=lambda r: (-r["pending"], r["workflow"]))
    return cols, rows


def build(user: dict, key: str, filters: dict) -> dict:
    scope = _allowed(user, key)
    if not scope:
        raise ApiError(403, "Access denied: this report is not available for your role.")
    custom = modules_store.customReports.get(key)
    if custom:
        d = custom["definition"]
        if d["period"] and filters.get("preset"):                        # another period picked while viewing
            errors: list = []
            d = {**d, "period": custom_reports.clean_period(filters, errors)}
            if errors:
                raise ApiError(400, errors[0])
        return _run_custom(user, key, custom["name"], d, scope)
    people = _people(user, scope, filters)
    frm, to = _period(filters)
    cols: list
    rows: list = []
    if key == "headcount":
        groups: dict = {}
        by = filters.get("groupBy") or "department"
        for e in people:
            if (e.get("status") or "ACTIVE") in INACTIVE:
                continue
            g = groups.setdefault(e.get(by) or "Unassigned", {"group": e.get(by) or "Unassigned", "headcount": 0, "male": 0, "female": 0, "other": 0})
            g["headcount"] += 1
            gender = (e.get("gender") or "").lower()
            g["male" if gender == "male" else "female" if gender == "female" else "other"] += 1
        cols = ["group", "headcount", "male", "female", "other"]
        rows = sorted(groups.values(), key=lambda r: r["group"])
    elif key == "attrition":
        active_start = [e for e in people if (e.get("joiningDate") or "9999") <= frm and ((e.get("exitedOn") or e.get("lastWorkingDay") or "9999") >= frm)]
        leavers = [e for e in people if frm <= (e.get("exitedOn") or e.get("lastWorkingDay") or "") <= to]
        active_end = [e for e in people if (e.get("joiningDate") or "9999") <= to and (e.get("exitedOn") or "9999") > to]
        avg = (len(active_start) + len(active_end)) / 2 or 1
        cols = ["metric", "value"]
        rows = [{"metric": "Headcount at start", "value": len(active_start)}, {"metric": "Headcount at end", "value": len(active_end)},
                {"metric": "Leavers", "value": len(leavers)}, {"metric": "Attrition %", "value": round(len(leavers) / avg * 100, 2)}]
    elif key == "joiners-leavers":
        cols = ["employeeCode", "name", "department", "type", "date"]
        for e in people:
            if frm <= (e.get("joiningDate") or "")[:10] <= to:
                rows.append({"employeeCode": e.get("employeeCode"), "name": f"{e.get('firstName')} {e.get('lastName')}", "department": e.get("department"),
                             "type": "JOINER", "date": e["joiningDate"][:10]})
            lwd = (e.get("exitedOn") or e.get("lastWorkingDay") or "")[:10]
            if lwd and frm <= lwd <= to:
                rows.append({"employeeCode": e.get("employeeCode"), "name": f"{e.get('firstName')} {e.get('lastName')}", "department": e.get("department"),
                             "type": "LEAVER", "date": lwd})
        rows.sort(key=lambda r: r["date"])
    elif key == "leave":
        ids = {e["_id"] for e in people}
        agg: dict = {}
        for r in modules_store.leaveRequests.values():
            if r.get("employeeId") not in ids or not (frm <= (r.get("startDate") or "")[:10] <= to):
                continue
            a = agg.setdefault(r["employeeId"], {"employeeCode": r.get("employeeCode"), "name": r.get("employeeName"), "approvedDays": 0.0,
                                                 "pendingDays": 0.0, "lopDays": 0.0, "requests": 0})
            a["requests"] += 1
            days = float(r.get("daysCount") or r.get("days") or 0)
            if r.get("status") == "APPROVED":
                a["approvedDays"] += days
                a["lopDays"] += float(r.get("lopDays") or 0)
            elif r.get("status") == "PENDING":
                a["pendingDays"] += days
        cols = ["employeeCode", "name", "requests", "approvedDays", "pendingDays", "lopDays"]
        rows = sorted(agg.values(), key=lambda r: r["employeeCode"] or "")
    elif key == "attendance":
        from app.routes.attendance_mgmt import summarise
        month = filters.get("month") or today_str()[:7]
        cols = ["employeeCode", "employeeName", "workingDays", "presentDays", "leaveDays", "absentDays", "lateMarks", "lopDays"]
        rows = [summarise(e, month) for e in people if (e.get("status") or "ACTIVE") not in INACTIVE]
    elif key in ("payroll-register", "payroll-cost"):
        month = filters.get("month") or today_str()[:7]
        ids = {e["_id"] for e in people}
        slips = [p for p in modules_store.payslips.values() if p.get("month") == month and p.get("status") in ("APPROVED", "PAID") and p["employeeId"] in ids]
        if key == "payroll-register":
            cols = ["employeeCode", "employeeName", "department", "workedDays", "grossSalary", "providentFund", "tds", "totalDeductions", "netSalary"]
            rows = [{c: p.get(c) for c in cols} for p in sorted(slips, key=lambda p: p.get("employeeCode") or "")]
        else:
            agg = {}
            for p in slips:
                d = agg.setdefault(p.get("department") or "Unassigned", {"department": p.get("department") or "Unassigned", "headcount": 0, "gross": 0.0,
                                                                        "employerCost": 0.0, "net": 0.0})
                d["headcount"] += 1
                d["gross"] += p.get("grossSalary") or 0
                d["net"] += p.get("netSalary") or 0
                d["employerCost"] += sum(c["amount"] for c in p.get("employerContributions") or [])
            cols = ["department", "headcount", "gross", "employerCost", "net"]
            rows = [{**r, "gross": round(r["gross"], 2), "net": round(r["net"], 2), "employerCost": round(r["employerCost"], 2)} for r in agg.values()]
    elif key == "ctc":
        from app.utils.salary_structure import compute_salary_structure
        cols = ["employeeCode", "name", "department", "annualCtc", "monthlyCtc", "basicAnnual", "hraAnnual", "grossAnnual"]
        for e in people:
            if (e.get("status") or "ACTIVE") in INACTIVE:
                continue
            ctc = float(e.get("annualSalary") or 0)
            s = compute_salary_structure(ctc) if ctc > 0 else None
            rows.append({
                "employeeCode": e.get("employeeCode"), "name": f"{e.get('firstName')} {e.get('lastName')}",
                "department": e.get("department"), "annualCtc": round(ctc),
                "monthlyCtc": round(ctc / 12) if ctc else 0,
                "basicAnnual": round(next((w["yearly"] for w in (s["wages"] if s else []) if w["key"] == "basic"), 0)),
                "hraAnnual": round(next((a["yearly"] for a in (s["allowances"] if s else []) if a["key"] == "hra"), 0)),
                "grossAnnual": round(s["totalGross"]["yearly"]) if s else 0,
            })
        rows.sort(key=lambda r: r["employeeCode"] or "")
    elif key in ("pf-monthly", "professional-tax", "income-tax-monthly"):
        month = filters.get("month") or today_str()[:7]
        ids = {e["_id"] for e in people}
        slips = [p for p in modules_store.payslips.values() if p.get("month") == month and p.get("status") in ("APPROVED", "PAID") and p["employeeId"] in ids]
        slips.sort(key=lambda p: p.get("employeeCode") or "")
        if key == "pf-monthly":
            from app.utils.payroll_engine import eps_share
            cols = ["employeeCode", "employeeName", "uan", "pfWage", "employeePf", "employerPf", "eps"]
            for p in slips:
                pf = next((d for d in p.get("deductions") or [] if d.get("code") == "PF"), {})
                pf_er = next((c for c in p.get("employerContributions") or [] if c.get("code") == "PF_ER"), {})
                rows.append({"employeeCode": p.get("employeeCode"), "employeeName": p.get("employeeName"), "uan": p.get("pfUan") or "",
                             "pfWage": pf.get("wage") or 0, "employeePf": pf.get("amount") or 0,
                             "employerPf": pf_er.get("amount") or 0, "eps": eps_share(pf["wage"], month)[1] if pf.get("wage") else 0})
        elif key == "professional-tax":
            cols = ["employeeCode", "employeeName", "state", "professionalTax"]
            rows = [{"employeeCode": p.get("employeeCode"), "employeeName": p.get("employeeName"), "state": p.get("state"),
                     "professionalTax": p.get("professionalTax") or 0} for p in slips]
        else:  # income-tax-monthly
            cols = ["employeeCode", "employeeName", "regime", "grossSalary", "tds"]
            for p in slips:
                rows.append({"employeeCode": p.get("employeeCode"), "employeeName": p.get("employeeName"),
                             "regime": (p.get("taxComputation") or {}).get("regime") or "", "grossSalary": p.get("grossSalary") or 0,
                             "tds": p.get("tds") or 0})
    elif key == "leave-transaction":
        from app.routes.leave import _type
        ids = {e["_id"] for e in people}
        cols = ["employeeCode", "name", "leaveType", "startDate", "endDate", "days", "status"]
        for r in modules_store.leaveRequests.values():
            if r.get("employeeId") not in ids or not (frm <= (r.get("startDate") or "")[:10] <= to):
                continue
            rows.append({"employeeCode": r.get("employeeCode"), "name": r.get("employeeName"),
                         "leaveType": _type(r.get("leaveType"))["name"], "startDate": (r.get("startDate") or "")[:10],
                         "endDate": (r.get("endDate") or "")[:10], "days": r.get("paidDays", r.get("daysCount") or r.get("days") or 0),
                         "status": r.get("status")})
        rows.sort(key=lambda r: (r["employeeCode"] or "", r["startDate"]))
    elif key == "income-tax-declaration":
        from app.routes.tax_declarations import declaration_for, deduction_total
        from app.utils.payroll_engine import fy_of
        fy = filters.get("fy") or fy_of(today_str()[:7])
        cols = ["employeeCode", "name", "fy", "regime", "npsOptIn", "declaredDeductions"]
        for e in people:
            if (e.get("status") or "ACTIVE") in INACTIVE:
                continue
            decl = declaration_for(e["_id"], fy)
            regime = decl.get("regime") or "NEW"
            rows.append({"employeeCode": e.get("employeeCode"), "name": f"{e.get('firstName')} {e.get('lastName')}",
                         "fy": fy, "regime": regime, "npsOptIn": bool(decl.get("npsOptIn")),
                         "declaredDeductions": round(deduction_total(decl, regime))})
        rows.sort(key=lambda r: r["employeeCode"] or "")
    elif key == "employee-master":
        cols = ["employeeCode", "name", "department", "designation", "location", "status", "joiningDate", "workEmail", "phone",
                "annualSalary", "bankAccount", "pan"]
        for e in people:
            st, bank = e.get("statutory") or {}, e.get("bankInfo") or {}
            rows.append({"employeeCode": e.get("employeeCode"), "name": f"{e.get('firstName')} {e.get('lastName')}", "department": e.get("department"),
                         "designation": e.get("designation"), "location": e.get("location"), "status": e.get("status"), "joiningDate": e.get("joiningDate"),
                         "workEmail": e.get("workEmail"), "phone": e.get("phone"), "annualSalary": e.get("annualSalary"),
                         "bankAccount": bank.get("accountNumber") or bank.get("accountNumberMasked"), "pan": st.get("panNumber") or st.get("panMasked")})
    elif key == "my-statement":
        me = my_employee_id(user)
        from app.routes.leave import balance_view
        cols = ["item", "detail"]
        rows = [{"item": f"Leave balance {b['code']}", "detail": f"{b.get('available')} available of {b.get('total')}"} for b in (balance_view(me) if me else [])]
        rows += [{"item": f"Payslip {p['monthName']}", "detail": f"Net ₹{p['netSalary']:,.2f}"} for p in modules_store.payslips.values()
                 if p.get("employeeId") == me and p.get("status") in ("APPROVED", "PAID")]
    elif key in WORKFLOW_REPORTS:
        cols, rows = _workflow_report(user, key, frm, to, filters)
    else:
        raise ApiError(404, "Unknown report.")
    # masking by role
    role = user.get("role")
    masked = []
    if role not in SALARY_ROLES:
        for c in ("annualSalary", "grossSalary", "netSalary", "totalDeductions", "providentFund", "tds"):
            if c in cols:
                masked.append(c)
                for r in rows:
                    r[c] = "***"
    if role not in PII_ROLES:
        for c in ("bankAccount", "pan", "phone"):
            if c in cols:
                masked.append(c)
                for r in rows:
                    r[c] = _mask(r.get(c))
    return {"key": key, "title": REPORTS[key]["title"], "scope": scope, "columns": cols, "rows": rows, "masked": masked,
            "filters": {**filters, "from": frm, "to": to}, "generatedAt": now_iso()}


@router.get("/reports")
async def catalog(user: dict = Depends(require_auth)):
    return {"reports": [{"key": k, "title": v["title"], "scope": _allowed(user, k)} for k, v in REPORTS.items() if _allowed(user, k)]}


@router.get("/reports/{key}")
async def run_report(key: str, request: Request, user: dict = Depends(require_auth)):
    data = build(user, key, dict(request.query_params))
    audit(user, "REPORT_VIEWED", "REPORTS", "Report", key, {"scope": data["scope"], "rows": len(data["rows"])})
    return data


@router.get("/reports/{key}/export")
async def export_report(key: str, request: Request, user: dict = Depends(require_auth)):
    filters = dict(request.query_params)
    if key in ("employee-master", "payroll-register") and filters.get("unmasked") == "true" and user.get("role") not in BULK_SENSITIVE_EXPORT:
        audit(user, "BULK_EXPORT_DENIED", "REPORTS", "Report", key, {"filters": filters})
        raise ApiError(403, "Bulk export of salary / personal data is allowed only for HR and Finance.")
    data = build(user, key, filters)
    audit(user, "REPORT_EXPORTED", "REPORTS", "Report", key, {"scope": data["scope"], "rows": len(data["rows"]), "masked": data["masked"], "filters": filters})
    return Response(_csv(data), media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{_file_name(key)}_{today_str()}.csv"'})


# ------------------------------------------------------------------ custom reports

def _custom_view(r: dict, user: dict) -> dict:
    return {**r, "mine": r["ownerUserId"] == user["_id"], "sourceLabel": custom_reports.SOURCES[r["definition"]["source"]]["label"]}


def _read_custom(user: dict, b: dict) -> dict:
    d = custom_reports.clean_definition(user.get("role"), b)
    if not _scope(user, custom_reports.SOURCES[d["source"]]["roles"]):
        raise ApiError(403, "Access denied: this data is not available for your role.")
    return d


def _read_name(user: dict, b: dict, own_id: str = "") -> str:
    name = " ".join(js_str(b.get("name") or "").split())
    if not name:
        raise ApiError(400, "Give the report a name.")
    if len(name) > 80:
        raise ApiError(400, "The report name can have up to 80 characters.")
    if any(r["name"].lower() == name.lower() and r["_id"] != own_id and r["ownerUserId"] == user["_id"] for r in modules_store.customReports.values()):
        raise ApiError(400, f'You already have a report named "{name}".')
    return name


def _own_custom(user: dict, rid: str) -> dict:
    r = modules_store.customReports.get(rid)
    if not r or r["ownerUserId"] != user["_id"]:
        raise ApiError(404, "Report not found. Only the person who made a report can change it.")
    return r


@router.get("/reports-custom")
async def list_custom(user: dict = Depends(require_auth)):
    scopes = {k: _scope(user, s["roles"]) for k, s in custom_reports.SOURCES.items()}
    people = {sc: _people(user, sc, {}) for sc in set(scopes.values()) if sc}
    rows = [_custom_view(r, user) for r in modules_store.customReports.values() if _custom_scope(user, r)]
    return {"sources": [custom_reports.source_view(user.get("role"), k, people[sc], sc == "ALL") for k, sc in scopes.items() if sc],
            "reports": sorted(rows, key=lambda r: (not r["mine"], r["name"].lower()))}


@router.post("/reports-custom/preview")
async def preview_custom(request: Request, user: dict = Depends(require_auth)):
    d = _read_custom(user, await read_body(request))
    data = _run_custom(user, "preview", "Preview", d, _scope(user, custom_reports.SOURCES[d["source"]]["roles"]))
    audit(user, "REPORT_VIEWED", "REPORTS", "Report", "custom-preview", {"source": d["source"], "columns": d["columns"], "scope": data["scope"], "rows": len(data["rows"])})
    return {**data, "total": len(data["rows"]), "rows": data["rows"][:20]}


@router.post("/reports-custom")
async def create_custom(request: Request, user: dict = Depends(require_auth)):
    b = await read_body(request)
    name, d = _read_name(user, b), _read_custom(user, b)
    rid = f"crep_{now_ms()}_{rand_base36(4)}"
    doc = {"_id": rid, "name": name, "definition": d, "shared": bool(b.get("shared")), "ownerUserId": user["_id"], "owner": actor_name(user),
           "createdAt": now_iso(), "updatedAt": now_iso()}
    modules_store.customReports[rid] = doc
    audit(user, "CUSTOM_REPORT_CREATED", "REPORTS", "CustomReport", rid, {"name": name, "shared": doc["shared"], "definition": d})
    return JSONResponse({"report": _custom_view(doc, user)}, status_code=201)


@router.put("/reports-custom/{rid}")
async def update_custom(rid: str, request: Request, user: dict = Depends(require_auth)):
    r, b = _own_custom(user, rid), await read_body(request)
    name, d = _read_name(user, b, rid), _read_custom(user, b)
    r.update({"name": name, "definition": d, "shared": bool(b.get("shared")), "updatedAt": now_iso()})
    for s in modules_store.reportSchedules.values():
        if s["reportKey"] == rid:
            s["title"] = name
    audit(user, "CUSTOM_REPORT_UPDATED", "REPORTS", "CustomReport", rid, {"name": name, "shared": r["shared"], "definition": d})
    return {"report": _custom_view(r, user)}


@router.delete("/reports-custom/{rid}")
async def delete_custom(rid: str, user: dict = Depends(require_auth)):
    r = _own_custom(user, rid)
    for sid in [k for k, s in modules_store.reportSchedules.items() if s["reportKey"] == rid]:
        del modules_store.reportSchedules[sid]
    del modules_store.customReports[rid]
    audit(user, "CUSTOM_REPORT_DELETED", "REPORTS", "CustomReport", rid, {"name": r["name"]})
    return {"message": "Report deleted."}


# ------------------------------------------------------------------ scheduled reports

def _user_can_receive(u: dict, key: str) -> bool:
    return bool(u.get("isActive", True)) and bool(_allowed(u, key)) and key != "my-statement"


@router.get("/reports-schedules")
async def list_schedules(user: dict = Depends(require_auth)):
    rows = [s for s in modules_store.reportSchedules.values() if s["ownerUserId"] == user["_id"] or user.get("role") in ("SUPER_ADMIN", "AUDITORS")]
    return {"schedules": sorted(rows, key=lambda s: s["createdAt"], reverse=True)}


@router.post("/reports-schedules")
async def create_schedule(request: Request, user: dict = Depends(require_auth)):
    b = await read_body(request)
    key = b.get("reportKey")
    if not _allowed(user, key or "") or key == "my-statement":
        raise ApiError(403, "You cannot schedule this report.")
    freq = (b.get("frequency") or "MONTHLY").upper()
    if freq not in FREQUENCIES:
        raise ApiError(400, "Frequency must be daily, weekly, monthly, quarterly or yearly.")
    basis = (b.get("yearBasis") or "FY").upper()
    if basis not in YEAR_BASES:
        raise ApiError(400, "A yearly report follows the financial year (April-March) or the calendar year.")
    recipients, rejected = [], []
    for r in b.get("recipients") or []:
        u = db_store.users.get(r) or db_store.find_user_by_email(js_str(r))
        if not u:
            rejected.append(f"{r}: not a user of the HRMS (reports are never sent outside)")
        elif not _user_can_receive(u, key):
            share = key in modules_store.customReports and not modules_store.customReports[key].get("shared")
            rejected.append(f"{u.get('email')}: " + ("share the report first, so others can receive it" if share else "not authorised to see this report"))
        else:
            recipients.append(u["_id"])
    if rejected:
        raise ApiError(400, "Some recipients are not allowed.", errors=rejected)
    if not recipients:
        raise ApiError(400, "Add at least one recipient.")
    sid = f"rsch_{now_ms()}_{rand_base36(4)}"
    doc = {"_id": sid, "reportKey": key, "title": _title(key), "frequency": freq, "filters": b.get("filters") or {},
           "recipientUserIds": recipients, "recipients": [db_store.users[r].get("email") for r in recipients], "ownerUserId": user["_id"],
           "owner": actor_name(user), "createdAt": now_iso(), "lastRunAt": None, "active": True,
           **({"yearBasis": basis} if freq == "YEARLY" else {}),
           "nextRunOn": next_run(freq, date.today(), basis).isoformat()}
    doc["nextPeriod"] = period_for(freq, date.fromisoformat(doc["nextRunOn"]), basis)["label"]
    modules_store.reportSchedules[sid] = doc
    audit(user, "REPORT_SCHEDULED", "REPORTS", "ReportSchedule", sid, {"report": key, "recipients": doc["recipients"], "frequency": freq})
    return JSONResponse({"schedule": doc}, status_code=201)


def _basis(s: dict) -> str:
    return s.get("yearBasis") or "FY"


async def _run_schedule(s: dict, run_day: Optional[date] = None) -> list:
    """Sends the report to every recipient. Run on its date (run_day), it covers the period just ended;
    'Send now' (no run_day) uses the saved filters as they are."""
    owner = db_store.users.get(s["ownerUserId"])
    if not owner:
        return []
    filters = dict(s.get("filters") or {})
    period = None
    if run_day:
        period = period_for(s["frequency"], run_day, _basis(s))
        filters = {**filters, **period_filters(s["frequency"], run_day, _basis(s))}
    label = f" - {period['label']}" if period else ""
    results = []
    for uid in s["recipientUserIds"]:
        u = db_store.users.get(uid)
        if not u or not _user_can_receive(u, s["reportKey"]):
            results.append({"userId": uid, "sent": False, "reason": "no longer authorised"})
            continue
        data = build(u, s["reportKey"], filters)   # each recipient gets their own scope / masking
        res = await send_mail({"to": u.get("email"), "subject": f"Scheduled report: {s['title']}{label}",
                               "html": f"<p>Attached: {s['title']}{label} ({len(data['rows'])} rows, {data['scope'].lower()} scope).</p>",
                               "text": f"Attached: {s['title']}", "attachments": [{"filename": f"{_file_name(s['reportKey'])}_{today_str()}.csv", "content": _csv(data).encode("utf-8"), "contentType": "text/csv"}]})
        results.append({"userId": uid, "email": u.get("email"), "sent": bool(res.get("delivered") or res.get("simulated")), "rows": len(data["rows"])})
    s["lastRunAt"] = now_iso()
    return results


async def run_due_schedules(today: Optional[date] = None) -> dict:
    """Sends every active schedule whose date has come, then moves it to its next date.
    A missed date is sent once (not once per missed period)."""
    today = today or date.today()
    sent = 0
    for s in list(modules_store.reportSchedules.values()):
        if not s.get("active", True):
            continue
        if not s.get("nextRunOn"):    # schedules made before automatic sending
            s["nextRunOn"] = next_run(s["frequency"], date.fromisoformat((s.get("createdAt") or today.isoformat())[:10]), _basis(s)).isoformat()
        due = date.fromisoformat(s["nextRunOn"])
        if due > today:
            continue
        try:
            results = await _run_schedule(s, due)
            s["lastRunResults"] = results
            sent += 1
        except Exception as err:  # noqa: BLE001 - one broken report must not stop the others
            s["lastError"] = str(err)[:300]
            print("[reports] scheduled report failed:", s["_id"], err)
        s["nextRunOn"] = next_run(s["frequency"], today, _basis(s)).isoformat()
        s["nextPeriod"] = period_for(s["frequency"], date.fromisoformat(s["nextRunOn"]), _basis(s))["label"]
    return {"sent": sent}


@router.get("/reports-schedules/cron")
async def schedules_cron(request: Request):
    """Daily Vercel Cron (backend/vercel.json), which sends 'Authorization: Bearer <CRON_SECRET>'."""
    import os
    secret = os.environ.get("CRON_SECRET") or ""
    if not secret or request.headers.get("authorization") != f"Bearer {secret}":
        raise ApiError(401, "Not authorised.")
    return await run_due_schedules()


@router.delete("/reports-schedules/{sid}")
async def stop_schedule(sid: str, user: dict = Depends(require_auth)):
    s = modules_store.reportSchedules.get(sid)
    if not s or (s["ownerUserId"] != user["_id"] and user.get("role") != "SUPER_ADMIN"):
        raise ApiError(404, "Schedule not found.")
    s.update(active=False, stoppedAt=now_iso(), stoppedBy=actor_name(user))
    audit(user, "REPORT_SCHEDULE_STOPPED", "REPORTS", "ReportSchedule", sid, {"report": s["reportKey"]})
    return {"schedule": s}


@router.post("/reports-schedules/{sid}/run")
async def run_schedule(sid: str, user: dict = Depends(require_auth)):
    s = modules_store.reportSchedules.get(sid)
    if not s or (s["ownerUserId"] != user["_id"] and user.get("role") != "SUPER_ADMIN"):
        raise ApiError(404, "Schedule not found.")
    results = await _run_schedule(s)
    audit(user, "SCHEDULED_REPORT_SENT", "REPORTS", "ReportSchedule", sid, {"results": results})
    return {"results": results}


# ------------------------------------------------------------------ audit trail

AUDIT_SCOPES = {
    "SUPER_ADMIN": None, "AUDITORS": None,                                   # all logs
    "ADMIN": ("AUTH", "ADMIN", "SYSTEM", "ONBOARDING", "HELPDESK"),          # system logs
    "ADMIN_1": ("AUTH", "ADMIN", "SYSTEM", "ONBOARDING", "HELPDESK"),
    "ADMIN_2": ("AUTH", "ADMIN", "SYSTEM", "ONBOARDING", "HELPDESK"),
    "HR": ("EMPLOYEE", "LEAVE", "ATTENDANCE", "ONBOARDING", "EXIT", "PERFORMANCE", "RECRUITMENT", "POLICIES", "BENEFITS", "DOCUMENTS"),
    "FINANCE": ("PAYROLL", "FINANCE", "EXPENSES", "ASSETS", "BENEFITS"),
    "ACCOUNTS": ("FINANCE", "EXPENSES", "ASSETS"),
}


@router.get("/audit-logs")
async def audit_logs(module: Optional[str] = None, action: Optional[str] = None, userEmail: Optional[str] = None, entityId: Optional[str] = None,
                     dateFrom: Optional[str] = None, dateTo: Optional[str] = None, limit: int = 500, user: dict = Depends(require_auth)):
    role = user.get("role")
    setting = role_setting("audit_log", role)  # Admin > Roles: NO_ACCESS removes a role, READ_* adds one (all logs)
    if setting == "NO_ACCESS" or (role not in AUDIT_SCOPES and setting is None):
        raise ApiError(403, "Access denied: audit logs are for administrators and auditors.")
    allowed = AUDIT_SCOPES.get(role)  # a role added in Admin > Roles sees all logs
    rows = []
    for l in db_store.auditLogs:
        if allowed is not None and (l.get("module") or "").upper() not in allowed:
            continue
        if module and (l.get("module") or "") != module:
            continue
        if action and action.upper() not in (l.get("action") or ""):
            continue
        if userEmail and userEmail.lower() not in (l.get("userEmail") or "").lower():
            continue
        if entityId and l.get("entityId") != entityId:
            continue
        ts = (l.get("timestamp") or "")[:10]
        if (dateFrom and ts < dateFrom) or (dateTo and ts > dateTo):
            continue
        rows.append(l)
        if len(rows) >= min(max(1, limit), 5000):
            break
    return {"logs": rows, "scope": "ALL" if allowed is None else list(allowed), "immutable": True}


@router.put("/audit-logs/{log_id}")
@router.patch("/audit-logs/{log_id}")
@router.delete("/audit-logs/{log_id}")
@router.delete("/audit-logs")
async def audit_tamper(request: Request, log_id: Optional[str] = None, user: dict = Depends(require_auth)):
    audit(user, "AUDIT_LOG_TAMPER_BLOCKED", "SYSTEM", "AuditLog", log_id or "*", {"method": request.method})
    raise ApiError(403, "Audit logs are immutable: nobody can edit or delete them.")


@router.get("/audit/login-history")
async def login_history(email: Optional[str] = None, success: Optional[bool] = None, user: dict = Depends(require_role(LOG_READERS))):
    rows = [r for r in modules_store.loginHistory.values() if (not email or email.lower() in (r.get("email") or "").lower())
            and (success is None or r["success"] == success)]
    rows.sort(key=lambda r: r["at"], reverse=True)
    return {"history": rows[:1000], "lockouts": [r for r in rows if r["reason"] in ("LOCKED_OUT", "LOCKED")][:200]}


@router.get("/audit/reviews")
async def list_reviews(user: dict = Depends(require_role(module_roles("audit_log", ("SUPER_ADMIN", "AUDITORS"), mode="read")))):
    rows = [v for k, v in modules_store.systemSettings.items() if k.startswith("review_")]
    return {"reviews": sorted(rows, key=lambda r: r["at"], reverse=True)}


@router.post("/audit/reviews")
async def sign_review(request: Request, user: dict = Depends(require_role(fixed("AUDITORS")))):
    """Only Auditors review the audit trail, so nobody reviews their own changes."""
    b = await read_body(request)
    frm, to = js_str(b.get("from") or "")[:10], js_str(b.get("to") or "")[:10]
    try:
        date.fromisoformat(frm)
        date.fromisoformat(to)
    except ValueError:
        raise ApiError(400, "Give the review period (from / to, YYYY-MM-DD).")
    entries = [l for l in db_store.auditLogs if frm <= (l.get("timestamp") or "")[:10] <= to]
    own = [l for l in entries if l.get("userId") == user["_id"] and l.get("action") not in ("REPORT_VIEWED", "USER_LOGIN")]
    rid = f"review_{now_ms()}_{rand_base36(4)}"
    doc = {"_id": rid, "from": frm, "to": to, "entries": len(entries), "findings": js_str(b.get("findings") or ""),
           "reviewer": actor_name(user), "reviewerUserId": user["_id"], "at": now_iso(), "reviewerOwnChanges": len(own)}
    modules_store.systemSettings[rid] = doc
    audit(user, "AUDIT_LOG_REVIEWED", "SYSTEM", "AuditLog", rid, {"from": frm, "to": to, "entries": len(entries)})
    return JSONResponse({"review": doc}, status_code=201)

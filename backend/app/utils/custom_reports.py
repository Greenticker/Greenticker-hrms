"""Custom reports: the user picks a data source, columns, conditions, grouping and sorting.

A saved report holds only these choices, never data. It is worked out again each time for whoever
opens it, from the people that person may see. Salary and personal fields are offered only to the
roles that may see them, and a shared report that uses one is hidden from everybody else, so a
condition or a total cannot give away a figure the column itself would hide."""

import re
from datetime import date, timedelta
from typing import Optional

from app.errors import ApiError
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, num, today_str
from app.auth.role_sets import module_roles

ALL_SCOPE = ("HR", "AUDITORS", "SUPER_ADMIN", "ADMIN")
INACTIVE = ("EXITED", "TERMINATED", "INACTIVE")
SALARY_ROLES = module_roles("payroll", ("HR", "FINANCE", "AUDITORS"), mode="read")
PII_ROLES = module_roles("core_hr", ("HR", "FINANCE", "AUDITORS"), mode="read", grant=False)

MAX_COLUMNS, MAX_FILTERS, MAX_MONTHS = 30, 20, 12
PERIODS = ("THIS_MONTH", "LAST_MONTH", "LAST_3_MONTHS", "THIS_FY", "LAST_FY", "CUSTOM")
OPS = {
    "choice": ("is", "not", "empty", "filled"),
    "text": ("contains", "is", "not", "empty", "filled"),
    "number": ("gte", "lte", "is", "empty", "filled"),
    "money": ("gte", "lte", "is", "empty", "filled"),
    "date": ("gte", "lte", "is", "empty", "filled"),
    "month": ("gte", "lte", "is"),
}
NUMERIC = ("number", "money")


def _words(v) -> str:
    """FULL_TIME -> Full time"""
    t = js_str(v or "").replace("_", " ").strip()
    return t[:1].upper() + t[1:].lower() if t.isupper() else t


def _day(v) -> str:
    return js_str(v or "")[:10]


def _years_since(v) -> Optional[float]:
    try:
        return round((date.fromisoformat(today_str()) - date.fromisoformat(_day(v))).days / 365.25, 1)
    except ValueError:
        return None


def _address(e: dict, part: str) -> str:
    return (e.get("currentAddress") or {}).get(part) or ""


def _manager(e: dict) -> str:
    m = db_store.employees.get(e.get("reportingManagerId") or "")
    return f"{m.get('firstName')} {m.get('lastName')}" if m else ""


def _leave_type(r: dict) -> str:
    from app.routes.leave import _type
    try:
        return _type(r.get("leaveType"))["name"]
    except ApiError:
        return _words(r.get("leaveType"))


def _claim_status(c: dict) -> str:
    from app.routes.finance import _claim_status as status
    return _words(status(c))


class F:
    """One field: how to read it from (employee, record), and who may see it."""

    def __init__(self, key, label, kind, get, needs: str = "", group: str = ""):
        self.key, self.label, self.kind, self.get, self.needs, self.group = key, label, kind, get, needs, group


def _e(key, label, kind, prop=None, needs="", words=False):
    prop = prop or key

    def get(e, r):
        v = e.get(prop)
        return _words(v) if words else _day(v) if kind == "date" else v
    return F(key, label, kind, get, needs)


def _r(key, label, kind, prop=None, words=False):
    prop = prop or key

    def get(e, r):
        v = r.get(prop)
        return _words(v) if words else _day(v) if kind == "date" else v
    return F(key, label, kind, get)


# on every source, so any report can be split by department, location and so on
WHO = [
    F("employeeCode", "Employee code", "text", lambda e, r: e.get("employeeCode") or r.get("employeeCode")),
    F("name", "Employee name", "text", lambda e, r: f"{e.get('firstName') or ''} {e.get('lastName') or ''}".strip() or r.get("employeeName")),
    F("department", "Department", "choice", lambda e, r: e.get("department") or r.get("department")),
    _e("subdepartment", "Sub-department", "choice"),
    F("designation", "Designation", "choice", lambda e, r: e.get("designation") or r.get("designation")),
    _e("grade", "Grade", "choice"),
    _e("location", "Work location", "choice"),
    F("manager", "Reporting manager", "choice", lambda e, r: _manager(e)),
    _e("employmentType", "Employment type", "choice", words=True),
    _e("employeeStatus", "Employee status", "choice", "status", words=True),
    F("employed", "Currently employed", "choice", lambda e, r: ("No" if (e.get("status") or "ACTIVE") in INACTIVE else "Yes") if e else ""),
    _e("gender", "Gender", "choice", words=True),
    _e("joiningDate", "Joining date", "date"),
]
EMPLOYEE_ONLY = [
    F("service", "Years of service", "number", lambda e, r: _years_since(e.get("joiningDate"))),
    _e("probationEndDate", "Probation end date", "date"),
    F("lastWorkingDay", "Last working day", "date", lambda e, r: _day(e.get("exitedOn") or e.get("lastWorkingDay"))),
    _e("shift", "Shift", "choice"),
    _e("workEmail", "Work email", "text"),
    _e("annualSalary", "Annual CTC", "money", needs="salary"),
    F("monthlySalary", "Monthly CTC", "money", lambda e, r: round(float(e["annualSalary"]) / 12, 2) if e.get("annualSalary") else None, "salary"),
    _e("phone", "Phone", "text", needs="personal"),
    _e("personalEmail", "Personal email", "text", needs="personal"),
    _e("dob", "Date of birth", "date", needs="personal"),
    F("age", "Age", "number", lambda e, r: _years_since(e.get("dob")), "personal"),
    _e("bloodGroup", "Blood group", "choice", needs="personal"),
    F("city", "Home city", "choice", lambda e, r: _address(e, "city"), "personal"),
    F("state", "Home state", "choice", lambda e, r: _address(e, "state"), "personal"),
    F("emergencyContact", "Emergency contact", "text", lambda e, r: " ".join(filter(None, ((e.get("emergencyContact") or {}).get(k) for k in ("name", "phone")))), "personal"),
    F("pan", "PAN", "text", lambda e, r: (e.get("statutory") or {}).get("panNumber") or (e.get("statutory") or {}).get("panMasked"), "personal"),
    F("uan", "UAN", "text", lambda e, r: (e.get("statutory") or {}).get("uanNumber") or (e.get("statutory") or {}).get("uanMasked"), "personal"),
    F("bankName", "Bank", "choice", lambda e, r: (e.get("bankInfo") or {}).get("bankName"), "personal"),
    F("bankAccount", "Bank account number", "text", lambda e, r: (e.get("bankInfo") or {}).get("accountNumber") or (e.get("bankInfo") or {}).get("accountNumberMasked"), "personal"),
    F("ifsc", "IFSC", "text", lambda e, r: (e.get("bankInfo") or {}).get("ifsc"), "personal"),
]


def _months(frm: str, to: str) -> list:
    out, y, m = [], int(frm[:4]), int(frm[5:7])
    while f"{y}-{m:02d}" <= to[:7]:
        out.append(f"{y}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def _attendance_rows(people: dict, frm: str, to: str) -> list:
    from app.routes.attendance_mgmt import summarise
    months = _months(frm, min(to, today_str()))
    if len(months) > MAX_MONTHS:
        raise ApiError(400, f"An attendance report can cover up to {MAX_MONTHS} months. Choose a shorter period.")
    rows = [summarise(e, m) for e in people.values() for m in months]
    return [r for r in rows if r["workingDays"]]          # skips months before joining or after leaving


def _dated(store: str, prop: str):
    return lambda people, frm, to: [r for r in getattr(modules_store, store).values() if frm <= _day(r.get(prop)) <= to]


def _asset_rows(people: dict, frm: str, to: str) -> list:
    from app.routes.assets import _norm
    return [_norm(a) for a in modules_store.assets.values()]


SOURCES = {
    "employees": {
        "label": "Employees", "rows": "one row per employee", "period": None,
        "roles": ALL_SCOPE + ("ADMIN_1", "ADMIN_2", "FINANCE", "TEAM"),
        "fields": EMPLOYEE_ONLY, "load": lambda people, frm, to: [{"employeeId": i} for i in people],
        "start": ["employeeCode", "name", "department", "designation", "joiningDate"],
    },
    "attendance": {
        "label": "Attendance", "rows": "one row per employee per month", "period": "Months",
        "roles": ALL_SCOPE + ("ADMIN_1", "FINANCE", "TEAM"), "load": _attendance_rows,
        "fields": [
            _r("month", "Month", "month"), _r("workingDays", "Working days", "number"), _r("presentDays", "Present days", "number"),
            _r("leaveDays", "Leave days", "number"), _r("halfDays", "Half days", "number"), _r("absentDays", "Absent days", "number"),
            _r("lateMarks", "Late marks", "number"), _r("lopDays", "Loss of pay days", "number"), _r("overtimeHours", "Approved overtime hours", "number", "approvedOvertimeHours"),
        ],
        "start": ["employeeCode", "name", "month", "presentDays", "leaveDays", "absentDays"],
    },
    "leave": {
        "label": "Leave requests", "rows": "one row per request", "period": "Leave starting in",
        "roles": ALL_SCOPE + ("ADMIN_1", "TEAM"), "load": _dated("leaveRequests", "startDate"),
        "fields": [
            F("leaveType", "Leave type", "choice", lambda e, r: _leave_type(r)), _r("startDate", "Start date", "date"), _r("endDate", "End date", "date"),
            F("days", "Days", "number", lambda e, r: r.get("daysCount") or r.get("days") or 0), _r("lopLeaveDays", "Loss of pay days", "number", "lopDays"),
            _r("leaveStatus", "Request status", "choice", "status", words=True), _r("reason", "Reason", "text"),
            _r("appliedAt", "Applied on", "date"), _r("reviewedBy", "Reviewed by", "text"),
        ],
        "start": ["employeeCode", "name", "leaveType", "startDate", "endDate", "days", "leaveStatus"],
    },
    "payroll": {
        "label": "Payroll", "rows": "one row per approved payslip", "period": "Pay months",
        "roles": ("HR", "FINANCE", "AUDITORS"),
        "load": lambda people, frm, to: [p for p in modules_store.payslips.values()
                                         if p.get("status") in ("APPROVED", "PAID") and frm[:7] <= (p.get("month") or "") <= to[:7]],
        "fields": [
            _r("month", "Pay month", "month"), _r("workedDays", "Paid days", "number"), _r("lopDays", "Loss of pay days", "number"),
            _r("basicSalary", "Basic", "money"), _r("hra", "HRA", "money"), _r("specialAllowance", "Special allowance", "money"),
            _r("conveyanceAllowance", "Conveyance", "money"), _r("lta", "LTA", "money"), _r("educationAllowance", "Education allowance", "money"),
            _r("performanceBonus", "Variable pay", "money"), _r("grossSalary", "Gross salary", "money"),
            _r("providentFund", "Employee PF", "money"), _r("esic", "Employee ESIC", "money"), _r("professionalTax", "Profession tax", "money"),
            _r("tds", "TDS", "money"), _r("totalDeductions", "Total deductions", "money"), _r("netSalary", "Net salary", "money"),
            F("employerCost", "Employer contributions", "money", lambda e, r: round(sum(c.get("amount") or 0 for c in r.get("employerContributions") or []), 2)),
            _r("payStatus", "Payslip status", "choice", "status", words=True),
        ],
        "start": ["employeeCode", "name", "month", "grossSalary", "totalDeductions", "netSalary"],
    },
    "expenses": {
        "label": "Expense claims", "rows": "one row per claim", "period": "Expense dates",
        "roles": ("FINANCE", "ACCOUNTS", "AUDITORS", "TEAM"), "load": _dated("expenseClaims", "expenseDate"),
        "fields": [
            _r("title", "Claim title", "text"), _r("category", "Category", "choice", words=True), _r("amount", "Amount", "money"),
            _r("expenseDate", "Expense date", "date"), _r("submittedAt", "Submitted on", "date"),
            F("claimStatus", "Claim status", "choice", lambda e, r: _claim_status(r)), _r("reimbursedAt", "Reimbursed on", "date"),
            _r("paymentReference", "Payment reference", "text"),
        ],
        "start": ["employeeCode", "name", "category", "expenseDate", "amount", "claimStatus"],
    },
    "assets": {
        "label": "Assets", "rows": "one row per asset", "period": None,
        "roles": ("ADMIN", "ADMIN_1", "ADMIN_2", "SUPER_ADMIN", "IT", "HR", "FINANCE", "ACCOUNTS", "AUDITORS", "TEAM"), "load": _asset_rows,
        "fields": [
            _r("assetTag", "Asset tag", "text"), _r("assetName", "Asset name", "text", "name"), _r("assetType", "Asset type", "choice", "type", words=True),
            _r("serialNumber", "Serial number", "text"), _r("assetStatus", "Asset status", "choice", "status", words=True), _r("vendor", "Vendor", "choice"),
            _r("purchaseDate", "Purchase date", "date"), _r("cost", "Cost", "money"), _r("bookValue", "Book value", "money"),
            _r("issuedDate", "Issued on", "date"), _r("lastVerifiedAt", "Last verified on", "date"),
        ],
        "start": ["assetTag", "assetName", "assetType", "assetStatus", "name", "department"],
    },
}
# Saved reports follow the Reports & Analytics settings of Admin > Roles
for _src in SOURCES.values():
    _src["roles"] = module_roles("report_analytics", _src["roles"], mode="read")


def _may_see(role: Optional[str], f: F) -> bool:
    return not f.needs or role in (SALARY_ROLES if f.needs == "salary" else PII_ROLES)


def fields_for(role: Optional[str], source: str) -> dict:
    """key -> field, for the fields this role may use."""
    return {f.key: f for f in WHO + SOURCES[source]["fields"] if _may_see(role, f)}


def used_fields(d: dict) -> set:
    return {*d["columns"], *(f["field"] for f in d["filters"]), *([d["groupBy"]] if d["groupBy"] else []), *([d["sortBy"]] if d["sortBy"] not in ("", "count") else [])}


# ------------------------------------------------------------------ period

def _add_months(first: date, by: int) -> date:
    y, m = divmod(first.year * 12 + first.month - 1 + by, 12)
    return date(y, m + 1, 1)


def period_dates(p: dict) -> tuple:
    preset = p.get("preset")
    if preset == "CUSTOM":
        return p["from"], p["to"]
    today = date.fromisoformat(today_str())
    this = today.replace(day=1)
    fy = date(today.year if today.month >= 4 else today.year - 1, 4, 1)
    start, after = {
        "LAST_MONTH": (_add_months(this, -1), this),
        "LAST_3_MONTHS": (_add_months(this, -3), this),
        "THIS_FY": (fy, _add_months(fy, 12)),
        "LAST_FY": (_add_months(fy, -12), fy),
    }.get(preset, (this, _add_months(this, 1)))
    return start.isoformat(), (after - timedelta(days=1)).isoformat()


def clean_period(p, errors: list) -> dict:
    p = p if isinstance(p, dict) else {}
    preset = js_str(p.get("preset") or "THIS_MONTH")
    if preset not in PERIODS:
        errors.append("Choose a period.")
    if preset != "CUSTOM":
        return {"preset": preset}
    try:
        frm, to = (date.fromisoformat(_day(p.get(k))).isoformat() for k in ("from", "to"))
    except ValueError:
        errors.append("Enter both the From and To dates.")
        return {"preset": "CUSTOM"}
    if frm > to:
        errors.append("The From date must be on or before the To date.")
    return {"preset": "CUSTOM", "from": frm, "to": to}


# ------------------------------------------------------------------ definition

def clean_definition(role: Optional[str], b: dict) -> dict:
    """The report choices from the form, checked. Raises one error listing everything that is wrong."""
    source = b.get("source")
    if not isinstance(source, str) or source not in SOURCES:
        raise ApiError(400, "Choose what the report is about.")
    allowed, errors = fields_for(role, source), []

    def ok(key) -> bool:
        return isinstance(key, str) and key in allowed

    raw_cols = b.get("columns") if isinstance(b.get("columns"), list) else []
    if not all(ok(c) for c in raw_cols):
        errors.append("One of the chosen columns is not available for your role.")
    columns = list(dict.fromkeys(c for c in raw_cols if ok(c)))
    group = b.get("groupBy") or ""
    if group and not ok(group):
        errors.append("You cannot group by this field.")
    if not columns and not group:
        errors.append("Choose at least one column.")
    if len(columns) > MAX_COLUMNS:
        errors.append(f"A report can have up to {MAX_COLUMNS} columns.")

    filters = []
    raw_filters = b.get("filters") if isinstance(b.get("filters"), list) else []
    if len(raw_filters) > MAX_FILTERS:
        errors.append(f"A report can have up to {MAX_FILTERS} conditions.")
    for n, f in enumerate(raw_filters[:MAX_FILTERS], 1):
        f = f if isinstance(f, dict) else {}
        if not ok(f.get("field")):
            errors.append(f"Condition {n}: choose a field.")
            continue
        field, op, value = allowed[f["field"]], js_str(f.get("op") or ""), js_str(f.get("value") if f.get("value") is not None else "").strip()
        if op not in OPS[field.kind]:
            errors.append(f"Condition {n} ({field.label}): choose how to compare.")
            continue
        if op in ("empty", "filled"):
            value = ""
        elif not value:
            errors.append(f"Condition {n} ({field.label}): enter a value.")
            continue
        elif field.kind in NUMERIC and num(value.replace(",", "")) is None:
            errors.append(f"Condition {n} ({field.label}): enter a number.")
            continue
        elif field.kind in ("date", "month"):
            try:
                date.fromisoformat(value if field.kind == "date" else f"{value}-01")
            except ValueError:
                errors.append(f"Condition {n} ({field.label}): enter a valid {field.kind}.")
                continue
        filters.append({"field": field.key, "op": op, "value": value})

    sort = b.get("sortBy") or ""
    if sort and not (ok(sort) or (group and sort == "count")):
        errors.append("You cannot sort by this field.")
    if group and sort not in ("", "count", group) and not (ok(sort) and sort in columns and allowed[sort].kind in NUMERIC):
        sort = ""                                          # the sorted column is not in the grouped report
    period = clean_period(b.get("period"), errors) if SOURCES[source]["period"] else None
    if errors:
        raise ApiError(400, "Please correct the report.", errors=errors)
    return {"source": source, "columns": columns, "filters": filters, "groupBy": group, "measure": "avg" if b.get("measure") == "avg" else "sum",
            "sortBy": sort, "sortDir": "desc" if b.get("sortDir") == "desc" else "asc", "period": period}


# ------------------------------------------------------------------ running

def _matches(value, kind: str, op: str, want: str) -> bool:
    blank = value is None or value == ""
    if op == "empty":
        return blank
    if op == "filled":
        return not blank
    if kind in NUMERIC:
        have, need = num(value), num(want.replace(",", ""))
        if blank or have is None:
            return False
        return have >= need if op == "gte" else have <= need if op == "lte" else have == need
    have, need = js_str("" if blank else value).lower(), want.lower()
    if op == "contains":
        return need in have
    if op in ("gte", "lte"):
        return not blank and (have >= need if op == "gte" else have <= need)
    return (have == need) == (op == "is")


def _sorted(rows: list, key, reverse: bool) -> list:
    """Blank values always go last."""
    filled = [r for r in rows if key(r) not in (None, "")]
    blank = [r for r in rows if key(r) in (None, "")]
    return sorted(filled, key=lambda r: v.lower() if isinstance(v := key(r), str) else v, reverse=reverse) + blank


def _records(source: str, people: list, everyone: bool, frm: str, to: str) -> list:
    """(employee, record) pairs the user may see. `everyone`: also records with no employee, such as assets in stock."""
    by_id = {e["_id"]: e for e in people}
    return [(by_id.get(r.get("employeeId")) or {}, r) for r in SOURCES[source]["load"](by_id, frm, to)
            if everyone or r.get("employeeId") in by_id]


def run(role: Optional[str], d: dict, people: list, everyone: bool) -> dict:
    """columns, labels, kinds and rows of the report, for these people."""
    fields = fields_for(role, d["source"])
    frm, to = period_dates(d["period"]) if d["period"] else ("", "")
    pairs = _records(d["source"], people, everyone, frm, to)

    # conditions are joined with "and"; several "is" conditions on one field mean "any of these"
    any_of: dict = {}
    for f in d["filters"]:
        if f["op"] == "is":
            any_of.setdefault(f["field"], []).append(f)
    tests = list(any_of.values()) + [[f] for f in d["filters"] if f["op"] != "is"]
    pairs = [p for p in pairs if all(any(_matches(fields[f["field"]].get(*p), fields[f["field"]].kind, f["op"], f["value"]) for f in t) for t in tests)]

    reverse, group = d["sortDir"] == "desc", d["groupBy"]
    if not group:
        cols = [fields[c] for c in d["columns"]]
        sort = d["sortBy"] or ("employeeCode" if d["source"] != "assets" else "assetTag")
        pairs = _sorted(pairs, lambda p: fields[sort].get(*p), reverse)
        return {"columns": [c.key for c in cols], "labels": {c.key: c.label for c in cols}, "kinds": {c.key: c.kind for c in cols},
                "rows": [{c.key: c.get(*p) for c in cols} for p in pairs], "from": frm, "to": to}

    g = fields[group]
    by_month = g.kind == "date"                            # one group per day is rarely useful
    sums = [fields[c] for c in d["columns"] if c != group and fields[c].kind in NUMERIC]
    buckets: dict = {}
    for p in pairs:
        v = g.get(*p)
        v = "" if v is None else v
        buckets.setdefault(v[:7] if by_month else v, []).append(p)
    rows = []
    for v, members in buckets.items():
        row = {group: v, "count": len(members)}
        for c in sums:
            values = [x for x in (num(c.get(*p)) for p in members) if x is not None]
            total = sum(values)
            row[c.key] = round(total / len(values), 2) if d["measure"] == "avg" and values else None if d["measure"] == "avg" else round(total, 2)
        rows.append(row)
    sort = d["sortBy"] or group
    rows = _sorted(rows, lambda r: r[sort], reverse)
    for r in rows:
        r[group] = "Not set" if r[group] == "" else r[group]
    label = "Average" if d["measure"] == "avg" else "Total"
    return {"columns": [group, "count", *(c.key for c in sums)],
            "labels": {group: f"{g.label} (month)" if by_month else g.label, "count": "Count", **{c.key: f"{label} {c.label[:1].lower() + c.label[1:] if not c.label[:2].isupper() else c.label}" for c in sums}},
            "kinds": {group: "month" if by_month else g.kind, "count": "number", **{c.key: c.kind for c in sums}},
            "rows": rows, "from": frm, "to": to}


def source_view(role: Optional[str], key: str, people: list, everyone: bool) -> dict:
    """What the report builder needs to know about a data source."""
    s = SOURCES[key]
    allowed = fields_for(role, key)
    who = {f.key for f in WHO}
    # attendance is worked out per month, so its lists of values come from the employees alone
    pairs = [(e, {}) for e in people] if key == "attendance" else _records(key, people, everyone, "0000-01-01", "9999-12-31")

    def view(f: F) -> dict:
        out = {"key": f.key, "label": f.label, "kind": f.kind, "ops": OPS[f.kind], "employee": f.key in who and key != "employees"}
        if f.kind == "choice":
            out["choices"] = sorted({js_str(v) for v in (f.get(*p) for p in pairs) if v not in (None, "")}, key=str.lower)
        return out
    order = list(allowed.values())
    if key != "employees":                                 # the source's own fields first
        order = [f for f in order if f.key not in who] + [f for f in order if f.key in who]
    return {"key": key, "label": s["label"], "rows": s["rows"], "period": s["period"], "start": s["start"], "fields": [view(f) for f in order]}


def csv_cell(v):
    """Text typed by employees must not run as a formula when the file is opened in Excel."""
    if isinstance(v, str) and v[:1] in "=+-@" and v and not re.fullmatch(r"[+\-]?[\d\s().\-]+", v):
        return "'" + v
    return v

"""
Scheduled (recurring) pay inputs: a deduction, payment or statutory override that repeats every
month for one employee, from a start month until a "till" month (or until it is stopped).
Single months can be overridden: a different amount, or skipped.

A schedule does not touch payslips. For every payroll month that is not locked, it keeps one
ordinary pay input row (source SCHEDULE, sourceId "sched:<id>:<YYYY-MM>") in step with the
schedule, so the payroll engine, the pay inputs screen and full & final settlement all see it
like any other input. Locked months are never changed; their rows are the record of what was paid.
"""
from typing import Optional

from app.utils.jsutil import now_iso

# Kinds a schedule may repeat: deductions, regular payments and statutory overrides.
SCHEDULE_KINDS = (
    "OTHER_DEDUCTION", "RECOVERY", "LOAN_EMI", "INSURANCE_PREMIUM", "NOTICE_BUYOUT",
    "ADHOC_PAYMENT", "REIMBURSEMENT", "VARIABLE_PAY",
    "PT_OVERRIDE", "ESI_OVERRIDE", "TDS_OVERRIDE", "LWF_OVERRIDE",
)
OVERRIDE_KINDS = ("PT_OVERRIDE", "ESI_OVERRIDE", "TDS_OVERRIDE", "LWF_OVERRIDE")  # 0 is a valid amount (waives it)
MAX_MONTHS = 120


def shift(month: str, n: int) -> str:
    y, m = int(month[:4]), int(month[5:7]) - 1 + n
    return f"{y + m // 12}-{m % 12 + 1:02d}"


def months_between(start: str, end: str) -> list:
    out, m = [], start
    while m <= end and len(out) <= MAX_MONTHS:
        out.append(m)
        m = shift(m, 1)
    return out


def last_month(s: dict) -> Optional[str]:
    """The last month the schedule runs: its till month, or the month before it was stopped."""
    ends = [m for m in (s.get("endMonth"), shift(s["stoppedFrom"], -1) if s.get("stoppedFrom") else None) if m]
    return min(ends) if ends else None


def amount_for(s: dict, month: str) -> Optional[float]:
    """What the schedule puts into `month`, or None when it does not apply (outside the period, skipped)."""
    if month < s["startMonth"]:
        return None
    end = last_month(s)
    if end and month > end:
        return None
    o = (s.get("overrides") or {}).get(month)
    if o:
        return None if o.get("skip") else float(o.get("amount") or 0)
    return float(s.get("amount") or 0)


def source_id(s: dict, month: str) -> str:
    return f"sched:{s['_id']}:{month}"


def _sync_one(s: dict, month: str) -> None:
    from app.stores.modules_store import modules_store
    from app.utils.workflow import add_payroll_input
    sid = source_id(s, month)
    amt = amount_for(s, month)
    if amt is None:
        for row in modules_store.payrollInputs.values():
            if row.get("sourceId") == sid and row.get("status") == "OPEN":
                row.update(status="CANCELLED", updatedAt=now_iso())
        return
    label = s.get("label") or None
    note = ((s.get("overrides") or {}).get(month) or {}).get("note")
    text = f"{label or ''}{' - ' if label and note else ''}{note or ''}".strip()
    row = add_payroll_input(s["employeeId"], month, s["kind"], amount=amt, source="SCHEDULE", source_id=sid, label=text or None, by=None)
    row.update(label=text or row.get("label"), scheduleId=s["_id"])


def sync_schedules(month: str, employee_id: Optional[str] = None) -> None:
    """Brings the month's scheduled rows in line with the schedules (all, or one employee's). Locked months are left alone."""
    from app.stores.modules_store import modules_store
    from app.utils.workflow import payroll_month_locked
    if payroll_month_locked(month):
        return
    for s in list((modules_store.paySchedules or {}).values()):
        if employee_id and s.get("employeeId") != employee_id:
            continue
        _sync_one(s, month)


def resync_open_months(s: dict) -> None:
    """After a schedule changes: every unlocked month that has (or should have) a row is brought in line."""
    from app.stores.modules_store import modules_store
    from app.utils.workflow import payroll_month_locked
    prefix = f"sched:{s['_id']}:"
    months = {r["sourceId"][len(prefix):] for r in modules_store.payrollInputs.values() if (r.get("sourceId") or "").startswith(prefix)}
    end = last_month(s) or shift(s["startMonth"], 23)
    months |= set(months_between(s["startMonth"], end))
    for m in sorted(months):
        if not payroll_month_locked(m):
            _sync_one(s, m)


def progress(s: dict) -> dict:
    """Months already paid (payroll approved), what was paid, and what is still planned."""
    from app.stores.modules_store import modules_store
    from app.utils.workflow import payroll_month_locked
    prefix = f"sched:{s['_id']}:"
    done = sorted((r for r in modules_store.payrollInputs.values()
                   if (r.get("sourceId") or "").startswith(prefix) and r.get("status") == "PROCESSED"), key=lambda r: r["month"])
    end = last_month(s)
    plan = []
    if end:
        for m in months_between(s["startMonth"], end):
            amt = amount_for(s, m)
            plan.append({"month": m, "amount": amt, "locked": payroll_month_locked(m),
                         "paid": any(r["month"] == m for r in done)})
    upcoming = [p for p in plan if not p["locked"] and p["amount"] is not None]
    next_month = upcoming[0]["month"] if upcoming else None
    if not end and s.get("status") == "ACTIVE":
        from datetime import date
        today = date.today().strftime("%Y-%m")
        m = max(s["startMonth"], today)
        while payroll_month_locked(m) or amount_for(s, m) is None:
            m = shift(m, 1)
            if m > shift(today, 36):
                m = None
                break
        next_month = m
    return {
        "monthsPaid": len(done),
        "amountPaid": round(sum(float(r.get("amount") or 0) for r in done), 2),
        "monthsPlanned": len([p for p in plan if p["amount"] is not None]) if end else None,
        "amountPlanned": round(sum(p["amount"] for p in plan if p["amount"] is not None), 2) if end else None,
        "nextMonth": next_month,
        "nextAmount": amount_for(s, next_month) if next_month else None,
    }

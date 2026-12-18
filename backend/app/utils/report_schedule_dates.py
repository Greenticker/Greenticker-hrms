"""
When a scheduled report is sent, and which period it covers.

  DAILY      every day, covering the day before
  WEEKLY     every Monday, covering the week before
  MONTHLY    on the 1st, covering the month before
  QUARTERLY  on 1 January, April, July and October, covering the quarter just ended
             (April-June is Q1 of the financial year)
  YEARLY     on 1 April for the financial year just ended (basis FY, the default),
             or on 1 January for the calendar year just ended (basis CALENDAR)
"""
from datetime import date, timedelta

FREQUENCIES = ("DAILY", "WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY")
YEAR_BASES = ("FY", "CALENDAR")


def _first(y: int, m: int) -> date:
    return date(y + (m - 1) // 12, (m - 1) % 12 + 1, 1)


def next_run(freq: str, after: date, basis: str = "FY") -> date:
    """The first send date strictly after `after`."""
    if freq == "DAILY":
        return after + timedelta(days=1)
    if freq == "WEEKLY":
        return after + timedelta(days=7 - after.weekday())          # next Monday
    if freq == "MONTHLY":
        return _first(after.year, after.month + 1)
    if freq == "QUARTERLY":
        m = after.month + 1
        while (m - 1) % 3:
            m += 1
        return _first(after.year, m)
    start_month = 4 if basis == "FY" else 1
    d = date(after.year, start_month, 1)
    return d if d > after else date(after.year + 1, start_month, 1)


def period_for(freq: str, run_day: date, basis: str = "FY") -> dict:
    """The period a run on `run_day` reports on: {from, to, label, fy?}."""
    end = run_day - timedelta(days=1)
    if freq == "DAILY":
        start = end
    elif freq == "WEEKLY":
        start = end - timedelta(days=6)
    elif freq == "MONTHLY":
        start = end.replace(day=1)
    elif freq == "QUARTERLY":
        start = _first(end.year, end.month - 2)
    else:
        start = date(end.year - 1, 4, 1) if basis == "FY" and end.month < 4 else date(end.year, 4, 1) if basis == "FY" else date(end.year, 1, 1)
    out = {"from": start.isoformat(), "to": end.isoformat()}
    fy_start = start.year if start.month >= 4 else start.year - 1
    fy = f"{fy_start}-{str(fy_start + 1)[-2:]}"
    if freq == "QUARTERLY":
        q = (start.month - 4) % 12 // 3 + 1
        out["label"] = f"Q{q} FY {fy} ({start.strftime('%b')}-{end.strftime('%b %Y')})"
        out["fy"] = fy
    elif freq == "YEARLY":
        out["label"] = f"FY {fy}" if basis == "FY" else f"Calendar year {start.year}"
        if basis == "FY":
            out["fy"] = fy
    elif freq == "MONTHLY":
        out["label"] = start.strftime("%B %Y")
    elif freq == "WEEKLY":
        out["label"] = f"Week of {start.strftime('%d %b %Y')}"
    else:
        out["label"] = start.strftime("%d %b %Y")
    return out


def period_filters(freq: str, run_day: date, basis: str = "FY") -> dict:
    """Report filters for that period: a date range (also for custom reports), the financial year,
    and the last month of the period for the month-based reports."""
    p = period_for(freq, run_day, basis)
    out = {"from": p["from"], "to": p["to"], "preset": "CUSTOM", "month": p["to"][:7]}
    if p.get("fy"):
        out["fy"] = p["fy"]
    return out

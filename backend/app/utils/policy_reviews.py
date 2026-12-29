"""
Yearly policy review. Every published policy is reviewed once a year: the review falls due one
year after it was published or last reviewed. HR gets a reminder (in-app and by e-mail) a week
before the due date and again the day before. Marking a policy reviewed, or publishing a new
version, starts the next year.

Reminders run from the background loop on a long-running server and from Vercel Cron
(/api/policies/review-reminders/cron, see vercel.json) in production.
"""
import os
from datetime import date, datetime
from typing import Optional

from app.utils.jsutil import OFFICE_TZ, now_iso

REVIEW_EVERY_MONTHS = 12
REMINDERS = (("WEEK", 7), ("DAY", 1))   # kind, days before the due date
DUE_SOON_DAYS = 30


def _date(value) -> Optional[date]:
    """A date, or the office-time day of a UTC timestamp (a review marked at 01:00 IST is that day, not the day before)."""
    text = str(value or "")
    try:
        if len(text) > 10 and "T" in text:
            stamp = datetime.fromisoformat(text.replace("Z", "+00:00"))
            if stamp.tzinfo:
                return stamp.astimezone(OFFICE_TZ).date()
        return date.fromisoformat(text[:10])
    except ValueError:
        return None


def _office_today() -> date:
    return datetime.now(OFFICE_TZ).date()


def add_months(d: date, months: int) -> date:
    m = d.month - 1 + months
    y, m = d.year + m // 12, m % 12 + 1
    for day in (d.day, 30, 29, 28):
        try:
            return date(y, m, day)
        except ValueError:
            continue
    return date(y, m, 28)


def last_reviewed(p: dict) -> Optional[date]:
    return _date(p.get("lastReviewedAt")) or _date(p.get("publishedAt")) or _date(p.get("effectiveDate")) or _date(p.get("createdAt"))


def next_review(p: dict) -> Optional[date]:
    base = last_reviewed(p)
    return add_months(base, int(p.get("reviewEveryMonths") or REVIEW_EVERY_MONTHS)) if base else None


def review_info(p: dict, today: Optional[date] = None) -> Optional[dict]:
    """Only for published policies: when the yearly review is due and how close it is."""
    if (p.get("status") or "PUBLISHED") not in ("PUBLISHED", "ACTIVE"):
        return None
    due = next_review(p)
    if not due:
        return None
    left = (due - (today or _office_today())).days
    return {"nextReviewDate": due.isoformat(), "lastReviewedAt": (last_reviewed(p) or due).isoformat(), "daysLeft": left,
            "reviewState": "OVERDUE" if left < 0 else "DUE_SOON" if left <= DUE_SOON_DAYS else "OK",
            "reviewEveryMonths": int(p.get("reviewEveryMonths") or REVIEW_EVERY_MONTHS)}


def due_reminders(today: Optional[date] = None) -> list:
    """[(kind, policy, info)] reminders that are due now and not sent yet for this due date.
    The week reminder goes 2-7 days before, the day reminder 1 day before (or later, if a run was missed)."""
    from app.stores.modules_store import modules_store
    out = []
    for p in modules_store.policies.values():
        info = review_info(p, today)
        if not info:
            continue
        left, sent = info["daysLeft"], p.get("reviewReminders") or {}
        for kind, days in REMINDERS:
            key = f"{info['nextReviewDate']}|{kind}"
            window = (1 < left <= days) if kind == "WEEK" else (left <= days and left >= -7)
            if window and key not in sent:
                out.append((kind, p, info))
                break   # one reminder per policy per run
    return out


async def run_review_reminders(today: Optional[date] = None) -> dict:
    """Sends the due reminders: one in-app notice per HR user and one e-mail per HR address, grouped by kind."""
    from app.services.document_alerts import hr_emails
    from app.services.mailer import build_policy_review_email, send_mail
    from app.utils.workflow import notify_roles
    due = due_reminders(today)
    emails = 0
    for kind in ("WEEK", "DAY"):
        group = [(p, info) for k, p, info in due if k == kind]
        if not group:
            continue
        items = [{"title": p.get("title"), "version": p.get("version"), "nextReviewDate": info["nextReviewDate"],
                  "lastReviewed": info["lastReviewedAt"], "daysLeft": info["daysLeft"]} for p, info in group]
        soon = "in a week" if kind == "WEEK" else "tomorrow"
        titles = ", ".join(i["title"] for i in items)
        notify_roles(("HR",), f"Policy review due {soon}", f"Yearly review due {soon}: {titles}.", "POLICY")
        base = (os.environ.get("APP_URL") or "").strip().rstrip("/")
        mail = build_policy_review_email({"when": kind, "policies": items, "url": f"{base}/" if base else None})
        for to in hr_emails():
            try:
                result = await send_mail({"to": to, **mail})
                emails += 1 if (result or {}).get("delivered") or (result or {}).get("simulated") else 0
            except Exception as err:  # noqa: BLE001 - a mail failure must not stop the other reminders
                print("[policies] review reminder mail failed:", err)
        for p, info in group:
            p.setdefault("reviewReminders", {})[f"{info['nextReviewDate']}|{kind}"] = now_iso()
    return {"reminders": len(due), "emails": emails}

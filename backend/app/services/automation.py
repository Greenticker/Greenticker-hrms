"""
Autopilot: the repetitive HR / payroll work the HRMS does by itself.

Every automation has its own switch (Admin > Autopilot) and they all start OFF, so turning the
feature on never surprises anyone with emails or new records. One daily run (Vercel Cron calls
/api/automation/cron every hour; long-running servers run it in the background) does the scheduled
jobs; each job remembers what it already did ("sent" keys), so running it again the same day does
nothing twice. Event automations (an offer accepted, an exit approved, an employee hired) are
called from those routes.

Nothing here decides on a person's behalf: approvals still need a person, payroll is only
prepared (Finance approves it), settlements are prepared (Finance pays them) and letters are
drafted (HR issues them).
"""

import asyncio
import json
import os
import re
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from app.errors import ApiError
from app.routes.common import audit
from app.services.mailer import _shell, esc, send_mail
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import OFFICE_TZ, js_str, now_iso, now_ms, rand_base36, today_str
from app.utils.workflow import employee_name, notify_user

SYSTEM = {"_id": "system", "email": "system", "role": "SYSTEM", "firstName": "Autopilot", "lastName": ""}
ACTIVE_OUT = ("TERMINATED", "INACTIVE", "EXITED", "RESIGNED")
OWNERS = ("ADMIN",)
MAX_AGE_DAYS = 60          # approvals older than this are left alone (old data, not today's work)
DIGEST_HOUR = 8            # daily emails go out from 08:00 office time

# ------------------------------------------------------------------ settings

JOBS = [
    {"key": "approvalReminders", "group": "Approvals", "label": "Remind and escalate pending approvals",
     "description": "Reminds the approver when a request has waited too long, then tells the next level (their manager, and HR / admins who can step in).",
     "fields": [{"key": "remindAfterDays", "label": "Remind after (days)", "type": "number", "min": 1, "max": 30},
                {"key": "escalateAfterDays", "label": "Escalate after (days)", "type": "number", "min": 2, "max": 60}],
     "defaults": {"remindAfterDays": 2, "escalateAfterDays": 4}},
    {"key": "dailyDigest", "group": "Approvals", "label": "Daily approvals digest",
     "description": "One morning email to each approver: \"You have 6 approvals\", with what is waiting and for how long, plus their open joiner / leaver tasks.",
     "fields": [], "defaults": {}},
    {"key": "emailApprovals", "group": "Approvals", "label": "Approve from email",
     "description": "Reminder, digest and new-request emails get Approve / Reject buttons. Each link works once, only for that approver, only while the request is still at that stage. Payroll runs, journals and role changes are never approvable from email.",
     "fields": [{"key": "hours", "label": "Links expire after (hours)", "type": "number", "min": 4, "max": 168}],
     "defaults": {"hours": 72}},
    {"key": "helpdeskSla", "group": "Approvals", "label": "Help desk response targets",
     "description": "Checks open tickets every hour and escalates the ones past their response target (targets are set in Help Desk settings).",
     "fields": [], "defaults": {}},
    {"key": "payrollAutopilot", "group": "Payroll & compliance", "label": "Payroll autopilot",
     "description": "On the chosen day: finalises the previous month's attendance (loss-of-pay days), pulls in approved claims, arrears and revisions, prepares that month's payroll for approval and runs the anomaly check. Finance still approves and pays.",
     "fields": [{"key": "prepareDay", "label": "Prepare on day of month", "type": "number", "min": 1, "max": 28},
                {"key": "finaliseAttendance", "label": "Finalise attendance first", "type": "bool"}],
     "defaults": {"prepareDay": 1, "finaliseAttendance": True}},
    {"key": "compliance", "group": "Payroll & compliance", "label": "Compliance calendar reminders",
     "description": "Reminds payroll before and on the due dates of TDS (challan 281), PF, ESI, professional tax, LWF, Form 24Q and Form 16, and when they are overdue. After salaries are paid, it reminds to deposit the TDS.",
     "fields": [{"key": "remindDaysBefore", "label": "Remind days before", "type": "number", "min": 1, "max": 15},
                {"key": "statutoryDueDay", "label": "PF, ESI and PT due on day (of next month)", "type": "number", "min": 1, "max": 31},
                {"key": "tdsDueDay", "label": "TDS payment due on day (of next month)", "type": "number", "min": 1, "max": 31}],
     "defaults": {"remindDaysBefore": 3, "statutoryDueDay": 15, "tdsDueDay": 7}},
    {"key": "joinerAutopilot", "group": "Joiners & leavers", "label": "Onboarding on offer acceptance",
     "description": "When HR records an accepted offer: creates the employee and sends the onboarding invite, raises the laptop request and the email / accounts ticket for IT, creates the day-1 tasks for HR, IT and the manager, and sends a welcome email before the joining date.",
     "fields": [{"key": "autoCreateEmployee", "label": "Create the employee automatically", "type": "bool"},
                {"key": "laptop", "label": "Raise a laptop request", "type": "bool"},
                {"key": "itAccounts", "label": "Raise an email / accounts ticket", "type": "bool"},
                {"key": "welcomeDaysBefore", "label": "Welcome email days before joining", "type": "number", "min": 0, "max": 15}],
     "defaults": {"autoCreateEmployee": True, "laptop": True, "itAccounts": True, "welcomeDaysBefore": 3}},
    {"key": "exitAutopilot", "group": "Joiners & leavers", "label": "Exit autopilot",
     "description": "When an exit gets final approval: prepares the Full & Final settlement for Finance to check and pay, raises the access-removal ticket for the last working day and creates the leaver tasks. After the settlement, drafts the experience and relieving letters for HR to issue.",
     "fields": [{"key": "prepareSettlement", "label": "Prepare the F&F settlement", "type": "bool"},
                {"key": "accessRemoval", "label": "Raise the access-removal ticket", "type": "bool"},
                {"key": "experienceLetter", "label": "Draft experience and relieving letters", "type": "bool"}],
     "defaults": {"prepareSettlement": True, "accessRemoval": True, "experienceLetter": True}},
    {"key": "eventLetters", "group": "Letters & messages", "label": "Confirmation and increment letters",
     "description": "Drafts the confirmation letter before probation ends (and tells HR and the manager to review it), and the increment letter after a salary revision is approved. HR checks and issues every letter.",
     "fields": [{"key": "confirmationDaysBefore", "label": "Confirmation letter days before probation ends", "type": "number", "min": 0, "max": 30},
                {"key": "increment", "label": "Increment letters", "type": "bool"}],
     "defaults": {"confirmationDaysBefore": 7, "increment": True}},
    {"key": "celebrations", "group": "Letters & messages", "label": "Birthday and work-anniversary messages",
     "description": "A wish by email on the day, and a note to the person's team.",
     "fields": [{"key": "birthdays", "label": "Birthdays", "type": "bool"}, {"key": "anniversaries", "label": "Work anniversaries", "type": "bool"},
                {"key": "tellTeam", "label": "Tell the team", "type": "bool"}],
     "defaults": {"birthdays": True, "anniversaries": True, "tellTeam": True}},
    {"key": "expiryReminders", "group": "Records", "label": "Expiry reminders",
     "description": "Passports, visas, certificates and other documents with an expiry date, and the group insurance policy: reminders to the employee and HR before they expire.",
     "fields": [{"key": "firstDays", "label": "First reminder (days before)", "type": "number", "min": 7, "max": 120},
                {"key": "secondDays", "label": "Second reminder (days before)", "type": "number", "min": 1, "max": 30}],
     "defaults": {"firstDays": 30, "secondDays": 7}},
    {"key": "dataQuality", "group": "Records", "label": "Weekly data-quality check",
     "description": "Every week, emails HR the employees missing PAN, bank details or UAN, and records that share a PAN, Aadhaar, bank account, email or mobile number.",
     "fields": [{"key": "weekday", "label": "Day", "type": "select",
                 "options": [["0", "Monday"], ["1", "Tuesday"], ["2", "Wednesday"], ["3", "Thursday"], ["4", "Friday"]]}],
     "defaults": {"weekday": "0"}},
    {"key": "policyChasers", "group": "Records", "label": "Policy acknowledgement chasers",
     "description": "Reminds employees who have not acknowledged a mandatory policy, then tells their manager.",
     "fields": [{"key": "everyDays", "label": "Remind every (days)", "type": "number", "min": 1, "max": 30},
                {"key": "maxReminders", "label": "Reminders before telling the manager", "type": "number", "min": 1, "max": 10}],
     "defaults": {"everyDays": 3, "maxReminders": 3}},
    {"key": "missedPunch", "group": "Employees", "label": "Missed-punch prompts",
     "description": "The morning after a missed check-out or a working day with no attendance (and no leave), the employee gets a prompt with a one-tap regularisation.",
     "fields": [], "defaults": {}},
    {"key": "managerWeekly", "group": "Employees", "label": "Weekly team summary for managers",
     "description": "Every week, each manager gets their team's leave for the week, last week's absences and late marks, probation endings, birthdays and what is waiting for their approval.",
     "fields": [{"key": "weekday", "label": "Day", "type": "select",
                 "options": [["0", "Monday"], ["1", "Tuesday"], ["2", "Wednesday"], ["3", "Thursday"], ["4", "Friday"]]}],
     "defaults": {"weekday": "0"}},
]
JOB_KEYS = [j["key"] for j in JOBS]


def _box() -> dict:
    return modules_store.automation


# Settings that are no longer on the cards (payroll is always prepared for the previous month;
# PF, ESI and PT now share one due day)
RETIRED_SETTINGS = {"payrollAutopilot": ("monthOffset",), "compliance": ("ptDueDay",)}


def settings() -> dict:
    s = _box().setdefault("settings", {"_id": "settings"})
    for j in JOBS:
        cur = s.setdefault(j["key"], {})
        cur.setdefault("enabled", False)
        for old in RETIRED_SETTINGS.get(j["key"], ()):
            cur.pop(old, None)
        for k, v in j["defaults"].items():
            cur.setdefault(k, v)
    return s


def on(key: str) -> Optional[dict]:
    conf = settings().get(key) or {}
    return conf if conf.get("enabled") else None


def state() -> dict:
    st = _box().setdefault("state", {"_id": "state"})
    for k, v in (("sent", {}), ("runs", []), ("compliance", {}), ("usedTokens", {})):
        st.setdefault(k, v)
    return st


def sent(key: str) -> bool:
    return key in state()["sent"]


def mark(key: str, value=None) -> None:
    state()["sent"][key] = value if value is not None else today_str()


def _prune() -> None:
    """Forget 'already done' keys after 400 days and used email-action tokens once they expire."""
    cutoff = (date.fromisoformat(today_str()) - timedelta(days=400)).isoformat()
    st = state()
    for k in [k for k, v in st["sent"].items() if isinstance(v, str) and v < cutoff]:
        st["sent"].pop(k)
    now = datetime.now(timezone.utc).timestamp()
    for k in [k for k, exp in st["usedTokens"].items() if (exp or 0) < now]:
        st["usedTokens"].pop(k)


def remember_urls(app_url: str = "", api_url: str = "") -> None:
    st = state()
    if app_url and st.get("appUrl") != app_url.rstrip("/"):
        st["appUrl"] = app_url.rstrip("/")
    if api_url and st.get("apiUrl") != api_url.rstrip("/"):
        st["apiUrl"] = api_url.rstrip("/")


def remember_request(request) -> None:
    """Learn the app's and the API's public addresses from a real request, for links in emails sent by the cron."""
    try:
        proto = request.headers.get("x-forwarded-proto") or request.url.scheme
        host = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
        origin = request.headers.get("origin") or ""
        remember_urls(origin if origin.startswith("http") else "", f"{proto}://{host}" if host else "")
    except Exception:  # noqa: BLE001
        pass


def approval_buttons_for(user_id: Optional[str], flow, rid: str) -> list:
    user = db_store.users.get(user_id or "")
    stamp = stage_stamp(flow.id, rid) if user else None
    return approval_buttons(user, {"flow": flow, "rid": rid, "stamp": stamp}) if user and stamp else []


def app_url() -> str:
    return (os.environ.get("APP_URL") or "").strip().rstrip("/") or state().get("appUrl") or ""


def api_url() -> str:
    return (os.environ.get("API_URL") or "").strip().rstrip("/") or state().get("apiUrl") or ""


def page(path: str) -> str:
    base = app_url()
    return f"{base}/#{path}" if base else ""


# ------------------------------------------------------------------ dates & people

def _today() -> date:
    return date.fromisoformat(today_str())


def _office_hour() -> int:
    return datetime.now(OFFICE_TZ).hour


def _d(value) -> Optional[date]:
    try:
        return date.fromisoformat(js_str(value or "")[:10])
    except ValueError:
        return None


def _dt(value) -> Optional[datetime]:
    v = js_str(value or "")
    if not v:
        return None
    try:
        if len(v) == 10:
            return datetime.fromisoformat(v).replace(tzinfo=OFFICE_TZ)
        dt = datetime.fromisoformat(v.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _prev_month(m: str) -> str:
    y, mo = int(m[:4]), int(m[5:7])
    return f"{y - 1}-12" if mo == 1 else f"{y}-{mo - 1:02d}"


def _next_month(m: str) -> str:
    y, mo = int(m[:4]), int(m[5:7])
    return f"{y + 1}-01" if mo == 12 else f"{y}-{mo + 1:02d}"


def _day_of(month: str, day: int) -> date:
    first = date.fromisoformat(f"{month}-01")
    last = (date.fromisoformat(f"{_next_month(month)}-01") - timedelta(days=1)).day
    return first.replace(day=min(day, last))


def _month_label(m: str) -> str:
    return date.fromisoformat(f"{m}-01").strftime("%B %Y")


def _active(emp: dict) -> bool:
    return (emp.get("status") or "ACTIVE").upper() not in ACTIVE_OUT


def active_users() -> list:
    return [u for u in db_store.users.values() if u.get("isActive", True) is not False and u.get("role") != "SYSTEM"]


def users_with_roles(roles) -> list:
    return [u for u in active_users() if u.get("role") in roles]


def user_of_employee(emp_id: Optional[str]) -> Optional[dict]:
    if not emp_id:
        return None
    emp = db_store.employees.get(emp_id) or {}
    u = db_store.users.get(emp.get("userId") or "")
    if u and u.get("isActive", True) is not False:
        return u
    return next((u for u in active_users() if u.get("employeeId") == emp_id), None)


def _valid(addr: str) -> bool:
    return bool(re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", addr or ""))


def person(user: Optional[dict] = None, emp: Optional[dict] = None, personal: bool = False) -> Optional[dict]:
    user = user or {}
    emp = emp or db_store.employees.get(user.get("employeeId") or "") or {}
    order = (emp.get("personalEmail"), user.get("email"), emp.get("workEmail")) if personal else (user.get("email"), emp.get("workEmail"), emp.get("personalEmail"))
    addr = next((a.strip() for a in order if a and _valid(a.strip())), "")
    if not addr:
        return None
    name = f"{emp.get('firstName') or user.get('firstName') or ''} {emp.get('lastName') or user.get('lastName') or ''}".strip()
    return {"email": addr, "name": name or "there", "userId": user.get("_id")}


def mail(p: dict, subject: str, intro: str, rows=(), link: str = "", buttons=(), extra_html: str = "", extra_text: str = "") -> dict:
    rows = [(k, v) for k, v in rows if v not in (None, "")]
    table = ("<table cellpadding=\"0\" cellspacing=\"0\" style=\"border-collapse:collapse;width:100%;font-size:13px;margin:12px 0\">"
             + "".join(f'<tr><td style="padding:6px 10px;border:1px solid #e2e8f0;background:#f8fafc;width:190px">{esc(k)}</td>'
                       f'<td style="padding:6px 10px;border:1px solid #e2e8f0">{esc(v)}</td></tr>' for k, v in rows) + "</table>") if rows else ""
    btns = "".join(f'<a href="{esc(url)}" style="display:inline-block;background:{bg};color:#fff;padding:9px 16px;border-radius:6px;'
                   f'text-decoration:none;margin-right:8px">{esc(label)}</a>' for label, url, bg in buttons)
    open_btn = (f'<a href="{esc(link)}" style="display:inline-block;background:#0f172a;color:#fff;padding:9px 16px;'
                f'border-radius:6px;text-decoration:none">Open in the HRMS</a>') if link else ""
    html = _shell(subject, f"<p>Hi {esc(p['name'])},</p><p>{esc(intro)}</p>{table}{extra_html}"
                           + (f"<p>{btns}{open_btn}</p>" if btns or open_btn else ""))
    text = (f"Hi {p['name']},\n\n{intro}\n\n" + "\n".join(f"{k}: {v}" for k, v in rows)
            + "".join(f"\n{label}: {url}" for label, url, _ in buttons) + extra_text + (f"\n\nOpen: {link}" if link else ""))
    return {"to": p["email"], "subject": subject, "html": html, "text": text}


async def deliver(mails: list) -> int:
    ok = 0
    for i in range(0, len(mails), 10):
        results = await asyncio.gather(*(send_mail(m) for m in mails[i:i + 10]), return_exceptions=True)
        ok += sum(1 for r in results if isinstance(r, dict) and (r.get("delivered") or r.get("simulated")))
    return ok


def _hr_users() -> list:
    from app.auth.employee_access import MASTER_WRITE_ROLES
    return users_with_roles(MASTER_WRITE_ROLES)


def _payroll_users() -> list:
    from app.routes.payroll import MAKER
    return users_with_roles(MAKER)


class Run:
    """What one run did: counts per job and the emails to send."""

    def __init__(self, today: date):
        self.today, self.mails, self.counts, self.errors = today, [], {}, {}

    def add(self, job: str, n: int = 1) -> None:
        self.counts[job] = self.counts.get(job, 0) + n

    def email(self, job: str, m: Optional[dict]) -> None:
        if m:
            self.mails.append(m)
            self.add(job + ":emails")


# ------------------------------------------------------------------ 1. approvals: pending list, reminders, escalation, digest

NO_EMAIL_APPROVAL = {"payroll_run", "journal", "gl_mapping", "role_change", "requisition"}


def pending_approvals() -> list:
    """Every request waiting for someone, with who can act and since when."""
    from app.routes.workflow import FLOWS, _can_act
    from app.services.intimations import _named_approvers
    users = active_users()
    out = []
    for f in FLOWS.values():
        try:
            records = f.records()
        except Exception:  # noqa: BLE001 - one broken module never stops the others
            continue
        for rid, raw in records:
            try:
                it = f.view(rid, raw)
            except Exception:  # noqa: BLE001
                continue
            if not it or it.get("state") != "PENDING":
                continue
            stamps = [s for s in [it.get("submittedAt")] + [t.get("at") for t in it.get("timeline") or []] if s]
            since = max((d for d in (_dt(s) for s in stamps) if d), default=None)
            if not since:
                continue
            able = [u for u in users if _can_act(f, u, rid, raw)]
            if not able:
                continue
            named = _named_approvers(f, raw)
            first = [u for u in able if u.get("employeeId") in named] or able
            age = (datetime.now(timezone.utc) - since).days
            out.append({"flow": f, "rid": rid, "raw": raw, "item": it, "since": since, "stamp": since.isoformat()[:19],
                        "age": age, "able": able, "first": first})
    return out


def stage_stamp(flow_id: str, rid: str) -> Optional[str]:
    """The current stage's timestamp of a pending request (None when it is no longer pending)."""
    from app.routes.workflow import FLOWS
    f = FLOWS.get(flow_id)
    if not f:
        return None
    raw = next((r for k, r in f.records() if k == rid), None)
    it = f.view(rid, raw) if raw is not None else None
    if not it or it.get("state") != "PENDING":
        return None
    stamps = [s for s in [it.get("submittedAt")] + [t.get("at") for t in it.get("timeline") or []] if s]
    since = max((d for d in (_dt(s) for s in stamps) if d), default=None)
    return since.isoformat()[:19] if since else None


def approval_buttons(user: dict, p: dict) -> list:
    conf = on("emailApprovals")
    if not conf or p["flow"].id in NO_EMAIL_APPROVAL or not api_url():
        return []
    ids = {a["id"] for a in p["flow"].actions}
    if not {"APPROVE", "REJECT"} <= ids:
        return []
    from app.services.email_actions import make_link
    labels = {a["id"]: a["label"] for a in p["flow"].actions}
    return [(labels["APPROVE"], make_link(user, p["flow"].id, p["rid"], p["stamp"], "APPROVE", conf["hours"]), "#047857"),
            (labels["REJECT"], make_link(user, p["flow"].id, p["rid"], p["stamp"], "REJECT", conf["hours"]), "#b91c1c")]


def _rows(it: dict) -> list:
    emp = f"{it.get('employeeName') or ''} {('(' + it['employeeCode'] + ')') if it.get('employeeCode') else ''}".strip()
    return [("Request", it.get("title")), ("Employee", emp), ("Details", it.get("summary")), ("Status", it.get("statusLabel"))] + \
        [(d["label"], d["value"]) for d in (it.get("details") or [])[:6]]


def _manager_user(user: dict) -> Optional[dict]:
    emp = db_store.employees.get(user.get("employeeId") or "") or {}
    return user_of_employee(emp.get("reportingManagerId"))


def job_approval_reminders(run: Run, conf: dict, pending: list) -> None:
    remind, escalate = int(conf["remindAfterDays"]), max(int(conf["escalateAfterDays"]), int(conf["remindAfterDays"]) + 1)
    for p in pending:
        if p["age"] > MAX_AGE_DAYS or p["age"] < remind:
            continue
        it, f = p["item"], p["flow"]
        base = f"{f.id}|{p['rid']}|{p['stamp']}"
        waiting_with = ", ".join(sorted({f"{u.get('firstName') or ''} {u.get('lastName') or ''}".strip() or u.get("email") for u in p["first"]}))
        if p["age"] >= escalate and not sent("esc|" + base):
            first_ids = {u["_id"] for u in p["first"]}
            up = {u["_id"]: u for u in p["able"] if u["_id"] not in first_ids}
            for u in p["first"]:
                m = _manager_user(u)
                if m and m["_id"] not in first_ids:
                    up.setdefault(m["_id"], m)
            if not up:
                up = {u["_id"]: u for u in users_with_roles(OWNERS) if u["_id"] not in first_ids}
            subject = f"Overdue: {it.get('title')} has waited {p['age']} days"
            for u in up.values():
                can = any(a["_id"] == u["_id"] for a in p["able"])
                intro = (f"{it.get('title')} for {it.get('employeeName') or 'an employee'} has waited {p['age']} days with {waiting_with}. "
                         + ("You can act on it." if can else "Please follow up with them."))
                notify_user(u["_id"], subject, intro, "WORKFLOW")
                pp = person(u)
                if pp:
                    run.email("approvalReminders", mail(pp, subject, intro, _rows(it), page("/workflow"), approval_buttons(u, p) if can else ()))
            for u in p["first"]:
                pp = person(u)
                note = f"{it.get('title')} for {it.get('employeeName') or 'an employee'} has waited {p['age']} days, so it has been escalated."
                notify_user(u["_id"], "Escalated: " + (it.get("title") or "request"), note, "WORKFLOW")
                if pp:
                    run.email("approvalReminders", mail(pp, "Escalated: " + (it.get("title") or "request"), note, _rows(it), page("/workflow"),
                                                        approval_buttons(u, p)))
            mark("esc|" + base)
            mark("rem|" + base)
            run.add("approvalReminders:escalated")
        elif not sent("rem|" + base):
            subject = f"Reminder: {it.get('title')} is waiting for you ({p['age']} days)"
            for u in p["first"]:
                intro = f"{it.get('title')} for {it.get('employeeName') or 'an employee'} has been waiting {p['age']} days for your decision."
                notify_user(u["_id"], subject, intro, "WORKFLOW")
                pp = person(u)
                if pp:
                    run.email("approvalReminders", mail(pp, subject, intro, _rows(it), page("/workflow"), approval_buttons(u, p)))
            mark("rem|" + base)
            run.add("approvalReminders:reminded")


def job_daily_digest(run: Run, conf: dict, pending: list) -> None:
    if _office_hour() < DIGEST_HOUR:
        return
    per: dict = {}
    for p in pending:
        if p["age"] > MAX_AGE_DAYS:
            continue
        for u in p["first"]:
            per.setdefault(u["_id"], {"user": u, "items": [], "tasks": []})["items"].append(p)
    for t in modules_store.autopilotTasks.values():
        if t.get("status") != "OPEN" or (t.get("dueDate") or "9999") > run.today.isoformat():
            continue
        for u in task_owners(t):
            per.setdefault(u["_id"], {"user": u, "items": [], "tasks": []})["tasks"].append(t)
    for uid, d in per.items():
        key = f"digest|{uid}|{run.today}"
        pp = person(d["user"])
        if sent(key) or not pp:
            continue
        items = sorted(d["items"], key=lambda p: -p["age"])
        n, t = len(items), len(d["tasks"])
        subject = " and ".join(x for x in (f"{n} approval{'s' if n != 1 else ''}" if n else "", f"{t} task{'s' if t != 1 else ''}" if t else "") if x)
        subject = f"You have {subject} waiting"
        rows = [(f"{p['item'].get('typeLabel') or p['flow'].label}", f"{p['item'].get('title')} · {p['item'].get('employeeName') or ''} · "
                 f"{'today' if p['age'] == 0 else str(p['age']) + ' day(s)'}") for p in items[:15]]
        rows += [("Task", f"{x['title']} · {x.get('employeeName') or ''} · due {x.get('dueDate')}") for x in d["tasks"][:10]]
        extra = extra_text = ""
        if on("emailApprovals"):
            parts, texts = [], []
            for p in items[:10]:
                b = approval_buttons(d["user"], p)
                if b:
                    texts.append(f"\n{p['item'].get('title')} · {p['item'].get('employeeName') or ''}\n" + "\n".join(f"{label}: {url}" for label, url, _ in b))
                    parts.append(f"<p style='font-size:13px;margin:6px 0'><b>{esc(p['item'].get('title'))}</b> · {esc(p['item'].get('employeeName') or '')}<br>"
                                 + " ".join(f'<a href="{esc(url)}" style="color:{bg};font-weight:bold">{esc(label)}</a>' for label, url, bg in b) + "</p>")
            extra = ("<p style='margin-top:14px'><b>Decide from here</b></p>" + "".join(parts)) if parts else ""
            extra_text = ("\n\nDecide from here:" + "".join(texts)) if texts else ""
        run.email("dailyDigest", mail(pp, subject, "Here is what is waiting for you today.", rows, page("/workflow"), extra_html=extra, extra_text=extra_text))
        mark(key)


async def job_helpdesk_sla(run: Run, conf: dict) -> None:
    from app.routes import helpdesk as hd
    hd._migrate()
    before = {t["_id"]: t.get("escalationLevel", 0) for t in modules_store.tickets.values()}
    for t in list(modules_store.tickets.values()):
        hd._check_sla(t)
    run.add("helpdeskSla:escalated", sum(1 for t in modules_store.tickets.values() if t.get("escalationLevel", 0) > before.get(t["_id"], 0)))


# ------------------------------------------------------------------ 2. payroll autopilot

async def job_payroll(run: Run, conf: dict) -> None:
    from app.routes import attendance_mgmt as am
    from app.routes import payroll as pay
    from app.routes.ai_assist import payroll_anomalies
    from app.routes.workflow import fake_request
    if run.today.day < int(conf["prepareDay"]):
        return
    month = _prev_month(run.today.isoformat()[:7])
    key = f"payroll|{month}"
    if sent(key):
        return
    current = pay._run(month)
    if current.get("status") in ("PENDING_APPROVAL", "APPROVED", "PAID") or pay.payroll_month_locked(month):
        mark(key, run.today.isoformat())
        return
    steps = []
    try:
        if conf.get("finaliseAttendance") and month < run.today.isoformat()[:7] and month not in modules_store.attendanceSummaries and not am.is_locked(month):
            await am.finalize_month(fake_request({"month": month}), SYSTEM)
            steps.append("attendance finalised and loss-of-pay days sent to payroll")
        res = pay.prepare_run(month, SYSTEM, "Payroll autopilot")
    except ApiError as e:
        fail = f"payrollfail|{month}|{run.today}"
        if not sent(fail):
            blocking = (e.body or {}).get("exceptions") or []
            rows = [("Month", _month_label(month)), ("Problem", (e.body or {}).get("message"))] + \
                   [(x.get("employeeName") or "Employee", x.get("message")) for x in blocking[:15]]
            for u in _payroll_users():
                notify_user(u["_id"], f"Payroll autopilot could not prepare {_month_label(month)}", (e.body or {}).get("message") or "", "PAYROLL")
                pp = person(u)
                if pp:
                    run.email("payrollAutopilot", mail(pp, f"Payroll for {_month_label(month)} needs you", "The payroll autopilot tried to prepare the "
                                                       "payroll and stopped. Fix these, then prepare it from Payroll (or wait for tomorrow's try).", rows, page("/payroll")))
            mark(fail)
            run.add("payrollAutopilot:failed")
        return
    mark(key, run.today.isoformat())
    steps.append(f"{res['generatedCount']} payslips prepared")
    anomalies = payroll_anomalies(month)
    t = res["totals"]
    rows = [("Month", _month_label(month)), ("Done", "; ".join(steps)), ("Net pay", f"₹{t['netSalary']:,.0f}"),
            ("Exceptions", len(res["exceptions"])), ("Anomalies to look at", len(anomalies))]
    rows += [(f"{a['employeeName']} ({a['severity']})", f"{a['check']}: {a['detail']}") for a in anomalies[:12]]
    from app.routes.payroll import CHECKER
    for u in {x["_id"]: x for x in _payroll_users() + users_with_roles(CHECKER)}.values():
        pp = person(u)
        if pp:
            run.email("payrollAutopilot", mail(pp, f"Payroll for {_month_label(month)} is ready for approval",
                                               "The payroll autopilot has prepared this month's payroll. Check the anomalies, then approve it in Payroll.", rows, page("/payroll")))
    audit(SYSTEM, "PAYROLL_AUTOPILOT_PREPARED", "PAYROLL", "PayrollRun", month, {"payslips": res["generatedCount"], "anomalies": len(anomalies), "steps": steps})
    run.add("payrollAutopilot:prepared")


# ------------------------------------------------------------------ 3. compliance calendar

def _fy_of(d: date) -> str:
    y = d.year if d.month >= 4 else d.year - 1
    return f"{y}-{str(y + 1)[2:]}"


QUARTER_DUE = {"Q1": ("07", "31"), "Q2": ("10", "31"), "Q3": ("01", "31"), "Q4": ("05", "31")}
QUARTER_END = {"Q1": "06", "Q2": "09", "Q3": "12", "Q4": "03"}


def compliance_items(today: Optional[date] = None) -> list:
    from app.routes import tds_challans as tds
    from app.utils.payroll_engine import payroll_settings
    from app.utils.tds_statement import filing
    today = today or _today()
    conf = settings()["compliance"]
    marks = state()["compliance"]
    statutory_day = int(conf.get("statutoryDueDay") or 15)
    tds_day = int(conf.get("tdsDueDay") or 7)
    pf_on = bool(((payroll_settings().get("statutory") or {}).get("pf") or {}).get("enabled", True))
    items = []

    def add(key, kind, title, period, due: date, status=None, amount=None, detail="", link="/payroll", download=None):
        done = marks.get(key)
        if done:
            st = "DONE"
        elif status:
            st = status
        else:
            st = "OVERDUE" if today > due else "DUE" if (due - today).days <= 7 else "UPCOMING"
        items.append({"key": key, "kind": kind, "title": title, "period": period, "dueDate": due.isoformat(), "status": st,
                      "amount": amount, "detail": detail, "link": link, "download": download, "done": done,
                      "daysLeft": (due - today).days, "canMark": kind not in ("TDS", "24Q")})

    month = today.isoformat()[:7]
    for m in (_prev_month(_prev_month(month)), _prev_month(month), month):
        slips = [p for p in modules_store.payslips.values() if p.get("month") == m and p.get("status") in ("APPROVED", "PAID")]
        label = _month_label(m)
        row = tds._month_row(m)
        nxt = _next_month(m)
        # March's TDS is due by 30 April by law; other months on the day set on the card
        tds_due = date.fromisoformat(row["dueDate"]) if m[5:7] == "03" else _day_of(nxt, tds_day)
        if row["status"] not in ("NO_PAYROLL", "NO_TDS"):
            st = {"DEPOSITED": "DONE", "DEPOSITED_LATE": "DONE"}.get(row["status"])
            add(f"tds|{m}", "TDS", "TDS deposit (challan 281)", label, tds_due, st, row["tdsDeducted"],
                "Some payslips are not yet allocated to a challan." if row["status"] == "PART_ALLOCATED" else "Deposit the TDS, then record the challan.",
                "/payroll")
        pf = round(sum((p.get("providentFund") or 0) for p in slips), 2)
        if slips and pf and pf_on:
            add(f"pf|{m}", "PF", "PF upload and payment", label, _day_of(nxt, statutory_day), amount=pf,
                detail="Download the PF file, upload it on the EPFO portal and pay the challan.", download=f"/payroll/statutory/pf-ecr?month={m}")
        esi = round(sum((p.get("esic") or 0) for p in slips), 2)
        if slips and esi:
            add(f"esi|{m}", "ESI", "ESI contribution", label, _day_of(nxt, statutory_day), amount=esi, detail="Pay the ESIC contribution on the ESIC portal.",
                download=f"/payroll/statutory-sheet/esic?month={m}")
        pt = round(sum((p.get("professionalTax") or 0) for p in slips), 2)
        if slips and pt:
            add(f"pt|{m}", "PT", "Professional tax", label, _day_of(nxt, statutory_day), amount=pt,
                detail="Pay the state professional tax for the month.", download=f"/payroll/statutory/pt?month={m}")
        if m[5:7] in ("06", "12"):
            half = [p for p in modules_store.payslips.values() if p.get("status") in ("APPROVED", "PAID") and p.get("lwf")
                    and p.get("month", "")[:4] == m[:4] and ((p["month"][5:7] <= "06") == (m[5:7] == "06"))]
            if half:
                add(f"lwf|{m}", "LWF", "Labour welfare fund (half-yearly)", ("Jan–Jun " if m[5:7] == "06" else "Jul–Dec ") + m[:4],
                    _day_of(nxt, 15), amount=round(sum(p["lwf"] for p in half), 2), download=f"/payroll/statutory/lwf?month={m}")
    for fy in {_fy_of(today), _fy_of(today - timedelta(days=120))}:
        start = int(fy[:4])
        for q, (mm, dd) in QUARTER_DUE.items():
            end_year = start + (1 if q in ("Q4",) else 0)
            quarter_end = _day_of(f"{end_year}-{QUARTER_END[q]}", 31)
            due = date(start + (1 if q in ("Q3", "Q4") else 0), int(mm), int(dd))
            if quarter_end >= today or (today - due).days > 90:
                continue
            f = filing(fy, q)
            st = "DONE" if f.get("status") in ("Filed", "Acknowledged") else None
            add(f"24q|{fy}|{q}", "24Q", f"Form 24Q return ({q})", f"FY {fy} {q}", due, st,
                detail="Review the quarterly TDS statement, file it on the TRACES / e-filing portal, then mark it filed in Form 24Q.", link="/tax")
        if today >= date(start + 1, 4, 1) and today <= date(start + 1, 7, 31):
            add(f"form16|{fy}", "FORM16", "Form 16 to employees", f"FY {fy}", date(start + 1, 6, 15),
                detail="Download Part A from TRACES, check Part B in Payroll > Form 16 and share it with employees.", link="/payroll")
    order = {"OVERDUE": 0, "DUE": 1, "UPCOMING": 2, "DONE": 3}
    return sorted(items, key=lambda x: (order.get(x["status"], 4), x["dueDate"]))


def job_compliance(run: Run, conf: dict) -> None:
    if _office_hour() < DIGEST_HOUR:
        return
    before = int(conf["remindDaysBefore"])
    due = []
    for it in compliance_items(run.today):
        if it["status"] == "DONE":
            continue
        left = it["daysLeft"]
        paid_now = it["kind"] == "TDS" and not sent(f"tdspaid|{it['key']}") and (modules_store.payrollRuns.get(it["key"].split("|")[1]) or {}).get("status") == "PAID"
        if paid_now:
            mark(f"tdspaid|{it['key']}")
        if paid_now or left in (before, 0) or (left < 0 and (-left) % 3 == 1):
            due.append(it)
    if not due:
        return
    key = f"compliance|{run.today}"
    if sent(key):
        return
    rows = [(f"{it['title']} · {it['period']}", f"{'OVERDUE' if it['daysLeft'] < 0 else 'due ' + it['dueDate']}"
             + (f" · ₹{it['amount']:,.0f}" if it.get("amount") else "")) for it in due]
    overdue = sum(1 for it in due if it["daysLeft"] < 0)
    subject = f"Compliance: {len(due)} due" + (f", {overdue} overdue" if overdue else "")
    for u in _payroll_users():
        notify_user(u["_id"], subject, "; ".join(f"{it['title']} ({it['period']})" for it in due), "PAYROLL")
        pp = person(u)
        if pp:
            run.email("compliance", mail(pp, subject, "These statutory payments and filings are due. Mark each one done in the compliance calendar once filed.",
                                         rows, page("/autopilot")))
    mark(key)
    run.add("compliance:reminded", len(due))


# ------------------------------------------------------------------ 4. tasks (joiners and leavers)

ROLE_OWNERS = {"HR": None, "IT": ("IT",), "ADMIN": ("ADMIN", "ADMIN_1", "ADMIN_2"), "FINANCE": ("FINANCE",)}


def task_owners(t: dict) -> list:
    if t.get("ownerRole") == "MANAGER":
        u = user_of_employee(t.get("ownerEmployeeId"))
        return [u] if u else _hr_users()
    if t.get("ownerRole") == "HR":
        return _hr_users()
    roles = ROLE_OWNERS.get(t.get("ownerRole")) or ()
    return users_with_roles(roles) or _hr_users()


def add_task(kind: str, emp: dict, title: str, owner_role: str, due: Optional[date], owner_emp_id: Optional[str] = None,
             link: str = "", ref: Optional[dict] = None) -> dict:
    tid = f"task_{now_ms()}_{rand_base36(5)}"
    t = {"_id": tid, "kind": kind, "employeeId": emp["_id"], "employeeName": employee_name(emp["_id"]), "employeeCode": emp.get("employeeCode"),
         "title": title, "ownerRole": owner_role, "ownerEmployeeId": owner_emp_id, "dueDate": due.isoformat() if due else None,
         "status": "OPEN", "link": link, "ref": ref, "createdAt": now_iso(), "createdBy": "Autopilot"}
    modules_store.autopilotTasks[tid] = t
    for u in task_owners(t):
        notify_user(u["_id"], f"New task: {title}", f"{t['employeeName']}: {title}" + (f" (due {t['dueDate']})" if t["dueDate"] else ""), "TASK")
    return t


def _raise_asset(emp: dict, a_type: str, reason: str) -> dict:
    from app.routes.assets import ASSET_ADMIN
    from app.utils.workflow import notify_roles
    rid = f"areq_{now_ms()}_{rand_base36(4)}"
    r = {"_id": rid, "employeeId": emp["_id"], "employeeName": employee_name(emp["_id"]), "type": a_type, "reason": reason, "approverId": None,
         "approverName": None, "status": "PENDING_ISSUE", "raisedAt": now_iso(), "raisedBy": "Autopilot",
         "history": [{"action": "RAISED", "by": "Autopilot (new joiner)", "at": now_iso()}]}
    modules_store.assetRequests[rid] = r
    notify_roles(ASSET_ADMIN, "Asset to get ready", f"{r['employeeName']}: {a_type.lower()} ({reason})", "ASSETS")
    audit(SYSTEM, "ASSET_REQUESTED", "ASSETS", "AssetRequest", rid, {"type": a_type, "autopilot": True})
    return r


async def on_offer_accepted(cand: dict, request, user: dict) -> Optional[dict]:
    """Offer accepted: create the employee (which then runs the joiner kit). Returns what happened, for the response message."""
    conf = on("joinerAutopilot")
    if not conf or not conf.get("autoCreateEmployee") or cand.get("employeeId"):
        return None
    from app.auth.employee_access import MASTER_WRITE_ROLES
    from app.routes.recruitment import convert_to_employee
    if user.get("role") not in MASTER_WRITE_ROLES:
        return {"created": False, "message": "HR has to create the employee record (your role cannot)."}
    try:
        res = await convert_to_employee(cand["_id"], request, user)
    except ApiError as e:
        body = e.body or {}
        problems = body.get("errors") or [body.get("message") or "Some details are missing."]
        for u in _hr_users():
            notify_user(u["_id"], f"Offer accepted: finish {cand.get('fullName')}'s employee record",
                        "The employee could not be created automatically: " + " ".join(problems), "RECRUITMENT")
        return {"created": False, "message": "The employee could not be created automatically: " + " ".join(problems)
                + " Use Convert to employee to finish it."}
    return {"created": True, "message": res.get("message"), "employeeId": (res.get("employee") or {}).get("_id")}


def on_employee_hired(emp: dict, user: dict) -> list:
    """The joiner kit: laptop request, accounts ticket, day-1 tasks (welcome email goes from the daily run)."""
    conf = on("joinerAutopilot")
    if not conf or (emp.get("autopilot") or {}).get("joinerKit"):
        return []
    from app.routes.helpdesk import system_ticket
    join = _d(emp.get("joiningDate")) or _today()
    name = employee_name(emp["_id"])
    done = []
    if conf.get("laptop"):
        _raise_asset(emp, "LAPTOP", f"New joiner, joining {join.isoformat()}")
        done.append("laptop request")
    ticket = None
    if conf.get("itAccounts"):
        ticket = system_ticket("ACCESS", f"Create email and system accounts: {name} joining {join.isoformat()}",
                               f"New joiner {name} ({emp.get('employeeCode')}), {emp.get('designation') or ''}, {emp.get('department') or ''}. "
                               f"Joining on {join.isoformat()}, reporting to {employee_name(emp.get('reportingManagerId')) or '-'}. "
                               "Create the email account and system access before day 1.",
                               "HIGH" if (join - _today()).days <= 3 else "MEDIUM", emp["_id"])
        done.append("accounts ticket " + ticket["ticketNumber"])
    mgr = emp.get("reportingManagerId")
    before = join - timedelta(days=1)
    tasks = [("Verify the joining documents and onboarding form", "HR", before, None, "/onboarding"),
             ("Day-1 induction and policy walkthrough", "HR", join, None, ""),
             ("Check PAN, bank and UAN before the first payroll", "HR", join + timedelta(days=7), None, "/employees"),
             ("Laptop ready for day 1", "IT", before, None, "/assets"),
             ("Email and system accounts ready", "IT", before, None, "/hr-requests")]
    if mgr:
        tasks += [("Welcome and introduce to the team on day 1", "MANAGER", join, mgr, ""),
                  ("Assign an onboarding buddy", "MANAGER", join, mgr, ""),
                  ("Set the first 30-60-90 day goals", "MANAGER", join + timedelta(days=14), mgr, "/performance")]
    for title, role, due, owner, link in tasks:
        add_task("JOINER", emp, title, role, due, owner, link, {"ticketId": ticket["_id"]} if ticket and role == "IT" and "accounts" in title else None)
    emp["autopilot"] = {**(emp.get("autopilot") or {}), "joinerKit": now_iso()}
    audit(user, "JOINER_KIT_CREATED", "ONBOARDING", "Employee", emp["_id"], {"created": done, "tasks": len(tasks)})
    return done + [f"{len(tasks)} day-1 tasks"]


def job_welcome(run: Run, conf: dict) -> None:
    for emp in db_store.employees.values():
        if not (emp.get("autopilot") or {}).get("joinerKit") or sent(f"welcome|{emp['_id']}"):
            continue
        join = _d(emp.get("joiningDate"))
        if not join or join < run.today or (join - run.today).days > int(conf["welcomeDaysBefore"]):
            continue
        pp = person(user_of_employee(emp["_id"]), emp, personal=True)
        mark(f"welcome|{emp['_id']}")
        if not pp:
            continue
        from app.services.mailer import _company
        company = _company() or "the company"
        rows = [("Joining date", join.isoformat()), ("Role", emp.get("designation")), ("Department", emp.get("department")),
                ("Location", emp.get("location")), ("Reporting to", employee_name(emp.get("reportingManagerId")) or None)]
        run.email("joinerAutopilot", mail(pp, f"Welcome to {company}!",
                                          f"We are looking forward to having you with us. Here is what to expect on your first day. If you have not finished "
                                          "your onboarding form yet, please complete it from the invite we sent so we can get everything ready.", rows, page("/onboarding")))
        run.add("joinerAutopilot:welcomed")


# ------------------------------------------------------------------ 5. exits

async def on_exit_approved(sep: dict, user: dict) -> list:
    conf = on("exitAutopilot")
    if not conf or (sep.get("autopilot") or {}).get("exitKit"):
        return []
    from app.routes import exits as ex
    from app.routes.helpdesk import system_ticket
    from app.routes.workflow import fake_request
    emp = db_store.employees.get(sep.get("employeeId") or "") or {"_id": sep.get("employeeId"), "employeeCode": sep.get("employeeCode")}
    lwd = _d(sep.get("lastWorkingDay")) or _today()
    done = []
    if conf.get("prepareSettlement"):
        sug = ex.suggest_settlement(sep)
        comps = sug.get("components")
        if comps:
            try:
                await ex.save_settlement(sep["_id"], fake_request({k: v for k, v in comps.items() if k != "totalPayable"}), SYSTEM)
                sep["fnf"].update({"preparedBy": "F&F autopilot", "autoPrepared": True, "basis": sug.get("basis")})
                for u in users_with_roles(ex.FNF_CHECKER):
                    notify_user(u["_id"], "F&F settlement ready to check", f"The settlement of {sep['employeeName']} was prepared automatically "
                                f"(₹{sep['settlementComponents']['totalPayable']:,}). Check the figures before paying.", "EXIT")
                done.append("settlement prepared")
            except ApiError as e:
                done.append("settlement not prepared: " + ((e.body or {}).get("message") or ""))
    ticket = None
    if conf.get("accessRemoval"):
        ticket = system_ticket("ACCESS", f"Remove access on last working day: {sep['employeeName']} ({sep.get('employeeCode')}), {lwd.isoformat()}",
                               f"{sep['employeeName']} leaves on {lwd.isoformat()}. Disable the email account, VPN, building access and every "
                               "application login at the end of that day, and confirm here.", "HIGH", sep.get("employeeId"))
        done.append("access-removal ticket " + ticket["ticketNumber"])
    mgr = emp.get("reportingManagerId")
    tasks = [("Exit interview", "HR", lwd - timedelta(days=2), None, "/exit"),
             ("Remove email and system access on the last day", "IT", lwd, None, "/hr-requests"),
             ("Collect ID card and access card", "ADMIN", lwd, None, "/assets")]
    if mgr:
        tasks.insert(1, ("Knowledge transfer and handover", "MANAGER", lwd - timedelta(days=3), mgr, ""))
    for title, role, due, owner, link in tasks:
        add_task("LEAVER", emp, title, role, due, owner, link, {"ticketId": ticket["_id"]} if ticket and role == "IT" else None)
    sep["autopilot"] = {**(sep.get("autopilot") or {}), "exitKit": now_iso()}
    audit(user, "EXIT_KIT_CREATED", "EXIT", "Separation", sep["_id"], {"created": done, "tasks": len(tasks)})
    return done


def job_exit_letters(run: Run, conf: dict) -> None:
    if not conf.get("experienceLetter"):
        return
    for sep in modules_store.fullFinalSettlements.values():
        lwd = _d(sep.get("lastWorkingDay"))
        ready = sep.get("status") == "DISBURSED" or (sep.get("status") == "HR_APPROVED" and lwd and lwd <= run.today)
        if not ready or sent(f"exitletters|{sep['_id']}") or not sep.get("employeeId") or sep["employeeId"] not in db_store.employees:
            continue
        for kind in ("EXPERIENCE", "RELIEVING"):
            draft_letter(sep["employeeId"], kind, sep["_id"], f"Last working day {sep.get('lastWorkingDay')}",
                         {"{{last_working_day}}": sep.get("lastWorkingDay") or "", "{{relieving_date}}": sep.get("lastWorkingDay") or ""})
        mark(f"exitletters|{sep['_id']}")
        run.add("exitAutopilot:letters")


# ------------------------------------------------------------------ 6. letters

GALLERY_KEY = {"CONFIRMATION": "confirmation", "EXPERIENCE": "experience", "RELIEVING": "relieving"}
KIND_LABEL = {"CONFIRMATION": "Confirmation letter", "EXPERIENCE": "Experience letter", "RELIEVING": "Relieving letter", "INCREMENT": "Increment letter"}
INCREMENT_TEMPLATE = """<p>{{letter_date}}</p>
<p><b>{{employee_name}}</b><br>{{designation}}, {{department}}<br>Employee code: {{employee_code}}</p>
<p><b>Subject: Revision of your compensation</b></p>
<p>Dear {{employee_first_name}},</p>
<p>We are pleased to inform you that, in recognition of your contribution, your annual compensation has been revised from
<b>{{old_salary}}</b> to <b>{{new_salary}}</b> ({{increase_pct}} increase), effective <b>{{effective_date}}</b>.</p>
<p>All other terms and conditions of your employment remain unchanged. The detailed salary break-up is available in the HRMS.</p>
<p>We thank you for your efforts and look forward to your continued contribution.</p>
<p>For {{company_name}}<br><br>Authorised signatory<br>Human Resources</p>"""


def _template(kind: str) -> tuple:
    org = [t for t in modules_store.letterTemplates.values() if (t.get("category") or "").upper() == kind]
    if org:
        t = sorted(org, key=lambda t: t.get("updatedAt") or t.get("createdAt") or "")[-1]
        return t.get("subject") or t.get("title"), t.get("content") or ""
    if kind in GALLERY_KEY:
        from app.templates.letter_gallery import get_gallery_template
        g = get_gallery_template(GALLERY_KEY[kind]) or {}
        return g.get("subject") or g.get("title") or KIND_LABEL[kind], g.get("content") or ""
    return KIND_LABEL.get(kind, "Letter"), INCREMENT_TEMPLATE


def draft_letter(emp_id: str, kind: str, source_id: str, reason: str, extra: Optional[dict] = None) -> Optional[dict]:
    if any(l.get("sourceId") == source_id and l.get("kind") == kind for l in modules_store.issuedLetters.values()):
        return None
    emp = db_store.employees.get(emp_id)
    if not emp:
        return None
    subject, content = _template(kind)
    content = modules_store.merge_letter_tokens(content, emp_id, emp.get("organizationId"), None)
    for k, v in (extra or {}).items():
        content = content.replace(k, js_str(v))
        subject = subject.replace(k, js_str(v))
    lid = f"letter_{now_ms()}_{rand_base36(4)}"
    letter = {"_id": lid, "employeeId": emp_id, "employeeName": employee_name(emp_id), "employeeCode": emp.get("employeeCode"),
              "kind": kind, "kindLabel": KIND_LABEL.get(kind, kind.title()), "subject": subject, "content": content, "status": "DRAFT",
              "reason": reason, "sourceId": source_id, "createdAt": now_iso(), "createdBy": "Autopilot"}
    modules_store.issuedLetters[lid] = letter
    for u in _hr_users():
        notify_user(u["_id"], f"{letter['kindLabel']} ready to issue", f"{letter['employeeName']}: {reason}. Check it in Autopilot > Letters and issue it.", "LETTER")
    audit(SYSTEM, "LETTER_DRAFTED", "CORE_HR", "Letter", lid, {"kind": kind, "employeeCode": emp.get("employeeCode")})
    return letter


def job_event_letters(run: Run, conf: dict) -> None:
    horizon = run.today + timedelta(days=int(conf["confirmationDaysBefore"]))
    for emp in db_store.employees.values():
        if not _active(emp):
            continue
        end = _d(emp.get("probationEndDate"))
        if end and run.today <= end <= horizon and (emp.get("employmentStatus") or emp.get("status") or "").upper() != "CONFIRMED":
            letter = draft_letter(emp["_id"], "CONFIRMATION", f"probation:{emp['_id']}:{end}", f"Probation ends on {end.isoformat()}",
                                  {"{{confirmation_date}}": (end + timedelta(days=1)).isoformat()})
            if letter:
                mgr = user_of_employee(emp.get("reportingManagerId"))
                if mgr:
                    notify_user(mgr["_id"], f"Probation ending: {letter['employeeName']}",
                                f"{letter['employeeName']}'s probation ends on {end.isoformat()}. Tell HR if the confirmation should go ahead or probation be extended.", "LETTER")
                run.add("eventLetters:confirmation")
        if not conf.get("increment"):
            continue
        for rev in emp.get("salaryRevisions") or []:
            decided = _d(rev.get("approvedOn"))
            if rev.get("status") not in ("APPROVED", "APPLIED") or not decided or (run.today - decided).days > 30:
                continue
            old, new = float(rev.get("oldSalary") or 0), float(rev.get("newSalary") or 0)
            from app.utils.jsutil import format_en_in
            letter = draft_letter(emp["_id"], "INCREMENT", f"revision:{rev.get('_id')}", f"Salary revision effective {rev.get('effectiveFrom')}",
                                  {"{{old_salary}}": f"₹{format_en_in(old)}", "{{new_salary}}": f"₹{format_en_in(new)}",
                                   "{{effective_date}}": rev.get("effectiveFrom") or "", "{{increase_pct}}": f"{((new - old) / old * 100):.1f}%" if old else "-"})
            if letter:
                run.add("eventLetters:increment")


async def issue_letter(letter: dict, user: dict) -> dict:
    emp = db_store.employees.get(letter["employeeId"]) or {}
    leaver = letter["kind"] in ("EXPERIENCE", "RELIEVING")
    pp = person(user_of_employee(emp.get("_id")), emp, personal=leaver)
    result = None
    if pp:
        html = _shell(letter["subject"], letter["content"])
        result = await send_mail({"to": pp["email"], "subject": letter["subject"], "html": html,
                                  "text": re.sub(r"<[^>]+>", " ", letter["content"])})
    letter.update({"status": "ISSUED", "issuedAt": now_iso(), "issuedBy": f"{user.get('firstName') or ''} {user.get('lastName') or ''}".strip(),
                   "issuedByUserId": user["_id"], "sentTo": pp["email"] if pp else None,
                   "emailStatus": "SENT" if result and (result.get("delivered") or result.get("simulated")) else "NOT_SENT"})
    u = user_of_employee(emp.get("_id"))
    if u:
        notify_user(u["_id"], f"Your {letter['kindLabel'].lower()} has been issued", "It has been emailed to you, and you can open it any time under My Letters.", "LETTER")
    audit(user, "LETTER_ISSUED", "CORE_HR", "Letter", letter["_id"], {"kind": letter["kind"], "employeeCode": letter.get("employeeCode"), "sentTo": letter["sentTo"]})
    return letter


# ------------------------------------------------------------------ 7. celebrations

def _same_day(value, today: date) -> Optional[date]:
    d = _d(value)
    if not d:
        return None
    if d.month == 2 and d.day == 29 and not (today.year % 4 == 0 and (today.year % 100 != 0 or today.year % 400 == 0)):
        return d if (today.month, today.day) == (2, 28) else None
    return d if (d.month, d.day) == (today.month, today.day) else None


def job_celebrations(run: Run, conf: dict) -> None:
    if _office_hour() < DIGEST_HOUR:
        return
    from app.services.mailer import _company
    company = _company() or "the team"
    for emp in db_store.employees.values():
        if not _active(emp):
            continue
        name = employee_name(emp["_id"])
        events = []
        if conf.get("birthdays") and _same_day(emp.get("dob"), run.today):
            events.append(("bday", f"Happy birthday, {emp.get('firstName') or name}!", f"Everyone at {company} wishes you a wonderful birthday and a great year ahead.",
                           f"Today is {name}'s birthday"))
        joined = _same_day(emp.get("joiningDate"), run.today)
        years = run.today.year - joined.year if joined else 0
        if conf.get("anniversaries") and joined and years >= 1:
            events.append(("anniv", f"Happy {years}-year work anniversary!", f"Thank you for {years} year{'s' if years > 1 else ''} with {company}. "
                           "We are glad to have you with us.", f"{name} completes {years} year{'s' if years > 1 else ''} with us today"))
        for kind, subject, msg, team_note in events:
            key = f"{kind}|{emp['_id']}|{run.today.year}"
            if sent(key):
                continue
            mark(key)
            u = user_of_employee(emp["_id"])
            if u:
                notify_user(u["_id"], subject, msg, "CELEBRATION")
            pp = person(u, emp)
            if pp:
                run.email("celebrations", mail(pp, subject, msg))
            if conf.get("tellTeam"):
                mgr = emp.get("reportingManagerId")
                team = [e for e in db_store.employees.values() if _active(e) and e["_id"] != emp["_id"]
                        and mgr and (e.get("reportingManagerId") == mgr or e["_id"] == mgr)]
                for e in team:
                    tu = user_of_employee(e["_id"])
                    if tu:
                        notify_user(tu["_id"], team_note, "Send them a wish!", "CELEBRATION")
            run.add("celebrations:" + kind)


# ------------------------------------------------------------------ 8. expiry reminders

def job_expiry(run: Run, conf: dict) -> None:
    marks = sorted({int(conf["firstDays"]), int(conf["secondDays"]), 0}, reverse=True)
    hr_rows = []
    for doc in db_store.documents.values():
        exp = _d(doc.get("expiryDate") or (doc.get("certification") or {}).get("expiryDate"))
        if not exp or doc.get("isDeleted") or doc.get("deletedAt") or (doc.get("status") or "") in ("REJECTED", "SUPERSEDED", "REPLACED"):
            continue
        left = (exp - run.today).days
        stage = next((m for m in marks if left == m), None)
        if stage is None and left < 0 and (-left) % 30 == 1:
            stage = -1
        if stage is None:
            continue
        key = f"expiry|{doc['_id']}|{exp}|{stage}"
        if sent(key):
            continue
        mark(key)
        emp = db_store.employees.get(doc.get("employeeId") or "") or {}
        if emp and not _active(emp):
            continue
        what = doc.get("title") or doc.get("fileName") or "Document"
        when = f"expired on {exp.isoformat()}" if left < 0 else "expires today" if left == 0 else f"expires on {exp.isoformat()} ({left} days)"
        u = user_of_employee(emp.get("_id"))
        if u:
            notify_user(u["_id"], f"{what} {when}", "Renew it and upload the new copy in My Documents.", "DOCUMENT")
            pp = person(u, emp)
            if pp:
                run.email("expiryReminders", mail(pp, f"Your {what} {when}", "Please renew it and upload the new copy in My Documents.",
                                                  [("Document", what), ("Expiry date", exp.isoformat())], page("/documents")))
        hr_rows.append((f"{employee_name(emp.get('_id')) or '-'} · {what}", when))
    pol = modules_store.insurancePolicy if isinstance(modules_store.insurancePolicy, dict) else {}
    exp = _d(pol.get("validTill") or pol.get("renewalDate") or pol.get("endDate"))
    if exp:
        left = (exp - run.today).days
        if left in (60, int(conf["firstDays"]), int(conf["secondDays"]), 0) and not sent(f"expiry|insurance|{exp}|{left}"):
            mark(f"expiry|insurance|{exp}|{left}")
            hr_rows.append((pol.get("policyName") or "Group insurance policy", f"expires on {exp.isoformat()} ({left} days): start the renewal"))
    if hr_rows:
        for u in _hr_users():
            pp = person(u)
            if pp:
                run.email("expiryReminders", mail(pp, f"{len(hr_rows)} document(s) expiring", "These need renewing soon.", hr_rows, page("/documents")))
        run.add("expiryReminders:items", len(hr_rows))


# ------------------------------------------------------------------ 9. data quality

def data_quality() -> dict:
    from app.utils.payroll_engine import payroll_settings
    pf_on = bool(((payroll_settings().get("statutory") or {}).get("pf") or {}).get("enabled", True))
    missing, groups = [], {}
    people = [e for e in db_store.employees.values() if _active(e)]

    def norm(v):
        return re.sub(r"[\s-]", "", js_str(v or "")).upper()

    for e in people:
        st, bank = e.get("statutory") or {}, e.get("bankInfo") or {}
        gaps = []
        if not (st.get("panNumber") or e.get("panNumber")):
            gaps.append("PAN")
        if not bank.get("accountNumber") or not bank.get("ifscCode", bank.get("ifsc")):
            gaps.append("bank details")
        if pf_on and not (st.get("uanNumber") or e.get("uanNumber")):
            gaps.append("UAN")
        if not e.get("dob"):
            gaps.append("date of birth")
        if gaps:
            missing.append({"employeeId": e["_id"], "employeeName": employee_name(e["_id"]), "employeeCode": e.get("employeeCode"),
                            "department": e.get("department"), "missing": gaps})
        for label, value in (("PAN", st.get("panNumber") or e.get("panNumber")), ("Aadhaar", st.get("aadhaarNumber") or e.get("aadhaarNumber")),
                             ("Bank account", bank.get("accountNumber")), ("Work email", (e.get("workEmail") or "").lower()),
                             ("Personal email", (e.get("personalEmail") or "").lower()), ("Mobile", re.sub(r"\D", "", e.get("phone") or "")[-10:])):
            v = norm(value)
            if len(v) >= 4:
                groups.setdefault((label, v), []).append(e)
    from app.services.ai import mask
    duplicates = [{"field": label, "value": mask(v) if label in ("PAN", "Aadhaar", "Bank account") else v,
                   "employees": [{"employeeId": e["_id"], "employeeName": employee_name(e["_id"]), "employeeCode": e.get("employeeCode")} for e in es]}
                  for (label, v), es in groups.items() if len(es) > 1]
    return {"checkedAt": now_iso(), "employees": len(people), "missing": missing, "duplicates": duplicates}


def job_data_quality(run: Run, conf: dict) -> None:
    if run.today.weekday() != int(conf.get("weekday") or 0) or _office_hour() < DIGEST_HOUR or sent(f"dq|{run.today}"):
        return
    mark(f"dq|{run.today}")
    dq = data_quality()
    if not dq["missing"] and not dq["duplicates"]:
        return
    rows = [(f"{m['employeeName']} ({m['employeeCode'] or '-'})", "missing " + ", ".join(m["missing"])) for m in dq["missing"][:20]]
    rows += [(f"Same {d['field']}", ", ".join(x["employeeName"] for x in d["employees"])) for d in dq["duplicates"][:10]]
    subject = f"Data check: {len(dq['missing'])} incomplete record(s), {len(dq['duplicates'])} possible duplicate(s)"
    for u in _hr_users():
        pp = person(u)
        if pp:
            run.email("dataQuality", mail(pp, subject, "This week's check of the employee records. Missing PAN, bank or UAN stops payroll and statutory filings.",
                                          rows, page("/autopilot")))
    run.add("dataQuality:issues", len(dq["missing"]) + len(dq["duplicates"]))


# ------------------------------------------------------------------ 10. policy chasers

def job_policy_chasers(run: Run, conf: dict) -> None:
    if _office_hour() < DIGEST_HOUR:
        return
    from app.routes.policies import _applies, _pstatus
    every, most = int(conf["everyDays"]), int(conf["maxReminders"])
    acks = {(a.get("policyId"), a.get("employeeId")) for a in modules_store.policyAcknowledgements}
    owed: dict = {}
    for p in modules_store.policies.values():
        if _pstatus(p) != "PUBLISHED" or p.get("mandatory") is False:
            continue
        published = _d(p.get("publishedAt") or p.get("approvedAt") or p.get("effectiveDate"))
        if not published or (run.today - published).days < every:
            continue
        for e in db_store.employees.values():
            if _active(e) and _applies(p, e) and (p["_id"], e["_id"]) not in acks:
                owed.setdefault(e["_id"], []).append(p)
    st = state()["sent"]
    for emp_id, pols in owed.items():
        emp = db_store.employees[emp_id]
        u = user_of_employee(emp_id)
        due = []
        for p in pols:
            rec = st.get(f"pol|{p['_id']}|{emp_id}") or {}
            if not isinstance(rec, dict):
                rec = {}
            count, last = rec.get("count", 0), _d(rec.get("last"))
            if count < most and (not last or (run.today - last).days >= every):
                due.append(p)
                st[f"pol|{p['_id']}|{emp_id}"] = {"count": count + 1, "last": run.today.isoformat()}
            elif count >= most and not sent(f"polmgr|{p['_id']}|{emp_id}"):
                mark(f"polmgr|{p['_id']}|{emp_id}")
                mgr = user_of_employee(emp.get("reportingManagerId"))
                if mgr:
                    notify_user(mgr["_id"], "Policy not acknowledged", f"{employee_name(emp_id)} has not acknowledged \"{p.get('title')}\" after {most} reminders.", "POLICY")
                run.add("policyChasers:managers")
        if due and u:
            titles = ", ".join(p.get("title") or "policy" for p in due)
            notify_user(u["_id"], "Please acknowledge the company policies", titles, "POLICY")
            pp = person(u, emp)
            if pp:
                run.email("policyChasers", mail(pp, "Reminder: policies to acknowledge", "Please read and acknowledge these policies in the HRMS.",
                                                [("Policy", p.get("title")) for p in due], page("/policies")))
            run.add("policyChasers:reminded")


# ------------------------------------------------------------------ 11. missed punches

def _on_leave(emp_id: str, day: str) -> bool:
    return any(r.get("employeeId") == emp_id and r.get("status") in ("APPROVED", "PENDING") and (r.get("startDate") or "") <= day <= (r.get("endDate") or "")
               for r in modules_store.leaveRequests.values())


def missed_punches(emp_id: str, days: int = 14, today: Optional[date] = None) -> list:
    """Working days (Mon-Fri, not a holiday, not on leave) in the last `days` days with a missed check-out or no attendance at all,
    that the employee has not already asked to regularise."""
    from app.routes.leave import holidays_for
    emp = db_store.employees.get(emp_id) or {}
    today = today or _today()
    joined = _d(emp.get("joiningDate"))
    holidays = holidays_for(emp)
    recs = {r.get("date"): r for r in db_store.attendanceRecords.values() if r.get("employeeId") == emp_id}
    asked = {r.get("date") for r in modules_store.attendanceRequests.values() if r.get("employeeId") == emp_id and r.get("status") in ("PENDING", "APPROVED")}
    if not any(d >= (today - timedelta(days=30)).isoformat() for d in recs):
        return []  # this person doesn't use attendance check-in (no punches in the last month)
    out = []
    for i in range(1, days + 1):
        d = today - timedelta(days=i)
        day = d.isoformat()
        if d.weekday() >= 5 or day in holidays or day in asked or (joined and d < joined) or _on_leave(emp_id, day):
            continue
        r = recs.get(day)
        if r and r.get("checkInTime") and not r.get("checkOutTime") and r.get("status") not in ("ABSENT",):
            out.append({"date": day, "kind": "MISSED_CHECK_OUT", "checkInTime": r.get("checkInTime"), "message": f"No check-out on {day} (checked in at {r.get('checkInTime')})."})
        elif not r:
            out.append({"date": day, "kind": "NO_ATTENDANCE", "message": f"No attendance on {day}."})
    return out


def job_missed_punch(run: Run, conf: dict) -> None:
    if _office_hour() < DIGEST_HOUR:
        return
    for emp in db_store.employees.values():
        if not _active(emp):
            continue
        misses = [m for m in missed_punches(emp["_id"], 3, run.today) if not sent(f"mp|{emp['_id']}|{m['date']}")]
        if not misses:
            continue
        for m in misses:
            mark(f"mp|{emp['_id']}|{m['date']}")
        u = user_of_employee(emp["_id"])
        if not u:
            continue
        notify_user(u["_id"], "Missed punch: regularise in one tap", " ".join(m["message"] for m in misses), "ATTENDANCE")
        pp = person(u, emp)
        if pp:
            run.email("missedPunch", mail(pp, "You missed a punch", "Your attendance is incomplete for these days. Open Attendance and tap Regularise.",
                                          [(m["date"], m["message"]) for m in misses], page("/attendance")))
        run.add("missedPunch:people")


# ------------------------------------------------------------------ 12. manager weekly summary

def job_manager_weekly(run: Run, conf: dict, pending: list) -> None:
    if run.today.weekday() != int(conf.get("weekday") or 0) or _office_hour() < DIGEST_HOUR:
        return
    week = run.today.isocalendar()
    monday = run.today - timedelta(days=run.today.weekday())
    sunday, last_mon = monday + timedelta(days=6), monday - timedelta(days=7)
    teams: dict = {}
    for e in db_store.employees.values():
        if _active(e) and e.get("reportingManagerId"):
            teams.setdefault(e["reportingManagerId"], []).append(e)
    for mgr_id, team in teams.items():
        key = f"mw|{mgr_id}|{week[0]}-{week[1]}"
        mu = user_of_employee(mgr_id)
        pp = person(mu) if mu else None
        if sent(key) or not pp:
            continue
        mark(key)
        ids = {e["_id"] for e in team}
        rows = []
        for r in modules_store.leaveRequests.values():
            if r.get("employeeId") in ids and r.get("status") in ("APPROVED", "PENDING") and (r.get("startDate") or "") <= sunday.isoformat() and (r.get("endDate") or "") >= monday.isoformat():
                rows.append(("On leave this week", f"{r.get('employeeName')}: {r.get('startDate')} to {r.get('endDate')}" + (" (pending)" if r["status"] == "PENDING" else "")))
        for e in team:
            recs = [r for r in db_store.attendanceRecords.values() if r.get("employeeId") == e["_id"] and last_mon.isoformat() <= (r.get("date") or "") < monday.isoformat()]
            late = sum(1 for r in recs if r.get("status") == "LATE" or r.get("isLate"))
            absent = sum(1 for r in recs if r.get("status") == "ABSENT")
            if late or absent:
                rows.append(("Last week", f"{employee_name(e['_id'])}: " + ", ".join(x for x in (f"{late} late" if late else "", f"{absent} absent" if absent else "") if x)))
            end = _d(e.get("probationEndDate"))
            if end and run.today <= end <= run.today + timedelta(days=30):
                rows.append(("Probation ends", f"{employee_name(e['_id'])}: {end.isoformat()}"))
            for field, label in (("dob", "Birthday"), ("joiningDate", "Work anniversary")):
                d = _d(e.get(field))
                if d and any((d.month, d.day) == ((monday + timedelta(days=i)).month, (monday + timedelta(days=i)).day) for i in range(7)) and (field == "dob" or d.year < run.today.year):
                    rows.append((label, f"{employee_name(e['_id'])}: {d.strftime('%d %b')}"))
        mine = [p for p in pending if any(u["_id"] == mu["_id"] for u in p["first"])]
        if mine:
            rows.append(("Waiting for your approval", f"{len(mine)} request(s), oldest {max(p['age'] for p in mine)} day(s)"))
        if not rows:
            rows.append(("Team", "Nothing to flag this week."))
        run.email("managerWeekly", mail(pp, f"Your team this week ({len(team)} people)", "A quick look at your team for the week ahead.", rows, page("/workflow")))
        run.add("managerWeekly:managers")


# ------------------------------------------------------------------ the run

async def run_daily(only: Optional[str] = None, today: Optional[date] = None) -> dict:
    """Runs every switched-on job (or just `only`). Safe to call often: each job does today's work once."""
    run = Run(today or _today())
    _prune()
    need_pending = any(on(k) for k in ("approvalReminders", "dailyDigest", "managerWeekly"))
    pending = pending_approvals() if need_pending and (not only or only in ("approvalReminders", "dailyDigest", "managerWeekly")) else []
    jobs = [
        ("approvalReminders", lambda c: job_approval_reminders(run, c, pending)),
        ("dailyDigest", lambda c: job_daily_digest(run, c, pending)),
        ("helpdeskSla", lambda c: job_helpdesk_sla(run, c)),
        ("payrollAutopilot", lambda c: job_payroll(run, c)),
        ("compliance", lambda c: job_compliance(run, c)),
        ("joinerAutopilot", lambda c: job_welcome(run, c)),
        ("exitAutopilot", lambda c: job_exit_letters(run, c)),
        ("eventLetters", lambda c: job_event_letters(run, c)),
        ("celebrations", lambda c: job_celebrations(run, c)),
        ("expiryReminders", lambda c: job_expiry(run, c)),
        ("dataQuality", lambda c: job_data_quality(run, c)),
        ("policyChasers", lambda c: job_policy_chasers(run, c)),
        ("missedPunch", lambda c: job_missed_punch(run, c)),
        ("managerWeekly", lambda c: job_manager_weekly(run, c, pending)),
    ]
    for key, fn in jobs:
        conf = on(key)
        if not conf or (only and only != key):
            continue
        try:
            out = fn(conf)
            if asyncio.iscoroutine(out):
                await out
        except Exception as err:  # noqa: BLE001 - one job failing never stops the others
            run.errors[key] = str(err)[:300]
            print(f"[autopilot] {key} failed:", err)
    delivered = await deliver(run.mails) if run.mails else 0
    entry = {"at": now_iso(), "only": only, "counts": run.counts, "emails": len(run.mails), "delivered": delivered, "errors": run.errors}
    runs = state()["runs"]
    runs.insert(0, entry)
    del runs[50:]
    return entry

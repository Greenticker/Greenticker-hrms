"""
Intimation emails for every module.

Each change made through the API (app/main.py runs `begin` before it and `after_change` after it)
gets these emails, one per person:

  1. Every in-app notification the change created is also emailed to its recipient
     (salary credited, asset to acknowledge, ticket reply, leave to approve, appraisal stages ...).
  2. Workflow stages: the Workflow module knows, for each approval type, what stage a request is
     at and who may act on it. Comparing every request before and after the change, we email
       * a new request, or one that moved to a new stage  -> the people who must act on it now
       * a request that moved on, reopened or was decided  -> the employee it is for (and who raised it)
     This covers approvals whose module sends no notification of its own.

Onboarding sends one email: documents uploaded on the onboarding form send none of their own; HR is
emailed once, when the whole form is submitted (or resubmitted after corrections).

Nobody gets the same news twice: a person who got a module's own email in this change (e.g. an
offer letter or a resignation email), or a notification email, gets no second one from here.
Nobody is emailed about their own action by the Workflow stage emails.
"""

import asyncio
from typing import Optional

from app.services.mailer import _shell, esc, send_mail, sent_in_request
from app.stores.db_store import db_store

# flow id -> Workflow stage emails its own module already sends ("approvers": new/next-stage requests, "requester": updates/outcomes)
ALREADY_EMAILED = {
    "resignation": {"approvers", "requester"},  # exits.py: HR + manager on submission, clearances, Finance on approval
    "insurance_claim": {"approvers"},           # benefits.py: employee, manager and HR when a claim is raised
    "document": {"requester"},                  # documents.py: employee when a document is verified or rejected
    "onboarding": {"requester"},                # onboarding.py: the joiner when sections are sent back
}
MAX_DETAILS = 8

_announced: dict = {}          # (flow id, request id) -> (state, status) last emailed, so overlapping requests never repeat it
_tasks: set = set()            # keeps background sends alive until they finish
sent_log: list = []            # newest first: what was generated (for tests and support)


# ------------------------------------------------------------------ looking at the data

def _snapshot() -> dict:
    from app.routes.workflow import FLOWS
    snap = {}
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
            if it:
                snap[(f.id, rid)] = (it["state"], it["status"], it, raw)
    return snap


def begin() -> dict:
    """How things stand before a change. Also starts recording the change's own emails."""
    return {"flows": {k: v[:2] for k, v in _snapshot().items()},
            "notes": {n.get("_id") for n in db_store.notifications},
            "explicit": sent_in_request.set(set())}


# ------------------------------------------------------------------ people

def _person(user: Optional[dict] = None, employee: Optional[dict] = None) -> Optional[dict]:
    user = user or {}
    employee = employee or (db_store.employees.get(user.get("employeeId") or "") if user else None) or {}
    email = (user.get("email") or employee.get("workEmail") or employee.get("email") or "").strip()
    if not email or "@" not in email or "." not in email:
        return None
    name = f"{user.get('firstName') or employee.get('firstName') or ''} {user.get('lastName') or employee.get('lastName') or ''}".strip()
    return {"email": email, "name": name or "there", "userId": user.get("_id")}


def _requesters(it: dict) -> list:
    out = []
    emp_id = it.get("employeeId")
    if emp_id:
        user = next((u for u in db_store.users.values() if u.get("employeeId") == emp_id and u.get("isActive", True)), None)
        out.append(_person(user, db_store.employees.get(emp_id)))
    if it.get("requestedByUserId"):
        out.append(_person(db_store.users.get(it["requestedByUserId"])))
    return [p for p in out if p]


def _named_approvers(f, raw) -> set:
    """Employees a request names as its approver (leave's approver chain, approverId, else the reporting manager)."""
    if not isinstance(raw, dict):
        return set()
    named = set()
    if f.id == "leave":
        from app.routes.leave import approvers_of
        try:
            named |= set(approvers_of(raw))
        except Exception:  # noqa: BLE001
            pass
    if raw.get("approverId"):
        named.add(raw["approverId"])
    manager = (db_store.employees.get(raw.get("employeeId") or "") or {}).get("reportingManagerId")
    if manager:
        named.add(manager)
    return named


def _approvers(f, rid: str, raw) -> list:
    """Who must act now: the named approver(s) if they can, otherwise everyone who can (e.g. all of Finance).
    HR and admins who can only step in as an override are not emailed when a named approver can act."""
    from app.routes.workflow import _can_act
    able = [u for u in db_store.users.values() if u.get("isActive", True) and u.get("role") != "SYSTEM" and _can_act(f, u, rid, raw)]
    named = _named_approvers(f, raw)
    first = [u for u in able if u.get("employeeId") in named]
    return [p for p in (_person(u) for u in (first or able)) if p]


# ------------------------------------------------------------------ the emails

def _email(person: dict, subject: str, intro: str, rows: list, link: str) -> dict:
    rows = [(k, v) for k, v in rows if v not in (None, "")]
    table = ("<table cellpadding=\"0\" cellspacing=\"0\" style=\"border-collapse:collapse;width:100%;font-size:13px;margin:12px 0\">"
             + "".join(f'<tr><td style="padding:6px 10px;border:1px solid #e2e8f0;background:#f8fafc;width:170px">{esc(k)}</td>'
                       f'<td style="padding:6px 10px;border:1px solid #e2e8f0">{esc(v)}</td></tr>' for k, v in rows) + "</table>") if rows else ""
    button = (f'<p><a href="{esc(link)}" style="display:inline-block;background:#0f172a;color:#fff;padding:9px 16px;'
              f'border-radius:6px;text-decoration:none">Open in the HRMS</a></p>') if link else "<p>Open the HRMS to see the details.</p>"
    html = _shell(subject, f"<p>Hi {esc(person['name'])},</p><p>{esc(intro)}</p>{table}{button}")
    text = f"Hi {person['name']},\n\n{intro}\n\n" + "\n".join(f"{k}: {v}" for k, v in rows) + (f"\n\nOpen: {link}" if link else "")
    return {"to": person["email"], "subject": subject, "html": html, "text": text}


def _item_rows(it: dict) -> list:
    rows = [("Request", it.get("title")), ("Employee", f"{it.get('employeeName') or ''} {('(' + it['employeeCode'] + ')') if it.get('employeeCode') else ''}".strip()),
            ("Details", it.get("summary")), ("Status", it.get("statusLabel")), ("Currently with", it.get("currentlyWith"))]
    return rows + [(d["label"], d["value"]) for d in (it.get("details") or [])[:MAX_DETAILS]]


def _events(f, before: Optional[tuple], now: tuple) -> list:
    """[(audience, subject, intro)] for one request's change."""
    state, status, it = now[0], now[1], now[2]
    what, who = f.label, it.get("employeeName") or "an employee"
    if before is None:
        # A new request; ones created already decided (e.g. applied directly by HR) need no intimation
        return [("approvers", f"Action needed: {what} from {who}", f"{who}'s {what.lower()} is waiting for your action."),
                ("requester", f"{what} submitted", f"Your {what.lower()} has been received and is with {it.get('currentlyWith') or 'the approver'}.")] if state == "PENDING" else []
    if before == (state, status):
        return []
    if state == "PENDING":
        reopened = before[0] == "COMPLETED"
        return [("approvers", f"Action needed: {what} from {who}", f"{who}'s {what.lower()} {'was reopened and ' if reopened else ''}is waiting for your action."),
                ("requester", f"{what}: {it.get('statusLabel')}", f"Your {what.lower()} {'was reopened' if reopened else 'moved to the next stage'}: {it.get('statusLabel')}"
                                                                   f"{', now with ' + it['currentlyWith'] if it.get('currentlyWith') else ''}.")]
    return [("requester", f"{what}: {it.get('statusLabel')}", f"Your {what.lower()} is now {str(it.get('statusLabel') or status).lower()}.")]


def _note_mails(before_ids: set, base_url: str) -> list:
    """One email per person for the in-app notifications this change created (several are listed together)."""
    by_user: dict = {}
    for n in db_store.notifications:
        if n.get("_id") in before_ids:
            continue
        for uid in [n.get("recipientUserId")] + list(n.get("recipientUserIds") or []):
            if uid:
                by_user.setdefault(uid, []).append(n)
    mails = []
    for uid, notes in by_user.items():
        user = db_store.users.get(uid)
        if not user or not user.get("isActive", True):
            continue
        p = _person(user)
        if not p:
            continue
        notes = list(reversed(notes))  # oldest first
        if len(notes) == 1:
            subject, intro, rows = notes[0].get("title") or "Update", notes[0].get("message") or "", []
        else:
            subject, intro = f"{len(notes)} updates: {notes[0].get('title')}", "Here is what changed:"
            rows = [(n.get("title") or "Update", n.get("message") or "") for n in notes]
        mails.append({**_email(p, subject, intro, rows, f"{base_url}/" if base_url else ""),
                      "_meta": {"type": "notification", "id": notes[0].get("_id"), "audience": "notification", "status": notes[0].get("type")}})
    return mails


def _onboarding_document(rid: str, raw) -> bool:
    return isinstance(raw, dict) and (raw.get("source") == "ONBOARDING" or str(rid).startswith("onb_"))


def _flow_mails(before_states: dict, actor: Optional[dict], base_url: str) -> list:
    from app.routes.workflow import FLOWS
    actor_id = (actor or {}).get("_id")
    actor_email = ((actor or {}).get("email") or "").lower()
    mails = []
    for key, now in _snapshot().items():
        before = before_states.get(key)
        if before == now[:2] or _announced.get(key) == now[:2]:
            continue
        _announced[key] = now[:2]
        f = FLOWS.get(key[0])
        events = [e for e in _events(f, before, now) if e[0] not in ALREADY_EMAILED.get(f.id, ())] if f else []
        if f and f.id == "document" and _onboarding_document(key[1], now[3]):
            # Documents on the onboarding form: HR gets one email for the whole form when it is submitted
            events = [e for e in events if e[0] != "approvers"]
        seen = set()
        for audience, subject, intro in events:
            people = _approvers(f, key[1], now[3]) if audience == "approvers" else _requesters(now[2])
            for p in people:
                addr = p["email"].lower()
                if addr in seen or p.get("userId") == actor_id or addr == actor_email:
                    continue  # one email per person per request change, never about their own action
                seen.add(addr)
                link = f"{base_url}/#/workflow" if audience == "approvers" else f"{base_url}/#{f.link}"
                buttons = []
                if audience == "approvers":
                    from app.services.automation import approval_buttons_for
                    try:
                        buttons = approval_buttons_for(p.get("userId"), f, key[1])
                    except Exception:  # noqa: BLE001 - a link problem never stops the email
                        buttons = []
                if buttons:
                    from app.services.automation import mail as auto_mail
                    built = auto_mail(p, subject, intro, _item_rows(now[2]), link if base_url else "", buttons)
                else:
                    built = _email(p, subject, intro, _item_rows(now[2]), link if base_url else "")
                mails.append({**built,
                              "_meta": {"type": f.id, "id": key[1], "audience": audience, "status": now[1]}})
    return mails


def collect(before: dict, actor: Optional[dict], base_url: str = "") -> list:
    """The emails a change needs: notification emails, then Workflow stage emails for anyone not yet told."""
    already = {a.lower() for a in (sent_in_request.get() or set())}  # the modules' own emails in this change
    mails = [m for m in _note_mails(before.get("notes") or set(), base_url) if m["to"].lower() not in already]
    told = already | {m["to"].lower() for m in mails}
    mails += [m for m in _flow_mails(before.get("flows") or {}, actor, base_url) if m["to"].lower() not in told]
    return mails


async def _deliver(mails: list) -> None:
    async def one(m: dict) -> None:
        try:
            await send_mail({k: v for k, v in m.items() if k != "_meta"})
        except Exception as err:  # noqa: BLE001 - email trouble never breaks the action itself
            print("[intimations] email error:", err)
    for i in range(0, len(mails), 10):  # ten at a time, so a payroll release to everyone stays quick
        await asyncio.gather(*(one(m) for m in mails[i:i + 10]))


async def after_change(before: Optional[dict], actor: Optional[dict], base_url: str = "", wait: bool = False) -> list:
    """Generate the intimation emails for what a request changed and send them (in the background unless wait)."""
    if before is None:
        return []
    try:
        mails = collect(before, actor, base_url)
    except Exception as err:  # noqa: BLE001 - email trouble never breaks the action itself
        print("[intimations] failed:", err)
        return []
    finally:
        sent_in_request.reset(before["explicit"])
    if mails:
        for m in mails:
            sent_log.insert(0, {"to": m["to"], "subject": m["subject"], **m["_meta"]})
        del sent_log[500:]
        if wait:
            await _deliver(mails)
        else:
            task = asyncio.get_running_loop().create_task(_deliver(mails))
            _tasks.add(task)
            task.add_done_callback(_tasks.discard)
    return mails

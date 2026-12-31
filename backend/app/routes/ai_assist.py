"""
AI features (guardrails: app/services/ai.py). Each endpoint first applies the module's own access rule.

GET  /api/ai/status                                 is AI set up on this server
POST /api/ai/payslips/{id}/explain                  plain-language payslip explanation (vs the month before)
POST /api/ai/tax/explain                            plain-language explanation of my income tax (both regimes)
POST /api/ai/expenses/read-receipt   (receipt)      read a bill: amount, date, bill no., merchant, category + checks
POST /api/ai/letters/draft           {instructions} draft a letter template with merge fields
POST /api/ai/helpdesk/triage         {subject, description}  suggest category and priority
POST /api/ai/helpdesk/tickets/{id}/assist           summary + suggested reply for the agent (never confidential tickets)

The payslip, tax and help-desk triage features also work without an AI key (rule-based), and say which was used.
"""

import json
import re
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Request

from app.auth.module_access import require_write
from app.auth.security import require_auth
from app.errors import ApiError
from app.routes.common import read_body, read_fields_and_files
from app.services import ai
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, today_str
from app.utils.workflow import my_employee_id

router = APIRouter()

PAID_SLIPS = ("APPROVED", "PAID")
LETTER_TOKENS = ("employee_name", "employee_first_name", "employee_code", "designation", "department", "location", "joining_date",
                 "probation_end_date", "reporting_manager", "employee_address", "salary", "company_name", "company_address", "letter_date")
RECEIPT_TYPES = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}
MAX_RECEIPT_BYTES = 5 * 1024 * 1024


def _rs(n) -> str:
    return f"₹{(n or 0):,.0f}"


@router.get("/ai/status")
async def ai_status(_: dict = Depends(require_auth)):
    return {"available": ai.available()}


# ------------------------------------------------------------------ 1. what the HR assistant may know about me

def visible_policies(user: dict) -> list:
    """Published policies that apply to this person (drafts and other people's policies never reach the model)."""
    from app.routes.policies import _applies, _pstatus
    emp = db_store.employees.get(my_employee_id(user) or "")
    return [p for p in modules_store.get_policies() if _pstatus(p) == "PUBLISHED" and _applies(p, emp)]


def my_records(user: dict) -> str:
    """The signed-in person's own records, as text for the HR assistant. Nobody else's data; no PAN / bank numbers."""
    me = my_employee_id(user)
    emp = db_store.employees.get(me or "")
    if not emp:
        return "No employee record is linked to this login."
    from app.routes.leave import balance_view
    mgr = db_store.employees.get(emp.get("reportingManagerId") or "") or {}
    out = [f"Name: {emp.get('firstName', '')} {emp.get('lastName', '')} ({emp.get('employeeCode', '')})",
           f"Designation: {emp.get('designation') or '-'}, department: {emp.get('department') or '-'}, location: {emp.get('location') or '-'}",
           f"Joined: {emp.get('joiningDate') or '-'}; reporting manager: {(mgr.get('firstName', '') + ' ' + mgr.get('lastName', '')).strip() or '-'}",
           f"Today: {today_str()}"]
    try:
        bal = balance_view(me)
        out.append("Leave balance: " + "; ".join(
            f"{b['name']} ({b['code']}): {b['available'] if b['available'] is not None else 'unpaid'} available, {b['used']} used, {b['pending']} pending"
            for b in bal))
    except Exception:  # noqa: BLE001
        pass
    leaves = sorted((r for r in modules_store.leaveRequests.values() if r.get("employeeId") == me), key=lambda r: r.get("appliedAt") or "", reverse=True)[:5]
    if leaves:
        out.append("Recent leave requests: " + "; ".join(f"{r.get('leaveType')} {r.get('startDate')} to {r.get('endDate')} ({r.get('days')} d): {r.get('status')}" for r in leaves))
    month = today_str()[:7]
    att = [r for r in db_store.attendanceRecords.values() if r.get("employeeId") == me and (r.get("date") or "").startswith(month)]
    if att:
        counts: dict = {}
        for r in att:
            counts[r.get("status") or "UNKNOWN"] = counts.get(r.get("status") or "UNKNOWN", 0) + 1
        out.append(f"Attendance this month ({month}): " + ", ".join(f"{k.replace('_', ' ').lower()} {v}" for k, v in sorted(counts.items())))
    slips = sorted((p for p in modules_store.payslips.values() if p.get("employeeId") == me and p.get("status") in PAID_SLIPS),
                   key=lambda p: p.get("month") or "", reverse=True)[:3]
    for p in slips:
        ded = ", ".join(f"{k} {_rs(v)}" for k, v in _lines(p)[1].items() if v)
        out.append(f"Payslip {p.get('month')}: gross {_rs(p.get('grossSalary'))}, deductions {_rs(p.get('totalDeductions'))} ({ded or 'none'}), "
                   f"net {_rs(p.get('netSalary'))}, loss-of-pay days {p.get('lopDays') or 0}, status {p.get('status')}")
    claims = sorted((c for c in modules_store.expenseClaims.values() if c.get("employeeId") == me), key=lambda c: c.get("submittedAt") or "", reverse=True)[:5]
    if claims:
        out.append("Recent expense claims: " + "; ".join(f"{c.get('title')} {_rs(c.get('amount'))}: {c.get('status')}" for c in claims))
    assets = [a for a in getattr(modules_store, "assets", {}).values() if a.get("employeeId") == me and a.get("status") not in ("RETURNED", "AVAILABLE")]
    if assets:
        out.append("Company assets with me: " + "; ".join(f"{a.get('name')} ({a.get('assetTag')})" for a in assets))
    tickets = [t for t in modules_store.tickets.values() if t.get("raisedByUserId") == user["_id"] and t.get("status") not in ("CLOSED",)][:5]
    if tickets:
        out.append("My help-desk tickets: " + "; ".join(f"{t.get('ticketNumber')} {t.get('subject')}: {t.get('status')}" for t in tickets))
    return "\n".join(out)


# ------------------------------------------------------------------ 2. payslip and tax explanations

_FLAT_EARNINGS = (("basicSalary", "Basic"), ("hra", "HRA"), ("conveyanceAllowance", "Conveyance"), ("medicalAllowance", "Medical"),
                  ("educationAllowance", "Education allowance"), ("lta", "LTA"), ("specialAllowance", "Special allowance"),
                  ("performanceBonus", "Bonus"))
_FLAT_DEDUCTIONS = (("providentFund", "Provident Fund"), ("professionalTax", "Professional Tax"), ("tds", "Income tax (TDS)"),
                    ("otherDeductions", "Other deductions"))


def _lines(p: dict) -> tuple:
    """({earning: amount}, {deduction: amount}) of a payslip, from its lines or the older flat fields."""
    def pick(items, flat):
        if items:
            out: dict = {}
            for i in items:
                name = i.get("name") or i.get("label") or i.get("code") or "Other"
                out[name] = round(out.get(name, 0) + (i.get("amount") or 0), 2)
            return out
        return {label: round(p.get(k) or 0, 2) for k, label in flat if p.get(k)}
    return pick(p.get("earnings"), _FLAT_EARNINGS), pick(p.get("deductions"), _FLAT_DEDUCTIONS)


def _changes(cur: dict, prev: Optional[dict]) -> list:
    if not prev:
        return []
    out = []
    for kind, a, b in (("Earning", _lines(cur)[0], _lines(prev)[0]), ("Deduction", _lines(cur)[1], _lines(prev)[1])):
        for name in sorted(set(a) | set(b)):
            d = round(a.get(name, 0) - b.get(name, 0), 2)
            if abs(d) >= 1:
                out.append({"kind": kind, "name": name, "before": b.get(name, 0), "now": a.get(name, 0), "change": d})
    for key, label in (("lopDays", "Loss-of-pay days"), ("workedDays", "Days paid")):
        if (cur.get(key) or 0) != (prev.get(key) or 0):
            out.append({"kind": "Days", "name": label, "before": prev.get(key) or 0, "now": cur.get(key) or 0,
                        "change": (cur.get(key) or 0) - (prev.get(key) or 0)})
    return sorted(out, key=lambda c: -abs(c["change"]) if c["kind"] != "Days" else 0)


def _rule_points(p: dict, prev: Optional[dict], changes: list) -> list:
    earn, ded = _lines(p)
    pts = [f"You earned {_rs(p.get('grossSalary'))} this month and {_rs(p.get('totalDeductions'))} was deducted, so {_rs(p.get('netSalary'))} is paid to you."]
    if ded:
        top = sorted(ded.items(), key=lambda x: -x[1])[:3]
        pts.append("The main deductions are " + ", ".join(f"{k} ({_rs(v)})" for k, v in top) + ".")
    if p.get("lopDays"):
        pts.append(f"{p['lopDays']:g} day(s) were unpaid (loss of pay), which lowers the earnings for the month.")
    if prev:
        diff = round((p.get("netSalary") or 0) - (prev.get("netSalary") or 0), 2)
        if abs(diff) >= 1:
            pts.append(f"Your take-home is {_rs(abs(diff))} {'higher' if diff > 0 else 'lower'} than {prev.get('monthName') or prev.get('month')}.")
            for c in [c for c in changes if c["kind"] != "Days"][:3]:
                pts.append(f"{c['name']} {'went up' if c['change'] > 0 else 'went down'} by {_rs(abs(c['change']))} "
                           f"({_rs(c['before'])} → {_rs(c['now'])}){' and is deducted from your pay' if c['kind'] == 'Deduction' else ''}.")
        else:
            pts.append(f"Your take-home is the same as {prev.get('monthName') or prev.get('month')}.")
    return pts


@router.post("/ai/payslips/{slip_id}/explain")
async def explain_payslip(slip_id: str, user: dict = Depends(require_auth)):
    from app.routes.payroll import READ_ALL
    p = modules_store.payslips.get(slip_id)
    mine = bool(p) and p.get("employeeId") == my_employee_id(user)
    if not p or not ((mine and p.get("status") in PAID_SLIPS) or user.get("role") in READ_ALL):
        raise ApiError(404, "Payslip not found.")
    prev = max((s for s in modules_store.payslips.values() if s.get("employeeId") == p.get("employeeId") and (s.get("month") or "") < (p.get("month") or "")
                and s.get("status") in PAID_SLIPS), key=lambda s: s.get("month") or "", default=None)
    changes = _changes(p, prev)
    points, source = _rule_points(p, prev, changes), "RULES"
    if ai.available():
        earn, ded = _lines(p)
        facts = {"month": p.get("monthName") or p.get("month"), "gross": p.get("grossSalary"), "deductions": p.get("totalDeductions"),
                 "net": p.get("netSalary"), "lossOfPayDays": p.get("lopDays") or 0, "daysPaid": p.get("workedDays"), "earnings": earn,
                 "deductionLines": ded, "previousMonth": (prev or {}).get("monthName") or (prev or {}).get("month"),
                 "previousNet": (prev or {}).get("netSalary"), "changesFromPreviousMonth": changes}
        got = await ai.ask_json(
            "Explain this employee's payslip to them in plain, friendly English (Indian payroll). Use only these figures; do not invent any. "
            "Return JSON {\"points\": [4 to 6 short sentences]}: what they got, the main deductions, and why take-home changed from the month "
            "before (name the components and amounts). Amounts in rupees with the ₹ sign.\n" + ai.data("payslip", json.dumps(facts)),
            system="You explain payslips to employees. Be accurate and brief.")
        if isinstance(got, dict) and isinstance(got.get("points"), list) and got["points"]:
            points, source = [js_str(x)[:300] for x in got["points"][:6]], "AI"
    ai.log_use(user, "PAYSLIP_EXPLAINED", "Payslip", slip_id, source)
    return {"points": points, "changes": changes, "previousMonth": (prev or {}).get("month"), "source": source}


@router.post("/ai/tax/explain")
async def explain_tax(user: dict = Depends(require_auth)):
    from app.routes.tax_declarations import compare_regimes
    c = await compare_regimes(user=user)
    regs, chosen = c["regimes"], c["chosen"]
    other = "OLD" if chosen == "NEW" else "NEW"
    gap = round(regs[other]["total"] - regs[chosen]["total"])
    points = [f"For FY {c['fy']} your yearly salary is about {_rs(c['gross'])}. You chose the {chosen.lower()} tax regime.",
              f"Under it, after the standard deduction of {_rs(regs[chosen]['standardDeduction'])}"
              + (" and your declared deductions" if regs[chosen]["lines"] else "") + f", your taxable income is {_rs(regs[chosen]['taxable'])} "
              f"and the tax for the year is {_rs(regs[chosen]['total'])} (about {_rs(regs[chosen]['total'] / 12)} a month as TDS).",
              f"Under the {other.lower()} regime it would be {_rs(regs[other]['total'])}, so your choice "
              + (f"saves you {_rs(gap)} a year." if gap > 0 else f"costs {_rs(-gap)} more a year; you can switch while the declaration window is open." if gap < 0 else "makes no difference.")]
    if regs["OLD"]["lines"]:
        points.append("Deductions counted in the old regime: " + ", ".join(f"{l['label']} {_rs(l['amount'])}" for l in regs["OLD"]["lines"][:5]) + ".")
    source = "RULES"
    if ai.available():
        facts = {"fy": c["fy"], "yearlyGross": c["gross"], "chosenRegime": chosen,
                 "regimes": {k: {kk: v[kk] for kk in ("standardDeduction", "lines", "taxable", "total") if kk in v} for k, v in regs.items()}}
        got = await ai.ask_json(
            "Explain this employee's income tax to them in plain English (Indian income tax). Use only these figures; do not invent any or give "
            "legal advice. Return JSON {\"points\": [4 to 6 short sentences]}: taxable income, yearly tax and monthly TDS, how the two regimes "
            "compare, and which declared deductions matter.\n" + ai.data("tax computation", json.dumps(facts)),
            system="You explain income tax computations to salaried employees in India. Be accurate and brief.")
        if isinstance(got, dict) and isinstance(got.get("points"), list) and got["points"]:
            points, source = [js_str(x)[:300] for x in got["points"][:6]], "AI"
    ai.log_use(user, "TAX_EXPLAINED", "TaxComputation", c["fy"], source)
    return {"points": points, "source": source}


# ------------------------------------------------------------------ 3. read an expense bill

@router.post("/ai/expenses/read-receipt")
async def read_receipt(request: Request, user: dict = Depends(require_auth)):
    from app.routes.finance import _duplicate_of, settings as fin_settings
    ai.require_available()
    _, files = await read_fields_and_files(request)
    upload = (files.get("receipt") or [None])[0]
    if not upload or not upload.filename:
        raise ApiError(400, "Choose the bill / invoice first.")
    ext = ("." + upload.filename.rsplit(".", 1)[-1].lower()) if "." in upload.filename else ""
    if ext not in RECEIPT_TYPES:
        raise ApiError(400, "The bill must be a PDF, JPG or PNG file.")
    content = await upload.read()
    if len(content) > MAX_RECEIPT_BYTES:
        raise ApiError(400, "The bill must be 5 MB or smaller.")
    limits = fin_settings()["claimLimits"]
    got = await ai.ask_json(
        "Read this bill / invoice for an employee expense claim. Return JSON with: merchant (string), billNumber (invoice / bill no., string), "
        "expenseDate (YYYY-MM-DD, the bill date), amount (number, the final total paid including taxes), currency (3-letter code), "
        f"category (exactly one of {', '.join(limits)}, the best fit), title (a short claim title, e.g. 'Taxi to client office'), "
        "confidence (0 to 1, how sure you are of the amount and date). Use null for anything you cannot read.",
        attachments=[(content, RECEIPT_TYPES[ext])], system="You read receipts accurately and never guess numbers.")
    if not isinstance(got, dict):
        raise ApiError(502, "The bill couldn't be read. Fill the details in yourself.")
    fields, warnings = {}, []
    try:
        amount = round(float(got.get("amount")), 2)
        if amount > 0:
            fields["amount"] = amount
    except (TypeError, ValueError):
        warnings.append("The total amount couldn't be read.")
    d = js_str(got.get("expenseDate") or "")[:10]
    try:
        date.fromisoformat(d)
        fields["expenseDate"] = d
        if d > today_str():
            warnings.append("The bill date is in the future; check it.")
    except ValueError:
        warnings.append("The bill date couldn't be read.")
    cat = js_str(got.get("category") or "").upper()
    if cat in limits:
        fields["category"] = cat
    for k in ("billNumber", "merchant", "title"):
        v = js_str(got.get(k) or "").strip()[:120]
        if v:
            fields[k] = v
    if fields.get("merchant") and not fields.get("title"):
        fields["title"] = fields["merchant"]
    if (got.get("currency") or "INR").upper() != "INR":
        warnings.append(f"The bill is in {js_str(got.get('currency')).upper()}; claims are in rupees, so convert the amount.")
    try:
        if float(got.get("confidence")) < 0.6:
            warnings.append("The bill was hard to read; check every field.")
    except (TypeError, ValueError):
        pass
    dup = _duplicate_of(fields.get("billNumber") or "")
    if dup:
        warnings.append(f"Bill no. {fields['billNumber']} is already on claim {dup.get('claimNumber') or dup.get('title')} ({dup.get('status')}).")
    if fields.get("category") and fields.get("amount") and fields["amount"] > limits[fields["category"]]:
        warnings.append(f"{_rs(fields['amount'])} is above the {fields['category'].title()} limit of {_rs(limits[fields['category']])} per claim.")
    ai.log_use(user, "RECEIPT_READ", "ExpenseClaim", None, "AI", fileName=upload.filename, fieldsRead=sorted(fields))
    return {"fields": fields, "warnings": warnings, "source": "AI"}


# ------------------------------------------------------------------ 4. draft a letter template

_UNSAFE_TAGS = "script|style|iframe|object|embed|form|input|button|link|meta|textarea|select|svg"
_UNSAFE_PAIR = re.compile(rf"<\s*({_UNSAFE_TAGS})\b[^>]*>.*?<\s*/\s*\1\s*>", re.I | re.S)   # the element and what is inside it
_UNSAFE_TAG = re.compile(rf"<\s*/?\s*({_UNSAFE_TAGS})\b[^>]*>", re.I)                          # any tag left on its own


def clean_letter_html(html: str) -> tuple:
    """Letter HTML that is safe to show and save, and the fields it used that don't exist."""
    h = _UNSAFE_TAG.sub("", _UNSAFE_PAIR.sub("", html or ""))
    h = re.sub(r"\son\w+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", "", h, flags=re.I)
    h = re.sub(r"(href|src)\s*=\s*([\"'])\s*javascript:[^\"']*\2", r'\1="#"', h, flags=re.I)
    unknown = []

    def token(m):
        t = m.group(1).lower()
        if t in LETTER_TOKENS:
            return "{{" + t + "}}"
        unknown.append(t)
        return f"[{t.replace('_', ' ')}]"
    h = re.sub(r"\{\{\s*([A-Za-z0-9_]+)\s*\}\}", token, h)
    return h.strip(), sorted(set(unknown))


@router.post("/ai/letters/draft")
async def draft_letter(request: Request, user: dict = Depends(require_write("core_hr"))):
    ai.require_available()
    b = await read_body(request)
    what = js_str(b.get("instructions") or "").strip()
    if len(what) < 10:
        raise ApiError(400, "Describe the letter in a sentence or two, e.g. 'warning letter for repeated late arrival, firm but polite'.")
    tone = js_str(b.get("tone") or "Formal")[:30]
    got = await ai.ask_json(
        "Write an HR letter template for an Indian company. Return JSON {\"title\": short title, \"html\": the letter}. The html uses only "
        "<p>, <br>, <strong>, <em>, <u>, <ul>, <ol>, <li>, <h2>, <h3>, <table>, <tr>, <td>. Where the employee's or company's details go, "
        f"write merge fields exactly as {{{{field}}}} using only these: {', '.join(LETTER_TOKENS)}. Start with {{{{letter_date}}}}, address the "
        "employee, and end with a sign-off for HR. Do not invent facts such as amounts or dates that are not merge fields; leave a "
        f"[bracketed blank] for them. Tone: {tone}.\n" + ai.data("request from HR", what),
        system="You draft clear, professional HR letters for Indian workplaces.")
    if not isinstance(got, dict) or not js_str(got.get("html") or "").strip():
        raise ApiError(502, "The letter couldn't be drafted right now. Try again in a moment.")
    html, unknown = clean_letter_html(js_str(got.get("html")))
    ai.log_use(user, "LETTER_DRAFTED", "LetterTemplate", None, "AI", tone=tone)
    return {"title": js_str(got.get("title") or "")[:120], "html": html, "unknownFields": unknown, "source": "AI"}


# ------------------------------------------------------------------ 5. help desk

_KEYWORDS = (("POSH", ("harass", "posh", "inappropriate touch", "sexual")), ("GRIEVANCE", ("grievance", "discriminat", "bully", "unfair treatment")),
             ("PAYROLL", ("salary", "payslip", "pay slip", "net pay", "arrear", "deduct")), ("TAX", ("tds", "form 16", "tax", "80c", "regime")),
             ("REIMBURSEMENT", ("reimburs", "expense", "claim", "bill")), ("LEAVE", ("leave", "holiday", "comp off", "comp-off", "absent")),
             ("IT", ("laptop", "password", "vpn", "email", "wifi", "wi-fi", "system", "software", "login")),
             ("ACCESS", ("access card", "id card", "permission")), ("FACILITIES", ("ac ", "chair", "desk", "parking", "cab", "canteen")),
             ("DOCUMENTS", ("letter", "certificate", "document", "experience letter")), ("BENEFITS", ("insurance", "medical", "mediclaim")),
             ("POLICY", ("policy",)))
_URGENT = ("urgent", "asap", "immediately", "not able to work", "cannot work", "can't work", "blocked", "today")


@router.post("/ai/helpdesk/triage")
async def triage(request: Request, user: dict = Depends(require_auth)):
    from app.routes.helpdesk import CATEGORY_QUEUE, SYSTEM_REPORTERS
    CATEGORY_QUEUE = {k: v for k, v in CATEGORY_QUEUE.items() if k != "SYSTEM" or user.get("role") in SYSTEM_REPORTERS}
    b = await read_body(request)
    subject, desc = js_str(b.get("subject") or "").strip()[:200], js_str(b.get("description") or "").strip()[:3000]
    if len(subject + desc) < 8:
        raise ApiError(400, "Write the subject and a short description first.")
    text = f"{subject} {desc}".lower()
    cat = next((c for c, words in _KEYWORDS if any(w in text for w in words)), "GENERAL")
    pri = "HIGH" if any(w in text for w in _URGENT) else "MEDIUM"
    reason, source = "Matched words in your subject and description.", "RULES"
    if ai.available():
        got = await ai.ask_json(
            f"Classify this employee help-desk ticket. Return JSON {{\"category\": one of {', '.join(CATEGORY_QUEUE)}, \"priority\": HIGH, MEDIUM or "
            "LOW, \"reason\": one short sentence}. Harassment goes to POSH; unfair treatment to GRIEVANCE; anything blocking work is HIGH.\n"
            + ai.data("ticket", f"Subject: {subject}\nDescription: {desc}"), system="You route HR help-desk tickets.")
        if isinstance(got, dict) and js_str(got.get("category")).upper() in CATEGORY_QUEUE:
            cat, source = js_str(got["category"]).upper(), "AI"
            pri = js_str(got.get("priority")).upper() if js_str(got.get("priority")).upper() in ("HIGH", "MEDIUM", "LOW") else pri
            reason = js_str(got.get("reason") or reason)[:200]
    return {"category": cat, "priority": pri, "reason": reason, "confidential": CATEGORY_QUEUE[cat] == "ICC", "source": source}


@router.post("/ai/helpdesk/tickets/{tid}/assist")
async def assist_ticket(tid: str, user: dict = Depends(require_auth)):
    from app.routes.helpdesk import _is_agent
    t = modules_store.tickets.get(tid)
    if not t or not _is_agent(user, t):
        raise ApiError(404, "Ticket not found.")
    if t.get("confidential") or t.get("queue") == "ICC":
        raise ApiError(403, "Confidential committee tickets are never sent to AI.")
    ai.require_available()
    thread = "\n".join(f"{'[internal note] ' if c.get('internal') else ''}{c.get('by')}: {c.get('text')}" for c in t.get("comments") or [])
    resolved = [x for x in modules_store.tickets.values() if x["_id"] != tid and x.get("category") == t.get("category")
                and x.get("status") in ("RESOLVED", "CLOSED") and not x.get("confidential")][-8:]
    similar = "\n".join(f"- {x.get('subject')}: {next((c.get('text') for c in reversed(x.get('comments') or []) if not c.get('internal')), '')}"[:400]
                        for x in resolved)
    policies = "\n".join(f"## {p.get('title')}\n{(p.get('content') or p.get('summary') or '')[:2500]}" for p in visible_policies(user)[:25])
    got = await ai.ask_json(
        "Help an HR help-desk agent with this ticket. Return JSON {\"summary\": 2-3 sentences, \"suggestedReply\": a reply to the employee "
        "(friendly, specific, no promises the policies don't support), \"policiesUsed\": [policy titles you relied on], \"nextStep\": one "
        "short suggestion for the agent}. If the policies don't answer it, say what information the agent should check.\n"
        + ai.data("ticket", f"{t.get('ticketNumber')} · {t.get('category')} · {t.get('priority')}\nSubject: {t.get('subject')}\n"
                            f"Description: {t.get('description')}\nThread:\n{thread or '(no replies yet)'}")
        + "\n" + ai.data("similar resolved tickets", similar or "(none)") + "\n" + ai.data("company policies", policies or "(none)"),
        system="You assist HR help-desk agents in an Indian company.")
    if not isinstance(got, dict) or not got.get("suggestedReply"):
        raise ApiError(502, "No suggestion right now. Try again in a moment.")
    ai.log_use(user, "TICKET_ASSISTED", "Ticket", tid, "AI", ticketNumber=t.get("ticketNumber"))
    return {"summary": js_str(got.get("summary") or "")[:800], "suggestedReply": js_str(got.get("suggestedReply"))[:3000],
            "policiesUsed": [js_str(x)[:120] for x in (got.get("policiesUsed") or [])][:6], "nextStep": js_str(got.get("nextStep") or "")[:300],
            "source": "AI"}


# ================================================================== 6. a second look for approvers (Workflow)

def _days_ago(iso: Optional[str]) -> Optional[int]:
    try:
        return (date.fromisoformat(today_str()) - date.fromisoformat(str(iso)[:10])).days
    except (TypeError, ValueError):
        return None


def _overlaps(a1: str, a2: str, b1: str, b2: str) -> bool:
    return bool(a1 and a2 and b1 and b2) and a1 <= b2 and b1 <= a2


def approval_facts(type_: str, raw, it: dict) -> list:
    """Facts that help an approver decide, worked out from the records (no AI)."""
    emp_id = it.get("employeeId")
    emp = db_store.employees.get(emp_id or "") or {}
    who = it.get("employeeName") or "The employee"
    facts = []
    age = _days_ago(it.get("submittedAt"))
    if age is not None and age >= 3:
        facts.append(f"This request has been waiting {age} days.")
    r = raw if isinstance(raw, dict) else {}
    if type_ == "leave" and r:
        from app.routes.leave import balance_view
        try:
            bal = next((b for b in balance_view(emp_id) if b["code"] == r.get("leaveType")), None)
            if bal and bal.get("available") is not None:
                left = bal["available"]
                facts.append(f"{who} has {left:g} {bal['name']} day(s) available besides this request" + (" — not enough, so part may be unpaid." if left < 0 else "."))
        except Exception:  # noqa: BLE001
            pass
        recent = [x for x in modules_store.leaveRequests.values() if x.get("employeeId") == emp_id and x.get("_id") != r.get("_id")
                  and x.get("status") in ("APPROVED", "PENDING") and (_days_ago(x.get("startDate")) or 999) <= 90]
        if recent:
            facts.append(f"{len(recent)} other leave request(s) in the last 90 days ({sum(x.get('days') or 0 for x in recent):g} days).")
        mates = [x for x in modules_store.leaveRequests.values() if x.get("employeeId") != emp_id and x.get("status") in ("APPROVED", "PENDING")
                 and (db_store.employees.get(x.get("employeeId") or "") or {}).get("reportingManagerId") == emp.get("reportingManagerId")
                 and _overlaps(r.get("startDate"), r.get("endDate"), x.get("startDate"), x.get("endDate"))]
        if mates:
            facts.append(f"{len(mates)} teammate(s) are also off on these dates: " + ", ".join(sorted({x.get('employeeName') or '' for x in mates})[:4]) + ".")
        elif emp.get("reportingManagerId"):
            facts.append("No teammates are on leave on these dates.")
    if type_ == "expense" and r:
        from app.routes.finance import settings as fin_settings
        past = [c for c in modules_store.expenseClaims.values() if c.get("employeeId") == emp_id and c.get("_id") != r.get("_id") and c.get("amount")]
        if past:
            avg = sum(c["amount"] for c in past) / len(past)
            ratio = (r.get("amount") or 0) / avg if avg else 0
            facts.append(f"{_rs(r.get('amount'))} vs this person's average claim of {_rs(avg)}" + (f" ({ratio:.1f}× higher)." if ratio >= 1.5 else "."))
            month = [c for c in past if (_days_ago(c.get("submittedAt")) or 999) <= 30]
            if len(month) >= 3:
                facts.append(f"{len(month)} other claims in the last 30 days.")
        else:
            facts.append("This is their first expense claim.")
        limit = fin_settings()["claimLimits"].get(r.get("category"))
        if limit:
            facts.append(f"{r.get('category', '').title()} limit is {_rs(limit)} per claim; this is {round((r.get('amount') or 0) / limit * 100)}% of it.")
        if r.get("duplicateFlag"):
            facts.append("The bill number matches another claim (possible duplicate).")
        if not r.get("receipt"):
            facts.append("No bill file is attached.")
    if type_ in ("regularization", "overtime", "comp_off") and r:
        same = [x for x in modules_store.attendanceRequests.values() if x.get("employeeId") == emp_id and x.get("kind") == r.get("kind")
                and x.get("_id") != r.get("_id") and (_days_ago(x.get("raisedAt")) or 999) <= 30]
        facts.append(f"{len(same)} other {it.get('typeLabel', 'similar').lower()} request(s) by {who} in the last 30 days." if same else
                     f"First such request by {who} in the last 30 days.")
    if type_ == "asset_request" and r:
        held = [a for a in getattr(modules_store, "assets", {}).values() if a.get("employeeId") == emp_id and a.get("status") not in ("RETURNED", "AVAILABLE")]
        facts.append(f"{who} already has {len(held)} company asset(s)" + (": " + ", ".join(a.get("name") or "" for a in held[:3]) if held else "") + ".")
    if not facts:
        facts.append("Nothing unusual found in the records for this request.")
    return facts


@router.post("/ai/workflow/{type_}/{rid}/insight")
async def approval_insight(type_: str, rid: str, user: dict = Depends(require_auth)):
    from app.routes.workflow import _build, _flow, _record
    f = _flow(type_)
    raw = _record(f, rid)
    it = _build(f, user, rid, raw)
    if not it:
        raise ApiError(403, "You cannot see this request.")
    facts = approval_facts(type_, raw, it)
    points, source = facts, "RULES"
    if ai.available() and len(facts) > 1:
        got = await ai.ask_json(
            "Rewrite these facts as 2 to 4 short notes for the person approving this request. Do not recommend approving or rejecting; "
            "keep every number; add nothing that is not in the facts. Return JSON {\"points\": [...]}.\n"
            + ai.data("request", f"{it.get('typeLabel')}: {it.get('title')} — {it.get('summary')}") + "\n" + ai.data("facts", "\n".join(facts)),
            system="You help managers review requests fairly. You never decide for them.")
        if isinstance(got, dict) and isinstance(got.get("points"), list) and got["points"]:
            points, source = [js_str(x)[:300] for x in got["points"][:4]], "AI"
    ai.log_use(user, "APPROVAL_INSIGHT", "Workflow", f"{type_}/{rid}", source)
    return {"points": points, "source": source}


# ================================================================== 7. payroll anomaly check

def payroll_anomalies(month: str) -> list:
    slips = [p for p in modules_store.payslips.values() if p.get("month") == month and p.get("status") not in ("CANCELLED",)]
    prev_month = f"{int(month[:4]) - (month[5:7] == '01')}-{(int(month[5:7]) - 2) % 12 + 1:02d}"
    prev = {p["employeeId"]: p for p in modules_store.payslips.values() if p.get("month") == prev_month and p.get("status") in PAID_SLIPS}
    out = []

    def add(p, severity, check, detail):
        out.append({"employeeId": p.get("employeeId"), "employeeName": p.get("employeeName"), "employeeCode": p.get("employeeCode"),
                    "severity": severity, "check": check, "detail": detail})
    accounts: dict = {}
    month_start = f"{month}-01"
    for p in slips:
        emp = db_store.employees.get(p.get("employeeId") or "") or {}
        net, before = p.get("netSalary") or 0, prev.get(p.get("employeeId"))
        if net <= 0:
            add(p, "HIGH", "Zero or negative pay", f"Net pay is {_rs(net)}.")
        if before and before.get("netSalary"):
            change = (net - before["netSalary"]) / before["netSalary"]
            if abs(change) >= 0.25 and abs(net - before["netSalary"]) >= 1000:
                add(p, "MEDIUM", "Big change in net pay", f"{_rs(before['netSalary'])} → {_rs(net)} ({change:+.0%}) vs {prev_month}.")
            pf_now = _lines(p)[1].get("Provident Fund (employee)", _lines(p)[1].get("Provident Fund", 0))
            pf_was = _lines(before)[1].get("Provident Fund (employee)", _lines(before)[1].get("Provident Fund", 0))
            if pf_was and not pf_now and (p.get("grossSalary") or 0) > 0:
                add(p, "HIGH", "PF missing", f"PF was {_rs(pf_was)} last month and is not deducted now.")
            if (p.get("tds") or 0) - (before.get("tds") or 0) >= 2000 and (p.get("tds") or 0) > 1.5 * (before.get("tds") or 0):
                add(p, "MEDIUM", "TDS jump", f"TDS {_rs(before.get('tds'))} → {_rs(p.get('tds'))}.")
        lwd = emp.get("lastWorkingDay") or emp.get("exitedOn")
        if lwd and lwd < month_start and net > 0:
            add(p, "HIGH", "Paid after leaving", f"Last working day was {lwd}, but {month} pay is {_rs(net)}.")
        if (p.get("lopDays") or 0) >= 10:
            add(p, "MEDIUM", "Many unpaid days", f"{p['lopDays']:g} loss-of-pay days.")
        for h in emp.get("bankChangeHistory") or []:
            when = str(h.get("reviewedAt") or "")[:10]
            if h.get("status") == "APPROVED" and when and 0 <= (date.fromisoformat(f"{month}-28") - date.fromisoformat(when)).days <= 35:
                add(p, "HIGH", "Bank account changed recently", f"Bank details changed on {when}, just before this payroll. Confirm with the employee.")
                break
        acct = (p.get("bankAccountNumber") or emp.get("bankAccountNumber") or "").strip()
        if acct:
            accounts.setdefault(acct, []).append(p)
        if not before and emp.get("joiningDate", "") < month_start and prev:
            add(p, "MEDIUM", "No pay last month", f"Paid in {month} but not in {prev_month}, though they joined on {emp.get('joiningDate') or '-'}.")
    for acct, ps in accounts.items():
        if len({p.get("employeeId") for p in ps}) > 1:
            for p in ps:
                add(p, "HIGH", "Shared bank account", f"Account ending {acct[-4:]} is used by {len(ps)} employees.")
    order = {"HIGH": 0, "MEDIUM": 1}
    return sorted(out, key=lambda a: (order[a["severity"]], a["employeeName"] or ""))


@router.get("/ai/payroll/{month}/anomalies")
async def payroll_check(month: str, user: dict = Depends(require_auth)):
    from app.routes.payroll import READ_ALL
    if user.get("role") not in READ_ALL:
        raise ApiError(403, "Only payroll can run this check.")
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
        raise ApiError(400, "Month must look like 2026-12.")
    found = payroll_anomalies(month)
    overview, source = (f"{len(found)} item(s) to look at before approving." if found else "Nothing unusual found."), "RULES"
    if ai.available() and found:
        got = await ai.ask_json(
            "Summarise these payroll checks for the payroll approver in 1-2 sentences: what to look at first and why. Return JSON {\"overview\": \"...\"}.\n"
            + ai.data("checks", json.dumps([{k: a[k] for k in ("severity", "check", "detail")} for a in found[:40]])),
            system="You help payroll teams catch mistakes before salaries are paid.")
        if isinstance(got, dict) and got.get("overview"):
            overview, source = js_str(got["overview"])[:400], "AI"
    ai.log_use(user, "PAYROLL_CHECKED", "PayrollRun", month, source, found=len(found))
    return {"month": month, "anomalies": found, "overview": overview, "source": source}


# ================================================================== 8. people signals (HR only)

def people_signals() -> list:
    today = today_str()
    out = []
    for emp in db_store.employees.values():
        if (emp.get("status") or "ACTIVE") not in ("ACTIVE", "PROBATION", "NOTICE_PERIOD") or emp.get("lastWorkingDay"):
            continue
        eid, reasons = emp["_id"], []
        leaves = [r for r in modules_store.leaveRequests.values() if r.get("employeeId") == eid and r.get("status") in ("APPROVED", "PENDING")
                  and 0 <= (_days_ago(r.get("startDate")) or -1) <= 120]
        edge = [r for r in leaves if r.get("startDate") and r.get("endDate") and r["startDate"] == r["endDate"]
                and date.fromisoformat(r["startDate"]).weekday() in (0, 4)]
        if len(edge) >= 3 and len(edge) >= 0.6 * len(leaves):
            reasons.append(f"{len(edge)} single-day leaves on Mondays or Fridays in the last 4 months.")
        att = [r for r in db_store.attendanceRecords.values() if r.get("employeeId") == eid]
        late_now = sum(1 for r in att if r.get("status") == "LATE" and 0 <= (_days_ago(r.get("date")) or -1) < 30)
        late_before = sum(1 for r in att if r.get("status") == "LATE" and 30 <= (_days_ago(r.get("date")) or -1) < 60)
        if late_now >= 4 and late_now > late_before:
            reasons.append(f"Late {late_now} times in the last 30 days (was {late_before} the 30 days before).")
        absent = sum(1 for r in att if r.get("status") == "ABSENT" and 0 <= (_days_ago(r.get("date")) or -1) < 30)
        if absent >= 3:
            reasons.append(f"{absent} unplanned absences in the last 30 days.")
        revisions = [r for r in emp.get("salaryRevisions") or [] if r.get("status") in ("APPROVED", "APPLIED")]
        last_raise = max((str(r.get("effectiveFrom") or "") for r in revisions), default="") or emp.get("joiningDate") or ""
        months = (_days_ago(last_raise) or 0) // 30 if last_raise else 0
        top = False
        try:
            from app.routes.performance_appraisal import compute
            from app.stores.pms_store import pms_store
            top = any((compute(a).get("finalRating") or 0) >= 4 for a in pms_store.pmsAppraisals.values()
                      if a.get("employeeId") == eid and a.get("status") in ("PUBLISHED", "CLOSED", "ACCEPTED"))
        except Exception:  # noqa: BLE001
            pass
        if months >= 24:
            reasons.append(("Rated 4+ in appraisal, but " if top else "") + f"no salary revision for {months // 12} year(s).")
        if reasons:
            out.append({"employeeId": eid, "employeeName": f"{emp.get('firstName', '')} {emp.get('lastName', '')}".strip(),
                        "employeeCode": emp.get("employeeCode"), "department": emp.get("department"), "reasons": reasons})
    return sorted(out, key=lambda x: -len(x["reasons"]))


@router.get("/ai/people/signals")
async def signals(user: dict = Depends(require_auth)):
    from app.auth.employee_access import MASTER_WRITE_ROLES
    if user.get("role") not in MASTER_WRITE_ROLES:
        raise ApiError(403, "Only HR can see people signals.")
    rows = people_signals()
    ai.log_use(user, "PEOPLE_SIGNALS_VIEWED", "Employees", None, "RULES", people=len(rows))
    return {"people": rows, "note": "Patterns to start a supportive conversation, not judgements. Check the facts with the person and their manager."}


# ================================================================== 9. writing help for reviews and feedback

_BIASED = {"aggressive": "Describes personality; say what they did and its effect.", "abrasive": "Personality label; give a specific example.",
           "emotional": "Often read as gendered; describe the behaviour instead.", "bossy": "Gendered word; describe the behaviour.",
           "culture fit": "Vague and can hide bias; name the value or behaviour.", "too young": "Refers to age.", "too old": "Refers to age.",
           "energetic": "Can imply age; describe the work instead.", "attitude": "Vague; describe what happened.",
           "lacks presence": "Vague; describe the situation and what was missing.", "for a woman": "Gendered comparison.",
           "for a man": "Gendered comparison.", "maternity": "Personal circumstances should not affect a review.",
           "pregnan": "Personal circumstances should not affect a review.", "family commitments": "Personal circumstances should not affect a review."}
_VAGUE = ("good job", "nice work", "great job", "doing well", "needs improvement", "not up to the mark", "ok work")


@router.post("/ai/writing/review")
async def writing_review(request: Request, user: dict = Depends(require_auth)):
    b = await read_body(request)
    text = js_str(b.get("text") or "").strip()[:4000]
    kind = {"self": "self-appraisal", "manager": "manager's appraisal comment", "feedback": "feedback to a colleague"}.get(js_str(b.get("kind")), "review comment")
    if len(text) < 15:
        raise ApiError(400, "Write a few sentences first.")
    low = text.lower()
    flags = [{"phrase": w, "why": why} for w, why in _BIASED.items() if w in low]
    flags += [{"phrase": w, "why": "Vague on its own; add a specific example and its result."} for w in _VAGUE if w in low]
    improved, source = None, "RULES"
    if ai.available():
        got = await ai.ask_json(
            f"Improve this {kind}: make it specific, fair and clear (situation, what was done, the result). Keep the writer's meaning, facts and "
            "voice; don't add achievements or numbers that aren't there (use [add example] where one is needed). Flag words that are vague or "
            "could show bias. Return JSON {\"improved\": \"...\", \"flags\": [{\"phrase\": \"...\", \"why\": \"...\"}]}.\n" + ai.data("text", text),
            system="You help people write fair, specific performance reviews.")
        if isinstance(got, dict) and got.get("improved"):
            improved, source = js_str(got["improved"])[:4000], "AI"
            seen = {f["phrase"].lower() for f in flags}
            flags += [{"phrase": js_str(f.get("phrase"))[:60], "why": js_str(f.get("why"))[:160]} for f in (got.get("flags") or [])
                      if isinstance(f, dict) and f.get("phrase") and js_str(f.get("phrase")).lower() not in seen][:6]
    return {"flags": flags, "improved": improved, "source": source}


# ================================================================== 10. ask your reports in plain English

@router.post("/ai/reports/ask")
async def ask_reports(request: Request, user: dict = Depends(require_auth)):
    from app.routes.reports import REPORTS, _allowed, build
    from app.routes.common import audit
    q = js_str((await read_body(request)).get("question") or "").strip()[:500]
    if len(q) < 5:
        raise ApiError(400, "Ask a question, e.g. 'headcount by department'.")
    catalog = {k: v["title"] for k, v in REPORTS.items() if _allowed(user, k)}
    if not catalog:
        raise ApiError(403, "You don't have access to any reports.")
    filler = {"by", "of", "the", "for", "in", "and", "a", "an", "to", "show", "me", "what", "is", "are", "how", "many", "report", "list", "per", "this", "last"}
    words = set(re.findall(r"[a-z]+", q.lower())) - filler
    key = max(catalog, key=lambda k: sum(3 if w in k.split("-") else 1 for w in words & (set(re.findall(r"[a-z]+", (catalog[k] + " " + k).lower())) - filler)))
    filters: dict = {}
    explanation, source = f"Closest report: {catalog[key]}.", "RULES"
    m = re.search(r"\b(20\d\d)-(0[1-9]|1[0-2])\b", q)
    if m:
        filters["month"] = m.group(0)
    if ai.available():
        got = await ai.ask_json(
            "Pick the one report that answers the question, and its filters. Today is " + today_str() + ". Return JSON {\"key\": a key from the "
            "catalog, \"filters\": {optional from (YYYY-MM-DD), to (YYYY-MM-DD), month (YYYY-MM), fy (e.g. 2026-27), department, groupBy "
            "(department, location, designation or grade)}, \"explanation\": one sentence saying which report and filters you chose}. "
            "If none fits, use the closest.\n" + ai.data("catalog", json.dumps(catalog)) + "\n" + ai.data("question", q),
            system="You map questions to HR reports.")
        if isinstance(got, dict) and got.get("key") in catalog:
            key, source = got["key"], "AI"
            explanation = js_str(got.get("explanation") or explanation)[:300]
            raw = got.get("filters") if isinstance(got.get("filters"), dict) else {}
            filters = {k: js_str(v)[:40] for k, v in raw.items() if k in ("from", "to", "month", "fy", "department", "groupBy") and v}
    data = build(user, key, filters)
    audit(user, "REPORT_VIEWED", "REPORTS", "Report", key, {"scope": data["scope"], "rows": len(data["rows"]), "askedInWords": True})
    ai.log_use(user, "REPORT_ASKED", "Report", key, source)
    return {"key": key, "title": data.get("title"), "explanation": explanation, "filters": filters, "source": source,
            "columns": [{"key": c, "label": (data.get("labels") or {}).get(c) or re.sub(r"(?<!^)(?=[A-Z])", " ", c).capitalize()}
                        for c in data.get("columns") or []],
            "rows": data.get("rows", [])[:500], "totalRows": len(data.get("rows", []))}


# ================================================================== 11. check an uploaded ID / bank document

def _name_match(a: str, b: str) -> bool:
    ta = {t for t in re.findall(r"[a-z]+", (a or "").lower()) if len(t) > 1}
    tb = {t for t in re.findall(r"[a-z]+", (b or "").lower()) if len(t) > 1}
    return bool(ta and tb) and len(ta & tb) >= min(2, len(ta), len(tb))


@router.post("/ai/documents/{doc_id}/check")
async def check_document(doc_id: str, user: dict = Depends(require_auth)):
    from app.auth.employee_access import MASTER_WRITE_ROLES
    from app.routes.common import DOCUMENTS
    from app.services import file_store
    if user.get("role") not in MASTER_WRITE_ROLES:
        raise ApiError(403, "Only HR can check documents.")
    doc = db_store.documents.get(doc_id)
    if not doc:
        raise ApiError(404, "Document not found.")
    ai.require_available()
    found = await file_store.read(DOCUMENTS, doc.get("storedFileName")) if doc.get("storedFileName") else None
    if not found:
        raise ApiError(400, "This document has no file to check.")
    content, mime = found
    mime = mime or RECEIPT_TYPES.get("." + (doc.get("fileName") or "").rsplit(".", 1)[-1].lower(), "application/pdf")
    if mime not in RECEIPT_TYPES.values():
        raise ApiError(400, "Only PDF, JPG or PNG documents can be checked.")
    got = await ai.ask_json(
        "Read this identity / bank / education document. Return JSON {\"documentType\": e.g. PAN card, Aadhaar, passport, cancelled cheque, "
        "bank statement, degree certificate, \"name\": the person's name as printed, \"dateOfBirth\": YYYY-MM-DD or null, \"idNumber\": the "
        "PAN / Aadhaar / passport / account number or null, \"ifsc\": or null, \"readable\": true/false}.",
        attachments=[(content, mime)], system="You read documents accurately and never guess.")
    if not isinstance(got, dict):
        raise ApiError(502, "The document couldn't be read right now.")
    emp = db_store.employees.get(doc.get("employeeId") or "") or {}
    full = f"{emp.get('firstName', '')} {emp.get('middleName', '')} {emp.get('lastName', '')}"
    checks = []
    name = js_str(got.get("name") or "")
    checks.append({"label": "Name", "status": "UNREADABLE" if not name else "MATCH" if _name_match(name, full) else "MISMATCH",
                   "detail": f"Document: {name or '-'} · Record: {full.split() and ' '.join(full.split())}"})
    dob, rec_dob = js_str(got.get("dateOfBirth") or "")[:10], js_str(emp.get("dob") or emp.get("dateOfBirth") or "")[:10]
    if dob or rec_dob:
        checks.append({"label": "Date of birth", "status": "UNREADABLE" if not dob else "MATCH" if dob == rec_dob else "MISMATCH" if rec_dob else "UNREADABLE",
                       "detail": f"Document: {dob or '-'} · Record: {rec_dob or '-'}"})
    number = re.sub(r"[\s-]", "", js_str(got.get("idNumber") or "")).upper()
    kind = js_str(got.get("documentType") or doc.get("category") or "").lower()
    stat, bank = emp.get("statutory") or {}, emp.get("bankInfo") or {}
    rec = (stat.get("panNumber") or emp.get("panNumber") if "pan" in kind else stat.get("aadhaarNumber") or emp.get("aadhaarNumber") if "aadhaar" in kind
           else bank.get("accountNumber") if any(w in kind for w in ("cheque", "bank", "passbook")) else None)
    rec = re.sub(r"[\s-]", "", js_str(rec or "")).upper()
    if number or rec:
        checks.append({"label": "Number", "status": "UNREADABLE" if not number else "MATCH" if rec and number == rec else "MISMATCH" if rec else "UNREADABLE",
                       "detail": f"Document: {ai.mask(number) or '-'} · Record: {ai.mask(rec) or '-'}"})
    ai.log_use(user, "DOCUMENT_CHECKED", "Document", doc_id, "AI", result=[c["status"] for c in checks])
    return {"documentType": js_str(got.get("documentType") or "")[:60], "checks": checks, "readable": bool(got.get("readable", True)),
            "note": "AI reading can be wrong. Open the document before you verify it.", "source": "AI"}


# ================================================================== 12. recruitment

def _candidate_text(c: dict) -> str:
    keep = ("fullName", "currentDesignation", "currentCompany", "skills", "summary", "education", "experienceYears", "notes", "resumeText", "headline")
    return " ".join(js_str(v if not isinstance(v, list) else ", ".join(map(str, v))) for k, v in c.items() if k in keep and v)


@router.get("/ai/recruitment/jobs/{job_id}/ranking")
async def rank_candidates(job_id: str, user: dict = Depends(require_auth)):
    from app.routes.recruitment import _is_recruiter
    from app.services.recruitment_ai import rules_score
    if not _is_recruiter(user):
        raise ApiError(403, "Only recruiters can rank candidates.")
    job = modules_store.jobOpenings.get(job_id)
    if not job:
        raise ApiError(404, "Job not found.")
    skills = job.get("skillsRequired") or []
    skills = [s.strip() for s in (skills.split(",") if isinstance(skills, str) else skills) if str(s).strip()]
    exp = re.findall(r"\d+", js_str(job.get("experienceRequired") or ""))
    jd = {"skills": skills, "experienceMin": exp[0] if exp else 0, "experienceMax": exp[1] if len(exp) > 1 else 0,
          "content": {"skills": skills}}
    rows = []
    for c in modules_store.jobCandidates.values():
        if c.get("jobId") != job_id or c.get("stage") in ("REJECTED", "WITHDRAWN"):
            continue
        sc = rules_score(jd, _candidate_text(c), c.get("experienceYears"))
        rows.append({"candidateId": c["_id"], "name": c.get("fullName"), "stage": c.get("stage"), "score": sc.get("score"),
                     "matched": sc.get("matched") or sc.get("matchedSkills") or [], "missing": sc.get("missing") or sc.get("missingSkills") or [],
                     "experienceYears": c.get("experienceYears")})
    rows.sort(key=lambda r: -(r["score"] or 0))
    ai.log_use(user, "CANDIDATES_RANKED", "JobOpening", job_id, "RULES", candidates=len(rows))
    return {"jobId": job_id, "title": job.get("title"), "skills": skills, "candidates": rows,
            "note": "Ranked by skills and experience on the profile. A starting point for shortlisting, not a decision."}


@router.post("/ai/recruitment/candidates/{cand_id}/feedback-summary")
async def feedback_summary(cand_id: str, user: dict = Depends(require_auth)):
    from app.routes.recruitment import _can_see_candidate, _present_candidate
    cand = modules_store.jobCandidates.get(cand_id)
    if not cand or not _can_see_candidate(user, cand):
        raise ApiError(404, "Candidate not found.")
    c = _present_candidate(user, cand)  # what this person may see (comments stay with HR)
    fbs = list(c.get("interviewFeedbacks") or [])
    for r in c.get("interviewRounds") or []:
        if r.get("feedback"):
            fbs.append({**r["feedback"], "round": r.get("roundName")})
        fbs += [{**v, "round": r.get("roundName")} for v in (r.get("panelFeedback") or {}).values()]
    if not fbs:
        return {"points": ["No interview feedback has been recorded yet."], "source": "RULES"}
    ratings = [num for num in (f.get("rating") for f in fbs) if isinstance(num, (int, float))]
    recs: dict = {}
    for f in fbs:
        if f.get("recommendation"):
            recs[f["recommendation"]] = recs.get(f["recommendation"], 0) + 1
    points = [f"{len(fbs)} feedback entr{'y' if len(fbs) == 1 else 'ies'}" + (f", average rating {sum(ratings) / len(ratings):.1f}/5" if ratings else "") + "."]
    if recs:
        points.append("Recommendations: " + ", ".join(f"{k.replace('_', ' ').lower()} × {v}" for k, v in recs.items()) + ".")
    source = "RULES"
    comments = [f"{f.get('round') or 'Interview'}: {f.get('comments')}" for f in fbs if f.get("comments") and f.get("comments") != "Confidential"]
    if ai.available() and comments:
        got = await ai.ask_json(
            "Summarise this interview feedback for the hiring team: consistent strengths, concerns, and where interviewers disagree. Use only what "
            "is written; don't decide for them. Return JSON {\"points\": [3 to 5 short points]}.\n" + ai.data("feedback", "\n".join(comments)[:8000]),
            system="You summarise interview feedback fairly.")
        if isinstance(got, dict) and isinstance(got.get("points"), list) and got["points"]:
            points, source = points[:2] + [js_str(x)[:300] for x in got["points"][:5]], "AI"
    ai.log_use(user, "FEEDBACK_SUMMARISED", "Candidate", cand_id, source)
    return {"points": points, "source": source}


# ================================================================== 13. policy writing assistant

@router.post("/ai/policies/draft")
async def draft_policy(request: Request, user: dict = Depends(require_auth)):
    from app.routes.policies import POLICY_AUTHORS
    if user.get("role") not in POLICY_AUTHORS:
        raise ApiError(403, "Only policy authors can draft policies.")
    ai.require_available()
    b = await read_body(request)
    title, notes = js_str(b.get("title") or "").strip()[:150], js_str(b.get("notes") or "").strip()[:3000]
    if len(title) < 3:
        raise ApiError(400, "Give the policy a title first.")
    org = next(iter(db_store.organizations.values()), {}) or {}
    got = await ai.ask_json(
        f"Draft a company policy titled '{title}' for {org.get('name') or 'an Indian company'} (India; follow Indian labour law where relevant, "
        "but don't cite section numbers you are not sure of). Plain text with numbered sections: purpose, scope, the rules, responsibilities, "
        "exceptions, and how to raise questions. Use [square brackets] for numbers the company must decide. Return JSON {\"content\": \"...\", "
        "\"summary\": \"2 sentences for employees\"}.\n" + ai.data("author's notes", notes or "(none)"),
        system="You draft clear, fair HR policies for Indian companies.")
    if not isinstance(got, dict) or not got.get("content"):
        raise ApiError(502, "The policy couldn't be drafted right now. Try again in a moment.")
    ai.log_use(user, "POLICY_DRAFTED", "Policy", None, "AI", title=title)
    return {"content": js_str(got["content"])[:20000], "summary": js_str(got.get("summary") or "")[:600], "source": "AI"}


@router.post("/ai/policies/review")
async def review_policy(request: Request, user: dict = Depends(require_auth)):
    from app.routes.policies import POLICY_AUTHORS, _pstatus
    if user.get("role") not in POLICY_AUTHORS:
        raise ApiError(403, "Only policy authors can check policies.")
    ai.require_available()
    b = await read_body(request)
    pid, title, content = js_str(b.get("policyId") or ""), js_str(b.get("title") or "")[:150], js_str(b.get("content") or "").strip()[:15000]
    if len(content) < 40:
        raise ApiError(400, "Write the policy text first.")
    others = [p for p in modules_store.get_policies() if _pstatus(p) == "PUBLISHED" and p["_id"] != pid
              and (p.get("policyGroupId") or p["_id"]) != (b.get("policyGroupId") or pid)]
    context = "\n\n".join(f"## {p.get('title')}\n{(p.get('content') or p.get('summary') or '')[:3000]}" for p in others[:30])
    got = await ai.ask_json(
        "Check this draft policy against the company's published policies. Return JSON {\"summary\": 2 plain sentences for employees, "
        "\"conflicts\": [{\"policy\": title of the other policy, \"issue\": what disagrees, e.g. different notice periods}], \"gaps\": [things a "
        "reader would ask that the draft doesn't answer], \"unclear\": [phrases that are vague]}. Only list real conflicts.\n"
        + ai.data("draft", f"# {title}\n{content}") + "\n" + ai.data("published policies", context or "(none)"),
        system="You review HR policies for consistency and clarity.")
    if not isinstance(got, dict):
        raise ApiError(502, "The policy couldn't be checked right now. Try again in a moment.")
    lst = lambda v, n: [x for x in (v or []) if x][:n] if isinstance(v, list) else []
    ai.log_use(user, "POLICY_REVIEWED", "Policy", pid or None, "AI")
    return {"summary": js_str(got.get("summary") or "")[:600],
            "conflicts": [{"policy": js_str(c.get("policy"))[:150], "issue": js_str(c.get("issue"))[:400]} for c in lst(got.get("conflicts"), 8) if isinstance(c, dict)],
            "gaps": [js_str(x)[:300] for x in lst(got.get("gaps"), 6)], "unclear": [js_str(x)[:200] for x in lst(got.get("unclear"), 6)], "source": "AI"}


# ================================================================== 14. assistant actions (always confirmed by the person first)

_WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_MON = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b"
_DATE_WORD = (r"(?:day after tomorrow|today|tomorrow|yesterday|(?:next |this |coming )?(?:mon|tues|wednes|thurs|fri|satur|sun)day"
              r"|\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?" + _MON + r"(?:\s+\d{4})?"
              r"|" + _MON + r"\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)")


def parse_day(text: str, today: Optional[date] = None) -> Optional[date]:
    """A date from words like 'tomorrow', 'next friday', '5 Jan', '05/01/2027' or '2027-01-05' (DD/MM, office calendar)."""
    from datetime import timedelta
    t = (text or "").strip().lower()
    today = today or date.fromisoformat(today_str())
    if not t:
        return None
    if t == "today":
        return today
    if t == "tomorrow":
        return today + timedelta(days=1)
    if t == "day after tomorrow":
        return today + timedelta(days=2)
    if t == "yesterday":
        return today - timedelta(days=1)
    m = re.match(r"^(next |this |coming )?(mon|tues|wednes|thurs|fri|satur|sun)day$", t)
    if m:
        target = [w[:3] for w in _WEEKDAYS].index(m.group(2)[:3])
        ahead = (target - today.weekday()) % 7
        if m.group(1) == "next " and ahead == 0 or (m.group(1) == "next " and ahead < 7 and today.weekday() >= target):
            ahead = ahead or 7
        return today + timedelta(days=ahead or 7)
    try:
        if re.match(r"^\d{4}-\d{2}-\d{2}$", t):
            return date.fromisoformat(t)
        m = re.match(r"^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$", t)
        if m:
            y = int(m.group(3)) if m.group(3) else today.year
            y = y + 2000 if y < 100 else y
            d = date(y, int(m.group(2)), int(m.group(1)))
            return d if m.group(3) or d >= today else date(y + 1, d.month, d.day)
        m = re.match(r"^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})(?:\s+(\d{4}))?$", t) or None
        if m:
            day_, mon, yr = int(m.group(1)), m.group(2)[:3], m.group(3)
        else:
            m = re.match(r"^([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$", t)
            if not m:
                return None
            day_, mon, yr = int(m.group(2)), m.group(1)[:3], m.group(3)
        if mon not in _MONTHS:
            return None
        d = date(int(yr) if yr else today.year, _MONTHS.index(mon) + 1, day_)
        return d if yr or d >= today - timedelta(days=31) else date(d.year + 1, d.month, d.day)
    except ValueError:
        return None


def _dates_in(text: str) -> list:
    return [d for d in (parse_day(m.group(0)) for m in re.finditer(_DATE_WORD, text.lower())) if d]


def _leave_type(text: str) -> Optional[str]:
    t = text.lower()
    for words, code in ((("sick", "unwell", "fever", "ill "), "SL"), (("casual",), "CL"), (("earned", "privilege", "annual", "vacation"), "EL"),
                        (("comp off", "comp-off", "compensatory"), "CO"), (("loss of pay", "lop", "unpaid"), "LOP")):
        if any(w in t for w in words):
            return code
    return None


def _rule_action(user: dict, prompt: str) -> Optional[dict]:
    from datetime import timedelta
    t = prompt.lower()
    question = re.match(r"^\s*(how|what|why|when|which|is|are|can i know|do i|does)\b", t) and not re.search(r"\b(apply|raise|send|email|regulari[sz]e)\b", t)
    if question:
        return None
    if re.search(r"\b(send|email|mail|share)\b.*\bpay ?slip", t) or re.search(r"\bpay ?slip\b.*\b(to my (e-?mail|inbox)|by e-?mail)", t):
        mon = next((i + 1 for i, m in enumerate(_MONTHS) if re.search(rf"\b{m}[a-z]*\b", t)), None)
        slips = sorted((p for p in modules_store.payslips.values() if p.get("employeeId") == my_employee_id(user) and p.get("status") in ("APPROVED", "PAID")),
                       key=lambda p: p.get("month") or "", reverse=True)
        if "last month" in t or "previous month" in t:
            slips = slips[:1] if slips else slips
        elif mon:
            slips = [p for p in slips if int((p.get("month") or "0000-00")[5:7]) == mon][:1]
        slip = slips[0] if slips else None
        if not slip:
            return {"kind": "NONE", "summary": "I couldn't find an approved payslip for that month."}
        return {"kind": "EMAIL_PAYSLIP", "params": {"month": slip["month"]},
                "summary": f"Email your payslip for {slip.get('monthName') or slip['month']} to your registered email address?"}
    if re.search(r"\bregulari[sz]", t) or re.search(r"\bforgot to (check|punch|mark)", t):
        days = _dates_in(t)
        times = re.findall(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b", re.sub(_DATE_WORD, " ", t))
        clock = []
        for h, mnt, ap in times:
            h = int(h) % 12 + (12 if ap == "pm" else 0) if ap else int(h)
            if 0 <= h < 24:
                clock.append(f"{h:02d}:{(mnt or '00')}")
        day = days[0] if days else date.fromisoformat(today_str()) - timedelta(days=1)
        return {"kind": "REGULARISE", "params": {"date": day.isoformat(), "checkInTime": clock[0] if clock else "09:30",
                                                 "checkOutTime": clock[1] if len(clock) > 1 else "18:30", "reason": "Missed punch"},
                "summary": f"Raise a regularisation for {day.isoformat()}?"}
    if re.search(r"\b(raise|create|open|log|file)\b.*\b(ticket|complaint|issue|request)\b", t):
        desc = prompt.strip()
        cat = next((c for c, words in _KEYWORDS if any(w in t for w in words)), "GENERAL")
        subject = re.sub(r"^(please\s+)?(raise|create|open|log|file)\s+(a|an)?\s*(ticket|complaint|issue|request)\s*(for|about|regarding|on)?\s*", "", desc, flags=re.I).strip()
        return {"kind": "RAISE_TICKET", "params": {"category": cat, "priority": "HIGH" if any(w in t for w in _URGENT) else "MEDIUM",
                                                   "subject": re.sub(r"[\s,.!-]*\b(urgent(ly)?|asap|please)\b[\s,.!]*", " ", subject or desc, flags=re.I).strip()[:120].capitalize() or desc[:120],
                                                   "description": desc},
                "summary": "Raise this help-desk ticket?"}
    if re.search(r"\bleave\b", t) and re.search(r"\b(apply|take|book|need|want|request|going on|put)\b", t):
        days = _dates_in(t)
        start = days[0] if days else None
        end = days[1] if len(days) > 1 else start
        m = re.search(r"\bfor (\d{1,2}) (?:working )?days?\b", t)
        if start and m and len(days) == 1:
            end = start + timedelta(days=int(m.group(1)) - 1)
        if not start:
            return {"kind": "NONE", "summary": "Which date(s) would you like leave for? For example: \"apply casual leave next Friday\"."}
        if end < start:
            start, end = end, start
        reason = re.search(r"\b(?:because|as|for|due to)\s+(?!\d)(.{3,120})$", prompt.strip(), flags=re.I)
        return {"kind": "APPLY_LEAVE", "params": {"leaveType": _leave_type(t) or "CL", "startDate": start.isoformat(), "endDate": end.isoformat(),
                                                  "isHalfDay": "half day" in t or "half-day" in t, "reason": (reason.group(1) if reason else "Personal work").strip()},
                "summary": f"Apply leave from {start.isoformat()} to {end.isoformat()}?" if end != start else f"Apply leave on {start.isoformat()}?"}
    return None


async def detect_action(user: dict, prompt: str) -> Optional[dict]:
    """A proposed action (never carried out here). Rules first; AI only tidies up the leave reason / ticket wording."""
    from app.routes import leave as lv
    act = _rule_action(user, prompt)
    if not act:
        return None
    if act["kind"] == "APPLY_LEAVE":
        lv.ensure_defaults()
        act["options"] = {"leaveTypes": [{"code": t["code"], "name": t["name"]} for t in lv._types() if t.get("isActive", True) is not False]}
    if act["kind"] == "RAISE_TICKET" and ai.available():
        got = await ai.ask_json("Turn this employee request into a help-desk ticket. Return JSON {\"subject\": short title, \"description\": "
                                "clear 1-3 sentences in the first person}.\n" + ai.data("request", prompt), system="You write clear help-desk tickets.")
        if isinstance(got, dict) and js_str(got.get("subject")).strip():
            act["params"].update({"subject": js_str(got["subject"])[:120], "description": js_str(got.get("description") or prompt)[:2000]})
    act["confirmRequired"] = True
    return act


@router.post("/ai/actions/email-payslip")
async def email_payslip(request: Request, user: dict = Depends(require_auth)):
    """The employee's own approved payslip, summarised to their own registered email (asked for through the assistant)."""
    from app.services.automation import mail, person
    from app.services.mailer import send_mail
    from app.routes.common import audit
    month = js_str((await read_body(request)).get("month") or "")[:7]
    me = my_employee_id(user)
    slip = next((p for p in modules_store.payslips.values() if p.get("employeeId") == me and p.get("month") == month and p.get("status") in ("APPROVED", "PAID")), None)
    if not me or not slip:
        raise ApiError(404, "No approved payslip for that month.")
    pp = person(user)
    if not pp:
        raise ApiError(400, "There is no email address on your login.")
    earnings, deductions = _lines(slip)
    rows = [("Month", slip.get("monthName") or month), ("Gross pay", _rs(slip.get("grossSalary"))), ("Total deductions", _rs(slip.get("totalDeductions"))),
            ("Net pay", _rs(slip.get("netSalary")))] + [(k, _rs(v)) for k, v in (list(earnings.items()) + list(deductions.items()))[:14]]
    from app.services.automation import page
    result = await send_mail(mail(pp, f"Your payslip for {slip.get('monthName') or month}", "Here is the summary of your payslip. "
                                  "Download the full payslip from My Pay in the HRMS.", rows, page("/payroll")))
    audit(user, "PAYSLIP_EMAILED", "PAYROLL", "Payslip", slip["_id"], {"month": month, "via": "assistant"})
    return {"sent": bool(result.get("delivered") or result.get("simulated")), "to": pp["email"],
            "message": f"Payslip summary sent to {pp['email']}." if result.get("delivered") or result.get("simulated") else "The email could not be sent."}


# ================================================================== 15. tax proofs: read the proof and compare with the claim

@router.post("/ai/tax-proofs/{emp_id}/{proof_id}/check")
async def check_tax_proof(emp_id: str, proof_id: str, user: dict = Depends(require_auth)):
    from app.routes import tax_declarations as td
    from app.routes.common import DOCUMENTS
    from app.services import file_store
    if user.get("role") not in td.VERIFIER_ROLES:
        raise ApiError(403, "Only payroll verifiers can check proofs.")
    if emp_id == my_employee_id(user):
        raise ApiError(403, "You cannot check your own proof.")
    found_decl = None
    for decl in modules_store.investmentDeclarations.values():
        if decl.get("employeeId") != emp_id:
            continue
        for code, it in (decl.get("items") or {}).items():
            for p in it.get("proofs") or []:
                if p.get("_id") == proof_id:
                    found_decl = (decl, code, it, p)
    if not found_decl:
        raise ApiError(404, "Proof not found.")
    decl, code, item_, proof = found_decl
    ai.require_available()
    got_file = await file_store.read(DOCUMENTS, proof.get("storedFileName")) if proof.get("storedFileName") else None
    if not got_file:
        raise ApiError(400, "This proof has no file to read.")
    content, mime = got_file
    mime = mime or RECEIPT_TYPES.get("." + (proof.get("fileName") or "").rsplit(".", 1)[-1].lower(), "application/pdf")
    if mime not in RECEIPT_TYPES.values():
        raise ApiError(400, "Only PDF, JPG or PNG proofs can be read.")
    got = await ai.ask_json(
        "Read this Indian income-tax investment / rent proof. Return JSON {\"documentType\": e.g. rent receipt, rent agreement, LIC premium receipt, "
        "PPF passbook, ELSS statement, tuition fee receipt, home loan interest certificate, health insurance premium receipt, NPS statement, "
        "\"amount\": total amount paid in rupees as a number, \"periodFrom\": YYYY-MM-DD or null, \"periodTo\": YYYY-MM-DD or null, "
        "\"payerName\": who paid, \"payeeName\": landlord / insurer / institution, \"payeePan\": landlord PAN or null, \"readable\": true/false}.",
        attachments=[(content, mime)], system="You read financial documents accurately and never guess.")
    if not isinstance(got, dict):
        raise ApiError(502, "The proof couldn't be read right now.")
    emp = db_store.employees.get(emp_id) or {}
    full = f"{emp.get('firstName', '')} {emp.get('middleName', '')} {emp.get('lastName', '')}"
    fy = decl.get("fy") or ""
    checks = []
    try:
        amount = float(got.get("amount")) if got.get("amount") not in (None, "") else None
    except (TypeError, ValueError):
        amount = None
    claimed = float(proof.get("amount") or 0)
    checks.append({"label": "Amount", "status": "UNREADABLE" if amount is None else "MATCH" if abs(amount - claimed) <= 1 else "MISMATCH",
                   "detail": f"Proof: {_rs(amount) if amount is not None else '-'} · Claimed: {_rs(claimed)}"
                             + (f" · Declared for {code}: {_rs(item_.get('declared'))}" if item_.get("declared") else "")})
    payer = js_str(got.get("payerName") or "")
    checks.append({"label": "Paid by", "status": "UNREADABLE" if not payer else "MATCH" if _name_match(payer, full) else "MISMATCH",
                   "detail": f"Proof: {payer or '-'} · Employee: {' '.join(full.split())}"})
    if re.match(r"^\d{4}-\d{2}$", fy):
        start, end = f"{fy[:4]}-04-01", f"{int(fy[:4]) + 1}-03-31"
        p_from, p_to = js_str(got.get("periodFrom") or "")[:10], js_str(got.get("periodTo") or "")[:10]
        if p_from or p_to:
            inside = (not p_from or start <= p_from <= end) and (not p_to or start <= p_to <= end)
            checks.append({"label": "Period", "status": "MATCH" if inside else "MISMATCH", "detail": f"Proof: {p_from or '?'} to {p_to or '?'} · FY {fy}: {start} to {end}"})
    kind = js_str(got.get("documentType") or "").lower()
    if "rent" in kind or "hra" in code.lower():
        pan = js_str(got.get("payeePan") or "").upper()
        need = (amount or claimed) > 100000
        checks.append({"label": "Landlord PAN", "status": "MATCH" if pan else "MISMATCH" if need else "UNREADABLE",
                       "detail": (f"Proof: {ai.mask(pan)}" if pan else "Not on the proof") + (" · needed when yearly rent is over ₹1,00,000" if need else "")})
    ai.log_use(user, "TAX_PROOF_CHECKED", "TaxProof", proof_id, "AI", result=[c["status"] for c in checks])
    return {"documentType": js_str(got.get("documentType") or "")[:60], "checks": checks,
            "note": "AI reading can be wrong. Open the proof before you verify it.", "source": "AI"}

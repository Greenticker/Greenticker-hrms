"""
Workflow: one place to review and track every approval in the HRMS.

GET  /api/workflow/types                         the workflow types, with what is waiting for me / in total
GET  /api/workflow/items?view=review|monitor&type=ALL|<id>&state=PENDING|COMPLETED&month=YYYY-MM&q=
GET  /api/workflow/items/{type}/{id}             one request: details and timeline
POST /api/workflow/items/{type}/{id}/act         {action, comment, extra}
POST /api/workflow/act                           {items: [{type, id}], action, comment}   (bulk)

Review  = requests waiting for me to act on.
Monitor = requests I may see (my own, my team's, ones I can act on, or all of a module when my role reads all of it).

Each workflow type is an adapter over the module's own records. Acting calls the module's own approve / reject
endpoint function, so its checks (maker-checker, balances, locks), notifications and audit entries all still apply.
"""
import json
from dataclasses import dataclass, field
from typing import Callable, Optional

from fastapi import APIRouter, Depends, Request

from app.auth.employee_access import MASTER_WRITE_ROLES, mask_tail
from app.auth.module_access import can_write
from app.auth.security import require_auth
from app.errors import ApiError
from app.routes.common import read_body
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str
from app.utils.workflow import employee_name, is_in_team, my_employee_id

router = APIRouter()
OWNERS = ("SUPER_ADMIN", "ADMIN")


# ------------------------------------------------------------------ plumbing

def fake_request(body: dict) -> Request:
    """A request carrying a JSON body, to call a module's endpoint function directly."""
    raw = json.dumps(body).encode()

    async def receive():
        return {"type": "http.request", "body": raw, "more_body": False}

    return Request({"type": "http", "method": "POST", "path": "/", "query_string": b"",
                    "headers": [(b"content-type", b"application/json")]}, receive)


A_APPROVE = {"id": "APPROVE", "label": "Approve", "tone": "primary", "comment": "optional"}
A_REJECT = {"id": "REJECT", "label": "Reject", "tone": "danger", "comment": "required"}
A_VERIFY = {"id": "APPROVE", "label": "Verify", "tone": "primary", "comment": "optional"}
A_SEND_BACK = {"id": "REJECT", "label": "Send back", "tone": "danger", "comment": "required"}
APPROVE_REJECT = [A_APPROVE, A_REJECT]


@dataclass
class Flow:
    id: str
    label: str
    group: str
    link: str                                   # page of the module, for "open in module"
    records: Callable[[], list]                 # [(id, raw)]
    view: Callable[[str, dict], Optional[dict]]  # normalised item, or None to leave it out
    can_act: Callable[[dict, dict], Optional[str]]  # user, raw -> capacity ("Manager", "HR", ...) or None
    act: Callable                               # async (user, rid, raw, action, comment, extra)
    read_all: tuple = ()                        # roles that see every request of this type
    actions: list = field(default_factory=lambda: list(APPROVE_REJECT))
    visible: Optional[Callable[[dict, dict], bool]] = None  # own rule instead of the default
    actions_by: Optional[dict] = None           # capacity -> actions, where a stage names its buttons differently
    link_roles: tuple = ()                      # if set, only these roles get the "open in module" link


FLOWS: dict = {}


def flow(f: Flow) -> Flow:
    FLOWS[f.id] = f
    return f


def item(*, emp_id=None, name=None, code=None, title, summary="", details=(), status, status_label=None, pending,
         with_=None, submitted=None, completed=None, timeline=(), amount=None, requested_by_user=None) -> dict:
    emp = db_store.employees.get(emp_id or "") or {}
    return {"employeeId": emp_id, "employeeName": name or employee_name(emp_id) or "", "employeeCode": code or emp.get("employeeCode") or "",
            "department": emp.get("department") or "", "title": title, "summary": summary,
            "details": [{"label": k, "value": "" if v is None else str(v)} for k, v in details if v not in (None, "")],
            "status": status, "statusLabel": status_label or status.replace("_", " ").title(), "state": "PENDING" if pending else "COMPLETED",
            "currentlyWith": with_ if pending else None, "submittedAt": submitted, "completedAt": completed,
            "timeline": [t for t in timeline if t and t.get("at")], "amount": amount, "requestedByUserId": requested_by_user}


def tl(by, action, at, comment=None) -> dict:
    return {"by": by or "", "action": action, "at": at, "comment": comment or None}


def history(h: list, label_key="action") -> list:
    return [tl(x.get("by"), js_str(x.get(label_key) or x.get("status") or "").replace("_", " ").capitalize(), x.get("at"),
               x.get("comment") or x.get("remarks") or x.get("reason")) for x in h or []]


def decision(action: str, yes="APPROVED", no="REJECTED") -> str:
    if action not in ("APPROVE", "REJECT"):
        raise ApiError(400, "Action must be APPROVE or REJECT.")
    return yes if action == "APPROVE" else no


def role_in(user: dict, roles) -> bool:
    return user.get("role") in roles


# ------------------------------------------------------------------ attendance: regularization, overtime, comp-off

def _att_flow(kind: str, fid: str, label: str) -> None:
    from app.routes import attendance_mgmt as am

    def view(rid, r):
        if kind == "REGULARIZATION":
            prev = r.get("previous") or {}
            det = [("Date", r["date"]), ("Requested punches", f"{r.get('checkInTime')} - {r.get('checkOutTime')}"),
                   ("Recorded punches", f"{prev.get('checkInTime') or '--'} - {prev.get('checkOutTime') or '--'}"), ("Reason", r.get("reason"))]
            summary = f"{r['date']} · {r.get('checkInTime')} - {r.get('checkOutTime')}"
        elif kind == "OVERTIME":
            det = [("Date", r["date"]), ("Hours", r.get("hours")), ("Amount", r.get("amount")), ("Reason", r.get("reason"))]
            summary = f"{r['date']} · {r.get('hours')} hrs"
        else:
            det = [("Worked on", r["date"]), ("Comp-off days", r.get("days")), ("Expires on", r.get("expiresOn")), ("Reason", r.get("reason"))]
            summary = f"{r['date']} · {r.get('days')} day(s)"
        if r.get("reason"):
            summary += f" · {r['reason']}"
        return item(emp_id=r["employeeId"], name=r.get("employeeName"), code=r.get("employeeCode"), title=label, summary=summary, details=det,
                    status=r["status"], pending=r["status"] == "PENDING", with_=employee_name(r.get("approverId")) or "HR",
                    submitted=r.get("raisedAt"), completed=r.get("decidedAt"),
                    timeline=[tl(r.get("employeeName"), "Submitted the request", r.get("raisedAt")),
                              tl(r.get("decidedBy"), r["status"].capitalize(), r.get("decidedAt"), r.get("comment"))])

    def can_act(user, r):
        if r["status"] != "PENDING" or not am._can_decide(user, r):
            return None
        return "Manager" if r.get("approverId") == my_employee_id(user) else "HR"

    async def act(user, rid, r, action, comment, extra):
        await am.decide_request(rid, fake_request({"decision": decision(action), "comment": comment}), user)

    flow(Flow(fid, label, "Attendance", "/attendance",
              lambda: [(k, v) for k, v in modules_store.attendanceRequests.items() if v.get("kind") == kind],
              view, can_act, act, read_all=am.ATT_READ_ALL))


_att_flow("REGULARIZATION", "regularization", "Regularization & Permission")
_att_flow("OVERTIME", "overtime", "Overtime")
_att_flow("COMP_OFF", "comp_off", "Leave Comp Off")


# ------------------------------------------------------------------ leave

def _leave():
    from app.routes import leave as lv

    def view(rid, r):
        name = lv._type(r.get("leaveType"))["name"]
        days = r.get("daysCount")
        h = history(r.get("history")) or [tl(r.get("employeeName"), "Applied", r.get("appliedAt"))]
        return item(emp_id=r["employeeId"], name=r.get("employeeName"), code=r.get("employeeCode"), title=name,
                    summary=f"{r.get('startDate')} to {r.get('endDate')} ({days:g} day{'s' if days != 1 else ''})" if isinstance(days, (int, float)) else "",
                    details=[("Leave type", name), ("From", r.get("startDate")), ("To", r.get("endDate")), ("Days", days),
                             ("Half day", "Yes" if r.get("isHalfDay") else None), ("Paid days", r.get("paidDays")), ("Loss of pay days", r.get("lopDays") or None),
                             ("Approval level", r.get("level")), ("Reason", r.get("reason"))],
                    status=r["status"], pending=r["status"] == "PENDING",
                    with_=employee_name(r.get("approverId")) or "HR", submitted=r.get("appliedAt"),
                    completed=r.get("reviewedAt") or r.get("cancelledAt"), timeline=h)

    def can_act(user, r):
        return r.get("status") == "PENDING" and lv._can_decide(user, r) or None

    async def act(user, rid, r, action, comment, extra):
        await lv.decide_leave(rid, fake_request({"status": decision(action), "comment": comment}), user)

    flow(Flow("leave", "Leave", "Leave", "/leave", lambda: list(modules_store.leaveRequests.items()), view, can_act, act,
              read_all=lv.LEAVE_READ_ALL))


_leave()


# ------------------------------------------------------------------ reimbursement (expense) claims

def _expense():
    from app.routes import finance as fin

    def view(rid, c):
        st = fin._claim_status(c)
        pending = st in ("PENDING_MANAGER", "PENDING_FINANCE")
        with_ = (employee_name(c.get("approverId")) or "Manager") if st == "PENDING_MANAGER" else "Finance"
        return item(emp_id=c["employeeId"], name=c.get("employeeName"), code=c.get("employeeCode"), title=c.get("title") or "Expense claim",
                    summary=f"{c.get('claimNumber') or ''} · {c.get('category') or ''}".strip(" ·"), amount=c.get("amount"),
                    details=[("Claim number", c.get("claimNumber")), ("Category", c.get("category")), ("Amount", c.get("amount")),
                             ("Expense date", c.get("expenseDate")), ("Bill number", c.get("billNumber")), ("Bill", c.get("receiptName")),
                             ("Duplicate check", c.get("duplicateFlag")), ("Description", c.get("description")),
                             ("Paid through", c.get("paymentMode")), ("Payroll month", c.get("payrollMonth"))],
                    status=st, pending=pending, with_=with_, submitted=c.get("submittedAt"),
                    completed=c.get("verifiedAt") or c.get("managerDecisionAt") or c.get("reviewedAt"),
                    timeline=history(c.get("history")) or [tl(c.get("employeeName"), "Submitted", c.get("submittedAt"))])

    def can_act(user, c):
        if fin._can_manager_decide(user, c):
            return "Manager"
        if fin._can_finance_decide(user, c):
            return "Finance"
        return None

    async def act(user, rid, c, action, comment, extra):
        if fin._can_manager_decide(user, c):
            await fin.manager_decision(rid, fake_request({"decision": decision(action), "comment": comment}), user)
        else:
            await fin.finance_decision(rid, fake_request({"decision": decision(action, "VERIFIED"), "comment": comment,
                                                          "acceptDuplicate": bool((extra or {}).get("acceptDuplicate"))}), user)

    flow(Flow("expense", "Reimbursement Claim", "Finance", "/expenses", lambda: list(modules_store.expenseClaims.items()), view, can_act, act,
              read_all=fin.CLAIM_APPROVER + ("ACCOUNTS", "AUDITORS"), actions_by={"Finance": [A_VERIFY, A_REJECT]}))


_expense()


# ------------------------------------------------------------------ assets

def _assets():
    from app.routes import assets as ast

    def view(rid, r):
        st = r.get("status") or ""
        return item(emp_id=r["employeeId"], name=r.get("employeeName"), title=f"Asset request: {(r.get('type') or '').title()}",
                    summary=r.get("reason") or "", details=[("Asset type", (r.get("type") or "").title()), ("Reason", r.get("reason")),
                                                            ("Manager", r.get("approverName")), ("Asset issued", r.get("assetId"))],
                    status=st, pending=st in ("PENDING_MANAGER", "PENDING_ISSUE"),
                    with_=(r.get("approverName") or "Manager") if st == "PENDING_MANAGER" else "IT / Admin (to issue the asset)",
                    submitted=r.get("raisedAt"), completed=(r.get("history") or [{}])[-1].get("at") if st not in ("PENDING_MANAGER", "PENDING_ISSUE") else None,
                    timeline=history(r.get("history")))

    def can_act(user, r):
        return "Manager" if r.get("status") == "PENDING_MANAGER" and r.get("approverId") == my_employee_id(user) else None

    async def act(user, rid, r, action, comment, extra):
        await ast.decide_request(rid, fake_request({"decision": decision(action), "comment": comment}), user)

    flow(Flow("asset_request", "Asset Request", "Assets", "/assets", lambda: list(modules_store.assetRequests.items()), view, can_act, act,
              read_all=ast.ASSET_ADMIN))

    def records():
        out = []
        for aid, a in modules_store.assets.items():
            if a.get("recovery"):
                out.append((f"{aid}~recovery", a))
            if a.get("writeOff"):
                out.append((f"{aid}~writeoff", a))
        return out

    def view2(rid, a):
        recovery = rid.endswith("~recovery")
        x = a["recovery"] if recovery else a["writeOff"]
        kind = "Asset recovery" if recovery else ("Asset write-off" if x.get("kind") == "WRITE_OFF" else "Asset disposal")
        return item(emp_id=x.get("employeeId") if recovery else None, name=None if recovery else (x.get("requestedBy") or ""),
                    title=f"{kind}: {a.get('assetTag')}", summary=x.get("reason") or "", amount=x.get("amount") if recovery else x.get("bookValue"),
                    details=[("Asset", f"{a.get('assetTag')} {a.get('name') or a.get('model') or ''}".strip()), ("Amount", x.get("amount")),
                             ("Book value", x.get("bookValue")), ("Reason", x.get("reason")), ("Requested by", x.get("requestedBy")),
                             ("Payroll month", x.get("payrollMonth"))],
                    status=x["status"], pending=x["status"] == "PENDING_FINANCE", with_="Finance", submitted=x.get("requestedAt"),
                    completed=x.get("decidedAt"), requested_by_user=x.get("requestedByUserId"),
                    timeline=[tl(x.get("requestedBy"), "Requested", x.get("requestedAt"), x.get("reason")),
                              tl(x.get("decidedBy"), x["status"].capitalize(), x.get("decidedAt"), x.get("comment"))])

    def can_act2(user, a, rid=""):
        return None  # replaced below (needs the id)

    async def act2(user, rid, a, action, comment, extra):
        aid = rid.split("~")[0]
        if rid.endswith("~recovery"):
            await ast.decide_recovery(aid, fake_request({"decision": decision(action), "comment": comment}), user)
        else:
            await ast.decide_write_off(aid, fake_request({"decision": decision(action), "comment": comment}), user)

    f = flow(Flow("asset_recovery", "Asset Recovery / Write-off", "Assets", "/assets", records, view2, can_act2, act2,
                  read_all=ast.ASSET_ADMIN + ast.FIN_APPROVER))
    f.can_act_id = lambda user, rid, a: _asset_fin_can_act(user, rid, a, ast)  # type: ignore[attr-defined]


def _asset_fin_can_act(user, rid, a, ast):
    x = a.get("recovery") if rid.endswith("~recovery") else a.get("writeOff")
    if not x or x.get("status") != "PENDING_FINANCE" or not role_in(user, ast.FIN_APPROVER) or x.get("requestedByUserId") == user["_id"]:
        return None
    if rid.endswith("~recovery") and x.get("employeeId") == my_employee_id(user):
        return None
    return "Finance"


_assets()


# ------------------------------------------------------------------ help desk

def _helpdesk():
    from app.routes import helpdesk as hd

    def view(rid, t):
        comments = [tl(c.get("by"), "Resolution" if c.get("resolution") else "Comment", c.get("at"), c.get("text"))
                    for c in t.get("comments") or [] if not c.get("internal")]
        return item(emp_id=t.get("employeeId"), name=t.get("employeeName"), title=t.get("subject") or "Ticket",
                    summary=f"{t.get('ticketNumber') or ''} · {(t.get('category') or '').title()}".strip(" ·"),
                    details=[("Ticket", t.get("ticketNumber")), ("Category", (t.get("category") or "").title()), ("Priority", t.get("priority")),
                             ("Queue", (t.get("queue") or "").replace("_", " / ")), ("Due", (t.get("dueAt") or "")[:16].replace("T", " ")),
                             ("SLA breached", "Yes" if t.get("slaBreached") else None), ("Description", t.get("description"))],
                    status=t["status"], pending=t["status"] in hd.OPEN_STATES, with_=f"{(t.get('queue') or '').replace('_', ' / ')} desk",
                    submitted=t.get("createdAt"), completed=t.get("resolvedAt") or t.get("closedAt"),
                    timeline=[tl(t.get("employeeName"), "Raised the ticket", t.get("createdAt"), None)] + comments)

    def can_act(user, t):
        return "Help desk" if t["status"] in hd.OPEN_STATES and hd._is_agent(user, t) and not hd._is_raiser(user, t) else None

    async def act(user, rid, t, action, comment, extra):
        if action != "APPROVE":
            raise ApiError(400, "A ticket can only be resolved here.")
        await hd.resolve(rid, fake_request({"resolution": comment}), user)

    flow(Flow("helpdesk", "Help Desk", "Help Desk", "/hr_requests", lambda: list(modules_store.tickets.items()), view, can_act, act,
              actions=[{"id": "APPROVE", "label": "Resolve", "tone": "primary", "comment": "required"}],
              visible=lambda user, t: hd._can_view(user, t)))


_helpdesk()


# ------------------------------------------------------------------ employee data changes (bank, personal details)

def _changes():
    from app.routes import employees as em

    def recs(pending_key, history_key):
        def run():
            out = []
            for eid, e in db_store.employees.items():
                for i, h in enumerate(e.get(history_key) or []):
                    out.append((f"{eid}~{i}", (e, h)))
                p = e.get(pending_key) or {}
                if p.get("status") == "PENDING":
                    out.append((f"{eid}~pending", (e, p)))
            return out
        return run

    def can_act(user, raw):
        e, p = raw
        if p.get("status") != "PENDING" or not role_in(user, MASTER_WRITE_ROLES):
            return None
        if e["_id"] == my_employee_id(user) or p.get("requestedByUserId") == user["_id"]:
            return None
        return "HR"

    def base(e, p, title, summary, det):
        return item(emp_id=e["_id"], title=title, summary=summary, details=det, status=p.get("status") or "PENDING",
                    pending=p.get("status") == "PENDING", with_="HR (verification)", submitted=p.get("requestedAt"),
                    completed=p.get("reviewedAt"), requested_by_user=p.get("requestedByUserId"),
                    timeline=[tl(p.get("requestedByName"), "Requested the change", p.get("requestedAt"), p.get("reason")),
                              tl(p.get("reviewedByName"), (p.get("status") or "").capitalize(), p.get("reviewedAt"), p.get("reviewComment"))])

    def bank_view(rid, raw):
        e, p = raw
        acct = p.get("accountNumberMasked") or mask_tail(p.get("accountNumber"))
        return base(e, p, "Bank account change", f"{p.get('bankName') or ''} {acct}".strip(),
                    [("Bank", p.get("bankName")), ("Account holder", p.get("accountHolder")), ("Account number", acct),
                     ("IFSC", p.get("ifsc")), ("Branch", p.get("branch")), ("Requested by", p.get("requestedByName"))])

    def personal_view(rid, raw):
        e, p = raw
        prev = p.get("previous") or {}
        det = []
        for k, v in (p.get("changes") or {}).items():
            fmt = (lambda x: ", ".join(str(y) for y in x.values() if y) if isinstance(x, dict) else (x or "--"))
            det.append((em.PERSONAL_CHANGE_LABELS.get(k, k), f"{fmt(prev.get(k))}  ->  {fmt(v)}"))
        det += [("Proof files", len(p.get("proofs") or []) or None), ("Requested by", p.get("requestedByName"))]
        return base(e, p, "Personal details change", ", ".join(em.PERSONAL_CHANGE_LABELS.get(k, k) for k in p.get("changes") or {}), det)

    async def bank_act(user, rid, raw, action, comment, extra):
        await em.review_bank_change(raw[0]["_id"], fake_request({"decision": decision(action), "comment": comment}), user)

    async def personal_act(user, rid, raw, action, comment, extra):
        await em.review_personal_change(raw[0]["_id"], fake_request({"decision": decision(action), "comment": comment}), user)

    flow(Flow("bank_change", "Bank Account Change", "People", "/employees", recs("pendingBankChange", "bankChangeHistory"),
              bank_view, can_act, bank_act, read_all=MASTER_WRITE_ROLES))
    flow(Flow("personal_change", "Personal Details Change", "People", "/employees", recs("pendingPersonalChange", "personalChangeHistory"),
              personal_view, can_act, personal_act, read_all=MASTER_WRITE_ROLES))


_changes()


# ------------------------------------------------------------------ onboarding, documents, tax proofs, insurance claims

def _onboarding():
    from app.routes import onboarding as ob

    def view(rid, s):
        st = s.get("status") or ""
        if st in ("IN_PROGRESS", "DRAFT", "INVITED", ""):
            return None  # not submitted yet
        return item(emp_id=s.get("employeeId"), name=s.get("employeeName"), code=s.get("employeeCode"), title="Employee onboarding",
                    summary=s.get("designation") or "", status=st, pending=st in ("SUBMITTED", "NEEDS_CORRECTION"),
                    with_="HR (verification)" if st == "SUBMITTED" else (s.get("employeeName") or "Employee") + " (corrections)",
                    details=[("Designation", s.get("designation")), ("Department", s.get("department")), ("Personal email", s.get("personalEmail")),
                             ("Phone", s.get("phone")), ("Documents", len(s.get("documents") or []) or None), ("HR remarks", s.get("rejectionRemarks"))],
                    submitted=s.get("submittedAt") or s.get("createdAt"), completed=s.get("verifiedAt") or s.get("updatedAt"),
                    timeline=[tl(s.get("employeeName"), "Submitted the onboarding form", s.get("submittedAt")),
                              tl(s.get("verifiedBy") or "HR", st.replace("_", " ").capitalize(), s.get("verifiedAt") or (s.get("updatedAt") if st != "SUBMITTED" else None),
                                 s.get("rejectionRemarks"))])

    def can_act(user, s):
        ok = s.get("status") == "SUBMITTED" and can_write(user, "self_onboarding") and s.get("employeeId") != my_employee_id(user)
        return "HR" if ok else None

    async def act(user, rid, s, action, comment, extra):
        if action == "APPROVE":
            await ob.verify_submission(rid, user)
        else:
            await ob.request_changes(rid, fake_request({"remarks": comment}), user)

    flow(Flow("onboarding", "Employee Onboarding", "People", "/onboarding", lambda: list(db_store.onboardingSubmissions.items()),
              view, can_act, act, actions=[A_VERIFY, A_SEND_BACK], read_all=MASTER_WRITE_ROLES))


def _documents():
    from app.routes import documents as dm

    def view(rid, d):
        st = d.get("status") or "PENDING"
        return item(emp_id=d.get("employeeId"), name=d.get("employeeName"), code=d.get("employeeCode"), title=f"Document: {d.get('title') or d.get('category')}",
                    summary=d.get("category") or "", status=st, pending=st == "PENDING", with_="HR (verification)",
                    details=[("Document", d.get("title")), ("Category", d.get("category")), ("File", d.get("fileName")), ("Expiry", d.get("expiryDate")),
                             ("Uploaded by", d.get("uploadedBy")), ("Rejection reason", d.get("rejectionReason"))],
                    submitted=d.get("uploadedAt"), completed=d.get("verifiedAt"),
                    timeline=[tl(d.get("uploadedBy") or d.get("employeeName"), "Uploaded", d.get("uploadedAt")),
                              tl(d.get("verifiedBy"), st.capitalize(), d.get("verifiedAt"), d.get("rejectionReason"))])

    def can_act(user, d):
        ok = (d.get("status") or "PENDING") == "PENDING" and role_in(user, MASTER_WRITE_ROLES) and d.get("employeeId") != my_employee_id(user)
        return "HR" if ok else None

    async def act(user, rid, d, action, comment, extra):
        if action == "APPROVE":
            await dm.verify_document(rid, user)
        else:
            await dm.reject_document(rid, fake_request({"reason": comment}), user)

    flow(Flow("document", "Document Verification", "People", "/documents", lambda: list(db_store.documents.items()), view, can_act, act,
              actions=[A_VERIFY, A_REJECT], read_all=MASTER_WRITE_ROLES))


def _tax_proofs():
    from app.routes import tax_declarations as td

    def records():
        out = []
        for decl in modules_store.investmentDeclarations.values():
            for code, it in (decl.get("items") or {}).items():
                for p in it.get("proofs") or []:
                    out.append((f"{decl.get('employeeId')}~{p['_id']}", (decl, code, p)))
        return out

    def view(rid, raw):
        decl, code, p = raw
        st = p.get("status") or "SUBMITTED"
        return item(emp_id=decl.get("employeeId"), title=f"Investment proof: {code}", summary=f"FY {decl.get('fy') or ''}", amount=p.get("amount"),
                    status=st, pending=st in ("SUBMITTED", "PENDING"), with_="HR / Finance (verification)",
                    details=[("Section", code), ("Financial year", decl.get("fy")), ("Amount claimed", p.get("amount")),
                             ("Amount accepted", p.get("verifiedAmount") if st == "VERIFIED" else None), ("File", p.get("fileName")),
                             ("Comment", p.get("comment"))],
                    submitted=p.get("uploadedAt"), completed=p.get("verifiedAt"),
                    timeline=[tl(employee_name(decl.get("employeeId")), "Uploaded the proof", p.get("uploadedAt")),
                              tl(p.get("verifiedBy"), st.capitalize(), p.get("verifiedAt"), p.get("comment"))])

    def can_act(user, raw):
        decl, code, p = raw
        ok = (p.get("status") or "SUBMITTED") in ("SUBMITTED", "PENDING") and role_in(user, td.VERIFIER_ROLES) and decl.get("employeeId") != my_employee_id(user)
        return "Verifier" if ok else None

    async def act(user, rid, raw, action, comment, extra):
        emp_id, proof_id = rid.split("~", 1)
        await td.verify_proof(emp_id, proof_id, fake_request({"decision": decision(action, "VERIFIED"), "comment": comment}), user)

    flow(Flow("tax_proof", "Investment Proof", "Payroll & Tax", "/tax", records, view, can_act, act, actions=[A_VERIFY, A_REJECT],
              read_all=td.VERIFIER_ROLES + ("AUDITORS",)))


def _insurance():
    from app.routes import benefits as bn
    open_ = ("INTIMATED", "UNDER_REVIEW", "SUBMITTED_TO_TPA")

    def view(rid, c):
        st = c.get("status") or ""
        return item(emp_id=c["employeeId"], name=c.get("employeeName"), code=c.get("employeeCode"), title=f"Insurance claim {c.get('claimNumber') or ''}".strip(),
                    summary=f"{c.get('hospitalName') or ''} · {c.get('patientName') or ''}".strip(" ·"), amount=c.get("amountRequested"),
                    details=[("Claim number", c.get("claimNumber")), ("Patient", c.get("patientName")), ("Relation", c.get("relation")),
                             ("Hospital", c.get("hospitalName")), ("Admission date", c.get("admissionDate")), ("Claim type", c.get("claimType")),
                             ("Amount requested", c.get("amountRequested")), ("Amount approved", c.get("amountApproved")), ("Diagnosis", c.get("diagnosis"))],
                    status=st, pending=st in open_, with_="HR (insurance desk)", submitted=c.get("submittedAt"),
                    completed=(c.get("history") or [{}])[-1].get("at") if st not in open_ else None, timeline=history(c.get("history"), "status"))

    def can_act(user, c):
        return "HR" if c.get("status") in open_ and role_in(user, bn.VERIFY) and c["employeeId"] != my_employee_id(user) else None

    async def act(user, rid, c, action, comment, extra):
        await bn.update_claim(rid, fake_request({"status": decision(action), "remarks": comment}), user)

    flow(Flow("insurance_claim", "Insurance Claim", "Employee Benefits", "/insurance", lambda: list(modules_store.benefitClaims.items()),
              view, can_act, act, read_all=bn.VERIFY + ("AUDITORS",)))


_onboarding()
_documents()
_tax_proofs()
_insurance()


# ------------------------------------------------------------------ payroll: revisions, runs, unlocks

def _payroll():
    from app.routes import payroll as pay
    from app.routes import attendance_mgmt as am

    def rev_records():
        return [(f"{eid}~{r['_id']}", (e, r)) for eid, e in db_store.employees.items() for r in e.get("salaryRevisions") or [] if r.get("_id")]

    def rev_view(rid, raw):
        e, r = raw
        st = r.get("status") or ""
        return item(emp_id=e["_id"], title="Salary revision", summary=f"From {r.get('effectiveFrom')}", amount=r.get("newSalary"),
                    status=st, pending=st == "PENDING_APPROVAL", with_="Payroll checker", submitted=r.get("proposedAt"),
                    completed=r.get("approvedOn"), requested_by_user=r.get("proposedByUserId"),
                    details=[("Current annual salary", r.get("oldSalary")), ("New annual salary", r.get("newSalary")),
                             ("Effective from", r.get("effectiveFrom")), ("Reason", r.get("reason")), ("Proposed by", r.get("proposedBy"))],
                    timeline=[tl(r.get("proposedBy"), "Proposed the revision", r.get("proposedAt"), r.get("reason")),
                              tl(r.get("approvedBy"), st.capitalize(), r.get("approvedOn"), r.get("decisionComment"))])

    def rev_can(user, raw):
        e, r = raw
        ok = (r.get("status") == "PENDING_APPROVAL" and role_in(user, pay.CHECKER) and r.get("proposedByUserId") != user["_id"]
              and e["_id"] != my_employee_id(user))
        return "Payroll checker" if ok else None

    async def rev_act(user, rid, raw, action, comment, extra):
        emp_id, rev_id = rid.split("~", 1)
        await pay.decide_revision(emp_id, rev_id, fake_request({"decision": decision(action), "comment": comment}), user)

    flow(Flow("salary_revision", "Salary Revision", "Payroll & Tax", "/payroll", rev_records, rev_view, rev_can, rev_act, read_all=pay.READ_ALL))

    def run_view(month, r):
        st = r.get("status") or ""
        if st in ("DRAFT", "PREVIEW", "NONE", ""):
            return None
        t = r.get("totals") or {}
        return item(name=r.get("preparedBy") or "", title=f"Payroll for {r.get('monthName') or month}", summary=f"{t.get('employees') or ''}".strip(),
                    amount=t.get("netSalary"), status=st, pending=st == "PENDING_APPROVAL", with_="Payroll checker",
                    details=[("Month", month), ("Gross salary", t.get("grossSalary")), ("Deductions", t.get("totalDeductions")),
                             ("Net pay", t.get("netSalary")), ("Prepared by", r.get("preparedBy")), ("Sent back because", r.get("rejectionComment"))],
                    submitted=r.get("preparedAt"), completed=r.get("approvedAt"), requested_by_user=r.get("preparedByUserId"),
                    timeline=history(r.get("history")) or [tl(r.get("preparedBy"), "Prepared", r.get("preparedAt"))])

    def run_can(user, r):
        return "Payroll checker" if r.get("status") == "PENDING_APPROVAL" and role_in(user, pay.CHECKER) else None

    async def run_act(user, month, r, action, comment, extra):
        if action == "APPROVE":
            await pay.approve_payroll(fake_request({"month": month}), user)
        else:
            await pay.reject_payroll(fake_request({"month": month, "comment": comment}), user)

    flow(Flow("payroll_run", "Payroll Approval", "Payroll & Tax", "/payroll", lambda: list(modules_store.payrollRuns.items()),
              run_view, run_can, run_act, actions=[A_APPROVE, A_SEND_BACK], read_all=pay.READ_ALL))

    def unlock_flow(fid, label, store, approvers, approve_fn, link, read_all):
        def records():
            out = []
            for month, lock in store().items():
                if lock.get("unlockRequest"):
                    out.append((f"{month}~pending", (month, lock, lock["unlockRequest"])))
                for i, h in enumerate(lock.get("history") or []):
                    if h.get("action") == "UNLOCKED":
                        out.append((f"{month}~{i}", (month, lock, h)))
            return out

        def view(rid, raw):
            month, lock, x = raw
            pending = rid.endswith("~pending")
            return item(name=x.get("by") if pending else x.get("requestedBy"), title=f"{label}: {month}", summary=x.get("reason") or "",
                        status="PENDING" if pending else "UNLOCKED", pending=pending, with_="Approver (maker-checker)",
                        details=[("Month", month), ("Reason", x.get("reason")), ("Requested by", x.get("by") if pending else x.get("requestedBy")),
                                 ("Unlocked by", None if pending else x.get("by"))],
                        submitted=x.get("at") if pending else None, completed=None if pending else x.get("at"),
                        requested_by_user=x.get("byUserId") if pending else None,
                        timeline=[tl(x.get("by"), "Asked to unlock", x.get("at"), x.get("reason"))] if pending
                        else [tl(x.get("requestedBy"), "Asked to unlock", None), tl(x.get("by"), "Unlocked", x.get("at"), x.get("reason"))])

        def can(user, raw):
            month, lock, x = raw
            return "Approver" if lock.get("unlockRequest") is x and role_in(user, approvers) and x.get("byUserId") != user["_id"] else None

        async def act(user, rid, raw, action, comment, extra):
            if action != "APPROVE":
                raise ApiError(400, "An unlock request can only be approved here. If it is not needed, leave it; the month stays locked.")
            await approve_fn(raw[0], user)

        flow(Flow(fid, label, "Payroll & Tax" if fid == "payroll_unlock" else "Attendance", link, records, view, can, act,
                  actions=[A_APPROVE], read_all=read_all))

    unlock_flow("payroll_unlock", "Payroll Unlock", lambda: modules_store.payrollLocks, pay.CHECKER, pay.approve_unlock, "/payroll", pay.READ_ALL)
    unlock_flow("attendance_unlock", "Attendance Unlock", lambda: modules_store.attendanceLocks, am.UNLOCK_APPROVERS, am.approve_unlock,
                "/attendance", am.ATT_READ_ALL)


_payroll()


# ------------------------------------------------------------------ resignation / exit

def _exits():
    from app.routes import exits as ex

    def records():
        out, linked = [], set()
        for rid, r in modules_store.resignations.items():
            sep = modules_store.fullFinalSettlements.get(r.get("exitId") or "")
            if sep:
                linked.add(sep["_id"])
            out.append((rid, (r, sep)))
        for sid, sep in modules_store.fullFinalSettlements.items():
            if sid not in linked and not any(r.get("exitId") == sid for r in modules_store.resignations.values()):
                out.append((f"exit~{sid}", (None, sep)))
        return out

    def view(rid, raw):
        r, sep = raw
        base = r or sep or {}
        if r and r.get("status") == "WITHDRAWN":
            st, pending, with_ = "WITHDRAWN", False, None
        elif not sep:
            st, pending, with_ = "SUBMITTED", True, "HR (to start the exit)"
        elif sep.get("status") in ex.APPROVED:
            st, pending, with_ = sep["status"], False, None
        else:
            todo = [ex.CLEARANCE_LABELS[k] for k in ex.CLEARANCE_KEYS if not (sep.get("clearances") or {}).get(k, {}).get("cleared")]
            st, pending = "CLEARANCES" if todo else "FINAL_APPROVAL", True
            owners = ex.clearance_owners(sep)
            with_ = ", ".join(f"{ex.CLEARANCE_LABELS[k]} clearance ({owners[k]})" for k in ex.CLEARANCE_KEYS
                              if not (sep.get("clearances") or {}).get(k, {}).get("cleared")) or "HR (final exit approval)"
        clear = [(f"{ex.CLEARANCE_LABELS[k]} clearance", "Done" if (sep.get("clearances") or {}).get(k, {}).get("cleared") else "Pending")
                 for k in ex.CLEARANCE_KEYS] if sep else []
        return item(emp_id=base.get("employeeId"), name=base.get("employeeName"), code=base.get("employeeCode"), title="Resignation",
                    summary=f"Last day {(sep or {}).get('lastWorkingDay') or (r or {}).get('proposedLastWorkingDay') or ''}",
                    status=st, status_label={"CLEARANCES": "Clearances pending", "FINAL_APPROVAL": "Awaiting final approval",
                                             "HR_APPROVED": "Exit approved", "SUBMITTED": "Submitted"}.get(st), pending=pending, with_=with_,
                    details=[("Resignation date", (r or {}).get("noticeDate") or (sep or {}).get("resignationDate")),
                             ("Proposed last working day", (r or {}).get("proposedLastWorkingDay")), ("Last working day", (sep or {}).get("lastWorkingDay")),
                             ("Notice served", f"{sep.get('noticeServedDays')} of {sep.get('noticePeriodDays')} days" if sep else None),
                             ("Reason", (r or {}).get("reason")), *clear],
                    submitted=(r or {}).get("submittedOn") or (sep or {}).get("createdAt"), completed=(sep or {}).get("exitApprovedOn") or (r or {}).get("withdrawnOn"),
                    timeline=[tl(base.get("employeeName"), "Submitted the resignation", (r or {}).get("submittedOn"), (r or {}).get("reason")),
                              tl((sep or {}).get("exitApprovedBy"), "Approved the exit", (sep or {}).get("exitApprovedOn"), (sep or {}).get("exitApprovalComment")),
                              tl(base.get("employeeName"), "Withdrew the resignation", (r or {}).get("withdrawnOn"))])

    def todo_for(user, sep):
        """The leaver's manager and IT give their own clearances here (Exit Management roles use that page)."""
        if role_in(user, ex.EXIT_MANAGE_ROLES):
            return []
        return [k for k in ex.own_clearances(sep, user) if not (sep.get("clearances") or {}).get(k, {}).get("cleared")]

    def can(user, raw):
        r, sep = raw
        if not sep or sep.get("status") in ex.APPROVED or (r and r.get("status") == "WITHDRAWN"):
            return None
        if sep.get("employeeId") == my_employee_id(user):
            return None
        todo = todo_for(user, sep)
        if todo:
            return " & ".join(CLEAR_BY[k] for k in todo)
        if not role_in(user, ex.EXIT_MANAGE_ROLES):
            return None
        if any(not (sep.get("clearances") or {}).get(k, {}).get("cleared") for k in ex.CLEARANCE_KEYS):
            return None
        return "HR"

    async def act(user, rid, raw, action, comment, extra):
        key = CLEAR_ACTIONS.get(action)
        if key:
            if key not in todo_for(user, raw[1]):
                raise ApiError(403, "This clearance is not waiting for you.")
            await ex.set_clearance(raw[1]["_id"], key, fake_request({"cleared": True, "remarks": comment}), user)
            return
        if action != "APPROVE":
            raise ApiError(400, "An exit can only be approved here.")
        await ex.approve_exit(raw[1]["_id"], fake_request({"comment": comment}), user)

    CLEAR_BY = {"department": "Manager", "itAssets": "IT"}
    CLEAR_ACTIONS = {"CLEAR_DEPARTMENT": "department", "CLEAR_IT": "itAssets"}
    a_dept = {"id": "CLEAR_DEPARTMENT", "label": "Give department clearance", "tone": "primary", "comment": "required"}
    a_it = {"id": "CLEAR_IT", "label": "Give IT clearance", "tone": "primary", "comment": "required"}
    clear_actions = {"Manager": [a_dept], "IT": [a_it], "Manager & IT": [a_dept, a_it]}

    flow(Flow("resignation", "Resignation", "Exit Management", "/exit_management", records, view, can, act,
              actions=[{"id": "APPROVE", "label": "Approve exit", "tone": "primary", "comment": "optional"}], read_all=ex.EXIT_VIEW_ROLES,
              actions_by=clear_actions, link_roles=ex.EXIT_VIEW_ROLES))


_exits()


# ------------------------------------------------------------------ finance: journals, GL mappings

def _finance():
    from app.routes import finance as fin
    read_all = fin.FINANCE + ("ACCOUNTS", "AUDITORS")

    def j_view(rid, j):
        st = j.get("status") or ""
        return item(name=j.get("createdBy"), title=f"Journal {j.get('number')}", summary=j.get("narration") or "", amount=j.get("totalDebit"),
                    status=st, pending=st == "DRAFT", status_label="Waiting for approval" if st == "DRAFT" else None, with_="Finance (checker)",
                    details=[("Number", j.get("number")), ("Type", j.get("type")), ("Month", j.get("month")), ("Narration", j.get("narration")),
                             ("Total debit", j.get("totalDebit")), ("Total credit", j.get("totalCredit")), ("Lines", len(j.get("lines") or [])),
                             ("Rejection reason", j.get("comment") if st == "REJECTED" else None)],
                    submitted=j.get("createdAt"), completed=j.get("postedAt"), requested_by_user=j.get("createdByUserId"),
                    timeline=[tl(j.get("createdBy"), "Created", j.get("createdAt")), tl(j.get("approvedBy"), "Posted", j.get("postedAt")),
                              tl(j.get("rejectedBy"), "Rejected", j.get("createdAt") if st == "REJECTED" else None, j.get("comment"))])

    def j_can(user, j):
        return "Finance" if j.get("status") == "DRAFT" and role_in(user, fin.FINANCE) and j.get("createdByUserId") != user["_id"] else None

    async def j_act(user, rid, j, action, comment, extra):
        if action == "APPROVE":
            await fin.approve_journal(rid, user)
        else:
            await fin.reject_journal(rid, fake_request({"comment": comment}), user)

    flow(Flow("journal", "Journal Entry", "Finance", "/finance", lambda: list(modules_store.journals.items()), j_view, j_can, j_act, read_all=read_all))

    def g_view(rid, c):
        old = c.get("old") or {}
        return item(name=c.get("requestedBy"), title=f"GL mapping: {c.get('component')}", summary=f"{c.get('glCode')} {c.get('glName') or ''}".strip(),
                    status=c["status"], pending=c["status"] == "PENDING", with_="Finance (checker)",
                    details=[("Pay component", c.get("component")), ("Current GL", f"{old.get('glCode') or '--'} {old.get('glName') or ''}".strip()),
                             ("New GL", f"{c.get('glCode')} {c.get('glName') or ''}".strip()), ("Side", c.get("side"))],
                    submitted=c.get("requestedAt"), completed=c.get("decidedAt"), requested_by_user=c.get("requestedByUserId"),
                    timeline=[tl(c.get("requestedBy"), "Requested", c.get("requestedAt")),
                              tl(c.get("decidedBy"), c["status"].capitalize(), c.get("decidedAt"), c.get("comment"))])

    def g_can(user, c):
        return "Finance" if c["status"] == "PENDING" and role_in(user, fin.FINANCE) and c.get("requestedByUserId") != user["_id"] else None

    async def g_act(user, rid, c, action, comment, extra):
        await fin.decide_mapping(rid, fake_request({"decision": decision(action), "comment": comment}), user)

    flow(Flow("gl_mapping", "GL Mapping Change", "Finance", "/finance", lambda: list(modules_store.glMappingChanges.items()),
              g_view, g_can, g_act, read_all=read_all))


_finance()


# ------------------------------------------------------------------ policies, recruitment, goals, roles

def _policies():
    from app.routes import policies as po

    def view(rid, p):
        st = po._pstatus(p)
        if not p.get("submittedAt"):
            return None  # never went through approval
        return item(name=p.get("submittedBy"), title=f"Policy: {p.get('title')}", summary=f"Version {p.get('version') or ''}".strip(),
                    status=st, pending=st == "PENDING_APPROVAL", with_="Second approver (HR / Admin)",
                    details=[("Policy", p.get("title")), ("Category", p.get("category")), ("Version", p.get("version")),
                             ("Effective date", p.get("effectiveDate")), ("Summary", p.get("summary")), ("Review comment", p.get("reviewComment"))],
                    submitted=p.get("submittedAt"), completed=p.get("publishedAt"), requested_by_user=p.get("createdByUserId"),
                    timeline=[tl(p.get("submittedBy"), "Sent for approval", p.get("submittedAt")),
                              tl(p.get("approvedBy") or p.get("reviewedBy"), st.replace("_", " ").capitalize(), p.get("publishedAt"), p.get("reviewComment"))])

    def can(user, p):
        ok = po._pstatus(p) == "PENDING_APPROVAL" and role_in(user, po.POLICY_AUTHORS) and p.get("createdByUserId") != user["_id"]
        return "Approver" if ok else None

    async def act(user, rid, p, action, comment, extra):
        await po.approve_policy(rid, fake_request({"decision": decision(action), "comment": comment}), user)

    flow(Flow("policy", "Policy Approval", "Policies", "/policies", lambda: list(modules_store.policies.items()), view, can, act,
              read_all=po.POLICY_AUTHORS))


def _recruitment():
    from app.routes import recruitment as rc

    def r_view(rid, raw):
        r = rc._normalize_requisition(raw)
        st = r.get("status") or ""
        if st in ("DRAFT", ""):
            return None
        return item(emp_id=r.get("requestedById"), name=r.get("requestedBy") or r.get("hiringManagerName"), title=f"Requisition: {r.get('title')}",
                    summary=r.get("department") or "", status=st, pending=st == "PENDING_APPROVAL", with_="Budget approver (Finance / Admin)",
                    details=[("Position", r.get("title")), ("Department", r.get("department")), ("Openings", r.get("openings") or r.get("positions")),
                             ("Hiring manager", r.get("hiringManagerName")), ("Budget", r.get("budget") or r.get("salaryMax")),
                             ("Review note", r.get("reviewNote"))],
                    submitted=r.get("createdAt") or r.get("submittedAt"), completed=r.get("reviewedAt"), requested_by_user=r.get("requestedByUserId"),
                    timeline=history(r.get("history")) or [tl(r.get("requestedBy"), "Raised", r.get("createdAt"))])

    def r_can(user, raw):
        r = rc._normalize_requisition(raw)
        me = my_employee_id(user)
        if r.get("status") != "PENDING_APPROVAL" or not role_in(user, rc.APPROVER_ROLES):
            return None
        if r.get("requestedByUserId") == user["_id"] or (me and me in (r.get("requestedById"), r.get("hiringManagerId"))):
            return None
        return "Budget approver"

    async def r_act(user, rid, raw, action, comment, extra):
        await rc.review_requisition(rid, fake_request({"decision": decision(action), "comment": comment}), user)

    flow(Flow("requisition", "Job Requisition", "Hiring", "/recruitment", lambda: list(modules_store.requirements.items()),
              r_view, r_can, r_act, read_all=rc.APPROVER_ROLES))

    def o_view(cid, c):
        o = c.get("offer") or {}
        if not (o.get("status") == "PENDING_APPROVAL" or o.get("approval")):
            return None
        ap = o.get("approval") or {}
        st = o.get("status") if o.get("status") == "PENDING_APPROVAL" else ap.get("decision") or o.get("status") or ""
        return item(name=c.get("name") or f"{c.get('firstName') or ''} {c.get('lastName') or ''}".strip(), title=f"Offer: {o.get('designation') or c.get('jobTitle') or ''}",
                    summary="Above the salary band" if o.get("aboveBand") else "", amount=o.get("annualCtc"),
                    status=st, pending=o.get("status") == "PENDING_APPROVAL", with_="Finance / Management",
                    details=[("Designation", o.get("designation")), ("Annual CTC", o.get("annualCtc")),
                             ("Salary band", f"{o.get('salaryBandMin')} - {o.get('salaryBandMax')}" if o.get("salaryBandMax") else None),
                             ("Joining date", o.get("joiningDate")), ("Location", o.get("location")), ("Reporting to", o.get("reportingTo")),
                             ("Offer made by", o.get("extendedBy")), ("Notes", o.get("notes"))],
                    submitted=o.get("createdAt"), completed=ap.get("at"), requested_by_user=o.get("extendedByUserId"),
                    timeline=[tl(o.get("extendedBy"), "Made the offer", o.get("createdAt"), o.get("notes")),
                              tl(ap.get("by"), (ap.get("decision") or "").capitalize(), ap.get("at"), ap.get("comment"))])

    def o_can(user, c):
        o = c.get("offer") or {}
        ok = o.get("status") == "PENDING_APPROVAL" and role_in(user, rc.APPROVER_ROLES) and o.get("extendedByUserId") != user["_id"]
        return "Approver" if ok else None

    async def o_act(user, cid, c, action, comment, extra):
        await rc.approve_offer(cid, fake_request({"decision": decision(action), "comment": comment}), user)

    flow(Flow("offer", "Offer Approval", "Hiring", "/recruitment", lambda: list(modules_store.jobCandidates.items()),
              o_view, o_can, o_act, read_all=rc.APPROVER_ROLES + ("HR",)))


def _goals():
    from app.routes import performance as pf
    from app.stores.pms_store import pms_store

    def view(sid, s):
        st = s.get("status") or ""
        if st == "DRAFT" and not s.get("trail"):
            return None
        with_ = pms_store.employee_name(s.get("managerId")) if st == "SUBMITTED" else pms_store.employee_name(s.get("reviewerId")) if st == "APPROVED" else None
        trail = [tl(t.get("by") or t.get("byName"), js_str(t.get("action") or "").replace("_", " ").capitalize(), t.get("at"), t.get("comment"))
                 for t in s.get("trail") or []]
        return item(emp_id=s.get("employeeId"), title="Goal sheet", summary=f"{len(s.get('lines') or [])} goal(s)", status=st,
                    status_label={"SUBMITTED": "With manager", "APPROVED": "With reviewer", "LOCKED": "Approved and locked"}.get(st),
                    pending=st in ("SUBMITTED", "APPROVED"), with_=with_ or "Manager",
                    details=[("Goals", len(s.get("lines") or [])), ("Manager", pms_store.employee_name(s.get("managerId"))),
                             ("Reviewer", pms_store.employee_name(s.get("reviewerId"))), ("Version", s.get("version"))],
                    submitted=s.get("submittedAt") or s.get("updatedAt"), completed=s.get("lockedAt") or (s.get("updatedAt") if st == "LOCKED" else None),
                    timeline=trail)

    def can(user, s):
        try:
            perms = pf._permissions(s, user)
        except Exception:  # noqa: BLE001 - a sheet without a cycle
            return None
        return ("Reviewer" if s.get("status") == "APPROVED" else "Manager") if perms.get("canApprove") else None

    def visible(user, s):
        try:
            return bool(pf._permissions(s, user).get("canView"))
        except Exception:  # noqa: BLE001
            return False

    async def act(user, sid, s, action, comment, extra):
        if action == "APPROVE":
            await pf.approve_sheet(sid, fake_request({"comment": comment}), user)
        else:
            await pf.send_back_sheet(sid, fake_request({"comment": comment}), user)

    flow(Flow("goal_sheet", "Goal Sheet", "Performance", "/performance", lambda: list(pms_store.pmsGoalSheets.items()), view, can, act,
              actions=[A_APPROVE, A_SEND_BACK], visible=visible))


def _roles():
    from app.routes import admin as ad

    def view(uid, u):
        p = u.get("pendingRoleChange")
        if not p:
            return None
        return item(emp_id=u.get("employeeId"), name=f"{u.get('firstName') or ''} {u.get('lastName') or ''}".strip() or u.get("email"),
                    title="Role change", summary=f"{u.get('role')} -> {p.get('role')}", status="PENDING", pending=True, with_="Super Admin",
                    details=[("Login", u.get("email")), ("Current role", u.get("role")), ("New role", p.get("role")), ("Requested by", p.get("requestedBy"))],
                    submitted=p.get("requestedAt"), requested_by_user=p.get("requestedByUserId"),
                    timeline=[tl(p.get("requestedBy"), "Asked for the role change", p.get("requestedAt"))])

    def can(user, u):
        p = u.get("pendingRoleChange")
        ok = p and user.get("role") == "SUPER_ADMIN" and u["_id"] != user["_id"] and p.get("requestedByUserId") != user["_id"]
        return "Super Admin" if ok else None

    async def act(user, uid, u, action, comment, extra):
        await ad.approve_role(uid, fake_request({"decision": decision(action)}), user)

    flow(Flow("role_change", "Role Change", "Admin", "/settings", lambda: list(db_store.users.items()), view, can, act,
              actions=[A_APPROVE, {**A_REJECT, "comment": "optional"}], read_all=OWNERS))


_policies()
_recruitment()
_goals()
_roles()


# ------------------------------------------------------------------ listing

def _can_act(f: Flow, user: dict, rid: str, raw) -> Optional[str]:
    by_id = getattr(f, "can_act_id", None)
    try:
        return by_id(user, rid, raw) if by_id else f.can_act(user, raw)
    except Exception:  # noqa: BLE001 - a broken record never breaks the whole list
        return None


def _visible(f: Flow, user: dict, raw, it: dict, capacity: Optional[str]) -> bool:
    if capacity:
        return True
    if f.visible:
        return f.visible(user, raw)
    role = user.get("role")
    if role in OWNERS or role in f.read_all:
        return True
    me = my_employee_id(user)
    if it.get("requestedByUserId") == user["_id"]:
        return True
    emp = it.get("employeeId")
    return bool(me and emp and (emp == me or is_in_team(me, emp)))


def _build(f: Flow, user: dict, rid: str, raw) -> Optional[dict]:
    try:
        it = f.view(rid, raw)
    except Exception:  # noqa: BLE001
        return None
    if not it:
        return None
    capacity = _can_act(f, user, rid, raw) if it["state"] == "PENDING" else None
    if not _visible(f, user, raw, it, capacity):
        return None
    it.update({"type": f.id, "typeLabel": f.label, "group": f.group, "id": rid, "link": f.link if not f.link_roles or role_in(user, f.link_roles) else None,
               "canAct": bool(capacity), "capacity": capacity, "actions": ((f.actions_by or {}).get(capacity) or f.actions) if capacity else [],
               "mine": bool(it.get("employeeId")) and it["employeeId"] == my_employee_id(user)})
    it.pop("requestedByUserId", None)
    return it


def _all(user: dict, type_: str = "ALL") -> list:
    out = []
    for f in FLOWS.values():
        if type_ not in ("ALL", f.id):
            continue
        try:
            records = f.records()
        except Exception:  # noqa: BLE001
            continue
        for rid, raw in records:
            it = _build(f, user, rid, raw)
            if it:
                out.append(it)
    return out


def _flow(type_: str) -> Flow:
    f = FLOWS.get(type_)
    if not f:
        raise ApiError(404, "Unknown workflow.")
    return f


def _record(f: Flow, rid: str):
    raw = next((raw for k, raw in f.records() if k == rid), None)
    if raw is None:
        raise ApiError(404, "Request not found.")
    return raw


@router.get("/workflow/types")
async def workflow_types(user: dict = Depends(require_auth)):
    items = _all(user)
    types = []
    for f in FLOWS.values():
        mine = [i for i in items if i["type"] == f.id]
        types.append({"id": f.id, "label": f.label, "group": f.group, "review": sum(1 for i in mine if i["canAct"]),
                      "pending": sum(1 for i in mine if i["state"] == "PENDING"), "total": len(mine)})
    return {"types": types, "review": sum(1 for i in items if i["canAct"])}


@router.get("/workflow/items")
async def workflow_items(view: str = "review", type: str = "ALL", state: str = "PENDING", month: Optional[str] = None,
                         q: Optional[str] = None, user: dict = Depends(require_auth)):
    if view not in ("review", "monitor"):
        raise ApiError(400, "View must be review or monitor.")
    if type != "ALL":
        _flow(type)
    items = _all(user, type)
    if view == "review":
        items = [i for i in items if i["canAct"]]
    else:
        items = [i for i in items if i["state"] == ("COMPLETED" if state == "COMPLETED" else "PENDING")]
    if month and month != "ALL":
        items = [i for i in items if (i.get("submittedAt") or i.get("completedAt") or "")[:7] == month]
    if q and q.strip():
        needle = q.strip().lower()
        items = [i for i in items if needle in f"{i['employeeName']} {i['employeeCode']} {i['title']} {i['summary']} {i['department']}".lower()]
    items.sort(key=lambda i: i.get("submittedAt") or "", reverse=view == "monitor" and state == "COMPLETED")
    return {"items": items}


@router.get("/workflow/items/{type_}/{rid}")
async def workflow_item(type_: str, rid: str, user: dict = Depends(require_auth)):
    f = _flow(type_)
    it = _build(f, user, rid, _record(f, rid))
    if not it:
        raise ApiError(403, "You cannot see this request.")
    return {"item": it}


async def _act(user: dict, type_: str, rid: str, action: str, comment: str, extra: dict) -> dict:
    f = _flow(type_)
    raw = _record(f, rid)
    capacity = _can_act(f, user, rid, raw)
    if not capacity:
        raise ApiError(403, "This request is not waiting for you.")
    spec = next((a for a in ((f.actions_by or {}).get(capacity) or f.actions) if a["id"] == action), None)
    if not spec:
        raise ApiError(400, f"{f.label} has no action {action}.")
    if spec["comment"] == "required" and not comment:
        raise ApiError(400, f"Write a comment to {spec['label'].lower()}.")
    await f.act(user, rid, raw, action, comment, extra or {})
    it = _build(f, user, rid, _record(f, rid)) if any(k == rid for k, _ in f.records()) else None
    return it or {"type": f.id, "id": rid, "state": "COMPLETED"}


@router.post("/workflow/items/{type_}/{rid}/act")
async def workflow_act(type_: str, rid: str, request: Request, user: dict = Depends(require_auth)):
    b = await read_body(request)
    action = js_str(b.get("action") or "").upper()
    comment = js_str(b.get("comment") or "").strip()
    return {"item": await _act(user, type_, rid, action, comment, b.get("extra") or {})}


@router.post("/workflow/act")
async def workflow_bulk(request: Request, user: dict = Depends(require_auth)):
    b = await read_body(request)
    picks = b.get("items") or []
    if not isinstance(picks, list) or not picks:
        raise ApiError(400, "Select at least one request.")
    action = js_str(b.get("action") or "").upper()
    comment = js_str(b.get("comment") or "").strip()
    results = []
    for p in picks[:200]:
        try:
            await _act(user, js_str(p.get("type")), js_str(p.get("id")), action, comment, {})
            results.append({"type": p.get("type"), "id": p.get("id"), "ok": True})
        except ApiError as e:
            results.append({"type": p.get("type"), "id": p.get("id"), "ok": False, "error": e.body.get("error") or str(e)})
    done = sum(1 for r in results if r["ok"])
    return {"results": results, "done": done, "failed": len(results) - done}

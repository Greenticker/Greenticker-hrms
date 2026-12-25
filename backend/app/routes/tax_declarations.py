"""
Investment declarations and proofs (TDS).

- The employee picks the regime (old / new) and declares amounts per section while HR / Finance
  keep the declaration window open. This is the only tax declaration in the app.
- In the proof window the employee uploads proofs per section; HR / Finance verify them
  (never their own). After the proof window, TDS uses verified amounts only.
- Payroll TDS (utils/payroll_engine) reads `deduction_total`.
"""

import re
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Request

from app.auth.security import require_auth, require_role
from app.errors import ApiError
from app.routes.common import DOCUMENTS, audit, read_body, read_fields_and_files, save_upload
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, now_iso, now_ms, rand_base36, today_str
from app.utils.income_tax import METRO_CITIES, PARAMETERS as TAX
from app.utils.payroll_engine import fy_of, monthly_components, payroll_settings, pf_contribution
from app.utils.workflow import actor_name, employee_name, my_employee_id, notify_employee, notify_roles
from app.auth.module_access import module_guard
from app.auth.role_sets import module_roles

router = APIRouter()
require_role = module_guard("payroll")  # role lists here follow the module's settings in Admin > Roles

VERIFIER_ROLES = module_roles("payroll", ("HR", "FINANCE"), mode="write")

# section: (label, annual cap or None, regimes it counts in)
SECTIONS = {
    "80C": ("80C – PPF, ELSS, LIC, EPF top-up, tuition fees, home-loan principal, NSC, SSY, 5-yr FD", 150000, ("OLD",)),
    "80CCD1B": ("80CCD(1B) – own NPS contribution (beyond 80C)", 50000, ("OLD",)),
    "80CCD2": ("80CCD(2) – employer NPS contribution", None, ("OLD", "NEW")),
    "80D_SELF": ("80D – health insurance: self, spouse, children", 25000, ("OLD",)),
    "80D_PARENTS": ("80D – health insurance: parents", 50000, ("OLD",)),
    "80DD": ("80DD – disabled dependant", 125000, ("OLD",)),
    "80DDB": ("80DDB – treatment of specified diseases", 100000, ("OLD",)),
    "80E": ("80E – interest on education loan", None, ("OLD",)),
    "80EEA": ("80EEA – interest on affordable housing loan", 150000, ("OLD",)),
    "80G": ("80G – donations (eligible amount)", None, ("OLD",)),
    "80GG": ("80GG – rent paid (no HRA received)", 60000, ("OLD",)),
    "80TTA": ("80TTA – savings account interest", 10000, ("OLD",)),
    "80TTB": ("80TTB – deposit interest (senior citizens)", 50000, ("OLD",)),
    "80U": ("80U – person with disability", 125000, ("OLD",)),
    "24B": ("24(b) – interest on home loan (self-occupied)", 200000, ("OLD",)),
    "HRA": ("House rent – rent paid in the year (the HRA exemption is worked out from it)", None, ("OLD",)),
    "LTA": ("LTA – travel claimed", None, ("OLD",)),
}

COMPARE_LABELS = {"80C": "80C, including your PF", "HRA": "HRA exemption"}


def _window(name: str) -> bool:
    w = payroll_settings().get(name) or {}
    return bool(w.get("open")) and (not w.get("until") or today_str() <= w["until"])


def declaration_for(emp_id: str, fy: str) -> dict:
    return modules_store.investmentDeclarations.get(f"{emp_id}:{fy}") or {"employeeId": emp_id, "fy": fy, "regime": "NEW", "npsOptIn": False, "items": {}}


def _amount(item: dict, verified_only: bool) -> float:
    proofs = item.get("proofs") or []
    verified = sum(p.get("verifiedAmount") or 0 for p in proofs if p.get("status") == "VERIFIED")
    if verified_only:
        return verified
    return max(verified, item.get("declared") or 0)


def full_year_pay(emp: dict) -> dict:
    """Yearly gross, Basic and HRA at the current salary."""
    ctc = float(emp.get("annualSalary") or 0)
    if ctc <= 0:
        return {"gross": 0.0, "basic": 0.0, "hra": 0.0}
    comp = monthly_components(emp, ctc)
    return {"gross": round(sum(amount for _, _, amount in comp["earnings"]) * 12, 2), "basic": comp["basic"] * 12,
            "hra": sum(amount for code, _, amount in comp["earnings"] if code == "HRA") * 12}


def is_metro(decl: dict, emp: dict) -> bool:
    """The city the employee chose for their rented home, else their work location."""
    if decl.get("cityType"):
        return decl["cityType"] == "METRO"
    return any(c.lower() in (emp.get("location") or "").lower() for c in METRO_CITIES)


def _employed_share(emp: dict, fy: str) -> float:
    """Months employed in the financial year, out of 12."""
    first, last = int(fy[:4]) * 12 + 3, int(fy[:4]) * 12 + 14  # April and March as month numbers
    for key, is_start in (("joiningDate", True), ("exitedOn", False), ("lastWorkingDay", False)):
        try:
            d = date.fromisoformat((emp.get(key) or "")[:10])
        except ValueError:
            continue
        n = d.year * 12 + d.month - 1
        first, last = (max(first, n), last) if is_start else (first, min(last, n))
    return max(0, last - first + 1) / 12


def hra_exemption(decl: dict, emp: dict, rent: float) -> float:
    """Least of: HRA received, rent above 10% of Basic, 50% (metro) or 40% of Basic."""
    if rent <= 0:
        return 0.0
    pay = full_year_pay(emp)
    share = TAX["hraMetroPct"] if is_metro(decl, emp) else TAX["hraOtherPct"]
    least = min(pay["hra"], rent - TAX["hraRentExcessPct"] * pay["basic"], share * pay["basic"])
    return round(max(0.0, least) * _employed_share(emp, decl.get("fy") or fy_of(today_str())), 2)


def employer_nps_cap(emp: dict, regime: str) -> float:
    return round(full_year_pay(emp)["basic"] * (TAX["pct80CCD2New"] if regime == "NEW" else TAX["pct80CCD2OldNonGovt"]))


def deduction_items(decl: dict, regime: str, projected_pf: float = 0) -> list:
    """[(section, amount counted)] for TDS, with each section's limit applied. EPF counts in 80C."""
    until = (payroll_settings().get("proofWindow") or {}).get("until")
    verified_only = bool(until) and today_str() > until
    emp = db_store.employees.get(decl.get("employeeId") or "") or {}
    items = decl.get("items") or {}
    out = []
    for code, (_, cap, regimes) in SECTIONS.items():
        if regime not in regimes:
            continue
        amt = _amount(items.get(code) or {}, verified_only)
        if code == "80C":
            amt += projected_pf
        elif code == "HRA":
            amt = hra_exemption(decl, emp, amt)
        elif code == "80CCD2":
            amt = min(amt, employer_nps_cap(emp, regime))
        if cap is not None:
            amt = min(amt, cap)
        if amt:
            out.append((code, amt))
    return out


def deduction_total(decl: dict, regime: str, projected_pf: float = 0) -> float:
    return sum(amt for _, amt in deduction_items(decl, regime, projected_pf))


def yearly_pf(emp: dict) -> int:
    """Employee PF for a full year at the current salary."""
    if emp.get("pfOptOut") or not payroll_settings()["statutory"]["pf"].get("enabled"):
        return 0
    return pf_contribution(full_year_pay(emp)["basic"] / 12, today_str()[:7])["ee"] * 12


def _carried_over(emp_id: str, fy: str) -> Optional[dict]:
    """Amounts from the old Tax & Ledger form, offered once for review. TDS ignores them until they are saved."""
    old = modules_store.taxDeclarations.get(emp_id)
    if not old or js_str(old.get("financialYear") or "")[:4] != fy[:4]:
        return None
    c80, c80d, hra = old.get("section80C") or {}, old.get("section80D") or {}, old.get("hraExemption") or {}
    amounts = {"80C": sum(c80.get(k) or 0 for k in ("ppf", "elss", "lifeInsurance", "taxSaverFD")), "80CCD1B": old.get("section80CCD_1B") or 0,
               "80D_SELF": c80d.get("selfSpouseChildren") or 0, "80D_PARENTS": c80d.get("parents") or 0,
               "24B": old.get("homeLoanInterest80EE") or 0, "HRA": hra.get("annualRentPaid") or 0}
    return {"employeeId": emp_id, "fy": fy, "regime": old.get("regime") or "NEW", "items": {k: {"declared": v} for k, v in amounts.items() if v},
            "cityType": hra.get("cityType"), "landlordName": hra.get("landlordName") or "", "landlordPan": hra.get("landlordPan") or "", "carriedOver": True}


def _mine(emp_id: str, fy: str) -> dict:
    if f"{emp_id}:{fy}" not in modules_store.investmentDeclarations:
        return _carried_over(emp_id, fy) or declaration_for(emp_id, fy)
    return declaration_for(emp_id, fy)


def _view(decl: dict) -> dict:
    regime = decl.get("regime") or "NEW"
    emp = db_store.employees.get(decl.get("employeeId") or "") or {}
    rows = []
    for code, (label, cap, regimes) in SECTIONS.items():
        item = (decl.get("items") or {}).get(code) or {}
        caps = {r: employer_nps_cap(emp, r) if code == "80CCD2" else cap for r in regimes}
        rows.append({"section": code, "label": label, "caps": caps, "applies": regime in regimes, "declared": item.get("declared") or 0,
                     "proofs": item.get("proofs") or []})
    return {**decl, "sections": rows, "yearlyPf": yearly_pf(emp), "cityType": "METRO" if is_metro(decl, emp) else "NON_METRO", "declarationOpen": _window("declarationWindow"), "proofOpen": _window("proofWindow"),
            "windows": {"declaration": payroll_settings().get("declarationWindow"), "proof": payroll_settings().get("proofWindow")}}


@router.get("/tax/declarations/me")
async def my_declaration(fy: Optional[str] = None, user: dict = Depends(require_auth)):
    me = my_employee_id(user)
    if not me:
        raise ApiError(400, "No employee record linked to your login.")
    return {"declaration": _view(_mine(me, fy or fy_of(today_str())))}


@router.get("/tax/declarations/me/comparison")
async def compare_regimes(user: dict = Depends(require_auth)):
    """Yearly tax under both regimes, from the salary structure and the saved declaration."""
    from app.utils.fnf_statement import _tax_parts  # local: avoids a cycle
    me = my_employee_id(user)
    emp = db_store.employees.get(me or "")
    if not emp:
        raise ApiError(400, "No employee record linked to your login.")
    fy = fy_of(today_str())
    decl, gross, pf = declaration_for(me, fy), full_year_pay(emp)["gross"], yearly_pf(emp)
    out = {}
    for regime in ("NEW", "OLD"):
        std = min(gross, TAX["stdDeductionOld"] if regime == "OLD" else TAX["stdDeductionNew"])
        lines = [{"label": COMPARE_LABELS.get(code, SECTIONS[code][0]), "amount": round(amt)} for code, amt in deduction_items(decl, regime, pf)]
        taxable = round(max(0, gross - std - sum(line["amount"] for line in lines)))
        t = _tax_parts(taxable, regime)
        exact = t["tax"] - t["rebate"] + t["surcharge"] + t["cess"]
        from app.utils.tax_preview import round_to_ten
        total = round_to_ten(exact)  # section 288B, as in the income tax preview
        out[regime] = {"standardDeduction": std, "lines": lines, "taxable": taxable, **t, "roundOff": round(total - exact, 2), "total": total}
    return {"fy": fy, "gross": gross, "chosen": decl.get("regime") or "NEW", "regimes": out}


@router.put("/tax/declarations/me")
async def save_declaration(request: Request, user: dict = Depends(require_auth)):
    me = my_employee_id(user)
    if not me:
        raise ApiError(400, "No employee record linked to your login.")
    if not _window("declarationWindow"):
        raise ApiError(403, "The investment declaration window is closed.")
    b = await read_body(request)
    fy = js_str(b.get("fy") or fy_of(today_str()))
    regime = b.get("regime") if b.get("regime") in ("OLD", "NEW") else "NEW"
    landlord_pan = js_str(b.get("landlordPan") or "").strip().upper()
    if landlord_pan and not re.fullmatch(r"[A-Z]{5}[0-9]{4}[A-Z]", landlord_pan):
        raise ApiError(400, "Landlord PAN is not in the right format.")
    key = f"{me}:{fy}"
    decl = modules_store.investmentDeclarations.get(key) or {"_id": key, "employeeId": me, "employeeName": employee_name(me), "fy": fy, "items": {}}
    items = decl.setdefault("items", {})
    amounts = {}
    for code, raw in (b.get("items") or {}).items():
        if code not in SECTIONS:
            raise ApiError(400, f"Unknown section {code}.")
        try:
            amount = float(raw if not isinstance(raw, dict) else raw.get("declared", 0))
        except (TypeError, ValueError):
            raise ApiError(400, f"{code}: amount must be a number.")
        if not 0 <= amount <= 10_000_000:
            raise ApiError(400, f"{code}: amount must be between 0 and 1,00,00,000.")
        amounts[code] = amount
    for code, amount in amounts.items():
        items.setdefault(code, {})["declared"] = amount
    decl.update({"regime": regime, "npsOptIn": any((items.get(c) or {}).get("declared") for c in ("80CCD1B", "80CCD2")),
                 "cityType": "NON_METRO" if b.get("cityType") == "NON_METRO" else "METRO", "landlordName": js_str(b.get("landlordName") or "").strip(),
                 "landlordPan": landlord_pan, "updatedAt": now_iso(), "status": "DECLARED"})
    modules_store.investmentDeclarations[key] = decl
    audit(user, "TAX_DECLARATION_SAVED", "PAYROLL", "InvestmentDeclaration", key, {"regime": regime, "npsOptIn": decl["npsOptIn"]})
    return {"declaration": _view(decl)}


@router.post("/tax/declarations/me/proofs")
async def upload_proof(request: Request, user: dict = Depends(require_auth)):
    me = my_employee_id(user)
    if not me:
        raise ApiError(400, "No employee record linked to your login.")
    if not _window("proofWindow"):
        raise ApiError(403, "The proof submission window is closed.")
    fields, files = await read_fields_and_files(request)
    code = fields.get("section")
    if code not in SECTIONS:
        raise ApiError(400, "Choose a valid section.")
    upload = (files.get("file") or [None])[0]
    if not upload:
        raise ApiError(400, "Attach the proof document.")
    if not (upload.filename or "").lower().endswith((".pdf", ".jpg", ".jpeg", ".png")):
        raise ApiError(400, "Proofs must be PDF, JPG or PNG.")
    try:
        amount = float(fields.get("amount"))
    except (TypeError, ValueError):
        raise ApiError(400, "Proof amount must be a number.")
    saved = await save_upload(upload, DOCUMENTS)
    fy = fields.get("fy") or fy_of(today_str())
    key = f"{me}:{fy}"
    decl = modules_store.investmentDeclarations.get(key) or {"_id": key, "employeeId": me, "employeeName": employee_name(me), "fy": fy,
                                                             "regime": "NEW", "items": {}}
    proof = {"_id": f"proof_{now_ms()}_{rand_base36(4)}", "amount": amount, "fileName": upload.filename, "storedFileName": saved["storedFileName"],
             "uploadedAt": now_iso(), "status": "SUBMITTED"}
    decl.setdefault("items", {}).setdefault(code, {}).setdefault("proofs", []).append(proof)
    modules_store.investmentDeclarations[key] = decl
    notify_roles(VERIFIER_ROLES, "Investment proof to verify", f"{employee_name(me)} uploaded a proof for {code} (₹{amount:,.0f}).", "PAYROLL",
                 exclude_user_id=user["_id"])
    audit(user, "TAX_PROOF_UPLOADED", "PAYROLL", "InvestmentDeclaration", key, {"section": code, "amount": amount})
    return {"declaration": _view(decl)}


@router.get("/tax/declarations")
async def list_declarations(fy: Optional[str] = None, user: dict = Depends(require_role(VERIFIER_ROLES, "AUDITORS"))):
    fy = fy or fy_of(today_str())
    rows = [_view(d) for d in modules_store.investmentDeclarations.values() if d.get("fy") == fy]
    return {"fy": fy, "declarations": rows}


@router.post("/tax/declarations/{employee_id}/proofs/{proof_id}/verify")
async def verify_proof(employee_id: str, proof_id: str, request: Request, user: dict = Depends(require_role(VERIFIER_ROLES))):
    if employee_id == my_employee_id(user):
        raise ApiError(403, "You cannot verify your own investment proofs.")
    b = await read_body(request)
    decision = b.get("decision")
    if decision not in ("VERIFIED", "REJECTED"):
        raise ApiError(400, "Decision must be VERIFIED or REJECTED.")
    for decl in modules_store.investmentDeclarations.values():
        if decl.get("employeeId") != employee_id:
            continue
        for code, item in (decl.get("items") or {}).items():
            for p in item.get("proofs") or []:
                if p["_id"] == proof_id:
                    amount = float(b.get("verifiedAmount", p["amount"]) or 0) if decision == "VERIFIED" else 0
                    comment = js_str(b.get("comment") or "").strip()
                    if decision == "REJECTED" and not comment:
                        raise ApiError(400, "Give the reason for rejecting the proof.")
                    p.update({"status": decision, "verifiedAmount": amount, "verifiedBy": actor_name(user), "verifiedAt": now_iso(), "comment": comment})
                    notify_employee(employee_id, f"Investment proof {decision.lower()}",
                                    f"{code}: ₹{amount:,.0f} accepted." if decision == "VERIFIED" else f"{code} proof rejected: {comment}", "PAYROLL")
                    audit(user, f"TAX_PROOF_{decision}", "PAYROLL", "InvestmentDeclaration", decl["_id"],
                          {"section": code, "claimed": p["amount"], "verifiedAmount": amount, "comment": comment})
                    return {"declaration": _view(decl)}
    raise ApiError(404, "Proof not found.")


@router.put("/tax/windows")
async def set_windows(request: Request, user: dict = Depends(require_role(VERIFIER_ROLES))):
    b = await read_body(request)
    s = payroll_settings()
    old = {k: s.get(k) for k in ("declarationWindow", "proofWindow")}
    for name in ("declarationWindow", "proofWindow"):
        if name in b:
            w = b[name] or {}
            until = js_str(w.get("until") or "")[:10] or None
            if until:
                try:
                    date.fromisoformat(until)
                except ValueError:
                    raise ApiError(400, "Dates must be YYYY-MM-DD.")
            s[name] = {"open": bool(w.get("open")), "until": until}
    audit(user, "TAX_WINDOWS_UPDATED", "PAYROLL", "PayrollSettings", "settings",
          {"changes": [{"field": k, "oldValue": v, "newValue": s.get(k)} for k, v in old.items() if v != s.get(k)]})
    return {"windows": {k: s.get(k) for k in ("declarationWindow", "proofWindow")}}


@router.get("/tax/declarations/{employee_id}/proofs/{proof_id}/file")
async def proof_file(employee_id: str, proof_id: str, user: dict = Depends(require_auth)):
    from app.routes.common import stored_file_response
    if employee_id != my_employee_id(user) and user.get("role") not in module_roles("payroll", VERIFIER_ROLES + ("AUDITORS",), mode="read"):
        raise ApiError(403, "Access denied.")
    for decl in modules_store.investmentDeclarations.values():
        if decl.get("employeeId") != employee_id:
            continue
        for item in (decl.get("items") or {}).values():
            for p in item.get("proofs") or []:
                if p["_id"] == proof_id:
                    resp = await stored_file_response(DOCUMENTS, p["storedFileName"], p.get("fileName"))
                    if not resp:
                        raise ApiError(404, "Proof file is missing.")
                    return resp
    raise ApiError(404, "Proof not found.")

"""
Salary hold and stop, per employee and for a range of months.

HOLD: the payslip is prepared and approved as usual (PF, ESIC and TDS included), but the payment is
      kept out of the bank file and the release until somebody releases the hold.
STOP: the employee is left out of the payroll, so there is no payslip at all for those months.

Each row: {employeeId, type, fromMonth, toMonth (None = until lifted), reason, status}.
"""

from typing import Optional

from app.stores.modules_store import modules_store
from app.utils.jsutil import now_iso, now_ms, rand_base36

HOLD, STOP = "HOLD", "STOP"
# A salary is never marked as paid for someone without a verified bank account: at release the payslip
# stays APPROVED with this reason, and is paid on its own once the account is verified.
NO_BANK = "NO_BANK_ACCOUNT"


def bank_ready(emp: Optional[dict]) -> bool:
    bank = (emp or {}).get("bankInfo") or {}
    return bool(bank.get("accountNumber") and bank.get("ifsc"))


def awaiting_bank(slip: dict) -> bool:
    return slip.get("unpaidReason") == NO_BANK and slip.get("status") != "PAID"


def covers(c: dict, month: str) -> bool:
    return c.get("status") == "ACTIVE" and c["fromMonth"] <= month and (not c.get("toMonth") or month <= c["toMonth"])


def control_for(employee_id: str, month: str, kind: str) -> Optional[dict]:
    return next((c for c in modules_store.salaryControls.values()
                 if c["employeeId"] == employee_id and c["type"] == kind and covers(c, month)), None)


def stopped_ids(month: str) -> list:
    return sorted({c["employeeId"] for c in modules_store.salaryControls.values() if c["type"] == STOP and covers(c, month)})


def slip_held(slip: dict) -> bool:
    """Approved or waiting for approval, but the money must not go out."""
    return bool(slip.get("onHold")) and slip.get("status") != "PAID"


def held_slips(control: dict) -> list:
    """Payslips this hold is keeping back, oldest first."""
    return sorted((p for p in modules_store.payslips.values()
                   if p.get("employeeId") == control["employeeId"] and slip_held(p) and covers(control, p.get("month") or "")
                   and p.get("status") in ("PENDING_APPROVAL", "APPROVED")), key=lambda p: p["month"])


def add_control(employee_id: str, kind: str, from_month: str, to_month: Optional[str], reason: str, by: str) -> dict:
    cid = f"sctl_{now_ms()}_{rand_base36(6)}"
    modules_store.salaryControls[cid] = c = {
        "_id": cid, "employeeId": employee_id, "type": kind, "fromMonth": from_month, "toMonth": to_month, "reason": reason,
        "status": "ACTIVE", "createdBy": by, "createdAt": now_iso(),
    }
    if kind == HOLD:  # payslips already prepared for these months are held too
        for p in modules_store.payslips.values():
            if p.get("employeeId") == employee_id and p.get("status") in ("PENDING_APPROVAL", "APPROVED") and covers(c, p.get("month") or ""):
                p["onHold"] = True
    return c


def adopt_hold_inputs() -> None:
    """Holds used to be one-month pay inputs that did not stop the payment. Turn the open ones into real holds."""
    for row in modules_store.payrollInputs.values():
        if row.get("kind") != "SALARY_HOLD" or row.get("status") == "CANCELLED":
            continue
        emp_id, month = row["employeeId"], row["month"]
        slip = modules_store.payslips.get(f"pay_{emp_id}_{month.replace('-', '_', 1)}") or {}
        if slip.get("status") == "PAID" or (modules_store.payrollRuns.get(month) or {}).get("status") == "PAID":
            continue
        row["status"] = "CANCELLED"
        if not control_for(emp_id, month, HOLD):
            add_control(emp_id, HOLD, month, month, row.get("label") or "Salary on hold", row.get("createdBy") or "System")

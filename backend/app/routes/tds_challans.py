"""
TDS challan payments (Form 138 / ITNS 281): the income tax deducted from salaries and the challans that deposited it.

GET    /api/payroll/challans?fy=2026-27&quarter=Q1&month=2026-04   year -> quarter -> month view, employee-wise
GET    /api/payroll/challans/{id}                                   one challan, with the month's employees and who is allocated
POST   /api/payroll/challans                                        add a challan for a payroll month
PUT    /api/payroll/challans/{id}                                   edit it
DELETE /api/payroll/challans/{id}                                   delete it (entered by mistake)
POST   /api/payroll/challans/{id}/allocate     {keys: [...]}        put employees' tax on this challan
POST   /api/payroll/challans/{id}/unallocate   {keys: [...]}        take them off
POST   /api/payroll/challans/{id}/receipt      (file)               attach the bank's challan receipt (PDF / JPG / PNG)
GET    /api/payroll/challans/{id}/receipt                           download it
DELETE /api/payroll/challans/{id}/receipt                           remove it

The employee rows come from the approved / paid payslips and the paid full-and-final settlements of the month (the
same rows Form 24Q uses). Each row's tax can sit on one challan only. A new challan takes every row of the month
with tax that is not on another challan yet. A challan can be recorded for any month up to the current one, whether
or not that month's payroll has been run; employees are allocated once there is payroll. Late pay fee, penalty,
tender date, acknowledgement number and cheque / DD number are optional. The fields follow the bank's challan receipt
(ITNS 281): major and minor head, section / payment code, tax break-up, mode of payment, bank reference, tender date.
Every challan is also listed in that quarter's Form 24Q, and is locked once the quarter is filed.
Tax deducted in a month is due by the 7th of the next month (30 April for March).
"""
import re
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response

from app.auth.module_access import module_guard
from app.errors import ApiError
from app.routes.common import DOCUMENTS, audit, read_body, read_fields_and_files, save_upload, stored_file_response
from app.routes.payroll import MAKER, READ_ALL
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import js_str, now_iso, now_ms, office_today_str, rand_base36
from app.utils.tds_statement import company_identity, filing, payments
from app.utils.workflow import actor_name

router = APIRouter()
require_role = module_guard("payroll")

VIEWERS = READ_ALL + ("ACCOUNTS",)
QUARTERS = {"Q1": (4, 5, 6), "Q2": (7, 8, 9), "Q3": (10, 11, 12), "Q4": (1, 2, 3)}
QUARTER_LABEL = {"Q1": "1st Quarter", "Q2": "2nd Quarter", "Q3": "3rd Quarter", "Q4": "4th Quarter"}
MINOR_HEADS = {"200": "TDS payable by taxpayer (200)", "400": "TDS regular assessment (400)"}
MAJOR_HEADS = {"0021": "Income Tax (Other than Companies) (0021)", "0020": "Corporation Tax (Companies) (0020)"}
# Salary TDS: section 392 / payment code 1002 under the Income-tax Act, 2025 (from FY 2026-27); section 192 / 92B before it
SECTION_CODES = {"1002": {"section": "392", "label": "Payment of Employees other than Government Employees - 392 (1002)", "fromFy": 2026},
                 "92B": {"section": "192", "label": "Salary to employees other than Government employees - 192 (92B)", "toFy": 2025}}
PAYMENT_MODES = ("Net Banking", "Debit Card", "RTGS/NEFT", "Over the Counter", "Payment Gateway")
RECEIPT_TYPES = (".pdf", ".jpg", ".jpeg", ".png")
AMOUNTS = (("tds", "TDS"), ("surcharge", "Surcharge"), ("educationCess", "Education cess"), ("interest", "Interest"),
           ("penalty", "Penalty"), ("others", "Others"), ("lateFee", "Late pay fee"))
_MONTH = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
_FY = re.compile(r"^(\d{4})-(\d{2})$")


# ------------------------------------------------------------------ financial year helpers

def fy_of(month: str) -> str:
    """'2026-05' -> '2026-27'; January to March belong to the year that started the April before."""
    y, m = int(month[:4]), int(month[5:7])
    start = y if m >= 4 else y - 1
    return f"{start}-{str(start + 1)[2:]}"


def quarter_of(month: str) -> str:
    m = int(month[5:7])
    return next(q for q, months in QUARTERS.items() if m in months)


def fy_months(fy: str) -> list:
    start = int(fy[:4])
    return [f"{start}-{m:02d}" for m in range(4, 13)] + [f"{start + 1}-{m:02d}" for m in range(1, 4)]


def month_end(month: str) -> str:
    y, m = int(month[:4]), int(month[5:7])
    return date.fromordinal(date(y + (m == 12), m % 12 + 1, 1).toordinal() - 1).isoformat()


def due_date(month: str) -> str:
    """TDS deducted in a month is deposited by the 7th of the next month; March's by 30 April."""
    y, m = int(month[:4]), int(month[5:7])
    if m == 3:
        return f"{y}-04-30"
    ny, nm = (y + 1, 1) if m == 12 else (y, m + 1)
    return f"{ny}-{nm:02d}-07"


def section_code_for(fy: str) -> str:
    return "1002" if int(fy[:4]) >= 2026 else "92B"


def _parse_fy(fy: Optional[str]) -> str:
    if not fy:
        return fy_of(office_today_str()[:7])
    m = _FY.match(fy)
    if not m or int(m.group(2)) != (int(m.group(1)) + 1) % 100:
        raise ApiError(400, "Financial year must look like 2026-27.")
    return fy


# ------------------------------------------------------------------ data

def _pan(emp_id: str) -> str:
    return ((((db_store.employees.get(emp_id) or {}).get("statutory")) or {}).get("panNumber") or "").upper()


def month_rows(month: str) -> list:
    """The month's salary payments with their tax: one row per payslip and per final settlement."""
    rows = []
    for r in payments([month]):
        fnf = bool(r.get("fnf"))
        rows.append({"key": f"{r['employeeId']}|{'fnf' if fnf else 'pay'}", "employeeId": r["employeeId"], "employeeName": r.get("name"),
                     "employeeCode": r.get("code"), "panNumber": _pan(r["employeeId"]), "type": "F&F TDS" if fnf else "Payroll TDS",
                     "tds": round(float(r.get("tds") or 0), 2), "taxable": round(float(r.get("gross") or 0), 2)})
    return sorted(rows, key=lambda x: (x["employeeName"] or "", x["type"]))


def challans_of(month: str) -> list:
    return sorted((c for c in modules_store.tdsChallans.values() if c.get("month") == month),
                  key=lambda c: (c.get("paymentDate") or "", c.get("challanSerialNo") or ""))


def _allocation(month: str) -> dict:
    """row key -> the challan it sits on."""
    return {k: c for c in challans_of(month) for k in c.get("allocated") or []}


def _num(value, label: str, errors: list) -> float:
    if value in (None, ""):
        return 0.0
    try:
        n = round(float(value), 2)
    except (TypeError, ValueError):
        errors.append(f"{label} must be a number.")
        return 0.0
    if n < 0:
        errors.append(f"{label} cannot be negative.")
    return n


def _date(value, label: str, errors: list) -> Optional[str]:
    s = js_str(value or "")[:10]
    if not s:
        errors.append(f"{label} is required.")
        return None
    try:
        date.fromisoformat(s)
    except ValueError:
        errors.append(f"{label} must be a date (YYYY-MM-DD).")
        return None
    if s > office_today_str():
        errors.append(f"{label} cannot be in the future.")
    return s


def _clean(b: dict, month: str, exclude_id: Optional[str] = None) -> dict:
    if not _MONTH.match(month):
        raise ApiError(400, "Choose the payroll month.")
    errors: list = []
    if month > office_today_str()[:7]:
        errors.append("The payroll month cannot be in the future.")
    serial = js_str(b.get("challanSerialNo") or "").strip()
    if not re.fullmatch(r"\d{1,5}", serial):
        errors.append("Challan serial no. is required: up to 5 digits.")
    bsr = js_str(b.get("bsrCode") or "").strip()
    if not re.fullmatch(r"\d{7}", bsr):
        errors.append("BSR code is required: 7 digits.")
    bank = js_str(b.get("bankName") or "").strip()[:80]
    if not bank:
        errors.append("Bank name is required.")
    voucher = _date(b.get("voucherDate"), "Voucher date", errors)
    paid = _date(b.get("paymentDate"), "Payment date", errors)
    deducted = _date(b.get("deductionDate"), "Deduction date", errors)
    start = f"{month}-01"
    if deducted and not start <= deducted <= month_end(due_date(month)[:7]):
        errors.append("Deduction date must be in the payroll month or the month after it.")
    if paid and paid < start:
        errors.append("Payment date cannot be before the payroll month.")
    if paid and deducted and paid < deducted:
        errors.append("Payment date cannot be before the deduction date.")
    if voucher and voucher < start:
        errors.append("Voucher date cannot be before the payroll month.")
    minor = js_str(b.get("minorHead") or "200")
    if minor not in MINOR_HEADS:
        errors.append("Minor head code must be 200 or 400.")
    major = js_str(b.get("majorHead") or "0021")
    if major not in MAJOR_HEADS:
        errors.append("Major head must be 0021 (Income Tax, other than companies) or 0020 (Corporation Tax, companies).")
    code = js_str(b.get("sectionCode") or section_code_for(fy_of(month)))
    if code not in SECTION_CODES:
        errors.append("Choose the section / nature of payment.")
    tender = None
    if b.get("tenderDate"):
        tender = _date(b.get("tenderDate"), "Tender date", errors)
        if tender and paid and tender > paid:
            errors.append("Tender date cannot be after the payment date.")
    cheque = js_str(b.get("chequeDdNumber") or "").strip()
    if cheque == "0":
        cheque = ""
    if cheque and not re.fullmatch(r"\d{6}", cheque):
        errors.append("Cheque / DD no. must be 6 digits.")
    ack = js_str(b.get("ackNumber") or "").strip()
    if ack and not re.fullmatch(r"[A-Za-z0-9/-]{4,30}", ack):
        errors.append("Ack no. may only have letters, digits, / and - (4 to 30 characters).")
    mode = js_str(b.get("paymentMode") or "Net Banking").strip()
    if mode not in PAYMENT_MODES:
        errors.append("Mode of payment must be one of: " + ", ".join(PAYMENT_MODES) + ".")
    bank_ref = js_str(b.get("bankReference") or "").strip()
    if bank_ref and not re.fullmatch(r"[A-Za-z0-9/-]{4,30}", bank_ref):
        errors.append("Bank reference no. may only have letters, digits, / and - (4 to 30 characters).")
    amounts = {k: _num(b.get(k), label, errors) for k, label in AMOUNTS}
    if not amounts["tds"]:
        errors.append("TDS is required.")
    parts = round(sum(amounts.values()), 2)
    total = _num(b.get("totalAmount"), "Total challan amount", errors) if b.get("totalAmount") not in (None, "") else parts
    if abs(total - parts) > 0.5:
        errors.append(f"Total challan amount Rs {total:,.2f} does not match TDS + surcharge + cess + interest + penalty + others + late fee "
                      f"(Rs {parts:,.2f}).")
    if serial and bsr and paid and any(c["_id"] != exclude_id and (c["bsrCode"], c["challanSerialNo"], c["paymentDate"]) == (bsr, serial.zfill(5), paid)
                                       for c in modules_store.tdsChallans.values()):
        errors.append("A challan with this BSR code, serial no. and payment date is already recorded.")
    if errors:
        raise ApiError(400, errors[0], errors=errors)
    return {
        "month": month, "fy": fy_of(month), "quarter": quarter_of(month), "dueDate": due_date(month),
        "challanSerialNo": serial.zfill(5), "bsrCode": bsr, "bankName": bank, "voucherDate": voucher, "paymentDate": paid,
        "deductionDate": deducted, "minorHead": minor, "majorHead": major, "sectionCode": code, "tenderDate": tender,
        "chequeDdNumber": cheque or None, "ackNumber": ack or None, "paymentMode": mode, "bankReference": bank_ref or None,
        **amounts, "totalAmount": parts, "lateByDays": max(0, (date.fromisoformat(paid) - date.fromisoformat(due_date(month))).days),
    }


def _summary(ch: dict, rows_by_key: Optional[dict] = None) -> dict:
    """The challan as the API returns it, with the tax of the employees on it worked out from current payroll."""
    rows_by_key = rows_by_key if rows_by_key is not None else {r["key"]: r for r in month_rows(ch["month"])}
    allocated_tax = round(sum(rows_by_key[k]["tds"] for k in ch.get("allocated") or [] if k in rows_by_key), 2)
    paid = ch.get("paymentDate") or ""
    # Challan Identification Number: BSR code + date of deposit (DDMMYY) + challan serial no.
    cin = f"{ch['bsrCode']}{paid[8:10]}{paid[5:7]}{paid[2:4]}{ch['challanSerialNo']}" if len(paid) == 10 else ""
    receipt = ch.get("receiptFile") or None
    return {**{k: v for k, v in ch.items() if k != "receiptFile"}, "allocatedCount": len(ch.get("allocated") or []), "allocatedTax": allocated_tax,
            "challanTax": round(ch["tds"] + ch["surcharge"] + ch["educationCess"], 2), "minorHeadLabel": MINOR_HEADS.get(ch.get("minorHead"), ""),
            "paymentMode": ch.get("paymentMode") or "Net Banking", "bankReference": ch.get("bankReference"), "cin": cin,
            "penalty": ch.get("penalty") or 0.0, "tenderDate": ch.get("tenderDate"),
            "majorHead": ch.get("majorHead") or "0021", "majorHeadLabel": MAJOR_HEADS.get(ch.get("majorHead") or "0021", ""),
            "sectionCode": ch.get("sectionCode") or section_code_for(ch["fy"]),
            "section": SECTION_CODES[ch.get("sectionCode") or section_code_for(ch["fy"])]["section"],
            "sectionLabel": SECTION_CODES[ch.get("sectionCode") or section_code_for(ch["fy"])]["label"],
            "receipt": {"fileName": receipt.get("fileName"), "size": receipt.get("size"), "uploadedAt": receipt.get("uploadedAt"),
                        "uploadedBy": receipt.get("uploadedBy")} if receipt else None}


def _month_row(month: str) -> dict:
    rows = month_rows(month)
    by_key = {r["key"]: r for r in rows}
    chs = challans_of(month)
    alloc = _allocation(month)
    tax = round(sum(r["tds"] for r in rows), 2)
    allocated = round(sum(r["tds"] for r in rows if r["key"] in alloc), 2)
    waiting = [r for r in rows if r["tds"] and r["key"] not in alloc]
    if not rows and not chs:
        status = "NO_PAYROLL"
    elif not rows:
        status = "DEPOSITED_LATE" if any(c.get("lateByDays") for c in chs) else "DEPOSITED"
    elif not tax and not chs:
        status = "NO_TDS"
    elif not chs:
        status = "OVERDUE" if office_today_str() > due_date(month) else "DUE"
    elif waiting:
        status = "PART_ALLOCATED"
    else:
        status = "DEPOSITED_LATE" if any(c.get("lateByDays") for c in chs) else "DEPOSITED"
    return {"month": month, "quarter": quarter_of(month), "dueDate": due_date(month), "employees": sum(1 for r in rows if r["tds"]),
            "tdsDeducted": tax, "tdsAllocated": allocated, "notAllocated": len(waiting), "status": status,
            "challans": [_summary(c, by_key) for c in chs]}


# ------------------------------------------------------------------ Form 24Q link

def _linked_filing(ch: dict) -> Optional[dict]:
    return next((f for f in modules_store.tdsFilings.values() if any(c.get("monthlyId") == ch["_id"] for c in f["challans"])), None)


def _check_open(ch: dict) -> None:
    f = _linked_filing(ch) or filing(ch["fy"], ch["quarter"])
    if f["status"] != "Draft":
        raise ApiError(409, f"Form 24Q for {f['quarter']} {f['fy']} is already filed. Set it back to Draft in Tax > Form 24Q "
                            "to change its challans.")


def _sync_24q(ch: Optional[dict], cid: str, user: dict) -> None:
    """Keep the challan's copy in the quarter's Form 24Q (ch=None removes it). Run _check_open first."""
    for f in modules_store.tdsFilings.values():
        f["challans"] = [c for c in f["challans"] if c.get("monthlyId") != cid]
    if not ch:
        return
    target = filing(ch["fy"], ch["quarter"])
    modules_store.tdsFilings[target["_id"]] = target
    target["challans"].append({
        "id": f"chl_m_{cid}", "monthlyId": cid, "month": ch["month"], "date": ch["paymentDate"], "bsrCode": ch["bsrCode"],
        "challanNumber": ch["challanSerialNo"], "tax": round(ch["tds"] + ch["surcharge"], 2), "cess": ch["educationCess"],
        "interest": round(ch["interest"] + ch["lateFee"] + ch["others"] + (ch.get("penalty") or 0), 2), "total": ch["totalAmount"],
        "addedBy": actor_name(user), "addedAt": now_iso()})
    ch["inForm24Q"] = True


def _no_24q_clash(fields: dict, cid: Optional[str]) -> None:
    key = (fields["paymentDate"], fields["bsrCode"], fields["challanSerialNo"])
    if any((c["date"], c["bsrCode"], c["challanNumber"]) == key and c.get("monthlyId") != cid
           for f in modules_store.tdsFilings.values() for c in f["challans"]):
        raise ApiError(409, "Form 24Q already has a challan with this payment date, BSR code and serial no.")


# ------------------------------------------------------------------ routes

@router.get("/payroll/challans")
async def list_challans(fy: Optional[str] = None, quarter: Optional[str] = None, month: Optional[str] = None,
                        user: dict = Depends(require_role(VIEWERS))):
    fy = _parse_fy(fy)
    quarter = (quarter or "ALL").upper()
    if quarter != "ALL" and quarter not in QUARTERS:
        raise ApiError(400, "Quarter must be Q1, Q2, Q3, Q4 or ALL.")
    all_rows = [_month_row(m) for m in fy_months(fy)]  # the tree needs the whole year
    months = [r for r in all_rows if quarter == "ALL" or r["quarter"] == quarter]
    if month and month.upper() != "ALL":
        months = [r for r in months if r["month"] == month]
        if not months:
            raise ApiError(400, f"{month} is not in {fy}{'' if quarter == 'ALL' else ' ' + quarter}.")

    # employee-wise: tax deducted in the period, and how much of it is on a challan
    people: dict = {}
    for r in months:
        alloc = _allocation(r["month"])
        for row in month_rows(r["month"]):
            if not row["tds"] and row["key"] not in alloc:
                continue
            p = people.setdefault(row["employeeId"], {"employeeId": row["employeeId"], "employeeName": row["employeeName"],
                                                      "employeeCode": row["employeeCode"], "panNumber": row["panNumber"],
                                                      "months": {}, "tdsDeducted": 0.0, "tdsDeposited": 0.0})
            ch = alloc.get(row["key"])
            m = p["months"].setdefault(r["month"], {"deducted": 0.0, "deposited": 0.0, "challan": None})
            m["deducted"] = round(m["deducted"] + row["tds"], 2)
            if ch:
                m["deposited"] = round(m["deposited"] + row["tds"], 2)
                m["challan"] = ch["challanSerialNo"]
            p["tdsDeducted"] = round(p["tdsDeducted"] + row["tds"], 2)
            p["tdsDeposited"] = round(p["tdsDeposited"] + (row["tds"] if ch else 0), 2)
    employees = sorted(people.values(), key=lambda x: (x["employeeName"] or "", x["employeeCode"] or ""))
    for e in employees:
        e["pending"] = round(e["tdsDeducted"] - e["tdsDeposited"], 2)

    chs = [c for r in months for c in r["challans"]]
    totals = {"tdsDeducted": round(sum(r["tdsDeducted"] for r in months), 2),
              "tdsDeposited": round(sum(r["tdsAllocated"] for r in months), 2),
              "challanTax": round(sum(c["challanTax"] for c in chs), 2),
              **{k: round(sum(c.get(k) or 0 for c in chs), 2) for k in ("surcharge", "educationCess", "interest", "penalty", "others", "lateFee")},
              "totalPaid": round(sum(c["totalAmount"] for c in chs), 2), "challans": len(chs),
              "pendingMonths": sum(1 for r in months if r["status"] in ("DUE", "OVERDUE", "PART_ALLOCATED"))}
    totals["pending"] = round(totals["tdsDeducted"] - totals["tdsDeposited"], 2)

    current = fy_of(office_today_str()[:7])
    start = int(current[:4])
    known = {c.get("fy") for c in modules_store.tdsChallans.values()} | {
        fy_of(p["month"]) for p in modules_store.payslips.values() if p.get("status") in ("APPROVED", "PAID") and _MONTH.match(p.get("month") or "")}
    years = sorted(known | {current, f"{start - 1}-{str(start)[2:]}"}, reverse=True)
    return {"fy": fy, "quarter": quarter, "month": month if month and month.upper() != "ALL" else "ALL", "years": years,
            "quarters": [{"id": q, "label": QUARTER_LABEL[q], "months": [m for m in fy_months(fy) if quarter_of(m) == q]} for q in QUARTERS],
            "tree": [{"month": r["month"], "quarter": r["quarter"], "status": r["status"], "tdsDeducted": r["tdsDeducted"],
                      "tdsAllocated": r["tdsAllocated"], "challans": [{"_id": c["_id"], "challanSerialNo": c["challanSerialNo"], "totalAmount": c["totalAmount"]} for c in r["challans"]]}
                     for r in all_rows],
            "months": months, "employees": employees, "totals": totals, "canEdit": user.get("role") in MAKER,
            "minorHeads": [{"id": k, "label": v} for k, v in MINOR_HEADS.items()], "paymentModes": list(PAYMENT_MODES),
            "majorHeads": [{"id": k, "label": v} for k, v in MAJOR_HEADS.items()],
            "sectionCodes": [{"id": k, "section": v["section"], "label": v["label"], "fromFy": v.get("fromFy"), "toFy": v.get("toFy")}
                             for k, v in SECTION_CODES.items()],
            "deductor": company_identity(user)}


def _get(cid: str) -> dict:
    ch = modules_store.tdsChallans.get(cid)
    if not ch:
        raise ApiError(404, "Challan not found.")
    return ch


def _detail(ch: dict, user: dict) -> dict:
    rows = month_rows(ch["month"])
    alloc = _allocation(ch["month"])
    for r in rows:
        on = alloc.get(r["key"])
        r["allocatedTo"] = {"_id": on["_id"], "challanSerialNo": on["challanSerialNo"]} if on else None
    return {"challan": _summary(ch, {r["key"]: r for r in rows}), "rows": rows, "canEdit": user.get("role") in MAKER,
            "deductor": company_identity(user)}


@router.get("/payroll/challans/{challan_id}")
async def get_challan(challan_id: str, user: dict = Depends(require_role(VIEWERS))):
    return _detail(_get(challan_id), user)


@router.post("/payroll/challans")
async def add_challan(request: Request, user: dict = Depends(require_role(MAKER))):
    b = await read_body(request)
    fields = _clean(b, js_str(b.get("month") or "")[:7])
    cid = f"tdsch_{now_ms()}_{rand_base36(4)}"
    taken = _allocation(fields["month"])
    ch = {"_id": cid, **fields, "allocated": [r["key"] for r in month_rows(fields["month"]) if r["tds"] and r["key"] not in taken],
          "recordedBy": actor_name(user), "recordedAt": now_iso()}
    _check_open(ch)
    _no_24q_clash(fields, None)
    _sync_24q(ch, cid, user)
    modules_store.tdsChallans[cid] = ch
    audit(user, "TDS_CHALLAN_RECORDED", "PAYROLL", "TdsChallan", cid, {
        "month": ch["month"], "challanSerialNo": ch["challanSerialNo"], "bsrCode": ch["bsrCode"], "totalAmount": ch["totalAmount"],
        "paymentDate": ch["paymentDate"], "lateFee": ch["lateFee"], "employees": len(ch["allocated"])})
    return _detail(ch, user)


@router.put("/payroll/challans/{challan_id}")
async def edit_challan(challan_id: str, request: Request, user: dict = Depends(require_role(MAKER))):
    ch = _get(challan_id)
    b = await read_body(request)
    if b.get("month") and b["month"] != ch["month"]:
        raise ApiError(400, "The payroll month of a challan cannot change. Delete it and add it again under the right month.")
    fields = _clean(b, ch["month"], exclude_id=challan_id)
    _check_open(ch)
    _no_24q_clash(fields, challan_id)
    changes = [{"field": k, "oldValue": ch.get(k), "newValue": v} for k, v in fields.items() if ch.get(k) != v]
    ch.update(fields)
    ch.update({"updatedBy": actor_name(user), "updatedAt": now_iso()})
    _sync_24q(ch, challan_id, user)
    if changes:
        audit(user, "TDS_CHALLAN_UPDATED", "PAYROLL", "TdsChallan", challan_id, {"month": ch["month"], "changes": changes})
    return _detail(ch, user)


@router.delete("/payroll/challans/{challan_id}")
async def delete_challan(challan_id: str, user: dict = Depends(require_role(MAKER))):
    ch = _get(challan_id)
    _check_open(ch)
    _sync_24q(None, challan_id, user)
    modules_store.tdsChallans.pop(challan_id, None)
    audit(user, "TDS_CHALLAN_DELETED", "PAYROLL", "TdsChallan", challan_id, {
        "month": ch["month"], "challanSerialNo": ch["challanSerialNo"], "totalAmount": ch["totalAmount"], "employees": len(ch.get("allocated") or [])})
    return {"success": True}


async def _keys(request: Request) -> list:
    keys = (await read_body(request)).get("keys")
    if not isinstance(keys, list) or not keys or not all(isinstance(k, str) for k in keys):
        raise ApiError(400, "Select at least one employee.")
    return list(dict.fromkeys(keys))


@router.post("/payroll/challans/{challan_id}/allocate")
async def allocate(challan_id: str, request: Request, user: dict = Depends(require_role(MAKER))):
    ch = _get(challan_id)
    keys = await _keys(request)
    _check_open(ch)
    rows = {r["key"]: r for r in month_rows(ch["month"])}
    alloc = _allocation(ch["month"])
    errors = []
    for k in keys:
        if k not in rows:
            errors.append(f"{k} is not in the {ch['month']} payroll.")
        elif alloc.get(k) and alloc[k]["_id"] != challan_id:
            errors.append(f"{rows[k]['employeeName']} is already on challan {alloc[k]['challanSerialNo']}. Unallocate it there first.")
    if errors:
        raise ApiError(400, errors[0], errors=errors)
    added = [k for k in keys if k not in (ch.get("allocated") or [])]
    ch["allocated"] = (ch.get("allocated") or []) + added
    if added:
        audit(user, "TDS_CHALLAN_ALLOCATED", "PAYROLL", "TdsChallan", challan_id, {
            "challanSerialNo": ch["challanSerialNo"], "employees": [rows[k]["employeeCode"] for k in added]})
    return _detail(ch, user)


@router.post("/payroll/challans/{challan_id}/unallocate")
async def unallocate(challan_id: str, request: Request, user: dict = Depends(require_role(MAKER))):
    ch = _get(challan_id)
    keys = set(await _keys(request))
    _check_open(ch)
    removed = [k for k in ch.get("allocated") or [] if k in keys]
    ch["allocated"] = [k for k in ch.get("allocated") or [] if k not in keys]
    if removed:
        rows = {r["key"]: r for r in month_rows(ch["month"])}
        audit(user, "TDS_CHALLAN_UNALLOCATED", "PAYROLL", "TdsChallan", challan_id, {
            "challanSerialNo": ch["challanSerialNo"], "employees": [(rows.get(k) or {}).get("employeeCode") or k for k in removed]})
    return _detail(ch, user)


# ------------------------------------------------------------------ the bank's challan receipt

@router.post("/payroll/challans/{challan_id}/receipt")
async def attach_receipt(challan_id: str, request: Request, user: dict = Depends(require_role(MAKER))):
    ch = _get(challan_id)
    _, files = await read_fields_and_files(request)
    upload = (files.get("file") or [None])[0]
    if not upload:
        raise ApiError(400, "Choose the challan receipt file.")
    if not (upload.filename or "").lower().endswith(RECEIPT_TYPES):
        raise ApiError(400, "The challan receipt must be a PDF, JPG or PNG.")
    saved = await save_upload(upload, DOCUMENTS, max_bytes=5 * 1024 * 1024)
    old = (ch.get("receiptFile") or {}).get("fileName")
    ch["receiptFile"] = {"fileName": upload.filename, "storedFileName": saved["storedFileName"], "size": saved["size"],
                         "mimeType": saved["mimeType"], "uploadedAt": now_iso(), "uploadedBy": actor_name(user)}
    audit(user, "TDS_CHALLAN_RECEIPT_ATTACHED", "PAYROLL", "TdsChallan", challan_id, {
        "challanSerialNo": ch["challanSerialNo"], "fileName": upload.filename, "replaced": old})
    return _detail(ch, user)


@router.get("/payroll/challans/{challan_id}/receipt")
async def download_receipt(challan_id: str, user: dict = Depends(require_role(VIEWERS))):
    f = _get(challan_id).get("receiptFile")
    if not f:
        raise ApiError(404, "No challan receipt is attached.")
    resp: Optional[Response] = await stored_file_response(DOCUMENTS, f["storedFileName"], f.get("fileName"))
    if not resp:
        raise ApiError(404, "The challan receipt file is missing. Attach it again.")
    return resp


@router.delete("/payroll/challans/{challan_id}/receipt")
async def remove_receipt(challan_id: str, user: dict = Depends(require_role(MAKER))):
    ch = _get(challan_id)
    f = ch.pop("receiptFile", None)
    if f:
        audit(user, "TDS_CHALLAN_RECEIPT_REMOVED", "PAYROLL", "TdsChallan", challan_id, {"challanSerialNo": ch["challanSerialNo"], "fileName": f.get("fileName")})
    return _detail(ch, user)

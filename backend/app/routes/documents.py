import json
import re
from datetime import date
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response

from app.auth.employee_access import MASTER_WRITE_ROLES
from app.auth.module_access import require_write
from app.auth.security import require_auth, require_role
from app.errors import ApiError
from app.routes.common import (
    DOCUMENTS,
    MAX_UPLOAD_BYTES,
    audit,
    format_bytes,
    get_app_base_url,
    read_body,
    read_fields_and_files,
    save_upload,
    stored_file_response,
)
from app.services.document_alerts import REJECTED_STATUSES, notify_hr_reupload, placeholder_pdf
from app.stores.db_store import db_store
from app.utils.jsutil import js_str, now_iso, now_ms, truthy
from app.auth.module_access import module_guard

router = APIRouter()
require_role = module_guard("core_hr")  # role lists here follow the module's settings in Admin > Roles

MAX_FILE_BYTES = MAX_UPLOAD_BYTES  # 4 MB: Vercel's request size limit
MAX_BATCH_BYTES = MAX_UPLOAD_BYTES  # a batch arrives in one request, so the same limit applies

# Employee documents: offer letters, ID proofs, certificates, ... (scans, PDFs and Word files)
ALLOWED_EXTENSIONS = {".pdf", ".jpg", ".jpeg", ".png", ".doc", ".docx"}
ALLOWED_TYPES_LABEL = "PDF, JPG, PNG, DOC or DOCX"


def _check_file(upload) -> None:
    """Rejects files of a type employee documents may not have, or larger than the limit."""
    name = upload.filename or ""
    if Path(name).suffix.lower() not in ALLOWED_EXTENSIONS:
        raise ApiError(400, f'"{name}" is not an allowed file type. Allowed: {ALLOWED_TYPES_LABEL}.')
    if (upload.size or 0) > MAX_FILE_BYTES:
        raise ApiError(400, f'"{name}" is too large ({format_bytes(upload.size)}). The maximum size is {format_bytes(MAX_FILE_BYTES)}.')


def _can_access_document(user: dict, doc: dict) -> bool:
    return user.get("role") in MASTER_WRITE_ROLES or doc.get("employeeId") == user.get("employeeId")


def _replaced_document(user: dict, emp: dict, replaces_id) -> Optional[dict]:
    """The rejected document a re-upload replaces. Only the employee themself re-uploads; the
    document must be theirs, sent back by HR and not replaced already."""
    if not replaces_id:
        return None
    old = db_store.documents.get(js_str(replaces_id))
    if not old or old.get("employeeId") != emp.get("_id") or old.get("isDeleted"):
        raise ApiError(400, "The document to replace was not found.")
    if old.get("status") not in REJECTED_STATUSES:
        raise ApiError(400, "Only a document HR sent back can be re-uploaded.")
    if old.get("replacedById"):
        raise ApiError(409, "This document has already been re-uploaded.")
    if user.get("employeeId") != emp.get("_id"):
        raise ApiError(403, "Only the employee can re-upload their own document.")
    return old


def _link_reupload(old: dict, new_doc: dict) -> dict:
    """Marks the old document as replaced and returns the line for HR's e-mail."""
    now = now_iso()
    db_store.update_document(old["_id"], {"replacedById": new_doc["_id"], "replacedAt": now})
    db_store.update_document(new_doc["_id"], {"replacesId": old["_id"], "previousRejectionReason": old.get("rejectionReason")})
    new_doc.update(replacesId=old["_id"], previousRejectionReason=old.get("rejectionReason"))
    return {"title": new_doc.get("title"), "category": new_doc.get("category"), "fileName": new_doc.get("fileName"),
            "previousReason": old.get("rejectionReason")}


def _strip_ext(name: str) -> str:
    return re.sub(r"\.[^/.]+$", "", name)


def _target_employee(user: dict, requested_employee_id) -> dict:
    is_privileged = user.get("role") in MASTER_WRITE_ROLES
    target_id = user.get("employeeId")
    if is_privileged and requested_employee_id:
        target_id = requested_employee_id
    if not target_id:
        raise ApiError(400, "Target employee record not identified.")
    emp = db_store.get_employee_by_id(target_id)
    if not emp:
        raise ApiError(404, "Target employee not found.")
    return emp


CERTIFICATION = "CERTIFICATION"


def _iso_date(value, label: str) -> Optional[str]:
    raw = js_str(value or "").strip()[:10]
    if not raw:
        return None
    try:
        return date.fromisoformat(raw).isoformat()
    except ValueError:
        raise ApiError(400, f"{label} must be a date (YYYY-MM-DD).")


def certification_details(b: dict, title: str) -> dict:
    """The details of a professional certification: issuer, credential, issue and expiry dates."""
    issuer = js_str(b.get("issuer") or "").strip()[:120]
    credential = js_str(b.get("credentialId") or "").strip()[:80]
    url = js_str(b.get("credentialUrl") or "").strip()[:300]
    issued = _iso_date(b.get("issueDate"), "Issue date")
    expires = _iso_date(b.get("expiryDate"), "Expiry date")
    errors = []
    if not issuer:
        errors.append("Issuing organisation is required for a certification.")
    if issued and issued > date.today().isoformat():
        errors.append("Issue date cannot be in the future.")
    if issued and expires and expires < issued:
        errors.append("Expiry date cannot be before the issue date.")
    if url and not re.match(r"^https?://\S+$", url):
        errors.append("Credential link must start with http:// or https://.")
    if errors:
        raise ApiError(400, errors[0] if len(errors) == 1 else "Please fix the certification details.", errors=errors)
    return {"name": js_str(b.get("certificationName") or "").strip()[:150] or title, "issuer": issuer, "credentialId": credential or None,
            "credentialUrl": url or None, "issueDate": issued, "expiryDate": expires, "noExpiry": not expires}


def certification_state(doc: dict) -> Optional[str]:
    """VALID, EXPIRING (within 60 days), EXPIRED or None (not a certification)."""
    if doc.get("category") != CERTIFICATION:
        return None
    expires = (doc.get("certification") or {}).get("expiryDate") or doc.get("expiryDate")
    if not expires:
        return "VALID"
    days = (date.fromisoformat(expires[:10]) - date.today()).days
    return "EXPIRED" if days < 0 else "EXPIRING" if days <= 60 else "VALID"


def _new_document(user: dict, emp: dict, **fields) -> dict:
    is_privileged = user.get("role") in MASTER_WRITE_ROLES
    now = now_iso()
    doc = {
        "employeeId": emp["_id"],
        "employeeName": f"{emp.get('firstName')} {emp.get('lastName')}",
        "employeeCode": emp.get("employeeCode"),
        "department": emp.get("department"),
        **fields,
        "uploadedBy": f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})",
        "uploadedAt": now,
        "status": "VERIFIED" if is_privileged else "PENDING",
        "verifiedBy": f"{user.get('firstName')} {user.get('lastName')}" if is_privileged else None,
        "verifiedAt": now if is_privileged else None,
    }
    if emp["_id"] == user.get("employeeId") and not user.get("onboardingCompleted"):
        # Uploaded on the onboarding form: HR hears about it once, with the whole form, when it is submitted
        doc["source"] = "ONBOARDING"
    return db_store.create_document(doc)


@router.get("/documents")
async def list_documents(
    category: Optional[str] = None,
    status: Optional[str] = None,
    employeeId: Optional[str] = None,
    user: dict = Depends(require_auth),
):
    docs = db_store.get_documents_for_user(user, category=category, status=status, employee_id=employeeId)
    docs = [{**d, "certificationState": certification_state(d)} if d.get("category") == CERTIFICATION else d for d in docs]
    return {"total": len(docs), "documents": docs}


@router.post("/documents")
async def upload_document(request: Request, user: dict = Depends(require_auth)):
    body, files = await read_fields_and_files(request)
    upload = (files.get("file") or [None])[0]

    category = body.get("category") or "IDENTITY"
    title = body.get("title") or (_strip_ext(upload.filename) if upload else "")
    if not title:
        raise ApiError(400, "Document title is required.")

    emp = _target_employee(user, body.get("employeeId"))

    if not upload:
        raise ApiError(400, "Please attach the document file.")
    _check_file(upload)
    old = _replaced_document(user, emp, body.get("replacesId"))
    cert = certification_details(body, title) if category == CERTIFICATION else None

    stored = None
    if upload:
        saved = await save_upload(upload, DOCUMENTS, MAX_FILE_BYTES)
        stored = saved["storedFileName"]
        file_name, file_type, file_size = saved["originalName"], saved["mimeType"], format_bytes(saved["size"])
    else:
        file_name = body.get("fileName") or "document_scan.pdf"
        file_type = body.get("fileType") or "application/pdf"
        file_size = body.get("fileSize") or "1.5 MB"

    new_doc = _new_document(
        user, emp,
        category=category,
        title=title,
        fileName=file_name,
        fileType=file_type,
        fileSize=file_size,
        fileUrl=f"/api/documents/files/{stored}" if stored else f"/api/documents/demo/{file_name}",
        expiryDate=cert["expiryDate"] if cert else body.get("expiryDate"),
        **({"certification": cert} if cert else {}),
    )
    if stored:
        new_doc["storedFileName"] = stored

    audit(user, "DOCUMENT_REUPLOADED" if old else "DOCUMENT_UPLOADED", "DOCUMENTS", "Document", new_doc["_id"], {
        "title": title, "category": category, "employeeCode": emp.get("employeeCode"),
        **({"replacesId": old["_id"]} if old else {}),
    })
    if old:
        line = _link_reupload(old, new_doc)
        await notify_hr_reupload(emp, [line], "Document Management", get_app_base_url(request))
    return JSONResponse({"success": True, "document": new_doc}, status_code=201)


@router.post("/documents/multiple")
async def upload_multiple(request: Request, user: dict = Depends(require_auth)):
    body, files = await read_fields_and_files(request)
    uploads = (files.get("files") or [])[:20]
    if not uploads:
        raise ApiError(400, "Please select at least one document to upload.")

    for u in uploads:
        _check_file(u)
    sizes = [u.size or 0 for u in uploads]
    total_bytes = sum(sizes)
    if any(sz > MAX_FILE_BYTES for sz in sizes):
        raise ApiError(400, f"File too large. The maximum size is {format_bytes(MAX_FILE_BYTES)}.")
    if total_bytes > MAX_BATCH_BYTES:
        raise ApiError(
            400,
            f"Total size of uploaded documents ({format_bytes(total_bytes)}) exceeds the {format_bytes(MAX_BATCH_BYTES)} total limit. "
            f"Please keep the combined size under {format_bytes(MAX_BATCH_BYTES)}, or upload them in smaller batches.",
            totalSize=format_bytes(total_bytes),
            maxAllowed=format_bytes(MAX_BATCH_BYTES),
        )

    default_category = body.get("category") or "IDENTITY"
    default_expiry = body.get("expiryDate")
    parsed_meta: dict = {}
    if body.get("filesMetadata"):
        raw = body["filesMetadata"]
        try:
            parsed_meta = json.loads(raw) if isinstance(raw, str) else raw
        except ValueError:
            parsed_meta = {}
        if not isinstance(parsed_meta, dict):
            parsed_meta = {}

    emp = _target_employee(user, body.get("employeeId"))
    metas = [parsed_meta.get(u.filename) or parsed_meta.get(str(i)) or {} for i, u in enumerate(uploads)]
    certs = []
    for i, u in enumerate(uploads):
        m = metas[i] if isinstance(metas[i], dict) else {}
        cat = m.get("category") or default_category
        certs.append(certification_details({**body, **m}, m.get("title") or _strip_ext(u.filename)) if cat == CERTIFICATION else None)
    olds = [_replaced_document(user, emp, m.get("replacesId")) if isinstance(m, dict) else None for m in metas]
    ids = [o["_id"] for o in olds if o]
    if len(ids) != len(set(ids)):
        raise ApiError(400, "The same document cannot be replaced twice in one upload.")

    created, reuploads = [], []
    for idx, upload in enumerate(uploads):
        meta = metas[idx] if isinstance(metas[idx], dict) else {}
        saved = await save_upload(upload, DOCUMENTS, MAX_FILE_BYTES)
        stored = saved["storedFileName"]
        doc = _new_document(
            user, emp,
            category=meta.get("category") or default_category,
            title=meta.get("title") or _strip_ext(upload.filename),
            fileName=upload.filename,
            fileType=saved["mimeType"],
            fileSize=format_bytes(saved["size"]),
            fileUrl=f"/api/documents/files/{stored}",
            expiryDate=(certs[idx] or {}).get("expiryDate") or meta.get("expiryDate") or default_expiry,
            **({"certification": certs[idx]} if certs[idx] else {}),
        )
        doc["storedFileName"] = stored
        db_store.update_document(doc["_id"], {"storedFileName": stored})
        if olds[idx]:
            reuploads.append(_link_reupload(olds[idx], doc))
        created.append(doc)

    audit(user, "DOCUMENTS_MULTIPLE_UPLOADED", "DOCUMENTS", "DocumentBatch", f"batch_{now_ms()}", {
        "count": len(created),
        "totalSize": format_bytes(total_bytes),
        "employeeCode": emp.get("employeeCode"),
        "titles": [d.get("title") for d in created],
        "reuploads": len(reuploads),
    })
    if reuploads:
        await notify_hr_reupload(emp, reuploads, "Document Management", get_app_base_url(request))
    return JSONResponse(
        {"success": True, "count": len(created), "documents": created, "totalSize": format_bytes(total_bytes)},
        status_code=201,
    )


@router.get("/documents/{doc_id}/download")
async def download_document(doc_id: str, user: dict = Depends(require_auth)):
    doc = db_store.documents.get(doc_id)
    if not doc:
        raise ApiError(404, "Document record not found.")
    if not _can_access_document(user, doc):
        raise ApiError(403, "Access denied: this document belongs to another employee.")

    stored = doc.get("storedFileName")
    if stored:
        response = await stored_file_response(DOCUMENTS, stored, doc.get("fileName"))
        if response:
            return response

    # No stored file (demo data, or an old onboarding entry that kept only the file name): a placeholder PDF.
    content = placeholder_pdf([
        f"Employee: {doc.get('employeeName')} ({doc.get('employeeCode')})",
        f"Department: {doc.get('department') or '-'}",
        f"Category: {doc.get('category')}",
        f"Original file: {doc.get('fileName') or '-'}",
        f"Status: {doc.get('status')}",
        f"Verified by: {doc.get('verifiedBy') or 'Pending'}",
        f"Uploaded: {doc.get('uploadedAt')}",
        "",
        "The original file is not stored in the HRMS. This page only describes the record.",
    ], title=doc.get("title"))
    name = Path(doc.get("fileName") or "document").stem + ".pdf"
    return Response(content, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{name}"'})


async def _email_document_status(updated: dict, verified: bool, reason, user: dict) -> None:
    """Tell the document's employee (in-app + e-mail) that HR accepted or rejected it."""
    emp = db_store.employees.get(updated.get("employeeId") or "")
    if not emp:
        return
    title = updated.get("title") or updated.get("documentName") or "Your document"
    try:
        from app.utils.workflow import notify_employee
        notify_employee(
            emp["_id"],
            "Document verified" if verified else "Document needs attention",
            f"{title} was {'verified' if verified else 'rejected'}" + (f": {reason}" if (not verified and reason) else "."),
        )
    except Exception as err:  # noqa: BLE001
        print("[Documents] in-app notify error:", err)
    email = js_str(emp.get("workEmail") or emp.get("personalEmail") or "").strip()
    if not email and emp.get("userId"):
        email = js_str((db_store.users.get(emp["userId"]) or {}).get("email") or "").strip()
    if not email or "@" not in email or "." not in email:
        return
    try:
        from app.services.mailer import build_document_status_email, send_mail
        mail = build_document_status_email({
            "employeeName": f"{emp.get('firstName') or ''} {emp.get('lastName') or ''}".strip(),
            "documentTitle": title,
            "status": "VERIFIED" if verified else "REJECTED",
            "reason": reason,
            "hrName": f"{user.get('firstName') or ''} {user.get('lastName') or ''}".strip(),
        })
        await send_mail({"to": email, **mail})
    except Exception as err:  # noqa: BLE001
        print("[Documents] status email error:", err)


@router.put("/documents/{doc_id}/certification")
async def update_certification(doc_id: str, request: Request, user: dict = Depends(require_auth)):
    """Correct a certification's details (issuer, credential, dates). The owner or HR / admins."""
    doc = db_store.documents.get(doc_id)
    if not doc or doc.get("isDeleted"):
        raise ApiError(404, "Document record not found.")
    if not _can_access_document(user, doc):
        raise ApiError(403, "Access denied: this document belongs to another employee.")
    if doc.get("category") != CERTIFICATION:
        raise ApiError(400, "This document is not a certification.")
    b = await read_body(request)
    cert = certification_details(b, doc.get("title") or "")
    updated = db_store.update_document(doc_id, {"certification": cert, "expiryDate": cert["expiryDate"], "updatedAt": now_iso()})
    audit(user, "CERTIFICATION_UPDATED", "DOCUMENTS", "Document", doc_id, {"issuer": cert["issuer"], "expiryDate": cert["expiryDate"]})
    return {"document": {**updated, "certificationState": certification_state(updated)}}


@router.post("/documents/{doc_id}/verify")
async def verify_document(doc_id: str, user: dict = Depends(require_role(MASTER_WRITE_ROLES))):
    updated = db_store.update_document(doc_id, {
        "status": "VERIFIED",
        "verifiedBy": f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})",
        "verifiedAt": now_iso(),
        "rejectionReason": None,
    })
    if not updated:
        raise ApiError(404, "Document not found.")
    await _email_document_status(updated, True, None, user)
    audit(user, "DOCUMENT_VERIFIED", "DOCUMENTS", "Document", doc_id, {"title": updated.get("title")})
    return {"success": True, "document": updated}


@router.post("/documents/{doc_id}/reject")
async def reject_document(doc_id: str, request: Request, user: dict = Depends(require_role(MASTER_WRITE_ROLES))):
    body = await read_body(request)
    reason = body.get("reason")
    if not truthy(reason):
        raise ApiError(400, "Rejection reason is required.")
    updated = db_store.update_document(doc_id, {
        "status": "REJECTED",
        "rejectionReason": reason,
        "verifiedBy": f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})",
        "verifiedAt": now_iso(),
    })
    if not updated:
        raise ApiError(404, "Document not found.")
    await _email_document_status(updated, False, reason, user)
    audit(user, "DOCUMENT_REJECTED", "DOCUMENTS", "Document", doc_id, {"title": updated.get("title"), "reason": reason})
    return {"success": True, "document": updated}


@router.delete("/documents/{doc_id}")
async def delete_document(doc_id: str, user: dict = Depends(require_auth)):
    doc = db_store.documents.get(doc_id)
    if not doc:
        raise ApiError(404, "Document not found.")
    if not _can_access_document(user, doc):
        raise ApiError(403, "Unauthorized to delete this document.")

    db_store.update_document(doc_id, {
        "isDeleted": True,
        "deletedAt": now_iso(),
        "deletedBy": f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})",
    })
    audit(user, "DOCUMENT_DELETED", "DOCUMENTS", "Document", doc_id, {"title": doc.get("title")})
    return {"success": True, "message": "Document archived to soft-deleted vault."}


@router.post("/documents/{doc_id}/restore")
async def restore_document(doc_id: str, user: dict = Depends(require_role(MASTER_WRITE_ROLES))):
    doc = db_store.documents.get(doc_id)
    if not doc:
        raise ApiError(404, "Document not found.")
    db_store.update_document(doc_id, {"isDeleted": False, "deletedAt": None, "deletedBy": None})
    audit(user, "DOCUMENT_RESTORED", "DOCUMENTS", "Document", doc_id, {"title": doc.get("title")})
    return {"success": True, "message": "Document restored successfully."}


# ------------------------------------------------------------- lifecycle

@router.get("/lifecycle/events")
async def lifecycle_events(eventType: Optional[str] = None, employeeId: Optional[str] = None, user: dict = Depends(require_auth)):
    events = db_store.get_lifecycle_events_for_user(user, event_type=eventType, employee_id=employeeId)
    return {"total": len(events), "events": events}


def _emp_addr(e: Optional[dict]) -> Optional[str]:
    if not e:
        return None
    em = js_str(e.get("workEmail") or e.get("personalEmail") or "").strip()
    if not em and e.get("userId"):
        em = js_str((db_store.users.get(e["userId"]) or {}).get("email") or "").strip()
    return em if em and "@" in em and "." in em else None


async def _email_lifecycle(emp: dict, event_type: str, previous_value, new_value, effective_date, reason, user: dict,
                           new_manager: Optional[dict] = None) -> None:
    """E-mail the affected employee (and, for a manager change, the new manager) about a career event."""
    from app.services.mailer import build_lifecycle_email, send_mail
    hr_name = f"{user.get('firstName') or ''} {user.get('lastName') or ''}".strip()
    emp_name = f"{emp.get('firstName') or ''} {emp.get('lastName') or ''}".strip()
    to = _emp_addr(emp)
    if to:
        try:
            await send_mail({"to": to, **build_lifecycle_email({
                "employeeName": emp_name, "eventType": event_type, "previousValue": previous_value,
                "newValue": new_value, "effectiveDate": effective_date, "reason": reason, "hrName": hr_name,
            })})
        except Exception as err:  # noqa: BLE001
            print("[Lifecycle] employee email error:", err)
    mgr_to = _emp_addr(new_manager)
    if mgr_to:
        try:
            await send_mail({"to": mgr_to, **build_lifecycle_email({
                "employeeName": f"{new_manager.get('firstName') or ''} {new_manager.get('lastName') or ''}".strip(),
                "eventType": "MANAGER_CHANGE", "previousValue": None, "newValue": f"{emp_name} now reports to you",
                "effectiveDate": effective_date, "reason": reason, "hrName": hr_name,
            })})
        except Exception as err:  # noqa: BLE001
            print("[Lifecycle] manager email error:", err)


@router.post("/lifecycle/events")
async def create_lifecycle_event(request: Request, user: dict = Depends(require_write("core_hr"))):
    body = await read_body(request)
    employee_id = body.get("employeeId")
    event_type = body.get("eventType")
    effective_date = body.get("effectiveDate")
    new_value = body.get("newValue")
    reason = body.get("reason")
    if not all(truthy(v) for v in (employee_id, event_type, effective_date, new_value, reason)):
        raise ApiError(400, "employeeId, eventType, effectiveDate, newValue, and reason are required.")

    emp = db_store.get_employee_by_id(employee_id)
    if not emp:
        raise ApiError(404, "Employee not found.")
    if emp["_id"] == user.get("employeeId") or emp.get("userId") == user["_id"]:
        raise ApiError(403, "You cannot record a promotion, transfer or other change on your own record. Another HR / admin user has to do it.")
    try:
        date.fromisoformat(js_str(effective_date))
    except ValueError:
        raise ApiError(400, "Effective date must be a date in YYYY-MM-DD format.")

    # What changes on the employee record, and its value before the change (kept in history)
    new_value = js_str(new_value).strip()
    employee_updates: dict = {}
    previous_value = body.get("previousValue")
    if event_type in ("PROMOTION", "DESIGNATION_CHANGE"):
        previous_value = emp.get("designation")
        employee_updates = {"designation": new_value}
    elif event_type == "TRANSFER":
        # "Department" or "Department (Sub-department)"
        m = re.match(r"^(.*?)\s*\(([^()]*)\)\s*$", new_value)
        dept_name, sub_name = (m.group(1).strip(), m.group(2).strip()) if m else (new_value, "")
        dept = next((d for d in db_store.departments.values() if (d.get("name") or "").strip().lower() == dept_name.lower()), None)
        if db_store.departments and not dept:
            raise ApiError(400, f'Department "{dept_name}" does not exist.')
        dept_name = dept["name"] if dept else dept_name
        previous_value = (emp.get("department") or "") + (f" ({emp['subdepartment']})" if emp.get("subdepartment") else "")
        if dept_name == emp.get("department") and (sub_name or None) == (emp.get("subdepartment") or None):
            raise ApiError(400, "The employee is already in this department.")
        employee_updates = {"department": dept_name, "subdepartment": sub_name or None}
    elif event_type == "MANAGER_CHANGE":
        # Transfer the employee from one reporting manager to another.
        new_mgr = db_store.get_employee_by_id(js_str(body.get("newManagerId") or "")) if body.get("newManagerId") else None
        if not new_mgr:
            new_mgr = next((e for e in db_store.employees.values()
                            if f"{e.get('firstName') or ''} {e.get('lastName') or ''}".strip().lower() == new_value.lower()), None)
        from app.routes.manager_transfer import check_transfer  # same rules as the manager-to-manager transfer
        check_transfer(user, emp, new_mgr)
        previous_value = emp.get("reportingManagerName") or "None"
        label = f"{new_mgr.get('firstName')} {new_mgr.get('lastName')} ({new_mgr.get('designation')})"
        employee_updates = {"reportingManagerId": new_mgr["_id"], "reportingManagerName": label}
        new_value = label
    elif event_type == "CONFIRMATION":
        previous_value = emp.get("status")
        employee_updates = {"status": "ACTIVE"}
    elif event_type == "STATUS_CHANGE":
        previous_value = emp.get("status")
        employee_updates = {"status": new_value}

    new_event = db_store.create_lifecycle_event({
        "employeeId": emp["_id"],
        "employeeName": f"{emp.get('firstName')} {emp.get('lastName')}",
        "employeeCode": emp.get("employeeCode"),
        "department": emp.get("department"),
        "eventType": event_type,
        "effectiveDate": effective_date,
        "previousValue": previous_value or "Current",
        "previousRecord": {k: emp.get(k) for k in employee_updates},
        "newValue": new_value,
        "reason": reason,
        "initiatedBy": f"{user.get('firstName')} {user.get('lastName')} ({user.get('role')})",
        "approvalStatus": "APPROVED",
        "notes": body.get("notes"),
    })

    if employee_updates:
        db_store.update_employee(emp["_id"], employee_updates)

    if emp.get("userId"):
        db_store.notifications.insert(0, {
            "_id": f"notif_{now_ms()}",
            "recipientUserId": emp["userId"],
            "title": f"Career Lifecycle Update: {event_type}",
            "message": f"Your profile has been updated ({event_type}): {new_value}. Effective {effective_date}.",
            "type": "SYSTEM",
            "isRead": False,
            "createdAt": now_iso(),
        })

    # E-mail the people affected by a transfer / promotion / designation or manager change.
    if event_type in ("PROMOTION", "TRANSFER", "DESIGNATION_CHANGE", "MANAGER_CHANGE"):
        new_manager = db_store.get_employee_by_id(employee_updates.get("reportingManagerId") or "") if event_type == "MANAGER_CHANGE" else None
        await _email_lifecycle(emp, event_type, previous_value, new_value, effective_date, reason, user, new_manager)

    details = {k: v for k, v in {
        "employeeCode": emp.get("employeeCode"),
        "previousValue": previous_value, "newValue": new_value, "effectiveDate": effective_date, "reason": reason,
        "changes": [{"field": k, "oldValue": emp.get(k), "newValue": v} for k, v in employee_updates.items() if emp.get(k) != v],
    }.items() if v is not None}
    audit(user, f"LIFECYCLE_{event_type}", "LIFECYCLE", "Employee", emp["_id"], details)
    return JSONResponse(
        {"success": True, "event": new_event, "updatedEmployee": db_store.get_employee_by_id(emp["_id"])},
        status_code=201,
    )

"""
Telling HR that an employee re-uploaded documents HR had sent back, and the placeholder PDF shown
for demo documents that have no stored file.

Used by routes/documents.py (Re-upload on a rejected document) and routes/onboarding.py (files
re-uploaded when an employee resubmits onboarding corrections).
"""

import os
import re
from typing import Optional

from app.services.mailer import build_document_reupload_email, send_mail
from app.stores.db_store import db_store

REJECTED_STATUSES = ("REJECTED", "REVISION_REQUESTED")
_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def hr_emails() -> list:
    """Who gets HR notices: HR_NOTIFICATIONS_EMAIL (comma-separated) when set, else every active HR user."""
    configured = [a.strip() for a in (os.environ.get("HR_NOTIFICATIONS_EMAIL") or "").split(",") if a.strip()]
    if configured:
        return [a for a in configured if _EMAIL_RE.match(a)]
    found = {
        (u.get("email") or "").strip().lower()
        for u in db_store.users.values()
        if u.get("role") == "HR" and u.get("isActive", True) is not False
    }
    return sorted(a for a in found if _EMAIL_RE.match(a))


async def notify_hr_reupload(emp: dict, items: list, source: str, review_url: str) -> dict:
    """In-app notice to HR plus one e-mail per HR address.
    items: [{title, category, fileName, previousReason}]. Never raises: the upload has already succeeded."""
    if not items:
        return {"sent": 0}
    name = f"{emp.get('firstName') or ''} {emp.get('lastName') or ''}".strip() or "An employee"
    titles = ", ".join(i.get("title") or "document" for i in items)
    try:
        from app.utils.workflow import notify_roles
        notify_roles(("HR",), "Document re-uploaded", f"{name} ({emp.get('employeeCode') or ''}) re-uploaded: {titles}.", "DOCUMENTS")
    except Exception as err:  # noqa: BLE001
        print("[documents] in-app HR notice failed:", err)
    sent = 0
    mail = build_document_reupload_email({
        "employeeName": name, "employeeCode": emp.get("employeeCode"), "department": emp.get("department"),
        "documents": items, "source": source, "reviewUrl": review_url,
    })
    for to in hr_emails():
        try:
            res = await send_mail({"to": to, **mail})
            sent += 1 if (res.get("delivered") or res.get("simulated")) else 0
        except Exception as err:  # noqa: BLE001
            print(f"[documents] re-upload e-mail to {to} failed:", err)
    return {"sent": sent}


def _pdf_text(v: str) -> str:
    v = v.encode("latin-1", "replace").decode("latin-1")
    return v.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def placeholder_pdf(lines: list, title: Optional[str] = None) -> bytes:
    """A valid one-page A4 PDF with the given lines (Helvetica), so a browser tab can display it."""
    rows = [f"BT /F1 16 Tf 56 780 Td ({_pdf_text(title or 'Document')}) Tj ET"]
    y = 750
    for line in lines:
        rows.append(f"BT /F1 11 Tf 56 {y} Td ({_pdf_text(line)}) Tj ET")
        y -= 18
    stream = "\n".join(rows).encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)

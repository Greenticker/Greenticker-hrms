"""
Approve / reject from an email, without logging in.

A link carries a signed token: who (the approver's user id), what (workflow type + request id),
which stage (the request's current stage timestamp) and which action, with an expiry. The link
opens a confirmation page first (mail scanners that pre-open links never approve anything); the
button on that page does the action. A token works once, only while the request is still at the
same stage, and only if that person can still act on it. Every use is in the audit log.
"""

import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt

from app.config import JWT_SECRET

TYP = "wf_email_action"


def make_token(user: dict, flow_id: str, rid: str, stamp: str, action: str, hours: int) -> str:
    exp = datetime.now(timezone.utc) + timedelta(hours=int(hours or 72))
    return jwt.encode({"typ": TYP, "sub": user["_id"], "f": flow_id, "r": rid, "s": stamp, "a": action,
                       "exp": exp, "jti": secrets.token_urlsafe(12)}, JWT_SECRET, algorithm="HS256")


def make_link(user: dict, flow_id: str, rid: str, stamp: str, action: str, hours: int) -> str:
    from app.services.automation import api_url
    return f"{api_url()}/api/workflow/email-action?t={make_token(user, flow_id, rid, stamp, action, hours)}"


def read_token(token: str) -> Optional[dict]:
    try:
        data = jwt.decode(token or "", JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    return data if data.get("typ") == TYP else None

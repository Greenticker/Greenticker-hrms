"""An application that arrived from a portal -> our candidate."""

import hashlib
import re
import secrets
from typing import Optional
from urllib.parse import urlsplit

from app.integrations.base import Application, PortalError
from app.integrations.registry import PORTALS
from app.services import file_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import now_iso, now_ms, rand_int, today_str


def _key(posting: dict, a: Application) -> str:
    own = a.external_id or hashlib.sha256(f"{posting['jobId']}|{a.email.lower()}|{a.phone}".encode()).hexdigest()[:20]
    return f"{posting['board']}:{own}"


def already_received(posting: dict, a: Application) -> bool:
    key = _key(posting, a)
    return any(x["key"] == key for c in modules_store.jobCandidates.values() for x in c.get("portalApplications") or [])


async def store_resume(a: Application, data: bytes) -> Optional[dict]:
    from app.routes.common import RESUMES
    from app.routes.recruitment import RESUME_EXTENSIONS

    name = a.resume_name or urlsplit(a.resume_url).path.rsplit("/", 1)[-1]
    ext = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in RESUME_EXTENSIONS:
        return None
    stored = f"{now_ms()}_{secrets.token_hex(6)}{ext}"
    await file_store.save(RESUMES, stored, data, {".pdf": "application/pdf"}.get(ext, "application/octet-stream"), name)
    return {"resumeStoredFileName": stored, "resumeFileName": re.sub(r"[^\w. ()-]", "_", name)[-120:]}


def receive(posting: dict, a: Application, resume: Optional[dict]) -> str:
    """Creates the candidate, or adds the application to the person we already know (the same e-mail or mobile
    number is never added twice). Safe to run again for the same application. Returns the candidate's id."""
    from app.routes.common import audit
    from app.routes.exits import SYSTEM_ACTOR
    from app.routes.recruitment import _digits, _find_duplicate, _notify_roles

    name, email, phone = a.full_name.strip(), a.email.strip().lower(), a.phone.strip()
    if not name or not (email or _digits(phone)):
        raise PortalError("The application has no name, or neither an e-mail address nor a phone number.")
    job = modules_store.jobOpenings.get(posting["jobId"]) or {}
    board = PORTALS[posting["portal"]].boards.get(posting["board"], posting["board"])
    entry = {k: v for k, v in {"key": _key(posting, a), "portal": posting["portal"], "board": posting["board"], "jobId": posting["jobId"], "jobTitle": job.get("title") or posting.get("jobTitle"),
                               "coverNote": a.cover_note[:5000], "receivedAt": now_iso(), "noResume": not resume}.items() if v}

    for c in modules_store.jobCandidates.values():
        if any(x["key"] == entry["key"] for x in c.get("portalApplications") or []):
            return c["_id"]

    known = _find_duplicate(email, phone)
    if known:
        cand = modules_store.jobCandidates[known["_id"]]
        cand.setdefault("portalApplications", []).append(entry)
        if resume and not cand.get("resumeStoredFileName"):
            cand.update(resume)
        audit(SYSTEM_ACTOR, "CANDIDATE_REAPPLIED", "RECRUITMENT", "Candidate", cand["_id"], {"source": board, "job": entry.get("jobTitle")})
        _notify_roles(("HR",), "Known candidate applied again", f"{cand['fullName']} applied for {entry.get('jobTitle')} on {board}. Their existing record was kept.")
        return cand["_id"]

    cid = f"cand_{now_ms()}_{rand_int(1000)}"
    while cid in modules_store.jobCandidates:
        cid = f"cand_{now_ms()}_{rand_int(100000)}"
    cand = {
        "_id": cid, "jobId": posting["jobId"], "jobTitle": entry.get("jobTitle"), "fullName": name[:200], "email": email, "phone": phone,
        "experienceYears": a.experience_years or 0, "currentCompany": a.current_company or None, "notes": None,
        "source": posting["board"].upper(), "stage": "APPLIED", "rating": 0, "appliedDate": today_str(), "addedBy": board, "portalApplications": [entry], **(resume or {}),
    }
    modules_store.jobCandidates[cid] = {k: v for k, v in cand.items() if v is not None}
    audit(SYSTEM_ACTOR, "CANDIDATE_ADDED", "RECRUITMENT", "Candidate", cid, {"candidate": name, "job": entry.get("jobTitle"), "source": cand["source"]})
    _notify_roles(("HR",), "New application", f"{name} applied for {entry.get('jobTitle')} on {board}.")
    return cid

"""Recruitment > JD & screening: job descriptions built from a designation, interview questions per round
(Technical / HR) generated from the JD, and resumes scored against the JD.

Who does what
- Create, edit, delete JDs, generate questions, score resumes: recruiters (recruitment READ_WRITE).
- View JDs, questions and scores: recruitment readers and managers (managers use the questions in interviews).
"""

from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.auth.module_access import can_read, can_write
from app.auth.security import require_auth
from app.errors import ApiError
from app.routes.common import RESUMES, audit, read_body, read_fields_and_files, save_upload, stored_file_response
from app.services import recruitment_ai as ai
from app.stores.db_store import db_store
from app.services import file_store
from app.stores.modules_store import modules_store
from app.utils.jsutil import now_iso, now_ms, num, rand_int, s, today_str

router = APIRouter()

RESUME_EXTENSIONS = (".pdf", ".doc", ".docx")
MAX_RESUME_BYTES = 4 * 1024 * 1024
EMPLOYMENT_TYPES = ("FULL_TIME", "PART_TIME", "CONTRACT", "INTERNSHIP")


def _name(user: dict) -> str:
    return f"{user.get('firstName') or ''} {user.get('lastName') or ''}".strip() or user.get("email") or "User"


def _can_edit(user: dict) -> bool:
    return can_write(user, "recruitment")


def _can_view(user: dict) -> bool:
    return can_read(user, "recruitment") or user.get("role") == "MANAGER"


def _require_edit(user: dict) -> None:
    if not _can_edit(user):
        raise ApiError(403, "Only HR (recruiters) can create job descriptions, generate questions and score resumes.")


def _require_view(user: dict) -> None:
    if not _can_view(user):
        raise ApiError(403, "Access denied: job descriptions are available to HR and hiring managers.")


def _jd_or_404(jd_id: str) -> dict:
    jd = modules_store.jobDescriptions.get(jd_id)
    if not jd:
        raise ApiError(404, "Job description not found.")
    return jd


def _next_number() -> str:
    prefix = f"JD-{today_str()[:4]}-"
    used = [int(j["jdNumber"][len(prefix):]) for j in modules_store.jobDescriptions.values()
            if str(j.get("jdNumber") or "").startswith(prefix) and j["jdNumber"][len(prefix):].isdigit()]
    return f"{prefix}{max(used, default=0) + 1:04d}"


def _view(jd: dict, user: dict) -> dict:
    out = {**jd, "text": ai.jd_text(jd), "canEdit": _can_edit(user)}
    def has_file(sc: dict) -> bool:
        cand = modules_store.jobCandidates.get(sc.get("candidateId") or "") or {}
        return bool(sc.get("storedFileName") or cand.get("resumeStoredFileName"))
    out["screenings"] = sorted([{k: v for k, v in sc.items() if k != "storedFileName"} | {"hasResume": has_file(sc)}
                                for sc in jd.get("screenings") or []], key=lambda x: -x.get("score", 0))
    return out


def _experience(b: dict) -> tuple:
    lo, hi = num(b.get("experienceMin")), num(b.get("experienceMax")) if s(b.get("experienceMax") or "") != "" else 0
    if not isinstance(lo, (int, float)) or lo != lo or lo < 0 or lo > 40:
        raise ApiError(400, "Minimum experience must be between 0 and 40 years.")
    if not isinstance(hi, (int, float)) or hi != hi or hi < 0 or hi > 50:
        raise ApiError(400, "Maximum experience must be between 0 and 50 years.")
    if hi and hi < lo:
        raise ApiError(400, "Maximum experience cannot be lower than the minimum.")
    return int(lo), int(hi)


# ------------------------------------------------------------------ JDs

@router.get("/recruitment/jds")
async def list_jds(user: dict = Depends(require_auth)):
    _require_view(user)
    items = sorted(modules_store.jobDescriptions.values(), key=lambda j: j.get("createdAt") or "", reverse=True)
    return {"jds": [_view(j, user) for j in items], "aiEnabled": ai.ai_available(), "canEdit": _can_edit(user)}


@router.get("/recruitment/jds/{jd_id}")
async def get_jd(jd_id: str, user: dict = Depends(require_auth)):
    _require_view(user)
    return {"jd": _view(_jd_or_404(jd_id), user)}


@router.post("/recruitment/jds/generate")
async def generate_jd(request: Request, user: dict = Depends(require_auth)):
    """Draft a JD from a designation (from the designation master), experience, skills and specifications."""
    _require_edit(user)
    b = await read_body(request)
    desig = db_store.designations.get(s(b.get("designationId") or ""))
    if not desig:
        raise ApiError(400, "Select a designation from the list.")
    lo, hi = _experience(b)
    skills = ai.split_skills(b.get("skills"))
    if not skills:
        raise ApiError(400, "Add at least one technical skill.")
    params = {"designation": desig.get("title"), "department": s(b.get("department") or desig.get("departmentName") or "").strip(),
              "level": desig.get("level"), "experienceMin": lo, "experienceMax": hi, "skills": skills,
              "specifications": s(b.get("specifications") or "").strip()[:3000],
              "employmentType": b.get("employmentType") if b.get("employmentType") in EMPLOYMENT_TYPES else "FULL_TIME",
              "location": s(b.get("location") or "").strip()[:120]}
    content, method = await ai.draft_jd(params)
    jd_id = f"jd_{now_ms()}_{rand_int(100000)}"
    jd = {"_id": jd_id, "jdNumber": _next_number(), "title": params["designation"], "designationId": desig["_id"],
          "department": params["department"], "level": params["level"], "experienceMin": lo, "experienceMax": hi,
          "skills": skills, "specifications": params["specifications"], "employmentType": params["employmentType"],
          "location": params["location"], "content": content, "generatedBy": method, "questions": {}, "screenings": [],
          "createdBy": _name(user), "createdByUserId": user["_id"], "createdAt": now_iso(), "updatedAt": now_iso()}
    modules_store.jobDescriptions[jd_id] = jd
    audit(user, "JD_CREATED", "RECRUITMENT", "JobDescription", jd_id, {"jdNumber": jd["jdNumber"], "designation": jd["title"], "method": method})
    return JSONResponse({"jd": _view(jd, user), "method": method}, status_code=201)


@router.put("/recruitment/jds/{jd_id}")
async def update_jd(jd_id: str, request: Request, user: dict = Depends(require_auth)):
    """Recruiters edit the drafted text, skills or experience."""
    _require_edit(user)
    jd = _jd_or_404(jd_id)
    b = await read_body(request)
    content = dict(jd.get("content") or {})
    if "summary" in b:
        content["summary"] = s(b["summary"] or "").strip()[:2000]
    for key in ("responsibilities", "requirements", "niceToHave"):
        if key in b:
            content[key] = ai._lines(b[key], 20)
    if "skills" in b:
        skills = ai.split_skills(b["skills"])
        if not skills:
            raise ApiError(400, "Keep at least one skill.")
        content["skills"] = skills
        jd["skills"] = skills
    if "experienceMin" in b or "experienceMax" in b:
        jd["experienceMin"], jd["experienceMax"] = _experience({"experienceMin": b.get("experienceMin", jd.get("experienceMin")),
                                                                "experienceMax": b.get("experienceMax", jd.get("experienceMax"))})
    for key, limit in (("title", 120), ("location", 120), ("specifications", 3000)):
        if key in b:
            jd[key] = s(b[key] or "").strip()[:limit] or jd.get(key)
    jd.update(content=content, updatedAt=now_iso(), updatedBy=_name(user))
    audit(user, "JD_UPDATED", "RECRUITMENT", "JobDescription", jd_id, {"jdNumber": jd.get("jdNumber"), "fields": sorted(b)})
    return {"jd": _view(jd, user)}


@router.delete("/recruitment/jds/{jd_id}")
async def delete_jd(jd_id: str, user: dict = Depends(require_auth)):
    _require_edit(user)
    jd = modules_store.jobDescriptions.pop(jd_id, None)
    if not jd:
        raise ApiError(404, "Job description not found.")
    for c in modules_store.jobCandidates.values():
        if (c.get("jdMatch") or {}).get("jdId") == jd_id:
            c.pop("jdMatch", None)
    audit(user, "JD_DELETED", "RECRUITMENT", "JobDescription", jd_id, {"jdNumber": jd.get("jdNumber"), "designation": jd.get("title")})
    return {"success": True}


# ------------------------------------------------------------------ interview questions

@router.post("/recruitment/jds/{jd_id}/questions")
async def generate_questions(jd_id: str, request: Request, user: dict = Depends(require_auth)):
    _require_edit(user)
    jd = _jd_or_404(jd_id)
    b = await read_body(request)
    round_ = s(b.get("round") or "").upper()
    if round_ not in ai.ROUNDS:
        raise ApiError(400, "Round must be TECHNICAL or HR.")
    count = int(num(b.get("count")) or 8)
    if not 3 <= count <= 20:
        raise ApiError(400, "Ask for between 3 and 20 questions.")
    items, method = await ai.generate_questions(jd, round_, count)
    jd.setdefault("questions", {})[round_] = {"items": items, "method": method, "generatedAt": now_iso(), "generatedBy": _name(user)}
    jd["updatedAt"] = now_iso()
    audit(user, "JD_QUESTIONS_GENERATED", "RECRUITMENT", "JobDescription", jd_id,
          {"jdNumber": jd.get("jdNumber"), "round": round_, "count": len(items), "method": method})
    return {"jd": _view(jd, user), "round": round_, "method": method}


# ------------------------------------------------------------------ resume screening

@router.post("/recruitment/jds/{jd_id}/screen")
async def screen_resume(jd_id: str, request: Request, user: dict = Depends(require_auth)):
    """Score one resume against the JD: an existing candidate's resume (candidateId) or an uploaded file (resume).
    Sent one at a time, so each request stays within upload and time limits."""
    _require_edit(user)
    jd = _jd_or_404(jd_id)
    body, files = await read_fields_and_files(request)
    upload = (files.get("resume") or [None])[0]
    cand = modules_store.jobCandidates.get(s(body.get("candidateId") or "")) if body.get("candidateId") else None
    if body.get("candidateId") and not cand:
        raise ApiError(404, "Candidate not found.")
    if not cand and upload is None:
        raise ApiError(400, "Choose a candidate or upload a resume.")

    stored, filename, data = None, None, None
    if upload is not None:
        filename = upload.filename or "resume"
        ext = ("." + filename.rsplit(".", 1)[-1].lower()) if "." in filename else ""
        if ext not in RESUME_EXTENSIONS:
            raise ApiError(400, f"{filename}: the resume must be a PDF, DOC or DOCX file.")
        saved = await save_upload(upload, RESUMES, MAX_RESUME_BYTES, lower_ext=True)
        stored = saved["storedFileName"]
        found = await file_store.read(RESUMES, stored)
        data = found[0] if found else None
    elif cand.get("resumeStoredFileName"):
        filename = cand.get("resumeFileName") or "resume.pdf"
        found = await file_store.read(RESUMES, cand["resumeStoredFileName"])
        data = found[0] if found else None

    known = cand.get("experienceYears") if cand else None
    result = await ai.score_resume(jd, data, filename or "", known if isinstance(known, (int, float)) else None)
    if cand and not data:
        result["gaps"] = ["No resume on file for this candidate: scored on the recorded experience only."] + result.get("gaps", [])

    entry = {"_id": f"scr_{now_ms()}_{rand_int(100000)}", **result, "candidateId": (cand or {}).get("_id"),
             "candidateName": (cand or {}).get("fullName") or s(body.get("name") or "").strip() or (filename or "Uploaded resume"),
             "jobTitle": (cand or {}).get("jobTitle"), "fileName": filename, "storedFileName": stored,
             "screenedAt": now_iso(), "screenedBy": _name(user)}
    entry = {k: v for k, v in entry.items() if v is not None}
    screenings = [x for x in jd.get("screenings") or [] if not (cand and x.get("candidateId") == cand["_id"])]
    jd["screenings"] = screenings + [entry]
    if cand:
        cand["jdMatch"] = {"jdId": jd_id, "jdNumber": jd.get("jdNumber"), "jdTitle": jd.get("title"), "score": entry["score"],
                           "band": entry["band"], "method": entry["method"], "at": entry["screenedAt"]}
    audit(user, "RESUME_SCREENED", "RECRUITMENT", "JobDescription", jd_id,
          {"jdNumber": jd.get("jdNumber"), "candidate": entry["candidateName"], "score": entry["score"], "method": entry["method"]})
    public = {k: v for k, v in entry.items() if k != "storedFileName"} | {"hasResume": bool(stored or (cand or {}).get("resumeStoredFileName"))}
    return {"screening": public, "jd": _view(jd, user)}


@router.get("/recruitment/jds/{jd_id}/screenings/{scr_id}/resume")
async def screening_resume(jd_id: str, scr_id: str, user: dict = Depends(require_auth)):
    _require_view(user)
    jd = _jd_or_404(jd_id)
    sc = next((x for x in jd.get("screenings") or [] if x["_id"] == scr_id), None)
    if not sc:
        raise ApiError(404, "Screening not found.")
    stored, name = sc.get("storedFileName"), sc.get("fileName")
    if not stored and sc.get("candidateId"):
        cand = modules_store.jobCandidates.get(sc["candidateId"]) or {}
        stored, name = cand.get("resumeStoredFileName"), cand.get("resumeFileName") or name
    resp = await stored_file_response(RESUMES, stored, name or "resume.pdf", inline=True) if stored else None
    if not resp:
        raise ApiError(404, "No resume file for this screening.")
    return resp


@router.delete("/recruitment/jds/{jd_id}/screenings/{scr_id}")
async def delete_screening(jd_id: str, scr_id: str, user: dict = Depends(require_auth)):
    _require_edit(user)
    jd = _jd_or_404(jd_id)
    sc = next((x for x in jd.get("screenings") or [] if x["_id"] == scr_id), None)
    if not sc:
        raise ApiError(404, "Screening not found.")
    jd["screenings"] = [x for x in jd["screenings"] if x["_id"] != scr_id]
    cand = modules_store.jobCandidates.get(sc.get("candidateId") or "")
    if cand and (cand.get("jdMatch") or {}).get("jdId") == jd_id:
        cand.pop("jdMatch", None)
    return {"jd": _view(jd, user)}

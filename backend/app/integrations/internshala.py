"""Internshala: internships and jobs.

Confirmed: it takes both internships and jobs. Everything marked TODO(spec) is a guess or a blank,
including the credentials and base URLs. Nothing is sent while SPEC_READY is False."""

import json

from pydantic import BaseModel

from app.integrations.base import (
    Application, InboundEvent, JobBoardAdapter, PortalError, PortalJob, PortalStatus, UncertainError, common_errors, hmac_matches, secret,
)

# TODO(spec): endpoint paths, and whether internships and jobs use different ones. {id} is the portal's id for the posting.
PUBLISH_PATH = ""
UPDATE_PATH = ""
CLOSE_PATH = ""
STATUS_PATH = ""
VERIFY_PATH = ""

# TODO(spec): the status words Internshala uses, and whether a posting waits for moderation.
STATES = {"UNDER_REVIEW": "publishing", "LIVE": "live", "REJECTED": "failed", "CLOSED": "closed"}


class InternshalaCredentials(BaseModel):
    api_key: str = secret("API key")        # TODO(spec): which credentials Internshala gives an employer


class InternshalaAdapter(JobBoardAdapter):
    name = "internshala"
    label = "Internshala"
    boards = {"internshala": "Internshala"}
    credential_schema = InternshalaCredentials
    job_fields = ("opportunityType", "stipendMin", "stipendMax", "durationMonths", "startDate", "workFromHome", "locations",
                  "minExperience", "maxExperience", "minSalary", "maxSalary", "currency", "showSalary")
    base_urls = {"staging": "", "production": ""}       # TODO(spec): base URLs, and whether a staging site exists
    SPEC_READY = False      # TODO(spec): set to True once every item in this file is confirmed
    safe_to_retry = False   # TODO(spec): does Internshala ignore a repeated publish with the same reference?
    resume_hosts = ()       # TODO(spec): host names that resume links point to

    def auth_headers(self) -> dict:
        return {"Authorization": f"Bearer {self.credentials.api_key}"}      # TODO(spec): how the credentials are sent

    def validate_job(self, job: PortalJob) -> list:
        # TODO(spec): minimum stipend, allowed durations, unpaid internships, and the category and city lists
        d, errors = job.details, common_errors(job)
        if d.opportunityType == "INTERNSHIP":
            if d.stipendMin is None:
                errors.append("Enter the monthly stipend (0 if unpaid).")
            if d.durationMonths is None:
                errors.append("Enter how many months the internship lasts.")
            if d.startDate is None:
                errors.append("Enter the internship start date.")
        elif d.minSalary is None or d.maxSalary is None:
            errors.append("Enter the minimum and maximum salary.")
        if not job.skills:
            errors.append("Add at least one skill.")
        return errors

    def to_payload(self, job: PortalJob) -> dict:
        d = job.details
        # TODO(spec): every field name below
        payload = {
            "reference": job.reference,
            "type": "internship" if d.opportunityType == "INTERNSHIP" else "job",
            "title": job.title,
            "description": job.description,
            "openings": job.openings,
            "skills": job.skills,
            "locations": job.locations,
            "work_from_home": d.workFromHome,
            "start_date": d.startDate.isoformat() if d.startDate else None,
        }
        if d.opportunityType == "INTERNSHIP":
            return {**payload, "stipend_min": d.stipendMin, "stipend_max": d.stipendMax if d.stipendMax is not None else d.stipendMin, "duration_months": d.durationMonths}
        return {**payload, "salary_min": d.minSalary, "salary_max": d.maxSalary, "currency": d.currency, "show_salary": d.showSalary,
                "experience_min": d.minExperience, "experience_max": d.maxExperience}

    async def publish(self, job: PortalJob) -> str:
        data = await self._call("POST", PUBLISH_PATH, self.to_payload(job))     # TODO(spec): HTTP method
        external_id = data.get("id")                                            # TODO(spec): where the id is in the answer
        if not external_id:
            raise UncertainError(f"{self.label} accepted the posting but sent no id.")
        return str(external_id)

    async def update(self, external_id: str, job: PortalJob) -> None:
        await self._call("PUT", UPDATE_PATH.format(id=external_id), self.to_payload(job))       # TODO(spec): HTTP method

    async def close(self, external_id: str) -> None:
        await self._call("POST", CLOSE_PATH.format(id=external_id))             # TODO(spec): HTTP method and body

    async def get_status(self, external_id: str) -> PortalStatus:
        return self._status(await self._call("GET", STATUS_PATH.format(id=external_id)))

    def _status(self, data: dict) -> PortalStatus:
        state = STATES.get(str(data.get("status") or "").upper())               # TODO(spec): status field names
        if not state:
            raise PortalError(f"{self.label} sent a status we do not know: {data.get('status')}.")
        return PortalStatus(state, data.get("url"), data.get("reason"))

    async def verify_credentials(self) -> None:
        await self._call("GET", VERIFY_PATH)        # TODO(spec): a harmless call that proves the credentials work

    @classmethod
    def verify_webhook(cls, headers: dict, body: bytes, secret: str) -> bool:
        # TODO(spec): does Internshala send webhooks at all, and how are they signed? Refused until confirmed.
        return cls.SPEC_READY and hmac_matches(secret, body, headers.get("x-signature"))

    def parse_webhook(self, headers: dict, body: bytes) -> list:
        data = json.loads(body)
        # TODO(spec): webhook format and event names, or how to fetch applications if there are no webhooks
        job = {"external_job_id": str(data.get("posting_id") or ""), "reference": str(data.get("reference") or "")}
        if data.get("event") == "application":
            a = data["applicant"]
            return [InboundEvent("application", **job, application=Application(
                external_id=str(a.get("application_id") or ""), full_name=a.get("name") or "", email=a.get("email") or "", phone=a.get("phone") or "",
                cover_note=a.get("cover_letter") or "", resume_url=a.get("resume_url") or "", resume_name=a.get("resume_name") or ""))]
        if data.get("event") == "status":
            return [InboundEvent("status", **job, status=self._status(data))]
        return []

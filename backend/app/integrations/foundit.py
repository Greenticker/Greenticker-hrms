"""foundit (formerly Monster India).

Confirmed: the five credentials each customer is given. Everything marked TODO(spec) is a guess or a
blank, including the base URLs. Nothing is sent while SPEC_READY is False."""

import json

from pydantic import BaseModel

from app.integrations.base import (
    Application, InboundEvent, JobBoardAdapter, PortalError, PortalJob, PortalStatus, UncertainError, hmac_matches, job_board_errors, plain, secret,
)

# TODO(spec): endpoint paths. {id} is the portal's id for the posting.
PUBLISH_PATH = ""
UPDATE_PATH = ""
CLOSE_PATH = ""
STATUS_PATH = ""
VERIFY_PATH = ""

# TODO(spec): the codes for job types.
JOB_TYPES = {"FULL_TIME": "FULL_TIME", "PART_TIME": "PART_TIME", "CONTRACT": "CONTRACT"}
# TODO(spec): the status words foundit uses, and whether a posting waits for moderation.
STATES = {"PENDING": "publishing", "ACTIVE": "live", "REJECTED": "failed", "INACTIVE": "closed"}


class FounditCredentials(BaseModel):
    username: str = plain("Username")
    password: str = secret("Password")
    corp_id: str = plain("Corp ID")
    recruiter_id: str = plain("Login / Recruiter ID")
    api_key: str = secret("API key")


class FounditAdapter(JobBoardAdapter):
    name = "foundit"
    label = "foundit"
    boards = {"foundit": "foundit"}
    credential_schema = FounditCredentials
    job_fields = ("minExperience", "maxExperience", "minSalary", "maxSalary", "currency", "showSalary", "industry", "functionalArea", "role", "locations", "workFromHome")
    base_urls = {"staging": "", "production": ""}       # TODO(spec): base URLs, and whether a staging site exists
    SPEC_READY = False      # TODO(spec): set to True once every item in this file is confirmed
    safe_to_retry = False   # TODO(spec): does foundit ignore a repeated publish with the same reference?
    resume_hosts = ()       # TODO(spec): host names that resume links point to

    def auth_headers(self) -> dict:
        c = self.credentials
        # TODO(spec): how the five credentials are sent (headers, body, or a login call that returns a token), and JSON or XML
        return {"X-Api-Key": c.api_key, "X-Username": c.username, "X-Password": c.password, "X-Corp-Id": c.corp_id, "X-Recruiter-Id": c.recruiter_id}

    def validate_job(self, job: PortalJob) -> list:
        # TODO(spec): mandatory fields, length limits, and the allowed industry, function, role and city lists
        return job_board_errors(job)

    def to_payload(self, job: PortalJob) -> dict:
        d = job.details
        # TODO(spec): every field name below
        return {
            "refCode": job.reference,
            "jobTitle": job.title,
            "jobDescription": job.description,
            "employmentType": JOB_TYPES.get(job.job_type, "FULL_TIME"),
            "vacancies": job.openings,
            "experience": {"min": d.minExperience, "max": d.maxExperience},
            "salary": {"min": d.minSalary, "max": d.maxSalary, "currency": d.currency, "hidden": not d.showSalary},
            "industry": d.industry,
            "function": d.functionalArea,
            "role": d.role,
            "locations": job.locations,
            "remote": d.workFromHome,
            "skills": job.skills,
        }

    async def publish(self, job: PortalJob) -> str:
        data = await self._call("POST", PUBLISH_PATH, self.to_payload(job))     # TODO(spec): HTTP method
        external_id = data.get("jobId")                                         # TODO(spec): where the id is in the answer
        if not external_id:
            raise UncertainError(f"{self.label} accepted the job but sent no job id.")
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
        return PortalStatus(state, data.get("jobUrl"), data.get("reason"))

    async def verify_credentials(self) -> None:
        await self._call("GET", VERIFY_PATH)        # TODO(spec): a harmless call that proves the credentials work

    @classmethod
    def verify_webhook(cls, headers: dict, body: bytes, secret: str) -> bool:
        # TODO(spec): does foundit send webhooks at all, and how are they signed? Refused until confirmed.
        return cls.SPEC_READY and hmac_matches(secret, body, headers.get("x-signature"))

    def parse_webhook(self, headers: dict, body: bytes) -> list:
        data = json.loads(body)
        # TODO(spec): webhook format and event names, or how to fetch applications if there are no webhooks
        job = {"external_job_id": str(data.get("jobId") or ""), "reference": str(data.get("refCode") or "")}
        if data.get("type") == "APPLICATION":
            a = data["applicant"]
            return [InboundEvent("application", **job, application=Application(
                external_id=str(a.get("id") or ""), full_name=a.get("fullName") or "", email=a.get("email") or "", phone=a.get("mobile") or "",
                experience_years=a.get("totalExperience"), current_company=a.get("currentEmployer") or "",
                resume_url=a.get("resumeUrl") or "", resume_name=a.get("resumeName") or ""))]
        if data.get("type") == "JOB_STATUS":
            return [InboundEvent("status", **job, status=self._status(data))]
        return []

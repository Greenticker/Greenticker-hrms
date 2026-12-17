"""Naukri, iimjobs and hirist, all through Zwayam Amplify (Naukri's integration service).

Confirmed: the two base URLs, one API key per customer, and that the customer picks the boards.
Everything marked TODO(spec) is a guess or a blank. Nothing is sent while SPEC_READY is False."""

import json

from pydantic import BaseModel

from app.integrations.base import (
    Application, InboundEvent, JobBoardAdapter, PortalError, PortalJob, PortalStatus, UncertainError, hmac_matches, job_board_errors, secret,
)

# TODO(spec): endpoint paths. {id} is the portal's id for the posting.
PUBLISH_PATH = ""
UPDATE_PATH = ""
CLOSE_PATH = ""
STATUS_PATH = ""
VERIFY_PATH = ""

# TODO(spec): the codes for each board.
BOARD_CODES = {"naukri": "naukri", "iimjobs": "iimjobs", "hirist": "hirist"}
# TODO(spec): the codes for job types.
JOB_TYPES = {"FULL_TIME": "FULL_TIME", "PART_TIME": "PART_TIME", "CONTRACT": "CONTRACT"}
# TODO(spec): the status words Zwayam uses, and whether a posting waits for moderation.
STATES = {"PENDING": "publishing", "LIVE": "live", "REJECTED": "failed", "CLOSED": "closed"}


class ZwayamCredentials(BaseModel):
    api_key: str = secret("API key")


class ZwayamAdapter(JobBoardAdapter):
    name = "zwayam"
    label = "Naukri (Zwayam Amplify)"
    boards = {"naukri": "Naukri", "iimjobs": "iimjobs", "hirist": "hirist"}
    credential_schema = ZwayamCredentials
    job_fields = ("minExperience", "maxExperience", "minSalary", "maxSalary", "currency", "showSalary", "industry", "functionalArea", "role", "locations", "workFromHome")
    base_urls = {"staging": "https://api.preprod1.zwayam.com", "production": "https://api.zwayam.com"}
    SPEC_READY = False      # TODO(spec): set to True once every item in this file is confirmed
    safe_to_retry = False   # TODO(spec): does Zwayam ignore a repeated publish with the same reference?
    resume_hosts = ()       # TODO(spec): host names that resume links point to

    def auth_headers(self) -> dict:
        return {"X-Api-Key": self.credentials.api_key}      # TODO(spec): how the API key is sent

    def validate_job(self, job: PortalJob) -> list:
        # TODO(spec): mandatory fields, length limits, and the allowed industry, functional area and city lists
        return job_board_errors(job)

    def to_payload(self, job: PortalJob) -> dict:
        d = job.details
        # TODO(spec): every field name below, and whether one call may name several boards (we send one board per call)
        return {
            "referenceId": job.reference,
            "boards": [BOARD_CODES[b] for b in self.target_boards],
            "title": job.title,
            "description": job.description,
            "jobType": JOB_TYPES.get(job.job_type, "FULL_TIME"),
            "openings": job.openings,
            "minExperience": d.minExperience,
            "maxExperience": d.maxExperience,
            "minSalary": d.minSalary,
            "maxSalary": d.maxSalary,
            "currency": d.currency,
            "showSalary": d.showSalary,
            "industry": d.industry,
            "functionalArea": d.functionalArea,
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
        return PortalStatus(state, data.get("url"), data.get("reason"))

    async def verify_credentials(self) -> None:
        await self._call("GET", VERIFY_PATH)        # TODO(spec): a harmless call that proves the key works

    @classmethod
    def verify_webhook(cls, headers: dict, body: bytes, secret: str) -> bool:
        # TODO(spec): signature scheme and header name. Refused until confirmed.
        return cls.SPEC_READY and hmac_matches(secret, body, headers.get("x-signature"))

    def parse_webhook(self, headers: dict, body: bytes) -> list:
        data = json.loads(body)
        # TODO(spec): webhook format, event names, and whether applications arrive by webhook or must be fetched
        job = {"external_job_id": str(data.get("jobId") or ""), "reference": str(data.get("referenceId") or "")}
        if data.get("event") == "application":
            a = data["candidate"]
            return [InboundEvent("application", **job, application=Application(
                external_id=str(a.get("applicationId") or ""), full_name=a.get("name") or "", email=a.get("email") or "", phone=a.get("phone") or "",
                experience_years=a.get("experienceYears"), current_company=a.get("currentCompany") or "", cover_note=a.get("coverNote") or "",
                resume_url=a.get("resumeUrl") or "", resume_name=a.get("resumeName") or ""))]
        if data.get("event") == "status":
            return [InboundEvent("status", **job, status=self._status(data))]
        return []

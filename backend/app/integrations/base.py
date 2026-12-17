"""The contract every job portal adapter follows, with the HTTP and validation they share.

Everything that depends on a portal's own API lives in that portal's file. Until its official
specification is filled in there (SPEC_READY = True), an adapter refuses to make any network call."""

from __future__ import annotations

import hashlib
import hmac
import re
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import date
from typing import Any, Callable, Literal, Optional
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

TIMEOUT = httpx.Timeout(20, connect=8)
MAX_RESUME_BYTES = 4 * 1024 * 1024


# ------------------------------------------------------------------ errors

class PortalError(Exception):
    """The portal said no, or we could not ask. The text is shown to the recruiter. Not retried."""


class SpecMissing(PortalError):
    """The portal's official API details have not been filled in yet."""


class RetryableError(PortalError):
    """The portal certainly did not do the work; it is safe to try again later."""

    def __init__(self, message: str, retry_after: Optional[int] = None):
        super().__init__(message)
        self.retry_after = retry_after


class UncertainError(PortalError):
    """We did not get a clear answer, so the portal may or may not have done the work."""


# ------------------------------------------------------------------ the job, as recruiters describe it

class JobDetails(BaseModel):
    """Extra details portals need that a job opening does not hold. Saved on the job as `portalDetails`."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    minExperience: Optional[float] = Field(None, ge=0, le=60)
    maxExperience: Optional[float] = Field(None, ge=0, le=60)
    minSalary: Optional[float] = Field(None, ge=0)
    maxSalary: Optional[float] = Field(None, ge=0)
    currency: Literal["INR", "USD"] = "INR"
    showSalary: bool = False
    industry: str = Field("", max_length=200)
    functionalArea: str = Field("", max_length=200)
    role: str = Field("", max_length=200)
    locations: list[str] = Field(default_factory=list, max_length=20)
    workFromHome: bool = False
    opportunityType: Literal["JOB", "INTERNSHIP"] = "JOB"
    stipendMin: Optional[float] = Field(None, ge=0)
    stipendMax: Optional[float] = Field(None, ge=0)
    durationMonths: Optional[int] = Field(None, ge=1, le=24)
    startDate: Optional[date] = None


DETAIL_LABELS = {
    "minExperience": "Minimum experience (years)", "maxExperience": "Maximum experience (years)",
    "minSalary": "Minimum yearly salary", "maxSalary": "Maximum yearly salary", "currency": "Currency", "showSalary": "Show salary to applicants",
    "industry": "Industry", "functionalArea": "Functional area", "role": "Role", "locations": "Locations", "workFromHome": "Work from home",
    "opportunityType": "Job or internship", "stipendMin": "Minimum monthly stipend", "stipendMax": "Maximum monthly stipend",
    "durationMonths": "Duration (months)", "startDate": "Start date",
}


def read_details(raw: Any) -> tuple:
    """(details, errors) from the form."""
    try:
        return JobDetails.model_validate(raw or {}), []
    except ValidationError as err:
        return None, [f"{DETAIL_LABELS.get(str(e['loc'][0]), str(e['loc'][0])) if e['loc'] else 'Portal details'}: {e['msg']}." for e in err.errors()]


@dataclass
class PortalJob:
    """A job in our own terms, ready for a portal's mapper."""

    reference: str                 # unique per posting attempt; sent so that the portal can recognise a repeat
    title: str
    description: str
    department: str
    job_type: str                  # FULL_TIME | PART_TIME | CONTRACT
    openings: int
    skills: list
    details: JobDetails
    locations: list


_YEARS = re.compile(r"(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)", re.I)


def to_portal_job(job: dict, reference: str) -> PortalJob:
    """Our job opening -> PortalJob. Salary is never taken from the job's internal budget band:
    the recruiter has to enter what a portal may be told."""
    details = JobDetails.model_validate(job.get("portalDetails") or {})
    if details.minExperience is None and details.maxExperience is None:
        years = _YEARS.search(str(job.get("experienceRequired") or ""))        # "2-4 years"
        if years:
            details = details.model_copy(update={"minExperience": float(years[1]), "maxExperience": float(years[2])})
    return PortalJob(
        reference=reference, title=str(job.get("title") or "").strip(), description=str(job.get("description") or "").strip(),
        department=job.get("department") or "", job_type=job.get("type") or "FULL_TIME", openings=int(job.get("openingsCount") or 1),
        skills=[s for s in job.get("skillsRequired") or [] if s], details=details,
        locations=details.locations or ([job["location"]] if job.get("location") else []),
    )


def common_errors(job: PortalJob) -> list:
    """Rules that hold on every board."""
    d, errors = job.details, []
    if not job.title:
        errors.append("Enter the job title.")
    if len(job.description) < 20:
        errors.append("Enter a job description of at least 20 characters.")
    if not job.locations and not d.workFromHome:
        errors.append("Add at least one location, or mark the job as work from home.")
    for low, high, what in ((d.minExperience, d.maxExperience, "experience"), (d.minSalary, d.maxSalary, "salary"), (d.stipendMin, d.stipendMax, "stipend")):
        if low is not None and high is not None and low > high:
            errors.append(f"Minimum {what} cannot be more than maximum {what}.")
    if d.showSalary and d.opportunityType == "JOB" and (d.minSalary is None or d.maxSalary is None):
        errors.append("Enter the minimum and maximum salary, or turn off showing the salary.")
    return errors


def job_board_errors(job: PortalJob) -> list:
    """For the boards that list jobs only (Naukri, iimjobs, hirist, foundit)."""
    d, errors = job.details, common_errors(job)
    if d.opportunityType == "INTERNSHIP":
        errors.append("This board takes jobs, not internships.")
    if d.minExperience is None or d.maxExperience is None:
        errors.append("Enter the minimum and maximum experience in years.")
    if not d.industry:
        errors.append("Enter the industry.")
    if not d.functionalArea:
        errors.append("Enter the functional area.")
    if not job.skills:
        errors.append("Add at least one skill.")
    return errors


# ------------------------------------------------------------------ answers from a portal

@dataclass
class PortalStatus:
    state: Literal["publishing", "live", "failed", "closed"]
    external_url: Optional[str] = None
    message: Optional[str] = None


@dataclass
class Application:
    external_id: str
    full_name: str
    email: str = ""
    phone: str = ""
    experience_years: Optional[float] = None
    current_company: str = ""
    cover_note: str = ""
    resume_url: str = ""
    resume_name: str = ""


@dataclass
class InboundEvent:
    """One thing a webhook told us. The posting is found by external_job_id, or by our own reference."""

    kind: Literal["application", "status"]
    external_job_id: str = ""
    reference: str = ""
    application: Optional[Application] = None
    status: Optional[PortalStatus] = None


# ------------------------------------------------------------------ adapter

class JobBoardAdapter(ABC):
    name: str
    label: str
    boards: dict                                    # sub-board -> label, e.g. {"naukri": "Naukri"}
    credential_schema: type[BaseModel]
    job_fields: tuple = ()                          # JobDetails fields the recruiter should see for this portal
    SPEC_READY = False                              # True once the portal's official details are filled in
    base_urls: dict = {}                            # environment -> base URL
    resume_hosts: tuple = ()                        # only these hosts may be asked for a resume
    safe_to_retry = False                           # True if the portal ignores a repeat with the same reference
    transport: Optional[httpx.AsyncBaseTransport] = None      # tests put a fake here

    def __init__(self, credentials: BaseModel, environment: str = "staging", target_boards: Optional[list] = None,
                 log: Optional[Callable[[dict], None]] = None):
        self.credentials = credentials
        self.environment = environment
        self.target_boards = target_boards or list(self.boards)
        self._log = log or (lambda entry: None)

    # what each portal fills in
    @abstractmethod
    def validate_job(self, job: PortalJob) -> list: ...

    @abstractmethod
    def to_payload(self, job: PortalJob) -> dict: ...

    @abstractmethod
    async def publish(self, job: PortalJob) -> str:
        """Returns the portal's id for the posting."""

    @abstractmethod
    async def update(self, external_id: str, job: PortalJob) -> None: ...

    @abstractmethod
    async def close(self, external_id: str) -> None: ...

    @abstractmethod
    async def get_status(self, external_id: str) -> PortalStatus: ...

    @abstractmethod
    async def verify_credentials(self) -> None:
        """Raises PortalError when the portal does not accept the credentials."""

    @classmethod
    @abstractmethod
    def verify_webhook(cls, headers: dict, body: bytes, secret: str) -> bool:
        """Was this webhook really sent by the portal? Header names are lower case."""

    @abstractmethod
    def parse_webhook(self, headers: dict, body: bytes) -> list: ...

    def auth_headers(self) -> dict:
        return {}

    # shared
    @classmethod
    def secret_fields(cls) -> list:
        return [k for k, f in cls.credential_schema.model_fields.items() if (f.json_schema_extra or {}).get("secret")]

    def _url(self, path: str) -> str:
        base = self.base_urls.get(self.environment)
        if not self.SPEC_READY or not base or not path:
            raise SpecMissing(f"{self.label}: the portal's API details are not configured yet.")
        return base.rstrip("/") + path

    async def _call(self, method: str, path: str, json: Any = None) -> dict:
        """One request to the portal; every failure becomes one of the errors above."""
        url, started = self._url(path), time.monotonic()
        entry = {"method": method, "url": url, "request": json}
        try:
            async with httpx.AsyncClient(timeout=TIMEOUT, transport=self.transport) as client:
                res = await client.request(method, url, json=json, headers=self.auth_headers())
            entry.update(httpStatus=res.status_code, response=res.text[:4000])
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as err:
            entry["error"] = type(err).__name__
            raise RetryableError(f"Could not reach {self.label}.") from None
        except httpx.HTTPError as err:                  # sent, but no usable answer
            entry["error"] = type(err).__name__
            raise UncertainError(f"{self.label} did not answer in time.") from None
        finally:
            entry["durationMs"] = round((time.monotonic() - started) * 1000)
            self._log(entry)

        if res.status_code in (429, 503):               # refused before doing any work
            wait = res.headers.get("retry-after", "")
            raise RetryableError(f"{self.label} is busy ({res.status_code}).", int(wait) if wait.isdigit() else None)
        if res.status_code >= 500:
            raise UncertainError(f"{self.label} had a problem ({res.status_code}).")
        if res.status_code in (401, 403):
            raise PortalError(f"{self.label} did not accept the saved credentials. Check the connection.")
        if res.status_code >= 300:
            raise PortalError(f"{self.label} rejected the request ({res.status_code}): {self.error_text(res)}")
        if not res.content:
            return {}
        try:
            data = res.json()
        except ValueError:
            raise UncertainError(f"{self.label} sent an answer we could not read.") from None
        return data if isinstance(data, dict) else {"data": data}

    def error_text(self, res: httpx.Response) -> str:
        """The portal's own explanation. Override when its error format is known."""
        return res.text[:300] or "no reason given"

    async def fetch_resume(self, application: Application) -> Optional[bytes]:
        """The applicant's resume from the link the portal sent, or None. Only the portal's own hosts are contacted."""
        parts = urlsplit(application.resume_url)
        if parts.scheme != "https" or parts.hostname not in self.resume_hosts:
            return None
        data = b""
        async with httpx.AsyncClient(timeout=TIMEOUT, transport=self.transport, follow_redirects=False) as client:
            async with client.stream("GET", application.resume_url, headers=self.auth_headers()) as res:
                if res.status_code != 200:
                    return None
                async for chunk in res.aiter_bytes():
                    data += chunk
                    if len(data) > MAX_RESUME_BYTES:
                        return None
        return data


def hmac_matches(secret_value: str, body: bytes, signature: Optional[str]) -> bool:
    """HMAC-SHA256 of the body, in hex."""
    expected = hmac.new(secret_value.encode(), body, hashlib.sha256).hexdigest()
    return bool(secret_value) and hmac.compare_digest(expected.encode(), (signature or "").encode())


def secret(title: str) -> Any:
    """A credential that is never shown again after saving."""
    return Field(title=title, min_length=1, json_schema_extra={"secret": True})


def plain(title: str) -> Any:
    return Field(title=title, min_length=1)

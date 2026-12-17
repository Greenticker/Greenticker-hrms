"""A pretend job board for development and tests. Nothing leaves this computer.

The API key decides how it behaves: "slow" goes live after DELAY_SECONDS, "reject" refuses the job,
"busy" asks to be tried later, "timeout" accepts the job but never answers, "badkey" refuses the
key. Anything else succeeds at once. A posting's id holds all it needs, so it works on serverless too."""

import json
import time

from pydantic import BaseModel

from app.integrations.base import (
    Application, InboundEvent, JobBoardAdapter, PortalError, PortalJob, PortalStatus, RetryableError, UncertainError, common_errors, hmac_matches, secret,
)

DELAY_SECONDS = 90


class MockCredentials(BaseModel):
    api_key: str = secret("API key (slow, reject, busy, timeout, badkey, or anything else)")


class MockAdapter(JobBoardAdapter):
    name = "mock"
    label = "Test board"
    boards = {"mock": "Test board"}
    credential_schema = MockCredentials
    job_fields = ("minExperience", "maxExperience", "locations", "workFromHome")
    SPEC_READY = True
    received: list = []             # (call, payload or id), for tests

    def _do(self, call: str, what) -> None:
        mode = self.credentials.api_key
        self._log({"method": "MOCK", "url": f"mock://{self.name}/{call}", "request": what, "mode": call})
        if mode == "badkey":
            raise PortalError(f"{self.label} did not accept the saved credentials. Check the connection.")
        if mode == "busy":
            raise RetryableError(f"{self.label} is busy (503).")
        if mode == "reject" and call == "publish":
            raise PortalError(f"{self.label} rejected the request (422): this job is not allowed.")
        self.received.append((call, what))
        if mode == "timeout" and call == "publish":
            raise UncertainError(f"{self.label} did not answer in time.")

    def validate_job(self, job: PortalJob) -> list:
        return common_errors(job)

    def to_payload(self, job: PortalJob) -> dict:
        return {"reference": job.reference, "boards": self.target_boards, "title": job.title, "locations": job.locations, **job.details.model_dump(mode="json", exclude={"locations"})}

    async def publish(self, job: PortalJob) -> str:
        self._do("publish", self.to_payload(job))
        live_at = int(time.time()) + (DELAY_SECONDS if self.credentials.api_key == "slow" else 0)
        return f"{self.name}-{live_at}-{job.reference}"

    async def update(self, external_id: str, job: PortalJob) -> None:
        self._do("update", self.to_payload(job))

    async def close(self, external_id: str) -> None:
        self._do("close", external_id)

    async def get_status(self, external_id: str) -> PortalStatus:
        self._do("status", external_id)
        live = time.time() >= int(external_id.split("-")[1])
        return PortalStatus("live", f"https://example.com/{self.name}/{external_id}") if live else PortalStatus("publishing")

    async def verify_credentials(self) -> None:
        self._do("verify", None)

    @classmethod
    def verify_webhook(cls, headers: dict, body: bytes, secret: str) -> bool:
        return hmac_matches(secret, body, headers.get("x-signature"))

    def parse_webhook(self, headers: dict, body: bytes) -> list:
        data = json.loads(body)
        job = {"external_job_id": data.get("jobId") or "", "reference": data.get("reference") or ""}
        if data["event"] == "application":
            return [InboundEvent("application", **job, application=Application(**data["application"]))]
        return [InboundEvent("status", **job, status=PortalStatus(data["status"], data.get("url"), data.get("message")))]

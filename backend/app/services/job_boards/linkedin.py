"""LinkedIn job distribution.

LinkedIn ingests jobs primarily through a registered XML job feed (our
/feeds/jobs.xml). Direct posting via the Job Posting API requires an approved
partner app + access token; when those are present we attempt the API, otherwise
we report the job as present in the feed (feed_updated), never a silent failure.
"""

from __future__ import annotations

import httpx

from app.services.job_boards.base import (
    FEED_UPDATED,
    PUBLISHED,
    AdapterResult,
    JobBoardAdapter,
    RetryableError,
    apply_url,
    env,
    job_to_payload,
    with_retries,
)


class LinkedInAdapter(JobBoardAdapter):
    name = "linkedin"

    def is_configured(self) -> bool:
        return bool(env("LINKEDIN_ACCESS_TOKEN") and env("LINKEDIN_ORG_ID"))

    async def publish(self, job: dict) -> AdapterResult:
        payload = job_to_payload(job, self.name)
        if not self.is_configured():
            return AdapterResult(
                status=FEED_UPDATED,
                external_url=payload["applyUrl"],
                action_item="Live via the LinkedIn job feed. Add LINKEDIN_ACCESS_TOKEN and "
                            "LINKEDIN_ORG_ID to post directly through the Job Posting API.",
                payload=payload,
            )

        async def _call() -> AdapterResult:
            token = env("LINKEDIN_ACCESS_TOKEN")
            org = env("LINKEDIN_ORG_ID")
            body = {
                "companyId": org,
                "title": payload["title"],
                "description": payload["description"],
                "location": payload["location"],
                "employmentStatus": payload["employmentTypeCode"],
                "externalJobPostingId": payload["reference"],
                "listingType": "BASIC",
                "applyUrl": payload["applyUrl"],
            }
            try:
                async with httpx.AsyncClient(timeout=20) as client:
                    resp = await client.post(
                        "https://api.linkedin.com/v2/simpleJobPostings",
                        headers={"Authorization": f"Bearer {token}",
                                 "X-Restli-Protocol-Version": "2.0.0",
                                 "Content-Type": "application/json"},
                        json=body,
                    )
            except httpx.HTTPError as err:
                raise RetryableError(f"LinkedIn request failed: {err}") from err
            if resp.status_code in (429,) or resp.status_code >= 500:
                raise RetryableError(f"LinkedIn transient error {resp.status_code}")
            if resp.status_code >= 400:
                return AdapterResult(status=FEED_UPDATED, error=f"LinkedIn API {resp.status_code}: {resp.text[:300]}",
                                     external_url=payload["applyUrl"], payload=payload,
                                     action_item="API posting rejected; job remains in the LinkedIn feed.")
            data = resp.json() if resp.content else {}
            ext_id = str(data.get("id") or resp.headers.get("x-linkedin-id") or payload["reference"])
            return AdapterResult(status=PUBLISHED, external_id=ext_id,
                                 external_url=f"https://www.linkedin.com/jobs/view/{ext_id}", payload=payload)

        return await with_retries(_call)

    async def close(self, job: dict) -> AdapterResult:
        if not self.is_configured():
            return AdapterResult(status=FEED_UPDATED, action_item="Removed from the LinkedIn job feed.")
        ext_id = (job.get("distribution", {}).get(self.name) or {}).get("externalId")
        if not ext_id:
            return AdapterResult(status=FEED_UPDATED, action_item="No LinkedIn posting id on record; removed from feed.")

        async def _call() -> AdapterResult:
            token = env("LINKEDIN_ACCESS_TOKEN")
            try:
                async with httpx.AsyncClient(timeout=20) as client:
                    resp = await client.delete(
                        f"https://api.linkedin.com/v2/simpleJobPostings/{ext_id}",
                        headers={"Authorization": f"Bearer {token}", "X-Restli-Protocol-Version": "2.0.0"},
                    )
            except httpx.HTTPError as err:
                raise RetryableError(f"LinkedIn close failed: {err}") from err
            if resp.status_code >= 500 or resp.status_code == 429:
                raise RetryableError(f"LinkedIn transient error {resp.status_code}")
            return AdapterResult(status=FEED_UPDATED, external_id=ext_id,
                                 action_item="Closed on LinkedIn and removed from the feed.")

        return await with_retries(_call)


adapter = LinkedInAdapter()

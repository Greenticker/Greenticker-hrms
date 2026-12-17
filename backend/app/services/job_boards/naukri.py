"""Naukri job distribution.

Naukri has no open public posting API — it is partner/enterprise gated. By default
this adapter produces a ready-to-post payload and a tracked apply link and reports
MANUAL_REQUIRED so the recruiter can post it (and the UI shows a clear action item).
If a partner webhook/API key is configured, it POSTs the payload instead.
"""

from __future__ import annotations

import httpx

from app.services.job_boards.base import (
    MANUAL_REQUIRED,
    PUBLISHED,
    AdapterResult,
    JobBoardAdapter,
    RetryableError,
    env,
    job_to_payload,
    with_retries,
)


class NaukriAdapter(JobBoardAdapter):
    name = "naukri"

    def is_configured(self) -> bool:
        return bool(env("NAUKRI_WEBHOOK_URL") and env("NAUKRI_API_KEY"))

    async def publish(self, job: dict) -> AdapterResult:
        payload = job_to_payload(job, self.name)
        if not self.is_configured():
            return AdapterResult(
                status=MANUAL_REQUIRED,
                external_url=payload["applyUrl"],
                action_item="Naukri has no open posting API. Copy the prepared payload into the "
                            "Naukri RMS to post, or configure NAUKRI_WEBHOOK_URL + NAUKRI_API_KEY.",
                payload=payload,
            )

        async def _call() -> AdapterResult:
            try:
                async with httpx.AsyncClient(timeout=20) as client:
                    resp = await client.post(
                        env("NAUKRI_WEBHOOK_URL"),
                        headers={"Authorization": f"Bearer {env('NAUKRI_API_KEY')}",
                                 "X-Partner-Id": env("NAUKRI_PARTNER_ID"),
                                 "Content-Type": "application/json"},
                        json=payload,
                    )
            except httpx.HTTPError as err:
                raise RetryableError(f"Naukri request failed: {err}") from err
            if resp.status_code == 429 or resp.status_code >= 500:
                raise RetryableError(f"Naukri transient error {resp.status_code}")
            if resp.status_code >= 400:
                return AdapterResult(status=MANUAL_REQUIRED, error=f"Naukri API {resp.status_code}: {resp.text[:300]}",
                                     external_url=payload["applyUrl"], payload=payload,
                                     action_item="Automated post failed; post manually in the Naukri RMS using the payload.")
            data = resp.json() if resp.content else {}
            ext_id = str(data.get("jobId") or data.get("id") or payload["reference"])
            return AdapterResult(status=PUBLISHED, external_id=ext_id,
                                 external_url=data.get("url") or payload["applyUrl"], payload=payload)

        return await with_retries(_call)

    async def close(self, job: dict) -> AdapterResult:
        if not self.is_configured():
            return AdapterResult(status=MANUAL_REQUIRED,
                                 action_item="Close this job manually in the Naukri RMS.")
        return AdapterResult(status=MANUAL_REQUIRED,
                             action_item="Close requested; confirm removal in the Naukri RMS.")


adapter = NaukriAdapter()

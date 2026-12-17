"""Indeed job distribution.

Indeed's standard ingestion is an XML feed (our /feeds/jobs.xml) crawled on a
schedule. Sponsored/Indeed-Apply automation needs a publisher token; when present
we can notify Indeed of the feed, otherwise the job is simply reported as present
in the feed (feed_updated).
"""

from __future__ import annotations

import httpx

from app.services.job_boards.base import (
    FEED_UPDATED,
    PUBLISHED,
    AdapterResult,
    JobBoardAdapter,
    RetryableError,
    app_url,
    env,
    job_to_payload,
    with_retries,
)


class IndeedAdapter(JobBoardAdapter):
    name = "indeed"

    def is_configured(self) -> bool:
        return bool(env("INDEED_PUBLISHER_ID") and env("INDEED_API_TOKEN"))

    async def publish(self, job: dict) -> AdapterResult:
        payload = job_to_payload(job, self.name)
        feed_url = f"{app_url()}/api/feeds/jobs.xml"
        if not self.is_configured():
            return AdapterResult(
                status=FEED_UPDATED,
                external_url=payload["applyUrl"],
                action_item=f"Live via the Indeed XML feed ({feed_url}). Add INDEED_PUBLISHER_ID and "
                            "INDEED_API_TOKEN to trigger a sponsored/priority crawl.",
                payload=payload,
            )

        async def _call() -> AdapterResult:
            token = env("INDEED_API_TOKEN")
            try:
                async with httpx.AsyncClient(timeout=20) as client:
                    # Ping Indeed's feed intake so the new job is crawled promptly.
                    resp = await client.post(
                        "https://apis.indeed.com/v2/feed/notify",
                        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                        json={"publisherId": env("INDEED_PUBLISHER_ID"), "feedUrl": feed_url,
                              "reference": payload["reference"]},
                    )
            except httpx.HTTPError as err:
                raise RetryableError(f"Indeed request failed: {err}") from err
            if resp.status_code == 429 or resp.status_code >= 500:
                raise RetryableError(f"Indeed transient error {resp.status_code}")
            if resp.status_code >= 400:
                return AdapterResult(status=FEED_UPDATED, error=f"Indeed API {resp.status_code}: {resp.text[:300]}",
                                     external_url=payload["applyUrl"], payload=payload,
                                     action_item="Crawl notify rejected; job remains in the Indeed feed.")
            return AdapterResult(status=PUBLISHED, external_id=payload["reference"],
                                 external_url=payload["applyUrl"], payload=payload,
                                 action_item="Submitted to Indeed for a priority crawl.")

        return await with_retries(_call)

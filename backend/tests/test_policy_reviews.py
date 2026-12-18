"""Yearly policy review: due a year after publishing / last review; HR reminded a week and a day before."""
import asyncio
from datetime import date, timedelta

import pytest

from app.stores.modules_store import modules_store
from app.utils import policy_reviews as PR


@pytest.fixture
def policies(monkeypatch):
    sent = []

    async def fake_send(mail):
        sent.append(mail)
        return {"simulated": True}

    monkeypatch.setattr("app.services.mailer.send_mail", fake_send)
    monkeypatch.setenv("HR_NOTIFICATIONS_EMAIL", "people@example.com")
    today = date.today()
    made = {}
    for key, published in (("soon", today - timedelta(days=365) + timedelta(days=7)), ("later", today - timedelta(days=100)),
                           ("tomorrow", today - timedelta(days=365) + timedelta(days=1))):
        pid = f"pol_rev_{key}"
        made[key] = pid
        modules_store.policies[pid] = {"_id": pid, "policyGroupId": pid, "title": f"Policy {key}", "version": "v1", "versionNo": 1,
                                       "status": "PUBLISHED", "publishedAt": published.isoformat() + "T09:00:00Z", "effectiveDate": published.isoformat()}
    # every other policy is out of the way for these tests
    others = {k: v for k, v in modules_store.policies.items() if k not in made.values()}
    for k in others:
        modules_store.policies.pop(k)
    yield made, sent
    for pid in made.values():
        modules_store.policies.pop(pid, None)
    modules_store.policies.update(others)


def test_due_dates_and_reminders_once_each(policies):
    made, sent = policies
    soon = PR.review_info(modules_store.policies[made["soon"]])
    assert soon["reviewState"] == "DUE_SOON" and 6 <= soon["daysLeft"] <= 7
    assert PR.review_info(modules_store.policies[made["later"]])["reviewState"] == "OK"

    result = asyncio.run(PR.run_review_reminders())
    assert result["reminders"] == 2                      # "soon" gets the week reminder, "tomorrow" the day one
    subjects = sorted(m["subject"] for m in sent)
    assert any("in one week" in s and "Policy soon" in s for s in subjects)
    assert any("tomorrow" in s and "Policy tomorrow" in s for s in subjects)
    assert all(m["to"] == "people@example.com" for m in sent)

    # nothing is sent twice
    sent.clear()
    assert asyncio.run(PR.run_review_reminders())["reminders"] == 0 and not sent
    # six days later the "soon" policy gets its day-before reminder
    assert [k for k, p, _ in PR.due_reminders(date.today() + timedelta(days=6)) if p["_id"] == made["soon"]] == ["DAY"]


def test_mark_reviewed_starts_the_next_year(client, as_role, policies):
    made, _ = policies
    hr = as_role("HR")
    rows = client.get("/api/policies/reviews", headers=hr).json()
    assert rows["reviews"][0]["_id"] == made["tomorrow"] and rows["dueSoon"] == 2
    res = client.post(f"/api/policies/{made['tomorrow']}/reviewed", headers=hr, json={"notes": "Still correct"})
    assert res.status_code == 200, res.text
    pol = res.json()["policy"]
    assert pol["reviewState"] == "OK" and pol["nextReviewDate"] == PR.add_months(date.today(), 12).isoformat()
    assert modules_store.policies[made["tomorrow"]]["reviewHistory"][-1]["notes"] == "Still correct"
    assert client.post(f"/api/policies/{made['tomorrow']}/reviewed", headers=as_role("EMPLOYEE")).status_code == 403
    assert client.get("/api/policies/review-reminders/cron").status_code == 401

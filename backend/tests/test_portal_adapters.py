"""Mappers, validators and HTTP handling of the real portal adapters.

The paths and answers here are made up, like everything marked TODO(spec) in the adapters. Update them
together with the adapter when a portal's official specification arrives."""

import asyncio
import json

import httpx
import pytest

from app.integrations import foundit, internshala, zwayam
from app.integrations.base import Application, PortalError, RetryableError, SpecMissing, UncertainError, hmac_matches, read_details, to_portal_job

JOB = {"_id": "job_1", "title": "Backend Engineer", "description": "Build and run our Python services.", "department": "Tech", "type": "FULL_TIME", "openingsCount": 2,
       "skillsRequired": ["Python", "MongoDB"], "location": "Pune", "experienceRequired": "2-4 years", "salaryBandMin": 900000, "salaryBandMax": 1500000,
       "portalDetails": {"industry": "IT Services", "functionalArea": "Engineering", "role": "Developer"}}
PAY = {"minSalary": 800000, "maxSalary": 1200000, "showSalary": True}
INTERN = {"opportunityType": "INTERNSHIP", "stipendMin": 10000, "durationMonths": 3, "startDate": "2027-01-15", "workFromHome": True}
CREDS = {
    zwayam.ZwayamAdapter: {"api_key": "key-123456789"},
    foundit.FounditAdapter: {"username": "u", "password": "pass-1234567", "corp_id": "c", "recruiter_id": "r", "api_key": "key-123456789"},
    internshala.InternshalaAdapter: {"api_key": "key-123456789"},
}
MODULES = {zwayam.ZwayamAdapter: zwayam, foundit.FounditAdapter: foundit, internshala.InternshalaAdapter: internshala}
ALL = pytest.mark.parametrize("cls", list(CREDS))


def job(**details):
    return to_portal_job({**JOB, "portalDetails": {**JOB["portalDetails"], **details}}, "ref-1")


def adapter(cls, **kw):
    return cls(cls.credential_schema(**CREDS[cls]), **kw)


@pytest.fixture
def ready(monkeypatch):
    """An adapter with a made-up specification and a fake portal behind it."""
    def make(cls, answer, log=None, **kw):
        monkeypatch.setattr(cls, "SPEC_READY", True)
        monkeypatch.setattr(cls, "base_urls", {"staging": "https://portal.test"})
        monkeypatch.setattr(cls, "transport", httpx.MockTransport(answer))
        for name in ("PUBLISH_PATH", "UPDATE_PATH", "CLOSE_PATH", "STATUS_PATH", "VERIFY_PATH"):
            monkeypatch.setattr(MODULES[cls], name, "/jobs" if name in ("PUBLISH_PATH", "VERIFY_PATH") else "/jobs/{id}")
        return adapter(cls, log=log, **kw)
    return make


# ------------------------------------------------------------------ mapping

def test_our_job_becomes_a_portal_job():
    j = job()
    assert (j.details.minExperience, j.details.maxExperience, j.locations) == (2, 4, ["Pune"])
    assert j.details.minSalary is None, "the internal budget band must never be used"
    assert job(locations=["Mumbai", "Delhi"]).locations == ["Mumbai", "Delhi"]
    assert to_portal_job({**JOB, "experienceRequired": "Not specified"}, "r").details.minExperience is None


@pytest.mark.parametrize("board", ["naukri", "iimjobs", "hirist"])
def test_zwayam_mapper(board):
    p = adapter(zwayam.ZwayamAdapter, target_boards=[board]).to_payload(job(**PAY, locations=["Pune", "Mumbai"]))
    assert p["boards"] == [board] and p["referenceId"] == "ref-1" and p["locations"] == ["Pune", "Mumbai"]
    assert (p["minExperience"], p["maxExperience"], p["minSalary"], p["maxSalary"], p["currency"], p["showSalary"]) == (2, 4, 800000, 1200000, "INR", True)
    assert (p["industry"], p["functionalArea"], p["role"], p["skills"], p["jobType"]) == ("IT Services", "Engineering", "Developer", ["Python", "MongoDB"], "FULL_TIME")


def test_foundit_mapper():
    p = adapter(foundit.FounditAdapter).to_payload(job(minSalary=1, maxSalary=2, currency="USD"))
    assert p["salary"] == {"min": 1, "max": 2, "currency": "USD", "hidden": True}
    assert p["experience"] == {"min": 2, "max": 4} and p["refCode"] == "ref-1" and p["vacancies"] == 2


def test_internshala_mapper():
    a = adapter(internshala.InternshalaAdapter)
    p = a.to_payload(job(**INTERN))
    assert (p["type"], p["stipend_min"], p["stipend_max"], p["duration_months"], p["start_date"], p["work_from_home"]) == ("internship", 10000, 10000, 3, "2027-01-15", True)
    assert "salary_min" not in p
    p = a.to_payload(job(**PAY))
    assert p["type"] == "job" and p["salary_max"] == 1200000 and "stipend_min" not in p


@ALL
def test_payloads_are_json_and_never_hold_the_budget(cls):
    text = json.dumps(adapter(cls).to_payload(job()))
    assert "900000" not in text and "1500000" not in text


# ------------------------------------------------------------------ validation

@pytest.mark.parametrize("cls", [zwayam.ZwayamAdapter, foundit.FounditAdapter])
def test_job_board_rules(cls):
    check = adapter(cls).validate_job
    assert check(job()) == []
    assert check(job(industry="", functionalArea="")) == ["Enter the industry.", "Enter the functional area."]
    assert check(job(minExperience=5, maxExperience=2)) == ["Minimum experience cannot be more than maximum experience."]
    assert check(job(showSalary=True)) == ["Enter the minimum and maximum salary, or turn off showing the salary."]
    assert check(job(**INTERN)) == ["This board takes jobs, not internships."]
    empty = check(to_portal_job({"title": "", "description": "short"}, "r"))
    assert len(empty) == 7 and "Add at least one skill." in empty


def test_internshala_rules():
    check = adapter(internshala.InternshalaAdapter).validate_job
    assert check(job(**INTERN)) == [] and check(job(**PAY)) == []
    assert len(check(job(opportunityType="INTERNSHIP"))) == 3
    assert check(job()) == ["Enter the minimum and maximum salary."]


def test_details_form_errors_are_readable():
    assert read_details({"minExperience": 2, "startDate": "2027-01-01"})[1] == []
    for bad, label in (({"minExperience": -1}, "Minimum experience"), ({"currency": "EUR"}, "Currency"), ({"startDate": "soon"}, "Start date"), ({"durationMonths": "x"}, "Duration"),
                       ({"nope": 1}, "nope"), ([1], "Portal details")):
        errors = read_details(bad)[1]
        assert len(errors) == 1 and errors[0].startswith(label), errors


# ------------------------------------------------------------------ HTTP

@ALL
def test_nothing_is_sent_before_the_spec_is_filled_in(cls, monkeypatch):
    def never(_):
        raise AssertionError("a request was sent")
    monkeypatch.setattr(cls, "transport", httpx.MockTransport(never))
    a = adapter(cls)
    for work in (a.publish(job()), a.update("1", job()), a.close("1"), a.get_status("1"), a.verify_credentials()):
        with pytest.raises(SpecMissing, match="not configured yet"):
            asyncio.run(work)
    assert not cls.verify_webhook({"x-signature": "x"}, b"{}", "secret")


@ALL
def test_publish_update_close_status(cls, ready):
    seen = []

    def portal(req):
        seen.append((req.method, req.url.path))
        return httpx.Response(200, json={"jobId": 77, "id": 77, "status": "LIVE" if cls is not foundit.FounditAdapter else "ACTIVE", "url": "https://p/77", "jobUrl": "https://p/77"})
    a = ready(cls, portal)
    assert asyncio.run(a.publish(job())) == "77"
    asyncio.run(a.update("77", job()))
    asyncio.run(a.close("77"))
    status = asyncio.run(a.get_status("77"))
    assert (status.state, status.external_url) == ("live", "https://p/77")
    assert [p for _, p in seen] == ["/jobs", "/jobs/77", "/jobs/77", "/jobs/77"]


@ALL
@pytest.mark.parametrize("answer, expected", [
    (httpx.Response(400, text="bad title"), PortalError), (httpx.Response(401), PortalError), (httpx.Response(302, headers={"location": "https://x"}), PortalError),
    (httpx.Response(429, headers={"retry-after": "120"}), RetryableError), (httpx.Response(503), RetryableError),
    (httpx.Response(500), UncertainError), (httpx.Response(200, text="<html>"), UncertainError), (httpx.Response(200, json={}), UncertainError),
    (httpx.ReadTimeout("slow"), UncertainError), (httpx.ConnectError("down"), RetryableError), (httpx.ConnectTimeout("down"), RetryableError),
])
def test_failures(cls, ready, answer, expected):
    def portal(_):
        if isinstance(answer, Exception):
            raise answer
        return answer
    log = []
    with pytest.raises(PortalError) as err:
        asyncio.run(ready(cls, portal, log.append).publish(job()))
    assert type(err.value) is expected
    assert len(log) == 1 and "key-123456789" not in json.dumps(log) and "key-123456789" not in str(err.value)
    if isinstance(answer, httpx.Response) and answer.status_code == 429:
        assert err.value.retry_after == 120
    if isinstance(answer, httpx.Response) and answer.status_code == 400:
        assert "bad title" in str(err.value)


@ALL
def test_webhooks(cls, ready):
    a = ready(cls, lambda r: httpx.Response(200))
    name = {"name": "Asha Rao", "fullName": "Asha Rao", "email": "a@example.com", "phone": "9800000001", "mobile": "9800000001"}
    body = {"event": "application", "type": "APPLICATION", "jobId": 77, "posting_id": 77, "candidate": {"applicationId": 5, **name}, "applicant": {"id": 5, "application_id": 5, **name}}
    [e] = a.parse_webhook({}, json.dumps(body).encode())
    assert (e.kind, e.external_job_id, e.application.external_id, e.application.full_name, e.application.phone) == ("application", "77", "5", "Asha Rao", "9800000001")
    [e] = a.parse_webhook({}, json.dumps({"event": "status", "type": "JOB_STATUS", "jobId": 77, "posting_id": 77, "status": "REJECTED", "reason": "Duplicate"}).encode())
    assert (e.status.state, e.status.message) == ("failed", "Duplicate")
    assert a.parse_webhook({}, b'{"event": "other"}') == []


def test_signature():
    import hashlib
    import hmac
    good = hmac.new(b"s", b"body", hashlib.sha256).hexdigest()
    assert hmac_matches("s", b"body", good)
    assert not any((hmac_matches("s", b"other", good), hmac_matches("s", b"body", None), hmac_matches("s", b"body", "é"), hmac_matches("", b"body", good)))


def test_resumes_come_only_from_the_portals_own_hosts(ready, monkeypatch):
    asked = []

    def portal(req):
        asked.append(str(req.url))
        return httpx.Response(200, content=b"x" * (5 * 1024 * 1024) if "big" in str(req.url) else b"%PDF")
    a = ready(zwayam.ZwayamAdapter, portal)
    monkeypatch.setattr(zwayam.ZwayamAdapter, "resume_hosts", ("files.portal.test",))
    get = lambda url: asyncio.run(a.fetch_resume(Application("1", "A", resume_url=url)))  # noqa: E731
    for url in ("", "http://files.portal.test/a.pdf", "https://169.254.169.254/a.pdf", "https://files.portal.test.evil.com/a.pdf", "https://files.portal.test@evil.com/a.pdf"):
        assert get(url) is None
    assert asked == [] and get("https://files.portal.test/a.pdf") == b"%PDF" and get("https://files.portal.test/big.pdf") is None

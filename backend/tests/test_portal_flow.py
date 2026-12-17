"""The whole path through the API, with pretend portals in place of the real ones."""

import asyncio
import hashlib
import hmac
import json

import pytest

from app.integrations import records, registry, service, worker
from app.integrations.mock import MockAdapter
from app.stores.db_store import db_store
from app.stores.modules_store import modules_store

BOARDS = {"zwayam": {"naukri": "Naukri", "iimjobs": "iimjobs", "hirist": "hirist"}, "foundit": {"foundit": "foundit"}, "internshala": {"internshala": "Internshala"}}
KEY = "good-key-123456"


@pytest.fixture
def portals(client, monkeypatch):
    """zwayam, foundit and internshala, each played by the mock. Returns what they received."""
    received: list = []
    for name, boards in BOARDS.items():
        fake = type(f"Fake{name}", (MockAdapter,), {"name": name, "label": name.title(), "boards": boards, "received": received})
        monkeypatch.setitem(registry.PORTALS, name, fake)
        monkeypatch.setenv(f"JOB_BOARD_{name.upper()}_ENABLED", "true")
    return received


@pytest.fixture
def hr(as_role):
    return as_role("HR")


@pytest.fixture
def connect(client, as_role):
    def do(portal, key=KEY, org="org1", **extra):
        res = client.put(f"/api/job-portals/{portal}/connection", json={"credentials": {"api_key": key}, **extra}, headers=as_role("SUPER_ADMIN", org))
        assert res.status_code == 200, res.text
        return res.json()
    return do


@pytest.fixture
def new_job(client, hr):
    def do(**extra):
        res = client.post("/api/recruitment/jobs", headers=hr, json={"title": "Backend Engineer", "department": "Tech", "location": "Pune", "description": "Build and run our Python services.",
                                                                     "skillsRequired": ["Python"], "experienceRequired": "2-4 years", **extra})
        assert res.status_code == 201, res.text
        return res.json()["job"]["_id"]
    return do


@pytest.fixture
def publish(client, hr):
    return lambda job, *portals: client.post(f"/api/recruitment/jobs/{job}/portals/publish", headers=hr, json={"targets": [{"portal": p} for p in portals]})


@pytest.fixture
def postings(client, hr):
    return lambda job: {p["board"]: p for p in client.get(f"/api/recruitment/jobs/{job}/portals", headers=hr).json()["postings"]}


@pytest.fixture
def send(client):
    """Send a signed webhook."""
    def do(webhook, message, secret=None):
        body = json.dumps(message).encode()
        signature = hmac.new((secret or webhook["secret"]).encode(), body, hashlib.sha256).hexdigest()
        return client.post(webhook["url"].removeprefix("http://test"), content=body, headers={"x-signature": signature, "content-type": "application/json"})
    return do


def application(posting, **who):
    return {"event": "application", "jobId": posting["externalId"], "application": {"external_id": "app-1", "full_name": "Asha Rao", "email": "asha@example.com", "phone": "9800000001", **who}}


def count(received, call):
    return sum(1 for c, _ in received if c == call)


# ------------------------------------------------------------------ the main story

def test_publish_to_three_portals_then_an_application_becomes_a_candidate(client, hr, portals, connect, new_job, publish, postings, send, run_worker):
    hooks = {p: connect(p)["webhook"] for p in BOARDS}
    job = new_job()
    res = publish(job, *BOARDS)
    assert res.status_code == 200 and {p["status"] for p in res.json()["postings"]} == {"queued"}
    assert portals == [], "nothing is sent while the recruiter waits"

    run_worker()
    live = postings(job)
    assert set(live) == {"naukri", "iimjobs", "hirist", "foundit", "internshala"}
    assert all(p["status"] == "live" and p["externalUrl"] and p["publishedAt"] for p in live.values()), live
    assert count(portals, "publish") == 5
    assert modules_store.jobOpenings[job]["distribution"]["naukri"]["status"] == "published"

    assert send(hooks["foundit"], application(live["foundit"])).json() == {"received": True}
    assert not modules_store.jobCandidates
    run_worker()
    [cand] = client.get("/api/recruitment/candidates", headers=hr).json()["candidates"]
    assert (cand["fullName"], cand["email"], cand["source"], cand["jobId"], cand["stage"]) == ("Asha Rao", "asha@example.com", "FOUNDIT", job, "APPLIED")
    assert any(n["title"] == "New application" for n in db_store.notifications)

    # the same message again, and the same person through another board
    send(hooks["foundit"], application(live["foundit"]))
    send(hooks["zwayam"], application(live["hirist"], external_id="h-9", phone="+91 98000 00001", email="other@example.com"))
    run_worker()
    [cand] = modules_store.jobCandidates.values()
    assert [a["board"] for a in cand["portalApplications"]] == ["foundit", "hirist"]

    assert client.post(f"/api/recruitment/jobs/{job}/close", headers=hr).status_code == 200
    run_worker()
    assert {p["status"] for p in postings(job).values()} == {"closed"} and count(portals, "close") == 5
    assert modules_store.jobOpenings[job]["distribution"] == {}


# ------------------------------------------------------------------ no double posting

def test_publishing_twice_posts_once(portals, connect, new_job, publish, run_worker):
    connect("foundit")
    job = new_job()
    publish(job, "foundit"), publish(job, "foundit", "foundit")
    run_worker(), run_worker()
    assert publish(job, "foundit").json()["postings"][0]["status"] == "live"
    run_worker()
    assert count(portals, "publish") == 1


def test_a_busy_portal_is_tried_again_and_then_given_up(portals, connect, new_job, publish, postings, run_worker, make_due):
    connect("foundit", "busy")
    job = new_job()
    publish(job, "foundit")
    run_worker()
    p = postings(job)["foundit"]
    assert (p["status"], p["attempts"], p["pending"]) == ("queued", 1, "publish") and "busy" in p["lastError"]
    run_worker()
    assert postings(job)["foundit"]["attempts"] == 1, "it must wait before trying again"
    reference = modules_store.jobPostings[p["_id"]]["reference"]
    for _ in range(5):
        make_due(), run_worker()
    p = postings(job)["foundit"]
    assert p["status"] == "failed" and not p["needsCheck"] and modules_store.jobPostings[p["_id"]]["reference"] == reference
    connect("foundit", KEY)
    publish(job, "foundit"), run_worker()
    assert postings(job)["foundit"]["status"] == "live" and count(portals, "publish") == 1


def test_waiting_time_grows():
    waits = [worker.backoff(n) for n in range(1, 8)]
    assert 60 <= waits[0] <= 75 and waits == sorted(waits) and waits[-1] == 3600 and worker.backoff(1, 500) == 500


def test_after_a_timeout_nothing_is_posted_again_until_someone_checks(client, hr, portals, connect, new_job, publish, postings, run_worker, make_due):
    connect("foundit", "timeout")
    job = new_job()
    publish(job, "foundit"), run_worker(), make_due(), run_worker()
    p = postings(job)["foundit"]
    assert p["status"] == "failed" and p["needsCheck"] and "Check the portal" in p["lastError"] and count(portals, "publish") == 1
    retry = lambda body: client.post(f"/api/recruitment/postings/{p['_id']}/retry", headers=hr, json=body)  # noqa: E731
    assert publish(job, "foundit").status_code == 409 and retry({}).status_code == 409
    assert client.post(f"/api/recruitment/jobs/{job}/distribution/foundit/retry", headers=hr).status_code == 409
    connect("foundit", KEY)
    assert retry({"externalId": "foundit-0-found"}).status_code == 200            # it was there after all
    run_worker()
    assert postings(job)["foundit"]["status"] == "live" and count(portals, "publish") == 1


def test_an_interrupted_publish_is_not_repeated(portals, connect, new_job, publish, postings, run_worker, make_due):
    connect("foundit")
    job = new_job()
    publish(job, "foundit")
    [p] = modules_store.jobPostings.values()
    p["status"] = "publishing"                                  # the server stopped right after it began sending
    run_worker()
    assert postings(job)["foundit"]["needsCheck"] and portals == []


def test_two_workers_never_take_the_same_posting(client, portals, connect, new_job, publish, run_worker):
    connect("foundit")
    publish(new_job(), "foundit")
    [pid] = modules_store.jobPostings

    async def take():
        return [await records.acquire(pid), await records.acquire(pid)]
    first, second = asyncio.run(take())
    assert first and not second
    run_worker()
    assert portals == []
    asyncio.run(records.release(pid, "someone else's"))
    run_worker()
    assert portals == []
    asyncio.run(records.release(pid, first))
    run_worker()
    assert count(portals, "publish") == 1


# ------------------------------------------------------------------ closing, updating, moderation

def test_closing_before_during_and_after(client, hr, portals, connect, new_job, publish, postings, run_worker):
    connect("foundit")
    close = lambda job: client.post(f"/api/recruitment/jobs/{job}/portals/close", headers=hr)  # noqa: E731
    before = new_job()
    publish(before, "foundit"), close(before), run_worker()
    assert postings(before)["foundit"]["status"] == "closed" and portals == []

    during = new_job()
    publish(during, "foundit")
    p = next(p for p in modules_store.jobPostings.values() if p["jobId"] == during)
    service.set_status(p, "publishing")
    close(during)
    assert p["closeRequested"] and p["op"] == "publish"
    worker._finish(p, "publish", p["opId"], "foundit-0-x", None, False)
    run_worker()
    assert postings(during)["foundit"]["status"] == "closed" and count(portals, "close") == 1

    publish(during, "foundit"), run_worker()                    # and it can be published again
    assert postings(during)["foundit"]["status"] == "live"


def test_slow_moderation_then_live_then_taken_down(client, hr, portals, connect, new_job, publish, postings, send, run_worker, make_due, monkeypatch):
    hook = connect("foundit", "slow")["webhook"]
    job = new_job()
    publish(job, "foundit"), run_worker()
    p = postings(job)["foundit"]
    assert p["status"] == "publishing" and p["pending"] is None
    monkeypatch.setattr("app.integrations.mock.time.time", lambda: 9999999999)
    make_due(), run_worker()
    assert postings(job)["foundit"]["status"] == "live"
    assert client.post(f"/api/recruitment/jobs/{job}/portals/update", headers=hr).status_code == 200
    run_worker()
    assert count(portals, "update") == 1
    send(hook, {"event": "status", "jobId": p["externalId"], "status": "failed", "message": "Reported by users"}), run_worker()
    p = postings(job)["foundit"]
    assert (p["status"], p["lastError"]) == ("failed", "Reported by users")


def test_a_rejected_job_says_why(portals, connect, new_job, publish, postings, run_worker):
    connect("foundit", "reject")
    job = new_job()
    publish(job, "foundit"), run_worker()
    p = postings(job)["foundit"]
    assert p["status"] == "failed" and not p["needsCheck"] and "not allowed" in p["lastError"]


def test_details_are_checked_before_anything_is_queued(client, hr, portals, connect, new_job, publish):
    connect("foundit")
    job = new_job(description="short")
    res = publish(job, "foundit")
    assert res.status_code == 400 and res.json()["errors"] == ["foundit: Enter a job description of at least 20 characters."] and not modules_store.jobPostings
    save = lambda d: client.put(f"/api/recruitment/jobs/{job}/portal-details", headers=hr, json=d)  # noqa: E731
    assert "Minimum experience" in save({"minExperience": -2}).json()["error"]
    assert save({"locations": ["Pune", "Delhi"], "startDate": "2027-01-01"}).json()["details"] == {"locations": ["Pune", "Delhi"], "startDate": "2027-01-01"}


def test_bad_requests(client, hr, portals, connect, new_job):
    connect("zwayam", boards=["naukri"])
    job = new_job()
    post = lambda targets: client.post(f"/api/recruitment/jobs/{job}/portals/publish", headers=hr, json={"targets": targets})  # noqa: E731
    for targets, code in (([], 400), ("x", 400), ([None], 404), ([{"portal": "nope"}], 404), ([{"portal": "foundit"}], 400), ([{"portal": "zwayam", "boards": ["hirist"]}], 400),
                          ([{"portal": "zwayam", "boards": [{}]}], 400)):
        assert post(targets).status_code == code, targets
    assert not modules_store.jobPostings


# ------------------------------------------------------------------ connections and secrets

def test_credentials_are_encrypted_masked_and_kept(client, as_role, portals, connect):
    first = connect("foundit")
    [conn] = modules_store.portalConnections.values()
    assert KEY not in json.dumps(conn) and first["webhook"]["secret"] not in json.dumps(conn) and first["webhook"]["url"].rsplit("/", 1)[1] not in json.dumps(conn)
    listing = client.get("/api/job-portals", headers=as_role("HR"))
    assert KEY not in listing.text and first["webhook"]["secret"] not in listing.text
    view = next(p for p in listing.json()["portals"] if p["portal"] == "foundit")
    assert view["connection"]["credentials"] == {"api_key": "••••••••3456"} and view["credentialFields"][0]["secret"]

    again = connect("foundit", view["connection"]["credentials"]["api_key"], enabled=False)        # sent back masked
    assert again["webhook"] is None and service._secrets_of(service.connection("org1", "foundit"))["credentials"] == {"api_key": KEY}
    assert client.put("/api/job-portals/zwayam/connection", json={}, headers=as_role("SUPER_ADMIN")).status_code == 400


def test_testing_a_connection(client, as_role, portals, connect):
    test = lambda: client.post("/api/job-portals/foundit/test", headers=as_role("SUPER_ADMIN"))  # noqa: E731
    assert test().status_code == 404
    connect("foundit")
    assert test().json()["ok"] and service.connection("org1", "foundit")["status"] == "connected"
    connect("foundit", "badkey")
    assert service.connection("org1", "foundit")["status"] == "unverified"
    assert not test().json()["ok"] and service.connection("org1", "foundit")["status"] == "error"
    assert client.post("/api/job-portals/foundit/test").status_code == 401
    assert client.post("/api/job-portals/foundit/test", headers=as_role("HR")).status_code == 403


def test_who_may_do_what(client, as_role, portals, connect, new_job):
    connect("foundit")
    job = new_job()
    assert client.put("/api/job-portals/foundit/connection", json={}, headers=as_role("HR")).status_code == 403
    assert client.delete("/api/job-portals/foundit/connection", headers=as_role("HR")).status_code == 403
    for role in ("EMPLOYEE", "AUDITORS"):
        assert client.post(f"/api/recruitment/jobs/{job}/portals/publish", json={}, headers=as_role(role)).status_code == 403
    assert client.get("/api/job-portals", headers=as_role("EMPLOYEE")).status_code == 403
    assert client.get("/api/job-portals/cron").status_code == 401


def test_staging_server_cannot_post_to_production(client, as_role, portals, connect, new_job, publish, monkeypatch):
    body = {"credentials": {"api_key": KEY}, "environment": "production"}
    put = lambda: client.put("/api/job-portals/foundit/connection", json=body, headers=as_role("SUPER_ADMIN"))  # noqa: E731
    assert put().status_code == 400
    monkeypatch.setenv("JOB_BOARD_ENV", "production")
    assert put().status_code == 200
    monkeypatch.setenv("JOB_BOARD_ENV", "staging")              # e.g. production data copied to a staging server
    assert publish(new_job(), "foundit").status_code == 400


def test_switches(client, as_role, portals, connect, new_job, publish, monkeypatch):
    connect("foundit")
    job = new_job()
    monkeypatch.setenv("JOB_BOARD_FOUNDIT_ENABLED", "false")
    assert publish(job, "foundit").status_code == 403
    monkeypatch.setenv("JOB_BOARD_FOUNDIT_ENABLED", "true")
    connect("foundit", enabled=False)
    assert publish(job, "foundit").status_code == 400
    monkeypatch.delenv("JOB_BOARD_ENCRYPTION_KEY")
    assert "JOB_BOARD_ENCRYPTION_KEY" in client.put("/api/job-portals/foundit/connection", json={}, headers=as_role("SUPER_ADMIN")).json()["error"]


def test_disconnecting(client, as_role, portals, connect, new_job, publish, postings, run_worker):
    connect("foundit")
    job = new_job()
    publish(job, "foundit"), run_worker()
    gone = lambda q="": client.delete(f"/api/job-portals/foundit/connection{q}", headers=as_role("SUPER_ADMIN"))  # noqa: E731
    assert gone().status_code == 409 and gone("?force=true").status_code == 200
    assert not modules_store.portalConnections and "Close it on the portal" in postings(job)["foundit"]["lastError"]


# ------------------------------------------------------------------ webhooks

def test_webhooks_must_be_genuine(client, portals, connect, send):
    hook = connect("foundit")["webhook"]
    assert send(hook, {"event": "x"}, secret="wrong").status_code == 401
    assert send({**hook, "url": hook["url"][:-3] + "abc"}, {"event": "x"}).status_code == 404
    assert send({**hook, "url": hook["url"].replace("foundit", "zwayam")}, {"event": "x"}).status_code == 404
    assert records._local_events == []


def test_webhook_trouble_is_recorded_not_lost(client, hr, portals, connect, new_job, publish, postings, send, run_worker, make_due):
    hook = connect("foundit")["webhook"]
    early = {"event": "application", "jobId": "not-saved-yet", "application": {"external_id": "1", "full_name": "Ravi", "email": "ravi@example.com"}}
    send(hook, early), send(hook, {"event": "application"}), send(hook, [1]), run_worker()
    states = sorted((e["state"], e["attempts"]) for e in records._local_events)
    assert states == [("failed", 1), ("failed", 1), ("waiting", 1)]
    job = new_job()
    publish(job, "foundit"), run_worker()
    modules_store.jobPostings[postings(job)["foundit"]["_id"]]["externalId"] = "not-saved-yet"
    make_due(), run_worker()
    assert [c["fullName"] for c in modules_store.jobCandidates.values()] == ["Ravi"]
    log = client.get("/api/job-portals/events", headers=hr)
    assert "ravi@example.com" not in log.text and KEY not in log.text and any(e["direction"] == "out" for e in log.json()["events"])


def test_companies_do_not_see_each_others_portals(client, as_role, portals, connect, new_job, publish, postings, send, run_worker):
    connect("foundit")
    other = connect("foundit", org="org2")["webhook"]
    job = new_job()
    publish(job, "foundit"), run_worker()
    send(other, application(postings(job)["foundit"])), run_worker()
    assert not modules_store.jobCandidates
    pid = postings(job)["foundit"]["_id"]
    assert client.post(f"/api/recruitment/postings/{pid}/retry", json={}, headers=as_role("HR", "org2")).status_code == 404


# ------------------------------------------------------------------ the existing Recruitment page

def test_naukri_channel_goes_through_zwayam_once_connected(portals, connect, new_job, run_worker, client, hr):
    old = new_job(channels=["NAUKRI"])
    assert modules_store.jobOpenings[old]["distribution"]["naukri"]["status"] in ("pending", "manual_required") and not modules_store.jobPostings
    connect("zwayam")
    job = new_job(channels=["NAUKRI", "CAREERS_PAGE"])
    run_worker()
    assert modules_store.jobOpenings[job]["distribution"]["naukri"]["status"] == "published" and count(portals, "publish") == 1
    short = new_job(channels=["NAUKRI"], description="short")
    badge = modules_store.jobOpenings[short]["distribution"]["naukri"]
    assert badge["status"] == "manual_required" and "20 characters" in badge["actionItem"]


# ------------------------------------------------------------------ redaction

def test_redaction():
    out = records.redact({"password": "p", "X-Api-Key": "k", "a": ["see s3cret!"], "n": 1, "text": '{"token": "t", "ok": 1}'}, ("s3cret",))
    assert out == {"password": "***", "X-Api-Key": "***", "a": ["see ***!"], "n": 1, "text": '{"token": "***", "ok": 1}'}

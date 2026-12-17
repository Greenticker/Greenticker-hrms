import os
import tempfile

from cryptography.fernet import Fernet

# Before the app is imported: no real database, files, mail or keys.
_tmp = tempfile.mkdtemp(prefix="hrms-tests-")
os.environ.update(
    MONGODB_URI="", HRMS_DATA_FILE=os.path.join(_tmp, "store.json"), HRMS_UPLOADS_DIR=os.path.join(_tmp, "uploads"), NODE_ENV="test", APP_ENV="test", VERCEL="",
    JWT_SECRET="test-secret-test-secret-test-secret", CRON_SECRET="cron", RESEND_API_KEY="", SMTP_HOST="", SMTP_USER="", JOB_EVENT_WEBHOOK_URL="",
    JOB_BOARD_ENV="staging", JOB_BOARD_ENCRYPTION_KEY=Fernet.generate_key().decode(), APP_URL="http://test",
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.auth.security import generate_token  # noqa: E402
from app.integrations import records, worker  # noqa: E402
from app.main import app  # noqa: E402
from app.stores.db_store import db_store  # noqa: E402
from app.stores.modules_store import modules_store  # noqa: E402


@pytest.fixture
def client(monkeypatch):
    async def idle():
        return None
    monkeypatch.setattr(worker, "loop", idle)               # tests run the worker themselves
    with TestClient(app) as c:
        for store in (modules_store.portalConnections, modules_store.jobPostings, modules_store.jobOpenings, modules_store.jobCandidates):
            store.clear()
        records._local_events.clear()
        records._local_locks.clear()
        yield c


@pytest.fixture
def as_role(client):
    """as_role("HR") -> headers that sign that role in."""
    def make(role: str, org: str = "org1") -> dict:
        uid = f"u_{role}_{org}"
        db_store.users[uid] = {"_id": uid, "email": f"{uid}@example.com", "firstName": role, "lastName": "User", "role": role, "organizationId": org, "isActive": True}
        return {"Authorization": f"Bearer {generate_token(db_store.users[uid])}"}
    return make


@pytest.fixture
def run_worker(client):
    def run() -> dict:
        res = client.get("/api/job-portals/cron", headers={"Authorization": "Bearer cron"})
        assert res.status_code == 200, res.text
        return res.json()
    return run


@pytest.fixture
def make_due():
    """Pretend the waiting time before the next attempt has passed."""
    def due() -> None:
        for p in modules_store.jobPostings.values():
            if p.get("op"):
                p["dueAt"] = "2020-01-01T00:00:00.000Z"
        for e in records._local_events:
            if e.get("state") == "waiting":
                e["dueAt"] = "2020-01-01T00:00:00.000Z"
    return due

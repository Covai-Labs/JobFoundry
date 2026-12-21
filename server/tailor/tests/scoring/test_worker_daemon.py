import asyncio
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from resume_ops_api.api.app import create_app
from resume_ops_api.scoring.llm import StubLLM, ScoreResult
from resume_ops_api.scoring.screener import Screener
from resume_ops_api.scoring.store import JobStore
from resume_ops_api.scoring.tailoring import ScoringTailor
from resume_ops_api.scoring.worker import WorkerDaemon
from tests.scoring.fakes import FakeOrchestrator, fake_scoring_tailor


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT,
  api_key TEXT UNIQUE NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_resumes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Master Resume',
  resume_json TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT,
  url TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  posted_at INTEGER,
  description TEXT,
  fingerprint TEXT,
  liveness TEXT NOT NULL DEFAULT 'unknown',
  fit_score INTEGER,
  fit_notes TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  tailored_resume_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  fit_score INTEGER,
  fit_notes TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  tailored_resume_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id, job_id)
);
"""


@pytest.fixture
def store():
    st = JobStore(":memory:", threshold=75)
    st.init_schema(SCHEMA_SQL)
    return st


@pytest.fixture
def screener():
    stub = StubLLM(
        default_result=ScoreResult(
            score=88,
            reasoning="Excellent alignment with required skills",
            missing_skills=[],
            matching_skills=["Python", "FastAPI"],
        )
    )
    return Screener(llm_client=stub)


@pytest.mark.asyncio
async def test_worker_daemon_lifecycle_and_tick(store: JobStore, screener: Screener):
    daemon = WorkerDaemon(
        store=store,
        screener=screener,
        poll_interval_seconds=0.1,
        enabled=True,
    )
    assert not daemon.is_running
    status = daemon.get_status()
    assert status["running"] is False
    assert status["enabled"] is True

    # Run manual tick
    res = await daemon.tick()
    assert res["ok"] is True
    assert res["status"] == "completed"

    # Start loop
    daemon.start()
    assert daemon.is_running
    await asyncio.sleep(0.25)

    # Stop loop
    await daemon.stop()
    assert not daemon.is_running


@pytest.mark.asyncio
async def test_worker_daemon_overlap_lock(store: JobStore):
    class BlockingStubLLM(StubLLM):
        calls = 0

        async def score(self, job, resume, llm_settings=None):
            self.calls += 1
            scoring.set()
            await finish_score.wait()
            return await super().score(job, resume, llm_settings)

    scoring = asyncio.Event()
    finish_score = asyncio.Event()
    llm = BlockingStubLLM(
        default_result=ScoreResult(
            score=70, reasoning="Mismatch", missing_skills=[], matching_skills=[]
        )
    )
    screener = Screener(llm_client=llm)

    # Seed user, resume, and job
    now = int(time.time() * 1000)
    store.conn.execute(
        "INSERT INTO users VALUES ('u1', 'u@test.com', 'hash', 'User', 'k1', ?, ?)",
        (now, now),
    )
    store.conn.execute(
        "INSERT INTO user_resumes VALUES ('r1', 'u1', 'Master', '{\"name\":\"User\"}', 1, ?, ?)",
        (now, now),
    )
    store.conn.execute(
        "INSERT INTO jobs VALUES ('j1', 'Dev', 'Co', 'Remote', 'http://1', 'gh', ?, 'desc', 'fp1', 'unknown', NULL, NULL, 'new', NULL, 0, ?, ?)",
        (now, now, now),
    )
    store.conn.execute(
        "INSERT INTO user_jobs VALUES ('uj1', 'u1', 'j1', NULL, NULL, 'new', NULL, 0, ?, ?)",
        (now, now),
    )
    store.conn.commit()

    daemon = WorkerDaemon(
        store=store,
        screener=screener,
        poll_interval_seconds=10.0,
        enabled=True,
    )

    first_tick = asyncio.create_task(daemon.tick())
    try:
        await asyncio.wait_for(scoring.wait(), timeout=5)
        assert (await daemon.tick())["status"] == "already_running"
    finally:
        finish_score.set()
        result = await first_tick
    assert result["status"] == "completed"
    assert result["result"]["processed"] == 1
    assert llm.calls == 1


@pytest.mark.asyncio
async def test_worker_daemon_self_heals_on_startup(store: JobStore, screener: Screener):
    now = int(time.time() * 1000)
    store.conn.execute(
        "INSERT INTO users VALUES ('u1', 'u@test.com', 'hash', 'User', 'k1', ?, ?)",
        (now, now),
    )
    store.conn.execute(
        "INSERT INTO jobs VALUES ('j1', 'Dev', 'Co', 'Remote', 'http://1', 'gh', ?, 'desc', 'fp1', 'unknown', NULL, NULL, 'scoring', NULL, 0, ?, ?)",
        (now, now, now),
    )
    store.conn.execute(
        "INSERT INTO user_jobs VALUES ('uj1', 'u1', 'j1', 90, NULL, 'tailoring', NULL, 0, ?, ?)",
        (now, now),
    )
    store.conn.commit()

    daemon = WorkerDaemon(store=store, screener=screener, enabled=True)
    await daemon.tick()

    row = store.conn.execute("SELECT status, fit_score FROM user_jobs WHERE id='uj1'").fetchone()
    assert row["status"] == "new"
    assert row["fit_score"] is None


@pytest.mark.asyncio
async def test_worker_retries_interrupted_tailoring_after_reopening_database(tmp_path, screener):
    class InterruptedRenderer(FakeOrchestrator):
        async def run(self, request, *, theme, output_dir):
            (output_dir / "partial.pdf").write_bytes(b"unfinished")
            rendering.set()
            await asyncio.Future()

    db_path = str(tmp_path / "jobfoundry.db")
    schema_path = Path(__file__).resolve().parents[4] / "server/ingest/src/db/schema.sql"
    store = JobStore(db_path)
    store.init_schema(schema_path.read_text(encoding="utf-8"))
    store.conn.executescript("""
        INSERT INTO users (id, email, password_hash, api_key, created_at, updated_at)
        VALUES ('u1', 'u@test.com', 'hash', 'k1', 1, 1);
        INSERT INTO user_resumes (id, user_id, resume_json, created_at, updated_at)
        VALUES ('r1', 'u1', '{"basics":{"name":"Candidate"}}', 1, 1);
        INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
        VALUES ('j1', 'Engineer', 'Co', 'https://example.com/1', 'test', 'Build software', 1, 1);
        INSERT INTO user_jobs (id, user_id, job_id, created_at, updated_at)
        VALUES ('uj1', 'u1', 'j1', 1, 1);
    """)
    store.close()

    rendering = asyncio.Event()
    artifacts = tmp_path / "artifacts"
    completed_tailor = fake_scoring_tailor(artifacts)
    job_dir = artifacts / "u1" / "j1"
    store = JobStore(db_path, require_existing=True)
    daemon = WorkerDaemon(
        store=store,
        screener=screener,
        tailor=ScoringTailor(InterruptedRenderer(), completed_tailor.themes, artifacts),
        enabled=True,
    )
    daemon.start()
    try:
        await asyncio.wait_for(rendering.wait(), timeout=5)
        assert (await daemon.tailor_tick())["status"] == "already_running"
        # Scoring loop must remain unblocked while tailoring is in flight.
        assert (await daemon.tick())["status"] == "completed"
    finally:
        await daemon.stop()
        store.close()

    reopened = JobStore(db_path, require_existing=True)
    try:
        query = "SELECT status, fit_score, tailored_resume_id FROM user_jobs WHERE id = 'uj1'"
        assert tuple(reopened.conn.execute(query).fetchone()) == ("tailoring", 88, None)
        assert not list(job_dir.iterdir())

        restarted = WorkerDaemon(
            store=reopened, screener=screener, tailor=completed_tailor, enabled=True
        )
        score_result = await restarted.tick()
        assert score_result["result"]["queued_for_tailoring"] == 1
        assert score_result["result"]["tailored"] == 0
        tailor_result = await restarted.tailor_tick()
        assert tailor_result["result"]["tailored"] == 1
        status, score, resume_id = reopened.conn.execute(query).fetchone()
        assert (status, score) == ("tailored", 88)
        assert resume_id
        assert list(artifacts.rglob("*.pdf")) == [job_dir / "resume.pdf"]
        assert (job_dir / "resume.pdf").read_bytes().startswith(b"%PDF-")
        assert (await restarted.tick())["result"]["processed"] == 0
    finally:
        reopened.close()


@pytest.mark.asyncio
async def test_worker_daemon_background_loop_overlap_with_tick(store: JobStore):
    """
    Assert that calling tick while the background polling loop is mid-flight
    returns 'already_running' and does NOT start a second concurrent pass.
    """
    class SlowStubLLM(StubLLM):
        async def score(self, job, resume, llm_settings=None):
            await asyncio.sleep(0.3)
            return ScoreResult(score=80, reasoning="slow score", missing_skills=[], matching_skills=[])

    slow_screener = Screener(llm_client=SlowStubLLM())

    now = int(time.time() * 1000)
    store.conn.execute(
        "INSERT INTO users VALUES ('u1', 'u@test.com', 'hash', 'User', 'k1', ?, ?)",
        (now, now),
    )
    store.conn.execute(
        "INSERT INTO user_resumes VALUES ('r1', 'u1', 'Master', '{\"name\":\"User\"}', 1, ?, ?)",
        (now, now),
    )
    store.conn.execute(
        "INSERT INTO jobs VALUES ('j1', 'Dev', 'Co', 'Remote', 'http://1', 'gh', ?, 'desc', 'fp1', 'unknown', NULL, NULL, 'new', NULL, 0, ?, ?)",
        (now, now, now),
    )
    store.conn.execute(
        "INSERT INTO user_jobs VALUES ('uj1', 'u1', 'j1', NULL, NULL, 'new', NULL, 0, ?, ?)",
        (now, now),
    )
    store.conn.commit()

    daemon = WorkerDaemon(
        store=store,
        screener=slow_screener,
        poll_interval_seconds=0.05,
        enabled=True,
    )

    daemon.start()
    # Wait for the background loop to pick up the job and enter slow scoring
    await asyncio.sleep(0.1)
    assert daemon._in_flight is True

    # Attempt a manual tick while background loop is mid-cycle
    tick_result = await daemon.tick()
    assert tick_result["ok"] is True
    assert tick_result["status"] == "already_running"

    await daemon.stop()


@pytest.mark.asyncio
async def test_worker_retry_cap_terminal_state(store: JobStore):
    """
    Assert that when scoring or tailoring repeatedly fails, attempt_count is incremented
    and after 5 attempts (max_attempts), the job enters a terminal state and is ignored
    by the worker loop.
    """
    class FailingLLM(StubLLM):
        async def score(self, job, resume, llm_settings=None):
            raise RuntimeError("LLM provider unavailable or timeout")

    failing_screener = Screener(llm_client=FailingLLM())

    now = int(time.time() * 1000)
    store.conn.execute(
        "INSERT INTO users VALUES ('u1', 'u@test.com', 'hash', 'User', 'k1', ?, ?)",
        (now, now),
    )
    store.conn.execute(
        "INSERT INTO user_resumes VALUES ('r1', 'u1', 'Master', '{\"name\":\"User\"}', 1, ?, ?)",
        (now, now),
    )
    store.conn.execute(
        "INSERT INTO jobs VALUES ('j1', 'Dev', 'Co', 'Remote', 'http://1', 'gh', ?, 'desc', 'fp1', 'unknown', NULL, NULL, 'new', NULL, 0, ?, ?)",
        (now, now, now),
    )
    store.conn.execute(
        "INSERT INTO user_jobs VALUES ('uj1', 'u1', 'j1', NULL, NULL, 'new', NULL, 0, ?, ?)",
        (now, now),
    )
    store.conn.commit()

    daemon = WorkerDaemon(
        store=store,
        screener=failing_screener,
        poll_interval_seconds=10.0,
        enabled=True,
    )

    # Run 5 failed ticks
    for i in range(5):
        res = await daemon.tick()
        assert res["ok"] is True
        row = store.conn.execute("SELECT status, attempt_count FROM user_jobs WHERE id='uj1'").fetchone()
        assert row["status"] == "score_failed"
        assert row["attempt_count"] == i + 1

    # On the 6th tick, get_unscored_user_jobs ignores the job (attempt_count == 5 >= max_attempts 5)
    unscored = store.get_unscored_user_jobs(limit=10, max_attempts=5)
    assert len(unscored) == 0

    res_after_cap = await daemon.tick()
    assert res_after_cap["ok"] is True
    assert res_after_cap["result"]["processed"] == 0


def test_reset_in_flight_jobs_on_unmigrated_db_is_noop():
    # Mirrors the scorer starting before the shared schema exists (or a fresh
    # in-memory store): self-heal must not crash on missing tables.
    store = JobStore(":memory:")
    assert store.has_user_jobs_table() is False
    assert store.has_jobs_table() is False
    assert store.reset_in_flight_jobs() == 0


def test_api_worker_tick(store: JobStore, screener: Screener):
    worker = WorkerDaemon(store=store, screener=screener, enabled=False)
    with TestClient(create_app(worker=worker)) as client:
        tick_res = client.post("/api/v1/worker/tick")
        assert tick_res.status_code == 200
        assert tick_res.json()["ok"] is True


@pytest.mark.asyncio
async def test_worker_daemon_sync_settings_applies_and_reverts_on_clear(store: JobStore):
    store.conn.execute(
        """
        CREATE TABLE IF NOT EXISTS system_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        )
        """
    )
    store.conn.commit()

    class DummyLLM:
        def __init__(self):
            self.model = "default/model"
            self.api_key = "default-key"
            self.api_base = "https://default.example/v1"

        async def score(self, job, resume, llm_settings=None):
            return ScoreResult(score=80, reasoning="ok", missing_skills=[], matching_skills=[])

    client = DummyLLM()
    daemon = WorkerDaemon(
        store=store,
        screener=Screener(llm_client=client),
        poll_interval_seconds=10.0,
        enabled=True,
    )

    now = int(time.time() * 1000)
    updates = [
        ("scorer_model", "custom/new-model"),
        ("scorer_api_key", "sk-new-key"),
        ("scorer_api_base", "https://custom.example/v1"),
        ("scorer_threshold", "88"),
        ("worker_poll_interval_seconds", "25"),
        ("worker_enabled", "false"),
    ]
    for k, v in updates:
        store.conn.execute(
            "INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)",
            (k, v, now),
        )
    store.conn.commit()

    res = await daemon.tick()
    assert res["status"] == "disabled"
    assert client.model == "custom/new-model"
    assert client.api_key == "sk-new-key"
    assert client.api_base == "https://custom.example/v1"
    assert store.threshold == 88
    assert daemon.poll_interval == 25.0
    assert daemon.enabled is False

    # Clearing all settings in SQLite must revert to startup defaults on next tick
    store.conn.execute("DELETE FROM system_settings")
    store.conn.commit()

    res2 = await daemon.tick()
    assert res2["status"] == "completed"
    assert client.model == "default/model"
    assert client.api_key == "default-key"
    assert client.api_base == "https://default.example/v1"
    assert store.threshold == 75
    assert daemon.poll_interval == 10.0
    assert daemon.enabled is True


@pytest.mark.asyncio
async def test_worker_daemon_skips_tick_on_settings_read_error(store: JobStore, screener: Screener):
    store.conn.execute(
        """
        CREATE TABLE IF NOT EXISTS system_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        )
        """
    )
    store.conn.commit()

    daemon = WorkerDaemon(
        store=store,
        screener=screener,
        poll_interval_seconds=25.0,
        enabled=False,
    )

    def failing_get_system_settings(strict: bool = False):
        raise RuntimeError("database is locked")

    store.get_system_settings = failing_get_system_settings  # type: ignore[method-assign]

    res = await daemon.tick()
    assert res["ok"] is False
    assert res["status"] == "settings_read_error"
    assert daemon.enabled is False


@pytest.mark.asyncio
async def test_scoring_tailor_abandons_uncancellable_task_on_timeout(tmp_path: Path):
    release = asyncio.Event()

    class StubbornOrchestrator(FakeOrchestrator):
        async def run(self, request, *, theme, output_dir):
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                # Simulate LangGraph/HTTPX cleanup that stalls beyond cancel grace.
                await release.wait()
                raise

    from resume_ops_api.api.models import TailorRequest

    base = fake_scoring_tailor(tmp_path)
    tailor = ScoringTailor(
        StubbornOrchestrator(),
        base.themes,
        tmp_path,
        timeout_seconds=0.02,
        cancel_grace_seconds=0.02,
    )
    req = TailorRequest(
        resume={"basics": {"name": "Candidate"}},
        job_description="Test JD",
        theme="jsonresume-theme-folio",
    )
    with pytest.raises(TimeoutError, match="0.02 seconds"):
        await asyncio.wait_for(
            tailor.tailor(req, user_id="u1", job_id="j1"),
            timeout=1.0,
        )
    release.set()
    await asyncio.sleep(0.05)


@pytest.mark.asyncio
async def test_tailor_loop_honors_user_tailor_timeout_setting(tmp_path: Path, screener: Screener):
    seen_timeouts: list[float | None] = []

    class RecordingTailor(ScoringTailor):
        async def tailor(self, request, *, user_id, job_id, timeout_seconds=None):
            seen_timeouts.append(timeout_seconds)

    db_path = str(tmp_path / "jobfoundry.db")
    schema_path = Path(__file__).resolve().parents[4] / "server/ingest/src/db/schema.sql"
    store = JobStore(db_path)
    store.init_schema(schema_path.read_text(encoding="utf-8"))
    store.conn.executescript("""
        INSERT INTO users (id, email, password_hash, api_key, created_at, updated_at)
        VALUES ('u1', 'u@test.com', 'hash', 'k1', 1, 1);
        INSERT INTO user_resumes (id, user_id, resume_json, created_at, updated_at)
        VALUES ('r1', 'u1', '{"basics":{"name":"Candidate"}}', 1, 1);
        INSERT INTO user_settings (user_id, key, value, updated_at)
        VALUES ('u1', 'tailor_timeout_seconds', '42', 1);
        INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
        VALUES ('j1', 'Engineer', 'Co', 'https://example.com/1', 'test', 'Build software', 1, 1);
        INSERT INTO user_jobs (id, user_id, job_id, fit_score, status, created_at, updated_at)
        VALUES ('uj1', 'u1', 'j1', 90, 'tailoring', 1, 1);
    """)
    store.close()

    reopened = JobStore(db_path, require_existing=True)
    try:
        base = fake_scoring_tailor(tmp_path / "artifacts")
        tailor = RecordingTailor(base.orchestrator, base.themes, tmp_path / "artifacts")
        daemon = WorkerDaemon(store=reopened, screener=screener, tailor=tailor, enabled=True)
        await daemon.tick()
        res = await daemon.tailor_tick()
        assert res["result"]["tailored"] == 1
        assert seen_timeouts == [42.0]
    finally:
        reopened.close()


@pytest.mark.asyncio
async def test_scoring_loop_does_not_block_on_stuck_tailoring(tmp_path: Path, screener: Screener):
    tailoring_started = asyncio.Event()
    finish_tailoring = asyncio.Event()

    class BlockingOrchestrator(FakeOrchestrator):
        async def run(self, request, *, theme, output_dir):
            tailoring_started.set()
            await finish_tailoring.wait()
            return await super().run(request, theme=theme, output_dir=output_dir)

    db_path = str(tmp_path / "jobfoundry.db")
    schema_path = Path(__file__).resolve().parents[4] / "server/ingest/src/db/schema.sql"
    store = JobStore(db_path)
    store.init_schema(schema_path.read_text(encoding="utf-8"))
    store.conn.executescript("""
        INSERT INTO users (id, email, password_hash, api_key, created_at, updated_at)
        VALUES ('u1', 'u@test.com', 'hash', 'k1', 1, 1);
        INSERT INTO user_resumes (id, user_id, resume_json, created_at, updated_at)
        VALUES ('r1', 'u1', '{"basics":{"name":"Candidate"}}', 1, 1);
        INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
        VALUES ('j1', 'Engineer', 'Co', 'https://example.com/1', 'test', 'Job 1', 1, 1);
        INSERT INTO user_jobs (id, user_id, job_id, created_at, updated_at)
        VALUES ('uj1', 'u1', 'j1', 1, 1);
    """)
    store.close()

    reopened = JobStore(db_path, require_existing=True)
    try:
        base = fake_scoring_tailor(tmp_path / "artifacts")
        tailor = ScoringTailor(BlockingOrchestrator(), base.themes, tmp_path / "artifacts")
        daemon = WorkerDaemon(
            store=reopened,
            screener=screener,
            tailor=tailor,
            poll_interval_seconds=10.0,
            enabled=True,
        )
        # First scoring pass queues j1 for tailoring
        first = await daemon.tick()
        assert first["result"]["queued_for_tailoring"] == 1

        tailor_task = asyncio.create_task(daemon.tailor_tick())
        await asyncio.wait_for(tailoring_started.wait(), timeout=5)
        assert (await daemon.tailor_tick())["status"] == "already_running"

        # Insert a second job while j1 tailoring is blocked and confirm scoring processes it
        reopened.conn.executescript("""
            INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
            VALUES ('j2', 'Lead', 'Co', 'https://example.com/2', 'test', 'Job 2', 2, 2);
            INSERT INTO user_jobs (id, user_id, job_id, created_at, updated_at)
            VALUES ('uj2', 'u1', 'j2', 2, 2);
        """)
        second = await daemon.tick()
        assert second["status"] == "completed"
        assert second["result"]["processed"] == 1
        assert second["result"]["queued_for_tailoring"] == 1

        finish_tailoring.set()
        await tailor_task
    finally:
        reopened.close()

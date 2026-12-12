import asyncio
import time
from pathlib import Path
import pytest
from resume_ops_api.scoring.llm import ScoreResult
from resume_ops_api.scoring.screener import Screener
from resume_ops_api.scoring.store import JobStore
from resume_ops_api.scoring.worker import process_unscored_jobs
from tests.scoring.fakes import FakeOrchestrator, fake_scoring_tailor


SCHEMA_SQL = """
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
"""


class DynamicStub:
    async def score(self, job, resume):
        if "Hardware" in job.get("title", ""):
            return ScoreResult(score=40, reasoning="Mismatch", missing_skills=["FPGA"], matching_skills=[])
        return ScoreResult(score=90, reasoning="Strong fit", missing_skills=[], matching_skills=["Python", "React"])


@pytest.mark.asyncio
async def test_process_unscored_jobs_batch_without_tailor():
    store = JobStore(db_path=":memory:", threshold=75)
    store.init_schema(SCHEMA_SQL)

    now = int(time.time() * 1000)
    store.conn.execute(
        """
        INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        ("job-high", "Fullstack Engineer", "Acme", "https://example.com/high", "test", "Python React", now, now),
    )
    store.conn.execute(
        """
        INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        ("job-low", "Hardware Engineer", "Acme", "https://example.com/low", "test", "FPGA Verilog", now, now),
    )
    store.conn.commit()

    screener = Screener(llm_client=DynamicStub())
    resume = {"name": "Dev", "skills": ["Python", "React"]}

    summary = await process_unscored_jobs(store=store, screener=screener, master_resume=resume, limit=10)

    assert summary["processed"] == 2
    assert summary["passed"] == 1
    assert summary["rejected"] == 1
    assert summary["tailored"] == 0

    high_row = store.conn.execute("SELECT fit_score, status FROM jobs WHERE id = ?", ("job-high",)).fetchone()
    assert high_row[0] == 90
    assert high_row[1] == "new"


@pytest.mark.asyncio
async def test_process_unscored_jobs_batch_with_tailoring_and_artifacts(tmp_path: Path):
    store = JobStore(db_path=":memory:", threshold=75)
    store.init_schema(SCHEMA_SQL)

    now = int(time.time() * 1000)
    store.conn.execute(
        """
        INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        ("job-high", "Fullstack Engineer", "Acme", "https://example.com/high", "test", "Python React", now, now),
    )
    store.conn.execute(
        """
        INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        ("job-low", "Hardware Engineer", "Acme", "https://example.com/low", "test", "FPGA Verilog", now, now),
    )
    store.conn.commit()

    tailor = fake_scoring_tailor(tmp_path)
    screener = Screener(llm_client=DynamicStub())
    resume = {"name": "Dev", "skills": ["Python", "React"]}

    summary = await process_unscored_jobs(
        store=store,
        screener=screener,
        master_resume=resume,
        tailor=tailor,
        limit=10,
    )

    assert summary["processed"] == 2
    assert summary["passed"] == 1
    assert summary["rejected"] == 1
    assert summary["tailored"] == 1

    # Check job-high is now tailored
    high_row = store.conn.execute(
        "SELECT fit_score, status, tailored_resume_id FROM jobs WHERE id = ?", ("job-high",)
    ).fetchone()
    assert high_row[0] == 90
    assert high_row[1] == "tailored"
    assert high_row[2] is not None

    # Check job-low is still rejected_by_score and never tailored
    low_row = store.conn.execute(
        "SELECT fit_score, status, tailored_resume_id FROM jobs WHERE id = ?", ("job-low",)
    ).fetchone()
    assert low_row[0] == 40
    assert low_row[1] == "rejected_by_score"
    assert low_row[2] is None

    # Check artifact files exist for job-high
    job_dir = tmp_path / "legacy-admin" / "job-high"
    assert job_dir.exists()
    assert (job_dir / "resume.json").exists()
    assert (job_dir / "resume.txt").exists()
    assert (job_dir / "resume.pdf").read_bytes().startswith(b"%PDF-")
    assert not (job_dir / "output.pdf").exists()

@pytest.mark.asyncio
async def test_tailoring_timeout_cancels_and_continues_batch(tmp_path: Path):
    class SlowFirstOrchestrator(FakeOrchestrator):
        cancelled = False

        async def run(self, request, *, theme, output_dir):
            if request.job_description == "Slow renderer":
                (output_dir / "unfinished.pdf").write_bytes(b"partial")
                try:
                    await asyncio.Event().wait()
                finally:
                    self.cancelled = True
            return await super().run(request, theme=theme, output_dir=output_dir)

    store = JobStore()
    store.init_schema(SCHEMA_SQL)
    store.conn.executemany(
        """
        INSERT INTO jobs (id, title, company, url, source, description, created_at, updated_at)
        VALUES (?, 'Engineer', 'Acme', ?, 'test', ?, ?, ?)
        """,
        [
            ("slow", "https://example.com/slow", "Slow renderer", 1, 1),
            ("ready", "https://example.com/ready", "Normal renderer", 2, 2),
        ],
    )
    store.conn.commit()
    tailor = fake_scoring_tailor(tmp_path)
    tailor.orchestrator = SlowFirstOrchestrator()
    tailor.timeout_seconds = 0.02

    result = await process_unscored_jobs(
        store, Screener(llm_client=DynamicStub()), master_resume={"basics": {"name": "Dev"}},
        tailor=tailor,
    )

    assert tailor.orchestrator.cancelled
    assert result["processed"] == 2
    assert result["tailored"] == 1
    rows = store.conn.execute("SELECT id, status, attempt_count FROM jobs ORDER BY created_at")
    assert [tuple(row) for row in rows] == [("slow", "tailor_failed", 1), ("ready", "tailored", 0)]
    assert list((tmp_path / "legacy-admin" / "slow").iterdir()) == []
    assert (tmp_path / "legacy-admin" / "ready" / "resume.pdf").read_bytes().startswith(b"%PDF-")

import asyncio
import json
from collections.abc import Callable
from pathlib import Path
import sqlite3
import time
from typing import Any, ParamSpec, TypeVar
from resume_ops_api.scoring.llm import ScoreResult


P = ParamSpec("P")
T = TypeVar("T")


class JobStore:
    def __init__(
        self, db_path: str = ":memory:", threshold: int = 75, *, require_existing: bool = False
    ):
        self.db_path = db_path
        self.threshold = threshold
        self.require_existing = require_existing
        self._connection: sqlite3.Connection | None = None
        self._lock = asyncio.Lock()

    @property
    def conn(self) -> sqlite3.Connection:
        if self._connection is None:
            path = self.db_path
            if self.require_existing:
                path = Path(path).resolve().as_uri() + "?mode=rw"
            conn = sqlite3.connect(
                path, uri=self.require_existing, check_same_thread=False, timeout=10
            )
            try:
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA foreign_keys = ON")
                if self.db_path != ":memory:":
                    conn.execute("PRAGMA synchronous = NORMAL")
            except BaseException:
                conn.close()
                raise
            self._connection = conn
        return self._connection

    async def run(self, operation: Callable[P, T], /, *args: P.args, **kwargs: P.kwargs) -> T:
        """Run SQLite work off the event loop, serializing connection access."""
        async with self._lock:
            task = asyncio.create_task(asyncio.to_thread(operation, *args, **kwargs))
            try:
                return await asyncio.shield(task)
            except asyncio.CancelledError:
                # Wait for SQLite to finish before releasing the connection.
                await asyncio.gather(task, return_exceptions=True)
                raise

    def init_schema(self, schema_sql: str) -> None:
        self.conn.executescript(schema_sql)
        self.conn.commit()

    def has_table(self, name: str) -> bool:
        cursor = self.conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?", (name,)
        )
        return cursor.fetchone() is not None

    def has_user_jobs_table(self) -> bool:
        return self.has_table("user_jobs")

    def has_jobs_table(self) -> bool:
        return self.has_table("jobs")

    def get_system_settings(self, strict: bool = False) -> dict[str, str]:
        """
        Loads all key-value pairs from system_settings table if present.
        When strict=True, database read errors propagate instead of returning {}.
        """
        try:
            cursor = self.conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='system_settings'"
            )
            if not cursor.fetchone():
                return {}
            rows = self.conn.execute("SELECT key, value FROM system_settings").fetchall()
            return {row["key"]: row["value"] for row in rows}
        except Exception:
            if strict:
                raise
            return {}

    def get_effective_setting(self, key: str, default: Any = None) -> Any:
        settings = self.get_system_settings()
        if key in settings and settings[key] is not None and settings[key] != "":
            return settings[key]
        return default

    def get_connection(self, connection_id: str, user_id: str | None = None) -> dict[str, Any] | None:
        """
        Retrieves a connection by ID, looking up user_connection_keys for user_id.
        """
        if not self.has_table("connections"):
            return None
        try:
            if user_id:
                row = self.conn.execute(
                    """
                    SELECT
                      c.id, c.name, c.api_type, c.base_url, c.is_built_in,
                      COALESCE(uck.api_key, CASE WHEN c.user_id = ? THEN c.api_key ELSE '' END) AS api_key
                    FROM connections c
                    LEFT JOIN user_connection_keys uck ON uck.connection_id = c.id AND uck.user_id = ?
                    WHERE c.id = ? AND (c.is_built_in = 1 OR c.user_id = ?)
                    """,
                    (user_id, user_id, connection_id, user_id),
                ).fetchone()
            else:
                row = self.conn.execute(
                    "SELECT id, name, api_type, base_url, api_key, is_built_in FROM connections WHERE id = ?",
                    (connection_id,),
                ).fetchone()
            if row:
                return dict(row)
        except Exception:
            pass
        return None

    def get_user_settings(self, user_id: str) -> dict[str, str]:
        """
        Loads all key-value pairs from user_settings table for a single user.
        Returns {} if the table is absent (pre-migration DBs).
        """
        try:
            cursor = self.conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='user_settings'"
            )
            if not cursor.fetchone():
                return {}
            rows = self.conn.execute(
                "SELECT key, value FROM user_settings WHERE user_id = ? AND value != ''",
                (user_id,),
            ).fetchall()
            return {row["key"]: row["value"] for row in rows}
        except Exception:
            return {}

    def reset_in_flight_jobs(self) -> int:
        """
        Self-healing on daemon startup: reset any stuck in-flight states
        (scoring/tailoring) back to new for a fresh scoring pass.

        Best-effort: on a not-yet-migrated database (e.g. the scorer starting
        before the shared schema is created) missing tables are a no-op.
        """
        now = int(time.time() * 1000)
        reset_count = 0
        if self.has_user_jobs_table():
            cur = self.conn.execute(
                """
                UPDATE user_jobs
                SET status = 'new', fit_score = NULL, updated_at = ?
                WHERE status IN ('scoring', 'tailoring')
                """,
                (now,),
            )
            reset_count += cur.rowcount

        if self.has_jobs_table():
            cur2 = self.conn.execute(
                """
                UPDATE jobs
                SET status = 'new', fit_score = NULL, updated_at = ?
                WHERE status IN ('scoring', 'tailoring')
                """,
                (now,),
            )
            reset_count += cur2.rowcount
        self.conn.commit()
        return reset_count

    def get_unscored_user_jobs(
        self,
        limit: int = 50,
        max_attempts: int = 5,
        *,
        include_tailor_failed: bool = True,
    ) -> list[dict[str, Any]]:
        retry_clause = (
            "uj.status IN ('score_failed', 'tailor_failed')"
            if include_tailor_failed
            else "uj.status = 'score_failed'"
        )
        cursor = self.conn.execute(
            f"""
            SELECT 
                uj.id as user_job_id,
                uj.user_id,
                uj.job_id,
                COALESCE(uj.attempt_count, 0) as attempt_count,
                j.id,
                j.title,
                j.company,
                j.location,
                j.url,
                j.source,
                j.posted_at,
                j.description,
                j.fingerprint,
                ur.id as resume_id,
                ur.resume_json
            FROM user_jobs uj
            JOIN jobs j ON uj.job_id = j.id
            JOIN user_resumes ur ON ur.user_id = uj.user_id AND ur.is_active = 1
            WHERE (
                (uj.fit_score IS NULL AND uj.status = 'new')
                OR ({retry_clause})
            )
            AND COALESCE(uj.attempt_count, 0) < ?
            AND ur.resume_json IS NOT NULL
            ORDER BY uj.created_at ASC
            LIMIT ?
            """,
            (max_attempts, limit),
        )
        rows = cursor.fetchall()
        result = []
        for row in rows:
            d = dict(row)
            if d.get("resume_json"):
                try:
                    d["master_resume"] = json.loads(d["resume_json"])
                except Exception:
                    d["master_resume"] = None
            else:
                d["master_resume"] = None
            result.append(d)
        return result

    def get_pending_tailor_user_jobs(
        self, limit: int = 50, max_attempts: int = 5
    ) -> list[dict[str, Any]]:
        cursor = self.conn.execute(
            """
            SELECT
                uj.id as user_job_id,
                uj.user_id,
                uj.job_id,
                COALESCE(uj.attempt_count, 0) as attempt_count,
                uj.fit_notes,
                j.id,
                j.title,
                j.company,
                j.location,
                j.url,
                j.source,
                j.posted_at,
                j.description,
                j.fingerprint,
                ur.id as resume_id,
                ur.resume_json
            FROM user_jobs uj
            JOIN jobs j ON uj.job_id = j.id
            JOIN user_resumes ur ON ur.user_id = uj.user_id AND ur.is_active = 1
            WHERE uj.status IN ('tailoring', 'tailor_failed')
              AND COALESCE(uj.attempt_count, 0) < ?
              AND ur.resume_json IS NOT NULL
            ORDER BY uj.updated_at ASC
            LIMIT ?
            """,
            (max_attempts, limit),
        )
        rows = cursor.fetchall()
        result = []
        for row in rows:
            d = dict(row)
            if d.get("resume_json"):
                try:
                    d["master_resume"] = json.loads(d["resume_json"])
                except Exception:
                    d["master_resume"] = None
            else:
                d["master_resume"] = None
            result.append(d)
        return result

    def mark_user_job_failed(self, user_job_id: str, error_message: str) -> dict[str, Any]:
        now = int(time.time() * 1000)
        fit_notes = json.dumps({"error": str(error_message)})
        self.conn.execute(
            """
            UPDATE user_jobs
            SET fit_notes = ?,
                status = 'score_failed',
                attempt_count = COALESCE(attempt_count, 0) + 1,
                updated_at = ?
            WHERE id = ?
            """,
            (fit_notes, now, user_job_id),
        )
        self.conn.commit()
        cursor = self.conn.execute("SELECT * FROM user_jobs WHERE id = ?", (user_job_id,))
        row = cursor.fetchone()
        return dict(row) if row else {}

    def mark_job_failed(self, job_id: str, error_message: str) -> dict[str, Any]:
        now = int(time.time() * 1000)
        fit_notes = json.dumps({"error": str(error_message)})
        self.conn.execute(
            """
            UPDATE jobs
            SET fit_notes = ?,
                status = 'score_failed',
                attempt_count = COALESCE(attempt_count, 0) + 1,
                updated_at = ?
            WHERE id = ?
            """,
            (fit_notes, now, job_id),
        )
        self.conn.commit()
        cursor = self.conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,))
        row = cursor.fetchone()
        return dict(row) if row else {}

    def score_user_job(self, user_job_id: str, result: ScoreResult, *, tailor: bool = False) -> dict[str, Any]:
        now = int(time.time() * 1000)
        is_valid = getattr(result, "is_valid_job", True)
        if not is_valid:
            status = "invalid_job"
        elif result.score >= self.threshold:
            status = "tailoring" if tailor else "new"
        else:
            status = "rejected_by_score"

        fit_notes_payload: dict[str, Any] = {
            "reasoning": result.reasoning,
            "matching_skills": result.matching_skills,
            "missing_skills": result.missing_skills,
            "is_valid_job": is_valid,
            "is_truncated": getattr(result, "is_truncated", False),
        }
        # Keep LLM-sanitized fields isolated per-user in fit_notes rather than
        # mutating the shared `jobs` row, since the scoring prompt includes the
        # user's private resume and candidate facts.
        if getattr(result, "clean_description", None) and result.clean_description.strip():
            fit_notes_payload["clean_description"] = result.clean_description.strip()
        if getattr(result, "clean_title", None) and result.clean_title.strip():
            fit_notes_payload["clean_title"] = result.clean_title.strip()
        if getattr(result, "clean_company", None) and result.clean_company.strip():
            fit_notes_payload["clean_company"] = result.clean_company.strip()
        fit_notes = json.dumps(fit_notes_payload)

        self.conn.execute(
            """
            UPDATE user_jobs
            SET fit_score = ?,
                fit_notes = ?,
                status = ?,
                attempt_count = CASE WHEN ? = 'tailoring' THEN attempt_count ELSE 0 END,
                updated_at = ?
            WHERE id = ?
            """,
            (result.score if is_valid else None, fit_notes, status, status, now, user_job_id),
        )
        self.conn.commit()

        cursor = self.conn.execute("SELECT * FROM user_jobs WHERE id = ?", (user_job_id,))
        row = cursor.fetchone()
        return dict(row) if row else {}

    def update_user_job_tailoring(
        self,
        user_job_id: str,
        tailored_resume_id: str,
        status: str = "tailored",
    ) -> dict[str, Any]:
        now = int(time.time() * 1000)
        self.conn.execute(
            """
            UPDATE user_jobs
            SET tailored_resume_id = ?,
                status = ?,
                attempt_count = CASE WHEN ? = 'tailored' THEN 0 ELSE COALESCE(attempt_count, 0) + 1 END,
                updated_at = ?
            WHERE id = ?
            """,
            (tailored_resume_id, status, status, now, user_job_id),
        )
        self.conn.commit()

        cursor = self.conn.execute("SELECT * FROM user_jobs WHERE id = ?", (user_job_id,))
        row = cursor.fetchone()
        return dict(row) if row else {}

    def get_unscored_jobs(
        self,
        limit: int = 50,
        max_attempts: int = 5,
        *,
        include_tailor_failed: bool = True,
    ) -> list[dict[str, Any]]:
        retry_clause = (
            "status IN ('score_failed', 'tailor_failed')"
            if include_tailor_failed
            else "status = 'score_failed'"
        )
        cursor = self.conn.execute(
            f"""
            SELECT id, title, company, location, url, source, posted_at, description, fingerprint, liveness, fit_score, fit_notes, status, tailored_resume_id, COALESCE(attempt_count, 0) as attempt_count, created_at, updated_at
            FROM jobs
            WHERE (
                (fit_score IS NULL AND status = 'new')
                OR ({retry_clause})
            )
            AND COALESCE(attempt_count, 0) < ?
            ORDER BY created_at ASC
            LIMIT ?
            """,
            (max_attempts, limit),
        )
        rows = cursor.fetchall()
        return [dict(row) for row in rows]

    def get_pending_tailor_jobs(
        self, limit: int = 50, max_attempts: int = 5
    ) -> list[dict[str, Any]]:
        cursor = self.conn.execute(
            """
            SELECT id, title, company, location, url, source, posted_at, description, fingerprint, liveness, fit_score, fit_notes, status, tailored_resume_id, COALESCE(attempt_count, 0) as attempt_count, created_at, updated_at
            FROM jobs
            WHERE status IN ('tailoring', 'tailor_failed')
              AND COALESCE(attempt_count, 0) < ?
            ORDER BY updated_at ASC
            LIMIT ?
            """,
            (max_attempts, limit),
        )
        rows = cursor.fetchall()
        return [dict(row) for row in rows]

    def score_job(self, job_id: str, result: ScoreResult, *, tailor: bool = False) -> dict[str, Any]:
        now = int(time.time() * 1000)
        is_valid = getattr(result, "is_valid_job", True)
        if not is_valid:
            status = "invalid_job"
        elif result.score >= self.threshold:
            status = "tailoring" if tailor else "new"
        else:
            status = "rejected_by_score"

        fit_notes = json.dumps({
            "reasoning": result.reasoning,
            "matching_skills": result.matching_skills,
            "missing_skills": result.missing_skills,
            "is_valid_job": is_valid,
            "is_truncated": getattr(result, "is_truncated", False),
        })

        updates = ["fit_score = ?", "fit_notes = ?", "status = ?", "updated_at = ?"]
        params = [result.score if is_valid else None, fit_notes, status, now]
        if status != "tailoring":
            updates.append("attempt_count = 0")

        if getattr(result, "clean_description", None) and result.clean_description.strip():
            updates.append("description = ?")
            params.append(result.clean_description.strip())
        if getattr(result, "clean_title", None) and result.clean_title.strip():
            updates.append("title = ?")
            params.append(result.clean_title.strip())
        if getattr(result, "clean_company", None) and result.clean_company.strip():
            updates.append("company = ?")
            params.append(result.clean_company.strip())

        params.append(job_id)
        set_clause = ", ".join(updates)

        self.conn.execute(
            f"""
            UPDATE jobs
            SET {set_clause}
            WHERE id = ?
            """,
            tuple(params),
        )
        self.conn.commit()

        cursor = self.conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,))
        row = cursor.fetchone()
        return dict(row) if row else {}

    def update_job_tailoring(
        self,
        job_id: str,
        tailored_resume_id: str,
        status: str = "tailored",
    ) -> dict[str, Any]:
        now = int(time.time() * 1000)
        self.conn.execute(
            """
            UPDATE jobs
            SET tailored_resume_id = ?,
                status = ?,
                attempt_count = CASE WHEN ? = 'tailored' THEN 0 ELSE COALESCE(attempt_count, 0) + 1 END,
                updated_at = ?
            WHERE id = ?
            """,
            (tailored_resume_id, status, status, now, job_id),
        )
        self.conn.commit()

        cursor = self.conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,))
        row = cursor.fetchone()
        return dict(row) if row else {}

    def get_user_facts(self, user_id: str, active_only: bool = True) -> list[dict[str, Any]]:
        """Retrieve candidate facts for a user from user_facts table."""
        try:
            if active_only:
                cursor = self.conn.execute(
                    "SELECT id, user_id, category, fact_text, is_active "
                    "FROM user_facts WHERE user_id = ? AND is_active = 1 "
                    "ORDER BY created_at ASC",
                    (user_id,),
                )
            else:
                cursor = self.conn.execute(
                    "SELECT id, user_id, category, fact_text, is_active "
                    "FROM user_facts WHERE user_id = ? "
                    "ORDER BY created_at ASC",
                    (user_id,),
                )
            rows = cursor.fetchall()
            return [dict(row) for row in rows]
        except sqlite3.OperationalError as exc:
            # Re-raise if error is not the expected missing-table scenario
            if "no such table" in str(exc).lower():
                return []
            raise

    def close(self) -> None:
        if self._connection is not None:
            self._connection.close()
            self._connection = None

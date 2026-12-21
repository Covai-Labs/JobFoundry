import asyncio
import json
import logging
import math
import sqlite3
import time
import uuid
from typing import Any
from resume_ops_api.api.models import TailorRequest
from resume_ops_api.scoring.llm import LiteLLMClient, _log_safe
from resume_ops_api.scoring.llm_settings import get_user_effective_llm, get_user_effective_tailor
from resume_ops_api.scoring.screener import Screener
from resume_ops_api.scoring.store import JobStore
from resume_ops_api.scoring.tailoring import ScoringTailor
from resume_ops_api.services.tracing import build_trace_config_from_settings, trace_context

logger = logging.getLogger(__name__)

# User-facing message surfaced via user_jobs.fit_notes so the web UI can show it.
NO_API_KEY_MESSAGE = "No API key configured — go to Settings to add your LLM key."


def _with_page_mode(resume: dict[str, Any], page_mode: str | None) -> dict[str, Any]:
    """Return a shallow copy of resume with meta.singlePage/multiPage set for page_mode."""
    mode = page_mode if page_mode in ("single", "multi") else "single"
    existing_meta = resume.get("meta") if isinstance(resume.get("meta"), dict) else {}
    return {
        **resume,
        "meta": {
            **existing_meta,
            "singlePage": mode != "multi",
            "multiPage": mode == "multi",
        },
    }


def _parse_tailor_timeout(raw: Any, default: float | None = None) -> float | None:
    if raw is None or str(raw).strip() == "":
        return default
    try:
        value = float(raw)
        return value if math.isfinite(value) and value > 0 else default
    except (ValueError, TypeError):
        return default


def _clean_description_from_fit_notes(fit_notes: str | None) -> str | None:
    if not fit_notes:
        return None
    try:
        payload = json.loads(fit_notes)
    except (ValueError, TypeError):
        return None
    if isinstance(payload, dict):
        clean = payload.get("clean_description")
        if isinstance(clean, str) and clean.strip():
            return clean.strip()
    return None


def _build_tailor_instructions(user_facts: list[dict[str, Any]] | None) -> str | None:
    if not user_facts:
        return None
    facts_lines = [
        f"- [{f.get('category', 'general').upper()}] {f.get('fact_text', '')}"
        for f in user_facts
        if f.get("fact_text")
    ]
    if not facts_lines:
        return None
    return (
        "CANDIDATE PRIVATE CONTEXT & NON-NEGOTIABLES (CONFIDENTIAL):\n"
        "NOTE: These constraints guide tailoring and selection only. NEVER disclose or copy sensitive private context (such as salary targets or private personal context) into public resume text.\n"
        + "\n".join(facts_lines)
    )


async def _tailor_user_job(
    store: JobStore,
    tailor: ScoringTailor,
    *,
    user_job_id: str,
    user_id: str,
    job_id: str,
    description: str,
    resume: dict[str, Any],
    user_llm: dict[str, Any],
    user_facts: list[dict[str, Any]] | None,
    trace_config: Any,
) -> tuple[dict[str, Any], bool]:
    # Tailoring uses the user's tailor_* settings (own key only),
    # not the scorer settings used for scoring.
    tailor_llm = await store.run(get_user_effective_tailor, store, user_id, fallback=user_llm)
    custom_instructions = _build_tailor_instructions(user_facts)
    user_settings = await store.run(store.get_user_settings, user_id)
    page_mode = user_settings.get("tailor_page_mode") or await store.run(
        store.get_effective_setting, "tailor_page_mode", "single"
    )
    timeout_seconds = _parse_tailor_timeout(user_settings.get("tailor_timeout_seconds"))
    tailor_resume = _with_page_mode(resume, page_mode)
    try:
        await tailor.tailor(
            TailorRequest(
                resume=tailor_resume,
                job_description=description,
                theme="jsonresume-theme-folio",
                model=tailor_llm.get("model"),
                api_key=tailor_llm.get("api_key"),
                api_base=tailor_llm.get("api_base"),
                custom_instructions=custom_instructions,
                trace_config=trace_config,
            ),
            user_id=user_id,
            job_id=job_id,
            timeout_seconds=timeout_seconds,
        )
        updated_uj = await store.run(
            store.update_user_job_tailoring,
            user_job_id=user_job_id,
            tailored_resume_id=f"tailored-{user_id}-{job_id}-{uuid.uuid4().hex[:8]}",
        )
        return updated_uj, True
    except Exception as te:
        logger.error(
            "Tailoring failed for user_job %s: %s",
            user_job_id,
            _log_safe(te, limit=300),
        )
        updated_uj = await store.run(
            store.update_user_job_tailoring,
            user_job_id=user_job_id,
            tailored_resume_id="",
            status="tailor_failed",
        )
        return updated_uj, False


async def process_unscored_user_jobs(
    store: JobStore,
    screener: Screener,
    tailor: ScoringTailor | None = None,
    default_master_resume: dict[str, Any] | None = None,
    limit: int = 50,
    *,
    include_tailor_failed: bool = True,
    mark_for_tailoring: bool = False,
) -> dict[str, Any]:
    """
    Multi-tenant worker process:
    1. Fetches unscored jobs from user_jobs joining each user's active JSON Resume.
    2. Scores each job against that user's specific master resume.
    3. If threshold passed, either tailors inline (when `tailor` is given) or marks
       status='tailoring' for the background tailoring loop (when `mark_for_tailoring=True`).
    4. Updates user_jobs status and score.
    """
    unscored = await store.run(
        store.get_unscored_user_jobs,
        limit=limit,
        include_tailor_failed=include_tailor_failed,
    )
    system_settings = await store.run(store.get_system_settings)
    trace_config = build_trace_config_from_settings(system_settings)
    should_mark_tailoring = tailor is not None or mark_for_tailoring
    processed = 0
    handled = 0
    passed = 0
    rejected = 0
    tailored = 0
    queued_for_tailoring = 0
    scored_jobs = []

    for item in unscored:
        user_job_id = item["user_job_id"]
        user_id = item["user_id"]
        job_id = item["job_id"]
        resume = item.get("master_resume") or default_master_resume

        if not resume:
            logger.warning(
                "Skipping user_job %s (user %s) because no active resume is found",
                user_job_id,
                user_id,
            )
            continue

        handled += 1
        try:
            job_dict = {
                "id": job_id,
                "title": item["title"],
                "company": item["company"],
                "location": item.get("location"),
                "description": item.get("description"),
                "url": item.get("url"),
                "source": item.get("source"),
            }

            # BYOK: resolve this user's LLM settings. A real LLM client requires the
            # user's own api_key — a shared platform key is never used as a fallback.
            user_llm = await store.run(
                get_user_effective_llm,
                store,
                user_id,
                defaults={
                    "model": getattr(screener.llm_client, "model", ""),
                    "api_base": getattr(screener.llm_client, "api_base", ""),
                },
            )
            if isinstance(screener.llm_client, LiteLLMClient) and not user_llm.get("api_key"):
                logger.warning(
                    "Skipping user_job %s (user %s): no user LLM API key configured",
                    user_job_id,
                    user_id,
                )
                failed_uj = await store.run(store.mark_user_job_failed, user_job_id=user_job_id, error_message=NO_API_KEY_MESSAGE)
                scored_jobs.append(failed_uj)
                continue

            # Load active candidate facts for this user
            user_facts = await store.run(store.get_user_facts, user_id, active_only=True)
            if user_facts:
                user_llm["user_facts"] = user_facts

            with trace_context(
                trace_config=trace_config,
                trace_metadata={"user_id": user_id, "job_id": job_id, "feature": "score"},
                span_name="score_job",
                input_data={
                    "job_id": job_id,
                    "title": job_dict.get("title"),
                    "company": job_dict.get("company"),
                    "model": user_llm.get("model"),
                },
            ) as trace_ctx:
                result = await screener.score(job=job_dict, master_resume=resume, llm_settings=user_llm)
                trace_ctx.set_output({"score": result.score, "is_valid_job": getattr(result, "is_valid_job", True)})
            updated_uj = await store.run(
                store.score_user_job,
                user_job_id=user_job_id,
                result=result,
                tailor=should_mark_tailoring,
            )
            processed += 1

            if result.is_truncated:
                logger.warning(
                    "Job %s (user %s) marked as truncated by LLM screener",
                    job_id,
                    user_id,
                )

            if result.clean_title and result.clean_title.strip():
                job_dict["title"] = result.clean_title.strip()
            if result.clean_company and result.clean_company.strip():
                job_dict["company"] = result.clean_company.strip()
            if result.clean_description and result.clean_description.strip():
                job_dict["description"] = result.clean_description.strip()

            if updated_uj.get("status") in {"new", "tailoring"} and getattr(result, "is_valid_job", True):
                passed += 1

                if tailor:
                    updated_uj, did_tailor = await _tailor_user_job(
                        store,
                        tailor,
                        user_job_id=user_job_id,
                        user_id=user_id,
                        job_id=job_id,
                        description=job_dict.get("description") or "",
                        resume=resume,
                        user_llm=user_llm,
                        user_facts=user_facts,
                        trace_config=trace_config,
                    )
                    if did_tailor:
                        tailored += 1
                elif updated_uj.get("status") == "tailoring":
                    queued_for_tailoring += 1
            else:
                rejected += 1

            scored_jobs.append(updated_uj)
        except Exception as e:
            logger.error("Failed to score user_job %s: %s", user_job_id, _log_safe(e, limit=300))
            failed_uj = await store.run(store.mark_user_job_failed, user_job_id=user_job_id, error_message=str(e))
            scored_jobs.append(failed_uj)

    return {
        "processed": processed,
        "handled": handled,
        "passed": passed,
        "rejected": rejected,
        "tailored": tailored,
        "queued_for_tailoring": queued_for_tailoring,
        "jobs": scored_jobs,
    }


async def process_pending_tailoring(
    store: JobStore,
    tailor: ScoringTailor,
    screener: Screener | None = None,
    default_master_resume: dict[str, Any] | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    """Process jobs queued for automated tailoring (status in tailoring/tailor_failed)."""
    system_settings = await store.run(store.get_system_settings)
    trace_config = build_trace_config_from_settings(system_settings)
    processed = 0
    tailored = 0
    failed = 0
    jobs: list[dict[str, Any]] = []

    llm_defaults = {
        "model": getattr(getattr(screener, "llm_client", None), "model", "") if screener else "",
        "api_base": getattr(getattr(screener, "llm_client", None), "api_base", "") if screener else "",
    }

    if await store.run(store.has_user_jobs_table):
        pending = await store.run(store.get_pending_tailor_user_jobs, limit=limit)
        for item in pending:
            user_job_id = item["user_job_id"]
            user_id = item["user_id"]
            job_id = item["job_id"]
            resume = item.get("master_resume") or default_master_resume
            if not resume:
                continue
            description = (
                _clean_description_from_fit_notes(item.get("fit_notes"))
                or item.get("description")
                or ""
            )
            user_llm = await store.run(get_user_effective_llm, store, user_id, defaults=llm_defaults)
            user_facts = await store.run(store.get_user_facts, user_id, active_only=True)
            if user_facts:
                user_llm["user_facts"] = user_facts
            updated_uj, did_tailor = await _tailor_user_job(
                store,
                tailor,
                user_job_id=user_job_id,
                user_id=user_id,
                job_id=job_id,
                description=description,
                resume=resume,
                user_llm=user_llm,
                user_facts=user_facts,
                trace_config=trace_config,
            )
            processed += 1
            if did_tailor:
                tailored += 1
            else:
                failed += 1
            jobs.append(updated_uj)
        return {"processed": processed, "tailored": tailored, "failed": failed, "jobs": jobs}

    if not default_master_resume or not await store.run(store.has_jobs_table):
        return {"processed": 0, "tailored": 0, "failed": 0, "jobs": []}

    pending_jobs = await store.run(store.get_pending_tailor_jobs, limit=limit)
    for job in pending_jobs:
        job_id = job["id"]
        description = (
            _clean_description_from_fit_notes(job.get("fit_notes"))
            or job.get("description")
            or ""
        )
        page_mode = await store.run(store.get_effective_setting, "tailor_page_mode", "single")
        tailor_resume = _with_page_mode(default_master_resume, page_mode)
        processed += 1
        try:
            await tailor.tailor(
                TailorRequest(
                    resume=tailor_resume,
                    job_description=description,
                    theme="jsonresume-theme-folio",
                    trace_config=trace_config,
                ),
                user_id="legacy-admin",
                job_id=job_id,
            )
            updated_job = await store.run(
                store.update_job_tailoring,
                job_id=job_id,
                tailored_resume_id=f"tailored-{job_id}-{uuid.uuid4().hex[:8]}",
            )
            tailored += 1
        except Exception as te:
            logger.error(
                "Tailoring failed for job %s: %s",
                job_id,
                _log_safe(te, limit=300),
            )
            updated_job = await store.run(
                store.update_job_tailoring,
                job_id=job_id,
                tailored_resume_id="",
                status="tailor_failed",
            )
            failed += 1
        jobs.append(updated_job)

    return {"processed": processed, "tailored": tailored, "failed": failed, "jobs": jobs}


async def process_unscored_jobs(
    store: JobStore,
    screener: Screener,
    master_resume: dict[str, Any] | None = None,
    tailor: ScoringTailor | None = None,
    limit: int = 50,
    *,
    include_tailor_failed: bool = True,
    mark_for_tailoring: bool = False,
) -> dict[str, Any]:
    """
    Unified entrypoint:
    If database contains user_jobs table and unscored user_jobs, processes multi-tenant queue.
    Otherwise falls back to single-tenant jobs table.
    """
    if await store.run(store.has_user_jobs_table):
        user_jobs_result = await process_unscored_user_jobs(
            store=store,
            screener=screener,
            tailor=tailor,
            default_master_resume=master_resume,
            limit=limit,
            include_tailor_failed=include_tailor_failed,
            mark_for_tailoring=mark_for_tailoring,
        )
        # Fall back to the single-tenant jobs table only when the multi-user pass
        # found nothing at all to work on. Rows that were present but failed
        # (e.g. BYOK: user has no API key → score_failed) still count as handled,
        # so those failures are reported and never cause the shared catalog to be
        # re-scored on the operator's key by accident.
        if (
            user_jobs_result["processed"] > 0
            or user_jobs_result["handled"] > 0
        ):
            return user_jobs_result

    # Fallback to single-tenant jobs table (no-op when the shared schema has
    # not been created yet, e.g. the scorer starting before the ingest DB).
    if not master_resume or not await store.run(store.has_jobs_table):
        return {
            "processed": 0,
            "passed": 0,
            "rejected": 0,
            "tailored": 0,
            "queued_for_tailoring": 0,
            "jobs": [],
        }

    unscored_jobs = await store.run(
        store.get_unscored_jobs,
        limit=limit,
        include_tailor_failed=include_tailor_failed,
    )
    system_settings = await store.run(store.get_system_settings)
    trace_config = build_trace_config_from_settings(system_settings)
    should_mark_tailoring = tailor is not None or mark_for_tailoring
    processed = 0
    passed = 0
    rejected = 0
    tailored = 0
    queued_for_tailoring = 0
    scored_jobs = []

    for job in unscored_jobs:
        job_id = job["id"]
        try:
            with trace_context(
                trace_config=trace_config,
                trace_metadata={"job_id": job_id, "feature": "score"},
                span_name="score_job",
                input_data={"job_id": job_id, "title": job.get("title"), "company": job.get("company")},
            ) as trace_ctx:
                result = await screener.score(job=job, master_resume=master_resume)
                trace_ctx.set_output({"score": result.score, "is_valid_job": getattr(result, "is_valid_job", True)})
            updated_job = await store.run(
                store.score_job,
                job_id=job_id,
                result=result,
                tailor=should_mark_tailoring,
            )
            processed += 1

            if result.is_truncated:
                logger.warning(
                    "Job %s marked as truncated by LLM screener",
                    job_id,
                )

            if result.clean_title and result.clean_title.strip():
                job["title"] = result.clean_title.strip()
            if result.clean_company and result.clean_company.strip():
                job["company"] = result.clean_company.strip()
            if result.clean_description and result.clean_description.strip():
                job["description"] = result.clean_description.strip()

            if updated_job.get("status") in {"new", "tailoring"} and getattr(result, "is_valid_job", True):
                passed += 1

                # Tailor qualifying results inline when explicitly requested.
                if tailor:
                    page_mode = await store.run(store.get_effective_setting, "tailor_page_mode", "single")
                    tailor_resume = _with_page_mode(master_resume, page_mode)
                    try:
                        await tailor.tailor(
                            TailorRequest(
                                resume=tailor_resume,
                                job_description=job.get("description") or "",
                                theme="jsonresume-theme-folio",
                                trace_config=trace_config,
                            ),
                            user_id="legacy-admin",
                            job_id=job_id,
                        )
                        updated_job = await store.run(
                            store.update_job_tailoring,
                            job_id=job_id,
                            tailored_resume_id=f"tailored-{job_id}-{uuid.uuid4().hex[:8]}",
                        )
                        tailored += 1
                    except Exception as te:
                        logger.error(
                            "Tailoring failed for job %s: %s",
                            job_id,
                            _log_safe(te, limit=300),
                        )
                        updated_job = await store.run(
                            store.update_job_tailoring,
                            job_id=job_id,
                            tailored_resume_id="",
                            status="tailor_failed",
                        )
                elif updated_job.get("status") == "tailoring":
                    queued_for_tailoring += 1
            else:
                rejected += 1

            scored_jobs.append(updated_job)
        except Exception as e:
            logger.error("Failed to score job %s: %s", job_id, _log_safe(e, limit=300))
            failed_job = await store.run(store.mark_job_failed, job_id=job_id, error_message=str(e))
            scored_jobs.append(failed_job)

    return {
        "processed": processed,
        "passed": passed,
        "rejected": rejected,
        "tailored": tailored,
        "queued_for_tailoring": queued_for_tailoring,
        "jobs": scored_jobs,
    }


class WorkerDaemon:
    """
    Background worker daemon managing polling loop, overlap lock,
    lifecycle management, and health/status reporting.
    """

    def __init__(
        self,
        store: JobStore,
        screener: Screener,
        tailor: ScoringTailor | None = None,
        master_resume: dict[str, Any] | None = None,
        poll_interval_seconds: float = 10.0,
        enabled: bool = True,
    ):
        self.store = store
        self.screener = screener
        self.tailor = tailor
        self.master_resume = master_resume
        self.poll_interval = max(1.0, poll_interval_seconds)
        self.enabled = enabled

        # Code defaults used when SQLite system_settings rows are cleared or absent.
        # Avoid snapshotting env-derived startup values for threshold/enabled/poll_interval
        # so clearing a setting in the UI reverts to the code default.
        self._default_poll_interval = 10.0
        self._default_enabled = True
        self._default_threshold = 75
        client = getattr(screener, "llm_client", None)
        self._default_model = getattr(client, "model", None) if client else None
        self._default_api_key = getattr(client, "api_key", None) if client else None
        self._default_api_base = getattr(client, "api_base", None) if client else None

        self._lock = asyncio.Lock()
        self._tailor_lock = asyncio.Lock()
        self._stop_event = asyncio.Event()
        self._tailor_wake = asyncio.Event()
        self._task: asyncio.Task | None = None
        self._tailor_task: asyncio.Task | None = None
        self._last_run_at: int | None = None
        self._last_stats: dict[str, Any] | None = None
        self._last_tailor_run_at: int | None = None
        self._last_tailor_stats: dict[str, Any] | None = None
        self._in_flight: bool = False
        self._tailor_in_flight: bool = False
        self._recovered = False

    @property
    def is_running(self) -> bool:
        return self._task is not None and not self._task.done()

    @property
    def is_tailor_running(self) -> bool:
        return self._tailor_task is not None and not self._tailor_task.done()

    @staticmethod
    def _parse_threshold(raw: Any, default: int) -> int:
        if raw is None or str(raw).strip() == "":
            return default
        try:
            thresh = int(raw)
            return thresh if 0 <= thresh <= 100 else default
        except (ValueError, TypeError):
            return default

    @staticmethod
    def _parse_enabled(raw: Any, default: bool) -> bool:
        if raw is None or str(raw).strip() == "":
            return default
        val = str(raw).strip().lower()
        if val in ("true", "1", "yes"):
            return True
        if val in ("false", "0", "no"):
            return False
        return default

    @staticmethod
    def _parse_poll_interval(raw: Any, default: float) -> float:
        if raw is None or str(raw).strip() == "":
            return default
        try:
            interval = float(raw)
            return interval if interval > 0 else default
        except (ValueError, TypeError):
            return default

    def _sync_llm_client(self, settings: dict[str, str]) -> None:
        client = getattr(self.screener, "llm_client", None)
        if not (client and hasattr(client, "model")):
            return
        client.model = settings.get("scorer_model") or self._default_model
        if hasattr(client, "api_key"):
            client.api_key = settings.get("scorer_api_key") or self._default_api_key
        if hasattr(client, "api_base"):
            client.api_base = settings.get("scorer_api_base") or self._default_api_base

    async def _sync_settings(self) -> bool:
        """
        Dynamically synchronize threshold, model, and worker settings from SQLite system_settings.
        Precedence: SQLite system_settings row -> code default.
        Returns False if reading system_settings failed so the caller skips processing.
        """
        try:
            if not await self.store.run(self.store.has_table, "system_settings"):
                return True
            settings = await self.store.run(self.store.get_system_settings, strict=True)
        except Exception as e:
            logger.warning("Failed to read system_settings in WorkerDaemon: %s", e)
            return False

        try:
            self.store.threshold = self._parse_threshold(
                settings.get("scorer_threshold"), self._default_threshold
            )
            self.enabled = self._parse_enabled(
                settings.get("worker_enabled"), self._default_enabled
            )
            self.poll_interval = self._parse_poll_interval(
                settings.get("worker_poll_interval_seconds"), self._default_poll_interval
            )
            self._sync_llm_client(settings)
        except Exception as e:
            logger.warning("Failed to sync dynamic settings in WorkerDaemon: %s", e)
        return True

    async def tick(self) -> dict[str, Any]:
        """
        Execute a single processing iteration protected by an overlap lock.
        If another tick or the polling loop is already in-flight, returns status 'already_running'.
        """
        if self._lock.locked() or self._in_flight:
            return {"ok": True, "status": "already_running"}

        async with self._lock:
            self._in_flight = True
            try:
                if not self._recovered:
                    try:
                        if self.store.require_existing and not await self.store.run(
                            self.store.has_table, "system_settings"
                        ):
                            return {"ok": False, "status": "database_not_ready"}
                        reset_count = await self.store.run(self.store.reset_in_flight_jobs)
                    except sqlite3.OperationalError as exc:
                        logger.warning("Scoring database is not ready: %s", exc)
                        return {"ok": False, "status": "database_not_ready"}
                    self._recovered = True
                    if reset_count:
                        logger.info("Reset %d in-flight jobs on worker startup", reset_count)
                if not await self._sync_settings():
                    return {"ok": False, "status": "settings_read_error"}
                if not self.enabled:
                    return {"ok": True, "status": "disabled"}
                result = await process_unscored_jobs(
                    store=self.store,
                    screener=self.screener,
                    master_resume=self.master_resume,
                    tailor=None,
                    include_tailor_failed=False,
                    mark_for_tailoring=self.tailor is not None,
                )
                self._last_run_at = int(time.time() * 1000)
                self._last_stats = result
                if self.tailor is not None and result.get("queued_for_tailoring", 0) > 0:
                    self._tailor_wake.set()
                return {"ok": True, "status": "completed", "result": result}
            except Exception as e:
                logger.error("Error during worker tick: %s", e)
                return {"ok": False, "status": "error", "error": str(e)}
            finally:
                self._in_flight = False

    async def tailor_tick(self) -> dict[str, Any]:
        """
        Execute a single tailoring pass protected by its own overlap lock,
        so slow or hung tailoring never blocks scoring ticks.
        """
        if self.tailor is None:
            return {"ok": True, "status": "disabled"}
        if self._tailor_lock.locked() or self._tailor_in_flight:
            return {"ok": True, "status": "already_running"}

        async with self._tailor_lock:
            self._tailor_in_flight = True
            try:
                if not self._recovered:
                    return {"ok": True, "status": "waiting_for_recovery"}
                if not await self._sync_settings():
                    return {"ok": False, "status": "settings_read_error"}
                if not self.enabled:
                    return {"ok": True, "status": "disabled"}
                result = await process_pending_tailoring(
                    store=self.store,
                    tailor=self.tailor,
                    screener=self.screener,
                    default_master_resume=self.master_resume,
                )
                self._last_tailor_run_at = int(time.time() * 1000)
                self._last_tailor_stats = result
                return {"ok": True, "status": "completed", "result": result}
            except Exception as e:
                logger.error("Error during worker tailor tick: %s", e)
                return {"ok": False, "status": "error", "error": str(e)}
            finally:
                self._tailor_in_flight = False

    async def _run_loop(self) -> None:
        logger.info(
            "WorkerDaemon loop started (interval=%.1fs, initially_enabled=%s)",
            self.poll_interval,
            self.enabled,
        )
        while not self._stop_event.is_set():
            try:
                await self.tick()
            except Exception as e:
                logger.error("Unhandled exception in WorkerDaemon loop: %s", e)

            try:
                # Wait for poll_interval or until stop_event is set
                await asyncio.wait_for(self._stop_event.wait(), timeout=self.poll_interval)
            except asyncio.TimeoutError:
                pass

        logger.info("WorkerDaemon loop exited")

    async def _run_tailor_loop(self) -> None:
        logger.info("WorkerDaemon tailoring loop started (interval=%.1fs)", self.poll_interval)
        while not self._stop_event.is_set():
            self._tailor_wake.clear()
            try:
                await self.tailor_tick()
            except Exception as e:
                logger.error("Unhandled exception in WorkerDaemon tailoring loop: %s", e)

            stop_wait = asyncio.create_task(self._stop_event.wait())
            wake_wait = asyncio.create_task(self._tailor_wake.wait())
            try:
                done, pending = await asyncio.wait(
                    {stop_wait, wake_wait},
                    timeout=self.poll_interval,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for task in pending:
                    task.cancel()
                if pending:
                    await asyncio.gather(*pending, return_exceptions=True)
            except asyncio.CancelledError:
                for task in (stop_wait, wake_wait):
                    task.cancel()
                await asyncio.gather(stop_wait, wake_wait, return_exceptions=True)
                raise

        logger.info("WorkerDaemon tailoring loop exited")

    def start(self) -> None:
        if not self.is_running:
            # Note: we always start the loop even if currently disabled.
            # _sync_settings() re-reads `worker_enabled` from the database on every tick,
            # so a settings change that re-enables the worker takes effect without a restart.
            self._recovered = False
            self._stop_event.clear()
            self._task = asyncio.create_task(self._run_loop())
        if self.tailor is not None and not self.is_tailor_running:
            self._stop_event.clear()
            self._tailor_task = asyncio.create_task(self._run_tailor_loop())

    async def stop(self) -> None:
        self._stop_event.set()
        tasks = [t for t in (self._task, self._tailor_task) if t is not None]
        self._task = None
        self._tailor_task = None
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    def get_status(self) -> dict[str, Any]:
        return {
            "running": self.is_running,
            "enabled": self.enabled,
            "poll_interval_seconds": self.poll_interval,
            "in_flight": self._in_flight,
            "last_run_at": self._last_run_at,
            "last_stats": self._last_stats,
            "tailor_running": self.is_tailor_running,
            "tailor_in_flight": self._tailor_in_flight,
            "last_tailor_run_at": self._last_tailor_run_at,
            "last_tailor_stats": self._last_tailor_stats,
        }

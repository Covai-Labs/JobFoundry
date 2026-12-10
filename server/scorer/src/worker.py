import asyncio
import logging
import time
import uuid
from typing import Any
from src.artifacts import ArtifactManager
from src.llm import LiteLLMClient, _log_safe
from src.screener import Screener
from src.store import JobStore
from src.tailor_bridge import TailorBridge
from src.tracing import build_trace_config_from_settings, trace_context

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


async def process_unscored_user_jobs(
    store: JobStore,
    screener: Screener,
    tailor_bridge: TailorBridge | None = None,
    artifact_manager: ArtifactManager | None = None,
    default_master_resume: dict[str, Any] | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    """
    Multi-tenant worker process:
    1. Fetches unscored jobs from user_jobs joining each user's active JSON Resume.
    2. Scores each job against that user's specific master resume.
    3. If threshold passed, tailors resume and stores artifacts under /artifacts/{user_id}/{job_id}/.
    4. Updates user_jobs status and score.
    """
    unscored = store.get_unscored_user_jobs(limit=limit)
    system_settings = store.get_system_settings() if hasattr(store, "get_system_settings") else {}
    trace_config = build_trace_config_from_settings(system_settings)
    processed = 0
    handled = 0
    passed = 0
    rejected = 0
    tailored = 0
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
            user_llm = store.get_user_effective_llm(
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
                failed_uj = store.mark_user_job_failed(user_job_id=user_job_id, error_message=NO_API_KEY_MESSAGE)
                scored_jobs.append(failed_uj)
                continue

            # Load active candidate facts for this user
            user_facts = store.get_user_facts(user_id, active_only=True)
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
            updated_uj = store.score_user_job(user_job_id=user_job_id, result=result)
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

            if updated_uj.get("status") == "new" and getattr(result, "is_valid_job", True):
                passed += 1

                if tailor_bridge and tailor_bridge.base_url:
                    # Tailoring uses the user's tailor_* settings (own key only),
                    # not the scorer settings used for scoring.
                    tailor_llm = store.get_user_effective_tailor(user_id, fallback=user_llm)
                    custom_instructions = None
                    if user_facts:
                        facts_lines = [
                            f"- [{f.get('category', 'general').upper()}] {f.get('fact_text', '')}"
                            for f in user_facts
                            if f.get("fact_text")
                        ]
                        if facts_lines:
                            custom_instructions = (
                                "CANDIDATE PRIVATE CONTEXT & NON-NEGOTIABLES (CONFIDENTIAL):\n"
                                "NOTE: These constraints guide tailoring and selection only. NEVER disclose or copy sensitive private context (such as salary targets or private personal context) into public resume text.\n"
                                + "\n".join(facts_lines)
                            )
                    user_settings = store.get_user_settings(user_id)
                    page_mode = user_settings.get("tailor_page_mode") or store.get_effective_setting(
                        "tailor_page_mode", "single"
                    )
                    tailor_resume = _with_page_mode(resume, page_mode)
                    try:
                        tailor_res = await tailor_bridge.tailor(
                            job=job_dict,
                            master_resume=tailor_resume,
                            theme="jsonresume-theme-folio",
                            model=tailor_llm.get("model"),
                            api_key=tailor_llm.get("api_key"),
                            api_base=tailor_llm.get("api_base"),
                            custom_instructions=custom_instructions,
                            trace_config=trace_config,
                            trace_metadata={"user_id": user_id, "job_id": job_id, "feature": "tailor"},
                        )
                        if tailor_res and tailor_res.status == "completed":
                            if artifact_manager:
                                artifact_manager.save_artifacts(
                                    job_id=job_id,
                                    user_id=user_id,
                                    resume=tailor_res.resume,
                                    pdf_base64=tailor_res.pdf_base64,
                                    plain_text=tailor_res.plain_text,
                                )

                            tailored_resume_id = (
                                tailor_res.task_id
                                or f"tailored-{user_id}-{job_id}-{uuid.uuid4().hex[:8]}"
                            )
                            updated_uj = store.update_user_job_tailoring(
                                user_job_id=user_job_id,
                                tailored_resume_id=tailored_resume_id,
                                status="tailored",
                            )
                            tailored += 1
                        else:
                            # resume-ops unavailable or failed
                            store.update_user_job_tailoring(
                                user_job_id=user_job_id,
                                tailored_resume_id="",
                                status="tailor_failed",
                            )
                    except Exception as te:
                        logger.error(
                            "Tailoring bridge error for user_job %s: %s",
                            user_job_id,
                            _log_safe(te, limit=300),
                        )
                        store.update_user_job_tailoring(
                            user_job_id=user_job_id,
                            tailored_resume_id="",
                            status="tailor_failed",
                        )
            else:
                rejected += 1

            scored_jobs.append(updated_uj)
        except Exception as e:
            logger.error("Failed to score user_job %s: %s", user_job_id, _log_safe(e, limit=300))
            failed_uj = store.mark_user_job_failed(user_job_id=user_job_id, error_message=str(e))
            scored_jobs.append(failed_uj)

    return {
        "processed": processed,
        "handled": handled,
        "passed": passed,
        "rejected": rejected,
        "tailored": tailored,
        "jobs": scored_jobs,
    }


async def process_unscored_jobs(
    store: JobStore,
    screener: Screener,
    master_resume: dict[str, Any] | None = None,
    tailor_bridge: TailorBridge | None = None,
    artifact_manager: ArtifactManager | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    """
    Unified entrypoint:
    If database contains user_jobs table and unscored user_jobs, processes multi-tenant queue.
    Otherwise falls back to single-tenant jobs table.
    """
    if store.has_user_jobs_table():
        user_jobs_result = await process_unscored_user_jobs(
            store=store,
            screener=screener,
            tailor_bridge=tailor_bridge,
            artifact_manager=artifact_manager,
            default_master_resume=master_resume,
            limit=limit,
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
    if not master_resume or not store.has_jobs_table():
        return {"processed": 0, "passed": 0, "rejected": 0, "tailored": 0, "jobs": []}

    unscored_jobs = store.get_unscored_jobs(limit=limit)
    system_settings = store.get_system_settings() if hasattr(store, "get_system_settings") else {}
    trace_config = build_trace_config_from_settings(system_settings)
    processed = 0
    passed = 0
    rejected = 0
    tailored = 0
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
            updated_job = store.score_job(job_id=job_id, result=result)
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

            if updated_job.get("status") == "new" and getattr(result, "is_valid_job", True):
                passed += 1

                # Step 2: Tailoring bridge if configured
                if tailor_bridge and tailor_bridge.base_url:
                    page_mode = store.get_effective_setting("tailor_page_mode", "single")
                    tailor_resume = _with_page_mode(master_resume, page_mode)
                    try:
                        tailor_res = await tailor_bridge.tailor(
                            job=job,
                            master_resume=tailor_resume,
                            theme="jsonresume-theme-folio",
                            trace_config=trace_config,
                            trace_metadata={"job_id": job_id, "feature": "tailor"},
                        )

                        if tailor_res and tailor_res.status == "completed":
                            if artifact_manager:
                                artifact_manager.save_artifacts(
                                    job_id=job_id,
                                    user_id="legacy-admin",
                                    resume=tailor_res.resume,
                                    pdf_base64=tailor_res.pdf_base64,
                                    plain_text=tailor_res.plain_text,
                                )

                            tailored_resume_id = (
                                tailor_res.task_id or f"tailored-{job_id}-{uuid.uuid4().hex[:8]}"
                            )
                            updated_job = store.update_job_tailoring(
                                job_id=job_id,
                                tailored_resume_id=tailored_resume_id,
                                status="tailored",
                            )
                            tailored += 1
                        else:
                            store.update_job_tailoring(
                                job_id=job_id,
                                tailored_resume_id="",
                                status="tailor_failed",
                            )
                    except Exception as te:
                        logger.error(
                            "Tailoring bridge error for job %s: %s",
                            job_id,
                            _log_safe(te, limit=300),
                        )
                        store.update_job_tailoring(
                            job_id=job_id,
                            tailored_resume_id="",
                            status="tailor_failed",
                        )
            else:
                rejected += 1

            scored_jobs.append(updated_job)
        except Exception as e:
            logger.error("Failed to score job %s: %s", job_id, _log_safe(e, limit=300))
            failed_job = store.mark_job_failed(job_id=job_id, error_message=str(e))
            scored_jobs.append(failed_job)

    return {
        "processed": processed,
        "passed": passed,
        "rejected": rejected,
        "tailored": tailored,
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
        tailor_bridge: TailorBridge | None = None,
        artifact_manager: ArtifactManager | None = None,
        master_resume: dict[str, Any] | None = None,
        poll_interval_seconds: float = 10.0,
        enabled: bool = True,
    ):
        self.store = store
        self.screener = screener
        self.tailor_bridge = tailor_bridge
        self.artifact_manager = artifact_manager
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
        self._stop_event = asyncio.Event()
        self._task: asyncio.Task | None = None
        self._last_run_at: int | None = None
        self._last_stats: dict[str, Any] | None = None
        self._in_flight: bool = False

    @property
    def is_running(self) -> bool:
        return self._task is not None and not self._task.done()

    def _sync_settings(self) -> bool:
        """
        Dynamically synchronize threshold, model, and worker settings from SQLite system_settings.
        Precedence: SQLite system_settings row -> code default.
        Returns False if reading system_settings failed so the caller skips processing.
        """
        try:
            if hasattr(self.store, "has_table") and not self.store.has_table("system_settings"):
                return True
            settings = self.store.get_system_settings(strict=True)
        except Exception as e:
            logger.warning("Failed to read system_settings in WorkerDaemon: %s", e)
            return False

        try:
            raw_thresh = settings.get("scorer_threshold")
            if raw_thresh is not None and str(raw_thresh).strip() != "":
                try:
                    thresh = int(raw_thresh)
                    self.store.threshold = thresh if 0 <= thresh <= 100 else self._default_threshold
                except (ValueError, TypeError):
                    self.store.threshold = self._default_threshold
            else:
                self.store.threshold = self._default_threshold

            raw_enabled = settings.get("worker_enabled")
            if raw_enabled is not None and str(raw_enabled).strip() != "":
                val = str(raw_enabled).strip().lower()
                if val in ("true", "1", "yes"):
                    self.enabled = True
                elif val in ("false", "0", "no"):
                    self.enabled = False
                else:
                    self.enabled = self._default_enabled
            else:
                self.enabled = self._default_enabled

            raw_interval = settings.get("worker_poll_interval_seconds")
            if raw_interval is not None and str(raw_interval).strip() != "":
                try:
                    interval = float(raw_interval)
                    self.poll_interval = interval if interval > 0 else self._default_poll_interval
                except (ValueError, TypeError):
                    self.poll_interval = self._default_poll_interval
            else:
                self.poll_interval = self._default_poll_interval

            client = getattr(self.screener, "llm_client", None)
            if client and hasattr(client, "model"):
                client.model = settings.get("scorer_model") or self._default_model
                if hasattr(client, "api_key"):
                    client.api_key = settings.get("scorer_api_key") or self._default_api_key
                if hasattr(client, "api_base"):
                    client.api_base = settings.get("scorer_api_base") or self._default_api_base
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
                if not self._sync_settings():
                    return {"ok": False, "status": "settings_read_error"}
                if not self.enabled:
                    return {"ok": True, "status": "disabled"}
                result = await process_unscored_jobs(
                    store=self.store,
                    screener=self.screener,
                    master_resume=self.master_resume,
                    tailor_bridge=self.tailor_bridge,
                    artifact_manager=self.artifact_manager,
                )
                self._last_run_at = int(time.time() * 1000)
                self._last_stats = result
                return {"ok": True, "status": "completed", "result": result}
            except Exception as e:
                logger.error("Error during worker tick: %s", e)
                return {"ok": False, "status": "error", "error": str(e)}
            finally:
                self._in_flight = False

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

    def start(self) -> None:
        if self.is_running:
            return

        # Note: we always start the loop even if currently disabled.
        # _sync_settings() re-reads `worker_enabled` from the database on every tick,
        # so a settings change that re-enables the worker takes effect without a restart.

        # Self-healing on startup: reset stranded in-progress records
        reset_count = self.store.reset_in_flight_jobs()
        if reset_count > 0:
            logger.info("WorkerDaemon self-healed %d in-flight jobs on startup", reset_count)

        self._stop_event.clear()
        self._task = asyncio.create_task(self._run_loop())

    async def stop(self) -> None:
        if not self.is_running:
            return

        self._stop_event.set()
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    def get_status(self) -> dict[str, Any]:
        return {
            "running": self.is_running,
            "enabled": self.enabled,
            "poll_interval_seconds": self.poll_interval,
            "in_flight": self._in_flight,
            "last_run_at": self._last_run_at,
            "last_stats": self._last_stats,
        }

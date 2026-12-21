from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import shutil
from pathlib import Path
from tempfile import mkdtemp
from typing import Any

from resume_ops_api.api.models import TailorRequest
from resume_ops_api.scoring.config import DEFAULT_TAILOR_TIMEOUT_SECONDS
from resume_ops_api.services.orchestrator import TailorOrchestrator
from resume_ops_api.services.themes import ThemeService
from resume_ops_api.services.tracing import trace_context

logger = logging.getLogger(__name__)

DEFAULT_CANCEL_GRACE_SECONDS = 5.0


def _resolve_effective_timeout(override: float | None, default: float) -> float:
    if override is not None and math.isfinite(override) and override > 0:
        return override
    return default


def _discard_task_result(task: asyncio.Task[Any]) -> None:
    if not task.cancelled():
        task.exception()


def _cleanup_staging_dir(output_dir: Path) -> None:
    shutil.rmtree(output_dir, ignore_errors=True)


def _schedule_cleanup(loop: asyncio.AbstractEventLoop, output_dir: Path) -> None:
    try:
        if loop.is_closed():
            raise RuntimeError("event loop closed")
        loop.run_in_executor(None, _cleanup_staging_dir, output_dir)
    except RuntimeError:
        _cleanup_staging_dir(output_dir)


async def _cancel_or_abandon(
    run_task: asyncio.Task[Any],
    output_dir: Path,
    grace_seconds: float,
    *,
    user_id: str,
    job_id: str,
) -> bool:
    """Cancel `run_task` and wait briefly; return True if abandoned."""
    run_task.cancel()
    _, pending = await asyncio.wait({run_task}, timeout=grace_seconds)
    if not pending:
        return False
    logger.warning(
        "Tailoring task for user=%s job=%s did not stop within %.1fs "
        "after cancellation; abandoning task to prevent worker deadlock.",
        user_id,
        job_id,
        grace_seconds,
    )
    loop = asyncio.get_running_loop()
    run_task.add_done_callback(_discard_task_result)
    run_task.add_done_callback(
        lambda _task, path=output_dir, event_loop=loop: _schedule_cleanup(event_loop, path)
    )
    return True


class ScoringTailor:
    def __init__(
        self,
        orchestrator: TailorOrchestrator,
        themes: ThemeService,
        artifacts_dir: Path,
        *,
        timeout_seconds: float = DEFAULT_TAILOR_TIMEOUT_SECONDS,
        cancel_grace_seconds: float = DEFAULT_CANCEL_GRACE_SECONDS,
    ) -> None:
        self.orchestrator = orchestrator
        self.themes = themes
        self.artifacts_dir = artifacts_dir.resolve()
        self.timeout_seconds = timeout_seconds
        self.cancel_grace_seconds = cancel_grace_seconds

    async def tailor(
        self,
        request: TailorRequest,
        *,
        user_id: str,
        job_id: str,
        timeout_seconds: float | None = None,
    ) -> None:
        if not all(re.fullmatch(r"[a-zA-Z0-9_-]+", value) for value in (user_id, job_id)):
            raise ValueError("Invalid user or job ID for resume artifacts.")
        job_dir = self.artifacts_dir / user_id / job_id
        await asyncio.to_thread(job_dir.mkdir, parents=True, exist_ok=True)
        effective_timeout = _resolve_effective_timeout(timeout_seconds, self.timeout_seconds)

        # Stage the renderer's files alongside their destination for atomic renames.
        output_dir = Path(await asyncio.to_thread(mkdtemp, dir=job_dir))
        run_task: asyncio.Task[Any] | None = None
        abandoned = False
        try:
            with trace_context(
                trace_config=request.trace_config,
                trace_metadata={"user_id": user_id, "job_id": job_id, "feature": "tailor"},
                span_name="tailor_resume",
            ) as trace:
                theme = self.themes.resolve(request.theme)
                run_task = asyncio.create_task(
                    self.orchestrator.run(request, theme=theme, output_dir=output_dir)
                )
                done, _ = await asyncio.wait({run_task}, timeout=effective_timeout)
                if not done:
                    abandoned = await _cancel_or_abandon(
                        run_task,
                        output_dir,
                        self.cancel_grace_seconds,
                        user_id=user_id,
                        job_id=job_id,
                    )
                    raise TimeoutError(
                        f"Automated tailoring exceeded {effective_timeout:g} seconds."
                    )
                result = run_task.result()
                trace.set_output({"theme": result.theme, "has_pdf": True})
            publish = asyncio.create_task(asyncio.to_thread(
                _publish_artifacts, job_dir, output_dir, Path(result.pdf_path),
                result.resume, result.plain_text,
            ))
            try:
                await asyncio.shield(publish)
            except asyncio.CancelledError:
                # Let the file writes finish before removing their staging directory.
                await asyncio.gather(publish, return_exceptions=True)
                raise
        except asyncio.CancelledError:
            if run_task is not None and not run_task.done():
                abandoned = await _cancel_or_abandon(
                    run_task,
                    output_dir,
                    self.cancel_grace_seconds,
                    user_id=user_id,
                    job_id=job_id,
                )
            raise
        finally:
            if not abandoned:
                await asyncio.to_thread(_cleanup_staging_dir, output_dir)


def _publish_artifacts(
    job_dir: Path, output_dir: Path, pdf_path: Path, resume: dict[str, Any], plain_text: str
) -> None:
    with pdf_path.open("rb") as pdf:
        if pdf.read(5) != b"%PDF-":
            raise ValueError("Renderer output was not a valid PDF.")
    resume_json = output_dir / "resume.json"
    resume_json.write_text(json.dumps(resume, indent=2, ensure_ascii=False), encoding="utf-8")
    for filename in ("resume.txt", "resume-text.txt"):
        (output_dir / filename).write_text(plain_text, encoding="utf-8")
    for filename in ("resume.json", "resume.txt", "resume-text.txt"):
        (output_dir / filename).replace(job_dir / filename)
    pdf_path.replace(job_dir / "resume.pdf")

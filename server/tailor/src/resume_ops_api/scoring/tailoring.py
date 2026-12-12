from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from resume_ops_api.api.models import TailorRequest
from resume_ops_api.scoring.config import DEFAULT_TAILOR_TIMEOUT_SECONDS
from resume_ops_api.services.orchestrator import TailorOrchestrator
from resume_ops_api.services.themes import ThemeService
from resume_ops_api.services.tracing import trace_context


class ScoringTailor:
    def __init__(
        self,
        orchestrator: TailorOrchestrator,
        themes: ThemeService,
        artifacts_dir: Path,
        *,
        timeout_seconds: float = DEFAULT_TAILOR_TIMEOUT_SECONDS,
    ) -> None:
        self.orchestrator = orchestrator
        self.themes = themes
        self.artifacts_dir = artifacts_dir.resolve()
        self.timeout_seconds = timeout_seconds

    async def tailor(self, request: TailorRequest, *, user_id: str, job_id: str) -> None:
        if not all(re.fullmatch(r"[a-zA-Z0-9_-]+", value) for value in (user_id, job_id)):
            raise ValueError("Invalid user or job ID for resume artifacts.")
        job_dir = self.artifacts_dir / user_id / job_id
        await asyncio.to_thread(job_dir.mkdir, parents=True, exist_ok=True)

        # Stage the renderer's files alongside their destination for atomic renames.
        with TemporaryDirectory(dir=job_dir) as temp:
            output_dir = Path(temp)
            with trace_context(
                trace_config=request.trace_config,
                trace_metadata={"user_id": user_id, "job_id": job_id, "feature": "tailor"},
                span_name="tailor_resume",
            ) as trace:
                deadline = asyncio.timeout(self.timeout_seconds)
                try:
                    async with deadline:
                        result = await self.orchestrator.run(
                            request, theme=self.themes.resolve(request.theme), output_dir=output_dir
                        )
                except TimeoutError as error:
                    if not deadline.expired():
                        raise
                    raise TimeoutError(
                        f"Automated tailoring exceeded {self.timeout_seconds:g} seconds."
                    ) from error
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

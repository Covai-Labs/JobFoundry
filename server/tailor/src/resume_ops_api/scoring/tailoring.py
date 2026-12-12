from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from resume_ops_api.services.orchestrator import TailorOrchestrator
from resume_ops_api.services.themes import ThemeService
from resume_ops_api.services.tracing import trace_context


class ScoringTailor:
    def __init__(
        self, orchestrator: TailorOrchestrator, themes: ThemeService, artifacts_dir: Path
    ) -> None:
        self.orchestrator = orchestrator
        self.themes = themes
        self.artifacts_dir = artifacts_dir.resolve()

    async def tailor(
        self,
        *,
        user_id: str,
        job: dict[str, Any],
        master_resume: dict[str, Any],
        theme: str,
        model: str | None = None,
        api_key: str | None = None,
        api_base: str | None = None,
        custom_instructions: str | None = None,
        trace_config: dict[str, Any] | None = None,
    ) -> None:
        job_id = job["id"]
        if not all(re.fullmatch(r"[a-zA-Z0-9_-]+", value) for value in (user_id, job_id)):
            raise ValueError("Invalid user or job ID for resume artifacts.")
        job_dir = self.artifacts_dir / user_id / job_id
        await asyncio.to_thread(job_dir.mkdir, parents=True, exist_ok=True)

        # Stage the renderer's files alongside their destination for atomic renames.
        with TemporaryDirectory(dir=job_dir) as temp:
            output_dir = Path(temp)
            with trace_context(
                trace_config=trace_config,
                trace_metadata={"user_id": user_id, "job_id": job_id, "feature": "tailor"},
                span_name="tailor_resume",
            ) as trace:
                result = await self.orchestrator.run(
                    resume=master_resume,
                    job_description=job.get("description") or "",
                    theme=self.themes.resolve(theme),
                    output_dir=output_dir,
                    model=model,
                    api_key=api_key,
                    api_base=api_base,
                    custom_instructions=custom_instructions,
                )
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

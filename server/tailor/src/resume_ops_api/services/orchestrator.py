from __future__ import annotations

import uuid
from pathlib import Path

from resume_ops_api.api.models import TailorRequest
from resume_ops_api.graph.models import TailorResult
from resume_ops_api.graph.pipeline import ResumeGraph
from resume_ops_api.graph.state import ResumeGraphState
from resume_ops_api.services.ats_text import json_to_ats_text
from resume_ops_api.services.schema import ResumeSchemaValidator


class TailorOrchestrator:
    def __init__(self, *, graph: ResumeGraph, validator: ResumeSchemaValidator) -> None:
        self.graph = graph
        self.validator = validator

    async def run(
        self, request: TailorRequest, *, theme: str, output_dir: Path
    ) -> TailorResult:
        self.validator.validate(request.resume, context="input resume")
        state: ResumeGraphState = {
            "original_resume": request.resume,
            "job_description": request.job_description,
            "theme": theme,
            "job_id": uuid.uuid4().hex,
            "output_dir": output_dir,
            "enable_final_check": request.enable_final_check,
        }
        if request.sections is not None:
            state["sections"] = request.sections
        if request.model is not None:
            state["model"] = request.model
        if request.api_key is not None:
            state["api_key"] = request.api_key
        if request.api_base is not None:
            state["api_base"] = request.api_base
        if request.style is not None:
            state["style"] = request.style
        if request.custom_instructions is not None:
            state["custom_instructions"] = request.custom_instructions
        if request.pipeline_mode is not None:
            state["pipeline_mode"] = request.pipeline_mode
        if request.final_check_model is not None:
            state["final_check_model"] = request.final_check_model
        if request.prompt_templates is not None:
            state["prompt_templates"] = request.prompt_templates
        final_state = await self.graph.run(state)
        pdf_path = final_state["pdf_path"]
        plain_text = json_to_ats_text(final_state["final_resume"])
        return TailorResult(
            resume=final_state["final_resume"],
            pdf_path=pdf_path,
            theme=theme,
            plain_text=plain_text,
        )

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any

from resume_ops_api.core.config import Settings
from resume_ops_api.graph.merge import ResumeMerger
from resume_ops_api.graph.pipeline import ResumeGraph
from resume_ops_api.services.llm import StructuredLLMClient
from resume_ops_api.services.orchestrator import TailorOrchestrator
from resume_ops_api.services.renderer import ResumeRenderer
from resume_ops_api.services.schema import ResumeSchemaValidator
from resume_ops_api.services.themes import ThemeService
from resume_ops_api.services.copilot import CopilotService
from resume_ops_api.services.tracing import setup_tracing


@dataclass
class ServiceContainer:
    settings: Settings
    theme_service: ThemeService
    llm_client: StructuredLLMClient
    renderer: ResumeRenderer
    orchestrator: TailorOrchestrator
    copilot_service: CopilotService
    # Bounds concurrent Chromium subprocesses for resume previews.
    render_semaphore: asyncio.Semaphore


def build_container(settings: Settings, **overrides: Any) -> ServiceContainer:
    setup_tracing(settings)
    validator = overrides.get("validator") or ResumeSchemaValidator(settings.schema_path)
    theme_service = overrides.get("theme_service") or ThemeService(settings.allowed_themes, settings.default_theme)
    llm_client = overrides.get("llm_client") or StructuredLLMClient(
        rate_limit_requests=settings.llm_rate_limit_requests,
        rate_limit_period=settings.llm_rate_limit_period,
        max_concurrency=settings.llm_max_concurrency,
        enable_cache=settings.llm_cache,
        max_retries=settings.llm_max_retries,
        retry_min_wait=settings.llm_retry_min_wait_seconds,
        retry_max_wait=settings.llm_retry_max_wait_seconds,
        retry_multiplier=settings.llm_retry_multiplier,
        request_timeout=settings.llm_request_timeout,
    )
    renderer = overrides.get("renderer") or ResumeRenderer()
    merger = overrides.get("merger") or ResumeMerger()
    graph = overrides.get("graph") or ResumeGraph(
        llm_client=llm_client,
        merger=merger,
        renderer=renderer,
        validator=validator,
        strategy_and_basics_model=settings.strategy_and_basics_model,
        work_model=settings.work_model,
        qualifications_model=settings.qualifications_model,
        projects_model=settings.projects_model,
        style=settings.tailoring_style,
        default_sections=settings.tailor_sections,
    )
    orchestrator = overrides.get("orchestrator") or TailorOrchestrator(
        graph=graph,
        validator=validator,
        jobs_dir=settings.jobs_dir,
    )
    copilot_service = overrides.get("copilot_service") or CopilotService(
        llm_client=llm_client,
        default_model=settings.strategy_and_basics_model,
    )
    render_semaphore = overrides.get("render_semaphore") or asyncio.Semaphore(
        settings.max_concurrent_jobs
    )
    return ServiceContainer(
        settings=settings,
        theme_service=theme_service,
        llm_client=llm_client,
        renderer=renderer,
        orchestrator=orchestrator,
        copilot_service=copilot_service,
        render_semaphore=render_semaphore,
    )


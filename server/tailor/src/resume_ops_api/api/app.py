from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
import os
from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from resume_ops_api.api.models import ErrorResponse
from resume_ops_api.api.routes import router
from resume_ops_api.core.config import Settings, get_settings
from resume_ops_api.core.exceptions import AppError
from resume_ops_api.core.logging import configure_logging
from resume_ops_api.scoring.config import ScorerConfig
from resume_ops_api.scoring.llm import LiteLLMClient, StubLLM
from resume_ops_api.scoring.screener import Screener
from resume_ops_api.scoring.store import JobStore
from resume_ops_api.scoring.tailoring import ScoringTailor
from resume_ops_api.scoring.worker import WorkerDaemon
from resume_ops_api.services.container import build_container


def create_app(
    settings: Settings | None = None,
    *,
    scorer: ScorerConfig | None = None,
    worker: WorkerDaemon | None = None,
    **overrides: Any,
) -> FastAPI:
    app_settings = settings or get_settings()
    configure_logging(app_settings.log_level)
    container = build_container(app_settings, **overrides)
    if scorer is not None:
        use_stub = os.getenv("USE_STUB_LLM", "").lower() in {"1", "true", "yes"}
        llm_client = StubLLM() if use_stub else LiteLLMClient(
            model=scorer.scorer_model, api_key=scorer.scorer_api_key,
            api_base=scorer.scorer_api_base, semaphore=container.llm_client.semaphore,
        )
        worker = WorkerDaemon(
            store=JobStore(scorer.db_path, threshold=scorer.scorer_threshold, require_existing=True),
            screener=Screener(llm_client),
            tailor=ScoringTailor(
                container.orchestrator,
                container.theme_service,
                Path(scorer.artifacts_dir),
                timeout_seconds=scorer.tailor_timeout_seconds,
            ),
            poll_interval_seconds=scorer.worker_poll_interval_seconds,
            enabled=scorer.worker_enabled,
        )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.container = container
        if worker is not None:
            worker.start()
        try:
            yield
        finally:
            if worker is not None:
                await worker.stop()
                await worker.store.run(worker.store.close)

    app = FastAPI(
        title="JobFoundry Worker",
        version="0.1.0",
        lifespan=lifespan,
    )
    app.include_router(router)

    if worker is not None:
        @app.post("/api/v1/worker/tick")
        async def worker_tick():
            return await worker.tick()

    @app.exception_handler(AppError)
    async def app_error_handler(_: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content=ErrorResponse(
                code=exc.code,
                message=exc.message,
                details=exc.details or None,
            ).model_dump(mode="json"),
        )

    @app.exception_handler(RequestValidationError)
    async def request_validation_error_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            content=ErrorResponse(
                code="request_validation_failed",
                message="The request body is invalid.",
                details={"errors": exc.errors()},
            ).model_dump(mode="json"),
        )

    return app


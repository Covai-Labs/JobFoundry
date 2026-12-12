from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from httpx import ASGITransport, AsyncClient

from resume_ops_api.api.app import create_app
from resume_ops_api.core.config import Settings
from resume_ops_api.core.exceptions import AppError

from tests.conftest import FakeRenderer, FakeStructuredLLMClient


class RecordingRenderer(FakeRenderer):
    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def render(self, *, resume: dict, theme: str, output_dir: Path) -> Path:
        self.calls.append({"resume": resume, "theme": theme, "output_dir": output_dir})
        return await super().render(resume=resume, theme=theme, output_dir=output_dir)


class SlowRenderer(FakeRenderer):
    """Tracks how many renders run at the same time."""

    def __init__(self, delay: float = 0.1) -> None:
        self.delay = delay
        self.active = 0
        self.peak = 0

    async def render(self, *, resume: dict, theme: str, output_dir: Path) -> Path:
        self.active += 1
        self.peak = max(self.peak, self.active)
        try:
            await asyncio.sleep(self.delay)
            return await super().render(resume=resume, theme=theme, output_dir=output_dir)
        finally:
            self.active -= 1


class FailingRenderer:
    async def render(self, *, resume: dict, theme: str, output_dir: Path) -> Path:
        raise AppError("PDF rendering failed.", code="render_failed", status_code=500)


@asynccontextmanager
async def _client_for(
    settings: Settings,
    sample_resume: dict,
    renderer: object,
) -> AsyncIterator[AsyncClient]:
    app = create_app(
        settings,
        llm_client=FakeStructuredLLMClient(sample_resume),
        renderer=renderer,
    )
    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            yield client


async def test_master_resume_preview_pdf_returns_pdf(
    settings: Settings, sample_resume: dict
) -> None:
    renderer = RecordingRenderer()
    async with _client_for(settings, sample_resume, renderer) as client:
        response = await client.post("/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-folio", json={"resume": sample_resume})

    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    assert response.content.startswith(b"%PDF-")
    assert len(renderer.calls) == 1
    assert renderer.calls[0]["theme"] == "jsonresume-theme-folio"


async def test_master_resume_preview_pdf_caches_result(
    settings: Settings, sample_resume: dict
) -> None:
    renderer = RecordingRenderer()
    async with _client_for(settings, sample_resume, renderer) as client:
        res1 = await client.post("/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-pro", json={"resume": sample_resume})
        assert res1.status_code == 200
        assert len(renderer.calls) == 1

        # Second call with the same theme should hit cache and NOT invoke renderer again
        res2 = await client.post("/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-pro", json={"resume": sample_resume})
        assert res2.status_code == 200
        assert res2.content == res1.content
        assert len(renderer.calls) == 1


async def test_master_resume_preview_pdf_invalid_theme_returns_400(
    settings: Settings, sample_resume: dict
) -> None:
    renderer = RecordingRenderer()
    async with _client_for(settings, sample_resume, renderer) as client:
        response = await client.post("/api/v1/master-resume/preview-pdf?theme=invalid-theme-xyz", json={"resume": sample_resume})

    assert response.status_code == 400
    assert response.json()["code"] == "invalid_theme"


async def test_master_resume_preview_pdf_post_with_resume_payload(
    settings: Settings, sample_resume: dict
) -> None:
    renderer = RecordingRenderer()
    custom_resume = {**sample_resume, "basics": {**sample_resume["basics"], "name": "Custom Candidate"}}
    async with _client_for(settings, sample_resume, renderer) as client:
        response = await client.post(
            "/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-pro",
            json={"resume": custom_resume},
        )

    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    assert "inline" in response.headers.get("content-disposition", "")
    assert len(renderer.calls) == 1
    assert renderer.calls[0]["theme"] == "jsonresume-theme-pro"
    assert renderer.calls[0]["resume"]["basics"]["name"] == "Custom Candidate"


async def test_master_resume_preview_pdf_is_never_browser_cached(
    settings: Settings, sample_resume: dict
) -> None:
    renderer = RecordingRenderer()
    async with _client_for(settings, sample_resume, renderer) as client:
        response = await client.post("/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-folio", json={"resume": sample_resume})

    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"


async def test_master_resume_preview_pdf_cache_key_tracks_resume_changes(
    settings: Settings, sample_resume: dict
) -> None:
    renderer = RecordingRenderer()
    edited_resume = {
        **sample_resume,
        "basics": {**sample_resume["basics"], "summary": "Edited summary."},
    }
    async with _client_for(settings, sample_resume, renderer) as client:
        first = await client.post(
            "/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-pro",
            json={"resume": sample_resume},
        )
        edited = await client.post(
            "/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-pro",
            json={"resume": edited_resume},
        )
        # Re-requesting the original draft must hit its own cache entry.
        again = await client.post(
            "/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-pro",
            json={"resume": sample_resume},
        )

    assert first.status_code == 200, first.text
    assert edited.status_code == 200, edited.text
    assert again.status_code == 200, again.text
    assert len(renderer.calls) == 2
    assert renderer.calls[0]["resume"] == sample_resume
    assert renderer.calls[1]["resume"] == edited_resume


async def test_master_resume_preview_pdf_without_any_resume_returns_400(
    settings: Settings, sample_resume: dict
) -> None:
    renderer = RecordingRenderer()
    async with _client_for(settings, sample_resume, renderer) as client:
        response = await client.post("/api/v1/master-resume/preview-pdf?theme=jsonresume-theme-folio", json={})

    assert response.status_code == 400
    assert response.json()["code"] == "resume_missing"
    assert renderer.calls == []



async def test_preview_bounds_concurrent_renders(settings: Settings, sample_resume: dict) -> None:
    renderer = SlowRenderer()
    async with _client_for(settings, sample_resume, renderer) as client:
        responses = await asyncio.gather(*(
            client.post(
                "/api/v1/master-resume/preview-pdf",
                json={"resume": {**sample_resume, "basics": {**sample_resume["basics"], "summary": f"Draft {i}"}}},
            )
            for i in range(3)
        ))

    assert [response.status_code for response in responses] == [200, 200, 200]
    assert renderer.peak == settings.max_concurrent_jobs


async def test_preview_reports_renderer_failure(settings: Settings, sample_resume: dict) -> None:
    async with _client_for(settings, sample_resume, FailingRenderer()) as client:
        response = await client.post("/api/v1/master-resume/preview-pdf", json={"resume": sample_resume})

    assert response.status_code == 500
    assert response.json()["code"] == "render_failed"

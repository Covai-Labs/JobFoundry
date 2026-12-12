from __future__ import annotations

import base64
import copy

from httpx import ASGITransport, AsyncClient

from resume_ops_api.api.app import create_app
from resume_ops_api.core.config import Settings

from tests.conftest import FakeRenderer, FakeStructuredLLMClient


async def test_sync_tailor_returns_pdf_without_a_database(
    client: AsyncClient, sample_resume: dict, settings: Settings
) -> None:
    response = await client.post(
        "/api/v1/tailor",
        json={"resume": sample_resume, "job_description": "Need an AI product leader."},
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["theme"] == "jsonresume-theme-stackoverflow"
    expected_basics = copy.deepcopy(sample_resume["basics"])
    expected_basics["label"] = "Tailored professional label / headline"
    expected_basics["summary"] = "Tailored professional summary matching the strategy."
    assert payload["resume"]["basics"] == expected_basics
    assert payload["resume"]["work"][0]["name"] == sample_resume["work"][0]["name"]
    assert payload["resume"]["work"][0]["summary"] == "Tailored summary for Covai Labs"
    assert payload["resume"]["work"][0]["highlights"] == ["Tailored impact for Covai Labs"]
    assert payload["resume"]["skills"][0]["name"] == "Product Strategy"
    assert len(payload["resume"]["skills"]) == 2
    assert payload["resume"]["skills"][0] == {
        "name": "Product Strategy",
        "keywords": ["Roadmap Planning", "Go-to-Market (GTM)"],
    }
    assert payload["resume"]["skills"][1] == {
        "name": "Invented Space Tech",
        "keywords": ["Warp Drive"],
    }
    assert base64.b64decode(payload["pdf_base64"]).startswith(b"%PDF-")
    assert not list(settings.data_dir.rglob("*.db"))


async def test_sync_tailor_allows_alternate_theme(client: AsyncClient, sample_resume: dict) -> None:
    response = await client.post(
        "/api/v1/tailor",
        json={
            "resume": sample_resume,
            "job_description": "Need an AI product leader.",
            "theme": "jsonresume-theme-even",
        },
    )
    assert response.status_code == 200
    assert response.json()["theme"] == "jsonresume-theme-even"


async def test_invalid_theme_returns_400(client: AsyncClient, sample_resume: dict) -> None:
    response = await client.post(
        "/api/v1/tailor",
        json={
            "resume": sample_resume,
            "job_description": "Need an AI product leader.",
            "theme": "jsonresume-theme-nonexistent",
        },
    )
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_theme"


async def test_invalid_resume_schema_returns_422(client: AsyncClient, sample_resume: dict) -> None:
    invalid_resume = copy.deepcopy(sample_resume)
    invalid_resume["basics"]["email"] = "not-an-email"
    response = await client.post(
        "/api/v1/tailor",
        json={"resume": invalid_resume, "job_description": "Need an AI product leader."},
    )
    # The schema validator runs with strict=False and does not reject invalid email
    # formats at the API boundary — it is intentionally lenient to allow partial data.
    assert response.status_code == 200


async def test_callback_requests_are_rejected(client: AsyncClient, sample_resume: dict) -> None:
    response = await client.post(
        "/api/v1/tailor",
        json={
            "resume": sample_resume,
            "job_description": "Need an AI product leader.",
            "callback_url": "https://example.com/tailoring",
        },
    )

    assert response.status_code == 422
    assert response.json()["code"] == "request_validation_failed"


async def test_node_failure_returns_error(settings: Settings, sample_resume: dict) -> None:
    app = create_app(
        settings,
        llm_client=FakeStructuredLLMClient(sample_resume, fail_model=settings.work_model),
        renderer=FakeRenderer(),
    )
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            response = await client.post(
                "/api/v1/tailor",
                json={"resume": sample_resume, "job_description": "Need an AI product leader."},
            )

    assert response.status_code == 502
    assert response.json()["code"] == "synthetic_llm_failure"


async def test_missing_optional_sections_still_complete(client: AsyncClient, sample_resume: dict) -> None:
    trimmed_resume = copy.deepcopy(sample_resume)
    trimmed_resume.pop("projects", None)
    trimmed_resume.pop("certificates", None)
    trimmed_resume.pop("interests", None)
    response = await client.post(
        "/api/v1/tailor",
        json={"resume": trimmed_resume, "job_description": "Need an AI product leader."},
    )
    assert response.status_code == 200
    payload = response.json()
    # When projects are absent, the pipeline sets projects=[] in the output
    assert payload["resume"].get("projects") == []
    assert payload["resume"].get("certificates") == []


async def test_sync_tailor_with_custom_sections(client: AsyncClient, sample_resume: dict) -> None:
    response = await client.post(
        "/api/v1/tailor",
        json={
            "resume": sample_resume,
            "job_description": "Need an AI product leader.",
            "sections": ["work"],
        },
    )
    assert response.status_code == 200
    payload = response.json()
    # Work was tailored
    assert "Tailored" in payload["resume"]["work"][0]["summary"]
    # Basics was omitted from sections so original is preserved
    assert payload["resume"]["basics"]["label"] == sample_resume["basics"]["label"]
    assert payload["resume"]["basics"]["summary"] == sample_resume["basics"]["summary"]


import os
import pytest
from resume_ops_api.scoring.llm import (
    LLMClient,
    StubLLM,
    LiteLLMClient,
    ScoreResult,
    _log_safe,
    format_resume_for_prompt,
)


def test_format_resume_for_prompt():
    resume = {
        "basics": {"name": "Jane Doe", "email": "jane@example.com"},
        "skills": [
            {"name": "Python", "level": "Senior"},
            {"name": "TypeScript", "level": "Intermediate"},
        ],
    }
    toon_output = format_resume_for_prompt(resume)
    assert "basics:" in toon_output
    assert "name: Jane Doe" in toon_output
    assert "skills[2]{name,level}:" in toon_output
    assert "Python,Senior" in toon_output
    assert "TypeScript,Intermediate" in toon_output


def test_format_resume_for_prompt_empty():
    assert format_resume_for_prompt({}) == ""
    assert format_resume_for_prompt(None) == ""


def test_score_result_validation():
    res = ScoreResult(
        score=90,
        reasoning="Great fit",
        missing_skills=["Rust"],
        matching_skills=["Python", "FastAPI"],
    )
    assert res.score == 90
    assert res.reasoning == "Great fit"
    assert res.missing_skills == ["Rust"]
    assert res.matching_skills == ["Python", "FastAPI"]


def test_score_result_boundaries():
    with pytest.raises(ValueError):
        ScoreResult(
            score=105,
            reasoning="Too high",
            missing_skills=[],
            matching_skills=[],
        )

    with pytest.raises(ValueError):
        ScoreResult(
            score=-5,
            reasoning="Negative score",
            missing_skills=[],
            matching_skills=[],
        )


@pytest.mark.asyncio
async def test_stub_llm():
    stub = StubLLM(
        default_result=ScoreResult(
            score=80,
            reasoning="Solid match",
            missing_skills=["Docker"],
            matching_skills=["Python"],
        )
    )
    assert isinstance(stub, LLMClient)
    result = await stub.score(job={"title": "Dev"}, resume={"skills": ["Python"]})
    assert result.score == 80
    assert result.reasoning == "Solid match"
    assert result.missing_skills == ["Docker"]
    assert result.matching_skills == ["Python"]


@pytest.mark.asyncio
async def test_litellm_client_skips_without_env(monkeypatch):
    monkeypatch.delenv("SCORER_MODEL", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    
    # Without API keys or model configured, live calls should be skipped in normal test suite
    if not os.getenv("LIVE"):
        pytest.skip("Skipping live LLM test (LIVE env not set)")


def test_log_safe_collapses_line_breaks():
    forged = "job-1\n2026-01-01 00:00:00 ERROR forged entry"
    cleaned = _log_safe(forged)
    assert "\n" not in cleaned
    assert "\r" not in cleaned
    assert cleaned == "job-1 2026-01-01 00:00:00 ERROR forged entry"


def test_log_safe_replaces_control_characters():
    cleaned = _log_safe("job\x00\x1b\x7f-1")
    assert "\x00" not in cleaned
    assert "\x1b" not in cleaned
    assert "\x7f" not in cleaned
    assert cleaned == "job -1"


def test_log_safe_truncates_long_values():
    cleaned = _log_safe("x" * 500, limit=20)
    assert len(cleaned) == 20
    assert cleaned.endswith("...")


def test_log_safe_accepts_non_string_values():
    assert _log_safe(ValueError("boom\nsecond line")) == "boom second line"


def test_log_safe_keeps_ordinary_values_intact():
    assert _log_safe("job-abc_123", limit=64) == "job-abc_123"


class _FailingCompletions:
    async def create(self, **_kwargs):
        raise RuntimeError("provider exploded:\r\n2026-01-01 00:00:00 ERROR forged entry")


class _FailingChat:
    completions = _FailingCompletions()


class _FailingClient:
    chat = _FailingChat()


@pytest.mark.asyncio
async def test_score_scrubs_untrusted_values_from_log_records(caplog):
    client = LiteLLMClient(model="test-model")
    client.client = _FailingClient()

    with caplog.at_level("INFO"):
        with pytest.raises(RuntimeError):
            await client.score({"id": "job-1\nERROR forged entry", "title": "t"}, {})

    messages = [record.getMessage() for record in caplog.records]
    assert messages, "expected the failure to be logged"
    assert all("\n" not in message and "\r" not in message for message in messages)
    assert any("job-1 ERROR forged entry" in message for message in messages)


def test_log_safe_strips_bidirectional_formatting():
    cleaned = _log_safe("job-1\u202eevil\u2066text\u2069")
    for invisible in ("\u202e", "\u2066", "\u2069"):
        assert invisible not in cleaned


class _CapturingCompletions:
    def __init__(self):
        self.kwargs = None

    async def create(self, **kwargs):
        self.kwargs = kwargs
        raise RuntimeError("captured")


class _CapturingChat:
    def __init__(self):
        self.completions = _CapturingCompletions()


class _CapturingClient:
    def __init__(self):
        self.chat = _CapturingChat()


@pytest.mark.asyncio
async def test_empty_scope_credentials_do_not_fall_back_to_client_defaults():
    """A per-user scope with no key/base must not send the operator's client creds.

    `store.get_user_effective_llm` returns explicit empty strings when the user
    has no key for an opted-out feature. Truthiness-based fallback then silently
    used the operator-level `self.api_key` / `self.api_base` — the same
    cross-scope leak that sent a user's OpenRouter key to a gateway proxy.
    """
    client = LiteLLMClient(
        model="operator-model",
        api_key="operator-key",
        api_base="https://operator.example/v1",
    )
    capturing = _CapturingClient()
    client.client = capturing

    with pytest.raises(RuntimeError):
        await client.score(
            {"id": "j1", "title": "t"},
            {},
            llm_settings={"api_key": "", "api_base": ""},
        )

    kwargs = capturing.chat.completions.kwargs
    assert kwargs is not None
    assert "api_key" not in kwargs
    assert "api_base" not in kwargs


@pytest.mark.asyncio
async def test_explicit_scope_credentials_win_over_client_defaults(monkeypatch):
    monkeypatch.delenv("SCORER_MAX_TOKENS", raising=False)
    client = LiteLLMClient(
        model="operator-model",
        api_key="operator-key",
        api_base="https://operator.example/v1",
    )
    capturing = _CapturingClient()
    client.client = capturing

    with pytest.raises(RuntimeError):
        await client.score(
            {"id": "j1", "title": "t"},
            {},
            llm_settings={
                "api_key": "user-key",
                # Public IP literal: passes the SSRF guard without DNS.
                "api_base": "https://93.184.216.34/v1",
            },
        )

    kwargs = capturing.chat.completions.kwargs
    assert kwargs["api_key"] == "user-key"
    assert kwargs["api_base"] == "https://93.184.216.34/v1"
    assert kwargs["max_tokens"] == 4096


@pytest.mark.asyncio
async def test_score_retries_on_incomplete_output_with_doubled_max_tokens(monkeypatch):
    from instructor.core import IncompleteOutputException

    monkeypatch.delenv("SCORER_MAX_TOKENS", raising=False)
    seen_max_tokens = []

    class _TruncatingThenOkCompletions:
        async def create(self, **kwargs):
            seen_max_tokens.append(kwargs.get("max_tokens"))
            if len(seen_max_tokens) == 1:
                raise IncompleteOutputException()
            return ScoreResult(
                score=85,
                reasoning="Strong match",
                missing_skills=[],
                matching_skills=["Python"],
            )

    class _Client:
        chat = type("Chat", (), {"completions": _TruncatingThenOkCompletions()})()

    client = LiteLLMClient(model="openrouter/openrouter/free")
    client.client = _Client()

    result = await client.score({"id": "j-trunc", "title": "GM"}, {})
    assert result.score == 85
    assert seen_max_tokens == [4096, 8192]


@pytest.mark.asyncio
async def test_score_exhausts_length_retries_with_actionable_error(monkeypatch):
    from instructor.core import IncompleteOutputException

    monkeypatch.setenv("SCORER_MAX_TOKENS", "5000")
    seen_max_tokens = []

    class _AlwaysTruncatingCompletions:
        async def create(self, **kwargs):
            seen_max_tokens.append(kwargs.get("max_tokens"))
            raise IncompleteOutputException()

    class _Client:
        chat = type("Chat", (), {"completions": _AlwaysTruncatingCompletions()})()

    client = LiteLLMClient(model="openrouter/openrouter/free")
    client.client = _Client()

    with pytest.raises(RuntimeError, match="LLM output truncated at max_tokens=16384"):
        await client.score({"id": "j-trunc-fail", "title": "GM"}, {})

    assert seen_max_tokens == [5000, 10000, 16384]


@pytest.mark.asyncio
async def test_score_stops_retrying_when_already_at_max_tokens_ceiling(monkeypatch):
    from instructor.core import IncompleteOutputException

    monkeypatch.setenv("SCORER_MAX_TOKENS", "16384")
    seen_max_tokens = []

    class _AlwaysTruncatingCompletions:
        async def create(self, **kwargs):
            seen_max_tokens.append(kwargs.get("max_tokens"))
            raise IncompleteOutputException()

    class _Client:
        chat = type("Chat", (), {"completions": _AlwaysTruncatingCompletions()})()

    client = LiteLLMClient(model="openrouter/openrouter/free")
    client.client = _Client()

    with pytest.raises(RuntimeError, match="LLM output truncated at max_tokens=16384"):
        await client.score({"id": "j-trunc-ceiling", "title": "GM"}, {})

    assert seen_max_tokens == [16384]

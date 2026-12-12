import pytest
from resume_ops_api.scoring.config import ScorerConfig, load_config


def test_load_config_defaults(monkeypatch):
    """Defaults use the same database and artifacts as ingest."""

    monkeypatch.delenv("SCORER_MODEL", raising=False)
    monkeypatch.delenv("SCORER_PROVIDER", raising=False)
    monkeypatch.delenv("SCORER_THRESHOLD", raising=False)
    monkeypatch.delenv("DB_PATH", raising=False)
    monkeypatch.delenv("ARTIFACTS_DIR", raising=False)

    config = load_config()
    assert config.scorer_threshold == 75
    assert config.scorer_model == "gpt-4o-mini"
    assert config.db_path == "./data/jobfoundry.db"
    assert config.artifacts_dir == "./data/artifacts"


def test_load_config_custom_env(monkeypatch):
    """Supported environment overrides are reflected in scorer config."""

    monkeypatch.setenv("SCORER_MODEL", "claude-3-5-sonnet-20241022")
    monkeypatch.setenv("SCORER_PROVIDER", "anthropic")
    monkeypatch.setenv("SCORER_THRESHOLD", "80")
    monkeypatch.setenv("DB_PATH", "/tmp/custom.db")
    monkeypatch.setenv("ARTIFACTS_DIR", "/tmp/artifacts")

    config = load_config()
    assert config.scorer_model == "claude-3-5-sonnet-20241022"
    assert config.scorer_provider == "anthropic"
    assert config.scorer_threshold == 80
    assert config.db_path == "/tmp/custom.db"
    assert config.artifacts_dir == "/tmp/artifacts"


def test_invalid_threshold_raises(monkeypatch):
    monkeypatch.setenv("SCORER_THRESHOLD", "120")
    with pytest.raises(ValueError, match="Threshold must be between 0 and 100"):
        load_config()

    monkeypatch.setenv("SCORER_THRESHOLD", "-5")
    with pytest.raises(ValueError, match="Threshold must be between 0 and 100"):
        load_config()

    monkeypatch.setenv("SCORER_THRESHOLD", "not_a_number")
    with pytest.raises(ValueError):
        load_config()

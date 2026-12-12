import math
import os
from dataclasses import dataclass


DEFAULT_TAILOR_TIMEOUT_SECONDS = 900.0


@dataclass
class ScorerConfig:
    """Runtime configuration for the scoring service and its worker."""

    scorer_model: str = "gpt-4o-mini"
    scorer_provider: str | None = None
    scorer_api_key: str | None = None
    scorer_api_base: str | None = None
    scorer_threshold: int = 75
    db_path: str = "./data/jobfoundry.db"
    artifacts_dir: str = "./data/artifacts"
    worker_enabled: bool = True
    worker_poll_interval_seconds: float = 10.0
    tailor_timeout_seconds: float = DEFAULT_TAILOR_TIMEOUT_SECONDS


def _resolve_db_path() -> str:
    path = os.getenv("DB_PATH", "").strip()
    return path or ("/data/jobfoundry.db" if os.path.exists("/data") else "./data/jobfoundry.db")


def _resolve_artifacts_dir() -> str:
    if os.getenv("ARTIFACTS_DIR"):
        return os.getenv("ARTIFACTS_DIR").strip()
    return "/data/artifacts" if os.path.exists("/data") else "./data/artifacts"


def _resolve_tailor_timeout() -> float:
    try:
        value = float(os.getenv("TAILOR_TIMEOUT_SECONDS", DEFAULT_TAILOR_TIMEOUT_SECONDS))
    except ValueError:
        return DEFAULT_TAILOR_TIMEOUT_SECONDS
    return value if math.isfinite(value) and value > 0 else DEFAULT_TAILOR_TIMEOUT_SECONDS


def load_config() -> ScorerConfig:
    """Load scorer configuration from environment variables."""

    scorer_model = os.getenv("SCORER_MODEL", "gpt-4o-mini")

    scorer_provider = os.getenv("SCORER_PROVIDER")
    raw_threshold = os.getenv("SCORER_THRESHOLD", "75")

    try:
        scorer_threshold = int(raw_threshold)
    except ValueError as e:
        raise ValueError(f"Invalid SCORER_THRESHOLD: {raw_threshold}") from e

    if scorer_threshold < 0 or scorer_threshold > 100:
        raise ValueError(f"Threshold must be between 0 and 100, got: {scorer_threshold}")

    db_path = _resolve_db_path()

    artifacts_dir = _resolve_artifacts_dir()
    scorer_api_key = (
        os.getenv("OPENROUTER_API_KEY")
        or os.getenv("SCORER_API_KEY")
        or os.getenv("OPENAI_API_KEY")
    )
    scorer_api_base = (
        os.getenv("OPENROUTER_API_BASE")
        or os.getenv("SCORER_API_BASE")
        or os.getenv("OPENAI_API_BASE")
    )

    worker_enabled = os.getenv("WORKER_ENABLED", "true").lower() in ("1", "true", "yes")
    raw_poll_interval = os.getenv("WORKER_POLL_INTERVAL_SECONDS", "10")
    try:
        worker_poll_interval_seconds = float(raw_poll_interval)
    except ValueError:
        worker_poll_interval_seconds = 10.0

    tailor_timeout_seconds = _resolve_tailor_timeout()

    return ScorerConfig(
        scorer_model=scorer_model,
        scorer_provider=scorer_provider,
        scorer_api_key=scorer_api_key,
        scorer_api_base=scorer_api_base,
        scorer_threshold=scorer_threshold,
        db_path=db_path,
        artifacts_dir=artifacts_dir,
        worker_enabled=worker_enabled,
        worker_poll_interval_seconds=worker_poll_interval_seconds,
        tailor_timeout_seconds=tailor_timeout_seconds,
    )

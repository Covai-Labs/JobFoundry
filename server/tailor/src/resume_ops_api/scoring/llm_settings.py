from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from resume_ops_api.scoring.store import JobStore


@dataclass(frozen=True)
class _ProviderSettings:
    user: dict[str, str]
    system: dict[str, str]

    def read(self, key: str) -> str | None:
        return self.user.get(key) or self.system.get(key)

    def flag_value(self, key: str) -> str | None:
        # An explicitly disabled user setting overrides the system setting.
        value = self.user.get(key)
        return self.system.get(key) if value is None else value

    def connection_id(self, feature: str, inherit: bool) -> str | None:
        gateway = self.read("gateway_connection_id")
        return gateway if inherit else self.read(f"{feature}_connection_id") or gateway


def _enabled(value: str | None) -> bool:
    return value is None or str(value).lower() in ("true", "1")


def _model(
    settings: _ProviderSettings, feature: str, prefer_feature: bool, fallback: Any
) -> Any:
    feature_key = f"{feature}_model"
    gateway_key = "default_llm_model"
    first, second = (feature_key, gateway_key) if prefer_feature else (gateway_key, feature_key)
    model = settings.read(first) or settings.read(second) or fallback
    if model in ("openrouter/free", "openrouter/auto"):
        return f"openrouter/{model}"
    return model


def get_user_effective_llm(
    store: JobStore,
    user_id: str,
    defaults: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Resolve scoring settings with credentials from the user's own scope."""
    defaults = defaults or {}
    settings = _ProviderSettings(store.get_user_settings(user_id), store.get_system_settings())
    inherit = _enabled(settings.flag_value("scorer_inherit_default"))
    inherit_model = _enabled(settings.flag_value("scorer_inherit_model"))
    model = _model(settings, "scorer", not inherit or not inherit_model, defaults.get("model"))

    conn_id = settings.connection_id("scorer", inherit)
    conn = store.get_connection(conn_id, user_id) if conn_id else None
    gateway_key = settings.user.get("default_llm_api_key") if inherit else None
    connection_key = conn.get("api_key") if conn else None
    api_key = connection_key or gateway_key or settings.user.get("scorer_api_key") or ""

    if conn:
        api_base = conn.get("base_url") or ""
    elif inherit:
        api_base = (
            settings.read("default_llm_api_base")
            or settings.read("scorer_api_base")
            or defaults.get("api_base")
        )
    else:
        # The gateway base might belong to a different provider.
        api_base = settings.read("scorer_api_base") or ""
    return {"model": model, "api_base": api_base, "api_key": api_key, "has_user_key": bool(api_key)}


def _tailor_key(
    user: dict[str, str], inherit: bool, provider_override: bool, fallback: dict[str, Any]
) -> str | None:
    if provider_override:
        return user.get("tailor_api_key") or ""
    fields = ("default_llm_api_key", "tailor_api_key") if inherit else (
        "tailor_api_key", "default_llm_api_key"
    )
    return user.get(fields[0]) or user.get(fields[1]) or user.get("scorer_api_key") or fallback.get("api_key", "")


def _tailor_base(
    settings: _ProviderSettings,
    conn: dict[str, Any] | None,
    provider_override: bool,
    fallback: dict[str, Any],
) -> str:
    if conn:
        return conn.get("base_url") or ""
    if provider_override:
        return settings.read("tailor_api_base") or ""
    return settings.read("default_llm_api_base") or fallback.get("api_base") or ""


def get_user_effective_tailor(
    store: JobStore,
    user_id: str,
    fallback: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Resolve automated tailoring settings without mixing provider credentials."""
    fallback = fallback or {}
    settings = _ProviderSettings(store.get_user_settings(user_id), store.get_system_settings())
    flag = settings.flag_value("tailor_inherit_default")
    inherit = _enabled(flag)
    inherit_model = _enabled(settings.flag_value("tailor_inherit_model"))
    provider_override = (
        not inherit if flag is not None
        else any(settings.user.get(key) for key in ("tailor_model", "tailor_api_base"))
    )
    prefer_model = provider_override or (inherit and not inherit_model)
    model = _model(settings, "tailor", prefer_model, fallback.get("model"))

    conn_id = settings.connection_id("tailor", inherit)
    conn = store.get_connection(conn_id, user_id) if conn_id else None
    connection_key = conn.get("api_key") if conn else None
    api_key = connection_key or _tailor_key(settings.user, inherit, provider_override, fallback)
    has_user_key = bool(
        (conn and api_key)
        or settings.user.get("tailor_api_key")
        or (not provider_override and (
            settings.user.get("default_llm_api_key") or settings.user.get("scorer_api_key")
        ))
    )
    return {
        "model": model,
        "api_base": _tailor_base(settings, conn, provider_override, fallback),
        "api_key": api_key,
        "has_user_tailor_key": has_user_key,
    }

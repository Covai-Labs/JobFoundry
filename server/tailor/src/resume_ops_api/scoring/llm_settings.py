from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from resume_ops_api.scoring.store import JobStore


def get_user_effective_llm(
    store: JobStore,
    user_id: str,
    defaults: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Resolves the LLM settings for a single user's scoring job.

    BYOK policy: model and api_base may fall back to operator system
    settings / instance defaults, but the api_key comes ONLY from the
    user's own user_settings row — a shared platform key is never used.
    """
    defaults = defaults or {}
    user_settings = store.get_user_settings(user_id)
    system = store.get_system_settings()

    inherit_val = user_settings.get("scorer_inherit_default")
    if inherit_val is None:
        inherit_val = system.get("scorer_inherit_default")
    inherit = True if inherit_val is None else str(inherit_val).lower() in ("true", "1")

    inherit_model_val = user_settings.get("scorer_inherit_model")
    if inherit_model_val is None:
        inherit_model_val = system.get("scorer_inherit_model")
    inherit_model = True if inherit_model_val is None else str(inherit_model_val).lower() in ("true", "1")

    def pick(primary_key: str, fallback_key: str | None = None, default: Any = None, force_primary: bool = False) -> Any:
        first_key, second_key = (
            (primary_key, fallback_key)
            if (force_primary or not inherit)
            else (fallback_key, primary_key)
        )
        val = user_settings.get(first_key) or system.get(first_key)
        if val:
            return val
        if second_key:
            val = user_settings.get(second_key) or system.get(second_key)
            if val:
                return val
        return default

    model = pick(
        "scorer_model",
        "default_llm_model",
        defaults.get("model"),
        force_primary=(inherit and not inherit_model),
    )
    if model == "openrouter/free":
        model = "openrouter/openrouter/free"
    elif model == "openrouter/auto":
        model = "openrouter/openrouter/auto"

    # A feature that opts out of the gateway owns its credentials: key, model
    # and base URL. It must never inherit default_llm_api_base or the gateway
    # key, which may belong to a different provider (that mismatch sent an
    # OpenRouter key to a self-hosted LiteLLM proxy and 401'd).
    conn_id = None
    if inherit:
        conn_id = user_settings.get("gateway_connection_id") or system.get("gateway_connection_id")
    else:
        conn_id = (
            user_settings.get("scorer_connection_id")
            or system.get("scorer_connection_id")
            or user_settings.get("gateway_connection_id")
            or system.get("gateway_connection_id")
        )
    conn = store.get_connection(conn_id, user_id) if conn_id else None

    if conn:
        api_base = conn.get("base_url") or ""
        conn_key = conn.get("api_key") or ""
        if conn_key:
            api_key = conn_key
        elif inherit:
            api_key = (
                user_settings.get("default_llm_api_key")
                or user_settings.get("scorer_api_key", "")
            )
        else:
            api_key = user_settings.get("scorer_api_key") or ""
    elif inherit:
        api_base = pick("scorer_api_base", "default_llm_api_base", defaults.get("api_base"))
        api_key = (
            user_settings.get("default_llm_api_key")
            or user_settings.get("scorer_api_key", "")
        )
    else:
        api_base = (
            user_settings.get("scorer_api_base")
            or system.get("scorer_api_base")
            or ""
        )
        api_key = user_settings.get("scorer_api_key") or ""

    return {
        "model": model,
        "api_base": api_base,
        "api_key": api_key,
        "has_user_key": bool(api_key),
    }


def get_user_effective_tailor(
    store: JobStore,
    user_id: str,
    fallback: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Resolves the LLM settings used for a single user's automated tailoring.

    The user's tailor_* settings win; model/api_base may fall back to the
    operator's system settings (as scoring does). The api_key NEVER falls
    back to the operator's shared key — only the user's own tailor key, or
    (for backward compatibility with scorer-only setup) the user's own
    scorer key when the user has NOT overridden the tailor provider.

    When a user configures their own tailor model/api_base (a custom
    provider), the scorer key is NOT forwarded to it — mixing a provider
    key with an unrelated endpoint is exactly what we must avoid. In that
    case the tailor key must be explicit, so a missing one resolves to ""
    and the worker surfaces the setup message instead.
    """
    fallback = fallback or {}
    user_settings = store.get_user_settings(user_id)
    system = store.get_system_settings()

    inherit_val = user_settings.get("tailor_inherit_default")
    if inherit_val is None:
        inherit_val = system.get("tailor_inherit_default")
    inherit = True if inherit_val is None else str(inherit_val).lower() in ("true", "1")

    inherit_model_val = user_settings.get("tailor_inherit_model")
    if inherit_model_val is None:
        inherit_model_val = system.get("tailor_inherit_model")
    inherit_model = True if inherit_model_val is None else str(inherit_model_val).lower() in ("true", "1")

    tailor_key = user_settings.get("tailor_api_key")
    default_key = user_settings.get("default_llm_api_key")
    scorer_key = user_settings.get("scorer_api_key")

    # Provider override logic:
    # If user/system explicitly configured tailor_inherit_default, honor that setting.
    # If no inheritance setting exists (legacy mode), infer override from tailor keys.
    if inherit_val is not None:
        tailor_provider_override = not inherit
    else:
        tailor_provider_override = any(
            user_settings.get(k) for k in ("tailor_model", "tailor_api_base")
        )

    resolved_key = ""
    if tailor_provider_override:
        resolved_key = tailor_key or ""
    elif inherit:
        resolved_key = default_key or tailor_key or scorer_key or fallback.get("api_key", "")
    else:
        resolved_key = tailor_key or default_key or scorer_key or fallback.get("api_key", "")

    def pick(primary_key: str, fallback_key: str | None = None, force_primary: bool = False) -> Any:
        first_key, second_key = (
            (primary_key, fallback_key)
            if (tailor_provider_override or force_primary)
            else (fallback_key, primary_key)
        )
        val = user_settings.get(first_key) or system.get(first_key)
        if val:
            return val
        if second_key:
            val = user_settings.get(second_key) or system.get(second_key)
            if val:
                return val
        return ""

    tailor_model = pick(
        "tailor_model",
        "default_llm_model",
        force_primary=(inherit and not inherit_model),
    ) or fallback.get("model")
    if tailor_model == "openrouter/free":
        tailor_model = "openrouter/openrouter/free"
    elif tailor_model == "openrouter/auto":
        tailor_model = "openrouter/openrouter/auto"

    tailor_conn_id = None
    if inherit:
        tailor_conn_id = user_settings.get("gateway_connection_id") or system.get("gateway_connection_id")
    else:
        tailor_conn_id = (
            user_settings.get("tailor_connection_id")
            or system.get("tailor_connection_id")
            or user_settings.get("gateway_connection_id")
            or system.get("gateway_connection_id")
        )
    conn = store.get_connection(tailor_conn_id, user_id) if tailor_conn_id else None

    if conn:
        resolved_api_base = conn.get("base_url") or ""
        if conn.get("api_key"):
            resolved_key = conn.get("api_key")
    else:
        resolved_api_base = (
            (
                user_settings.get("tailor_api_base")
                or system.get("tailor_api_base")
                or ""
            )
            if tailor_provider_override
            else (
                user_settings.get("default_llm_api_base")
                or system.get("default_llm_api_base")
                or fallback.get("api_base")
                or ""
            )
        )

    return {
        "model": tailor_model,
        "api_base": resolved_api_base,
        "api_key": resolved_key,
        "has_user_tailor_key": bool(
            (conn and resolved_key)
            or tailor_key
            or (not tailor_provider_override and (default_key or scorer_key))
        ),
    }

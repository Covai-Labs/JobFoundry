from __future__ import annotations

import asyncio
import json
import os
import shutil
from pathlib import Path

from resume_ops_api.core.exceptions import AppError


# Single-page PDFs (the default) are rendered with `cvnt export --single-page`.
# Multi-page PDFs (when `meta.multiPage` is truthy or `meta.singlePage` is
# explicitly false) are rendered with `cvnt export` (without `--single-page`).
#
# `cvnt` is pure ESM, and Node.js ignores NODE_PATH for `import()`, so a
# theme installed only under these directories would fail to load by bare
# name. Resolve such themes to an absolute file URL instead; anything else
# is passed through for normal node_modules resolution (global install or
# the packaged node-tools bundle).
#
# The first search path follows DATA_DIR, which every runtime defines:
# Docker Compose sets DATA_DIR=/data, the AppImage launcher exports $DATA_DIR
# (~/.local/share/jobfoundry), and the Windows launcher uses
# %LOCALAPPDATA%\JobFoundry. An unset DATA_DIR keeps the historical /data
# default so existing deployments behave exactly as before.
def _default_theme_search_paths() -> tuple[Path, ...]:
    data_dir = os.environ.get("DATA_DIR", "/data")
    return (
        Path(data_dir) / "themes" / "node_modules",
        Path.home() / ".npm-global" / "lib" / "node_modules",
    )


USER_THEME_PATHS = _default_theme_search_paths()


def _resolve_theme_spec(theme: str, search_paths: tuple[Path, ...] | None = None) -> str:
    if search_paths is None:
        search_paths = _default_theme_search_paths()
    for base in search_paths:
        package_json = base / theme / "package.json"
        if not package_json.is_file():
            continue
        try:
            manifest = json.loads(package_json.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(manifest, dict):
            continue
        entry = _package_entry_point(base / theme, manifest)
        if entry is not None:
            return entry.as_uri()
        # The package is installed but exposes no loadable entry point.
        # Fail here with the theme name and location instead of passing a
        # bare name that `resumed` will reject with a cryptic error.
        raise AppError(
            f"Theme '{theme}' is installed at {base / theme} but has no loadable "
            "entry point (no usable exports, main, or index.js).",
            code="theme_unresolvable",
            status_code=500,
        )
    return theme


# Node export maps can nest condition names, e.g.
# {".": {"import": {"types": "...", "default": "./esm/theme.js"}}}.
# Node matches conditions in manifest key order against the runtime's active
# set, so do the same: iterate in definition order and select the first
# condition active when `resumed` loads the theme through ESM `import()`.
# "types" is never active at runtime (declarations only); "require" targets
# CJS, which import() can still load via interop, so it is stashed as a
# fallback rather than a match. Conditions we cannot evaluate (browser,
# development, ...) are skipped instead of guessed at.
_ACTIVE_CONDITIONS = frozenset({"node", "import", "default"})

# Conditions that never point at loadable JS: "types" resolves to .d.ts
# declarations, so it must not be selected as an entry point.
_SKIP_CONDITIONS = frozenset({"types"})


def _select_export_target(node: object) -> str | None:
    if isinstance(node, str):
        return node if node.startswith(".") else None
    if isinstance(node, (list, tuple)):
        for item in node:
            target = _select_export_target(item)
            if target is not None:
                return target
        return None
    if isinstance(node, dict):
        require_fallback: str | None = None
        for key, value in node.items():
            if key in _SKIP_CONDITIONS or key.startswith("."):
                continue
            if key == "require":
                if require_fallback is None:
                    require_fallback = _select_export_target(value)
                continue
            if key not in _ACTIVE_CONDITIONS:
                continue
            target = _select_export_target(value)
            if target is not None:
                return target
        return require_fallback
    return None


def _package_entry_point(package_dir: Path, manifest: dict) -> Path | None:
    # When `exports` is present it encapsulates the package: `main` is
    # ignored and null targets block access. Only fall back to the legacy
    # entry points when `exports` is absent entirely.
    exports = manifest.get("exports")
    if exports is None:
        if isinstance(manifest.get("main"), str):
            candidate = manifest["main"]
        else:
            candidate = None
        if candidate is None:
            index_js = package_dir / "index.js"
            return index_js if index_js.is_file() else None
        entry = (package_dir / candidate).resolve()
        return entry if entry.is_file() else None
    candidate: str | None = None
    if isinstance(exports, (str, list)):
        candidate = _select_export_target(exports)
    elif isinstance(exports, dict):
        dot = exports.get(".")
        candidate = _select_export_target(dot) if dot is not None else _select_export_target(exports)
    if candidate is None:
        return None
    entry = (package_dir / candidate).resolve()
    return entry if entry.is_file() else None


class ResumeRenderer:
    def __init__(
        self,
        cvnt_binary: str = "cvnt",
        theme_search_paths: tuple[Path, ...] | None = None,
    ) -> None:
        self.cvnt_binary = cvnt_binary
        # Resolved lazily so a DATA_DIR set after import (e.g. by the
        # packaged launchers) is still honoured.
        self.theme_search_paths = (
            theme_search_paths if theme_search_paths is not None else _default_theme_search_paths()
        )

    def _resolve_binary(self, name: str | None = None) -> str:
        # If binary is just a name, try to find it in PATH
        # including common local npm paths if not found
        target = name or self.cvnt_binary
        resolved = shutil.which(target)
        if resolved:
            return resolved

        # Check common local npm path if not in system path
        local_npm = Path.home() / ".npm-global" / "bin" / target
        if local_npm.exists():
            return str(local_npm)

        return target

    async def render(self, *, resume: dict, theme: str, output_dir: Path) -> Path:
        meta = resume.get("meta") if isinstance(resume.get("meta"), dict) else {}
        is_multi_page = bool(meta.get("multiPage", False) or (meta.get("singlePage") is False))
        cvnt_js = os.environ.get("JOBFOUNDRY_CVNT_JS")
        # The Windows package can run bundled Node directly. Running the npm
        # .cmd shim through the system command interpreter fails under MSIX.
        binary = self._resolve_binary("node.exe" if cvnt_js else self.cvnt_binary)
        command = [binary, cvnt_js] if cvnt_js else [binary]
        output_dir.mkdir(parents=True, exist_ok=True)
        input_path = output_dir / "resume.json"
        pdf_path = output_dir / "output.pdf"
        input_path.write_text(json.dumps(resume, ensure_ascii=True, indent=2), encoding="utf-8")

        env = os.environ.copy()
        extra_paths = [str(p) for p in _default_theme_search_paths()]
        existing_node_path = env.get("NODE_PATH", "")
        paths = [p for p in extra_paths + existing_node_path.split(":") if p]
        env["NODE_PATH"] = ":".join(dict.fromkeys(paths))

        # `cvnt` loads themes via ESM `import()`, which ignores NODE_PATH,
        # so user-installed themes resolve to a file URL.
        theme_spec = _resolve_theme_spec(theme, self.theme_search_paths)
        argv = [
            *command,
            "export",
            str(input_path),
            "-o",
            str(pdf_path),
            "--theme",
            theme_spec,
        ]
        if not is_multi_page:
            argv.append("--single-page")
        argv.extend(
            [
                "--puppeteer-arg=--no-sandbox",
                "--puppeteer-arg=--disable-setuid-sandbox",
            ]
        )

        try:
            process = await asyncio.create_subprocess_exec(
                *argv,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=env,
            )
        except FileNotFoundError as exc:
            # A theme whose toolchain is not installed would otherwise surface
            # as an unhandled 500 rather than a named failure.
            raise AppError(
                f"Render binary '{binary}' is not installed, so theme '{theme}' cannot be rendered.",
                code="renderer_unavailable",
                status_code=500,
                details={"theme": theme, "binary": binary},
            ) from exc
        try:
            _, stderr = await process.communicate()
        except asyncio.CancelledError:
            if process.returncode is None:
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
                await process.wait()
            raise
        if process.returncode != 0:
            raise AppError(
                "PDF rendering failed.",
                code="render_failed",
                status_code=500,
                details={"stderr": stderr.decode("utf-8", errors="ignore")},
            )
        header = pdf_path.read_bytes()[:5]
        if header != b"%PDF-":
            raise AppError(
                "Renderer output was not a valid PDF.",
                code="invalid_pdf_output",
                status_code=500,
                details={"output_path": str(pdf_path)},
            )
        return pdf_path

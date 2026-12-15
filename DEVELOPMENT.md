# Development Guide

This guide covers setting up, running, and testing JobFoundry locally for development.

---

## Project Structure

```
JobFoundry/
├── extension/            # WXT MV3 browser extension (Chrome + Firefox)
│   ├── src/background/   # Service worker: scan, relay, safe-url
│   │   └── providers/    # 42+ ATS/job-board adapters
│   ├── src/content/      # In-page extractors (LinkedIn, Indeed, Glassdoor …)
│   ├── src/entrypoints/  # Popup, options, sidepanel, dashboard
│   └── test/             # node:test suites
├── server/
│   ├── ingest/           # Fastify REST API, SQLite, auth, dedup  (:8080)
│   ├── tailor/           # Fit scoring, LangGraph tailoring + PDF export    (:8081, loopback)
│   └── web/              # Vite + React 19 SPA (Kanban, feed, resume manager)
├── site/                 # Astro marketing/docs site
├── packaging/            # Docker (default), AppImage, MSIX, Homebrew builders
├── scripts/              # Healthcheck, metadata checks, misc utilities
├── test/                 # Multi-service E2E tests
├── compose.yaml          # Full-stack container orchestration
├── supervisord.conf      # In-container process supervision
└── install.sh            # One-command installer
```

Design docs: [ARCHITECTURE.md](ARCHITECTURE.md) · [.agents/AGENTS.md](.agents/AGENTS.md)

---

## Prerequisites

| Tool             | Version                                        |
| :--------------- | :--------------------------------------------- |
| Node.js          | v26+                                           |
| Python           | 3.12+                                          |
| uv               | Latest ([install](https://docs.astral.sh/uv/)) |
| Docker or Podman | Optional (for containerized runs)              |

---

## Running Services Locally

### Recommended: Docker / Podman

The fastest way to run the full stack:

```bash
docker compose up -d   # or: podman compose up -d
```

Dashboard available at `http://localhost:8080`.

---

### Running Services Individually

#### 1. Ingest Server (`server/ingest`)

Handles job ingestion, deduplication, authentication, and artifact serving.

```bash
export DB_PATH="$PWD/data/jobfoundry.db" ARTIFACTS_DIR="$PWD/data/artifacts"
npm --workspace=server/ingest run dev
# → http://localhost:8080
```

#### 2. Python Worker (`server/tailor`)

One process scores jobs and runs the LangGraph tailoring pipeline and PDF exporter. Use the same absolute paths for the database and artifact directory in both terminals.

```bash
export DB_PATH="$PWD/data/jobfoundry.db" ARTIFACTS_DIR="$PWD/data/artifacts"
export DATA_DIR="$PWD/data" HOST=127.0.0.1
uv sync --project server/tailor --dev
uv run --project server/tailor python -m resume_ops_api
# → http://localhost:8081
```

#### 3. Web Dashboard (`server/web`)

React 19 SPA with Vite.

```bash
cd server/web
npm install
npm run dev
# → http://localhost:5173
```

#### 5. Browser Extension (`extension`)

Built with [WXT](https://wxt.dev/) for Manifest V3.

```bash
cd extension
npm install

npm run dev            # Chrome dev mode with hot reload
npm run build          # Production build → .output/chrome-mv3/
npm run build:firefox  # Firefox build   → .output/firefox-mv3/
```

Load unpacked:

- **Chrome:** `chrome://extensions/` → Load unpacked → `.output/chrome-mv3/`
- **Firefox:** `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `.output/firefox-mv3/manifest.json`

---

## Running Tests

```bash
# Full monorepo: E2E + metadata assertions
npm test

# Extension unit + extractor tests
npm --workspace=extension test

# Ingest server API + migration tests
npm --workspace=server/ingest test

# Web dashboard unit tests
npm --workspace=server/web test

# Python worker tests
(cd server/tailor && uv run pytest)
```

---

## Application review and autofill

Use **Open Posting** in the dashboard to open the employer site in a normal tab.
Go to the application form on Greenhouse, Lever or Ashby. Click the JobFoundry
toolbar icon and expand **Review an application**. The same controls are available
in the sidebar if you want the review to stay open while you edit the form. Search for a tracked role, select it and click **Review current tab**.
You can also review without selecting a role. Run the review again after edits,
navigation or a new form step. This snapshot reports field status without filling,
uploading or submitting anything. Login and CAPTCHA prompts require manual action.

When the selected posting matches and has not been marked applied, choose
**Preview autofill**. Check the suggested contact details from your active résumé.
Select only the values you want to share. If a résumé upload is available,
**Download this PDF** lets you inspect the exact job artifact before you opt in
to attaching it. The displayed version is the first 12 characters of its SHA-256
digest. PDFs larger than 10 MiB require manual upload.

Click **Fill selected fields** to write the approved values to the live form.
The employer may receive these changes immediately. Verify the result yourself
and handle repeated entries, declarations, sensitive questions, custom widgets
and submission manually. The extension checks the local file input only. It
cannot confirm that the employer has finished processing an upload.

### Screening answers

For a matching tracked job, expand **Screening answers** in the popup or sidebar.
The editor supports unique, empty experience-related text areas on the same
three portals. Handle eligibility, pay, consent, truncated or repeated questions
and other unsupported controls directly on the employer site.

Write an answer manually or choose **Draft with Copilot** for one question.
The dashboard verifies job ownership and posting URL. Its configured Copilot
provider receives the question, title, company and up to 32 work or project
highlights from the active résumé. Only exact excerpts selected by valid IDs
can become a draft. Missing evidence, model warnings and errors leave the
answer manual. Check relevance and edit the draft before ticking the approval
box. Edits clear approval. **Insert checked answers** rechecks the form and
leaves submission to you.

Drafts last for this review only. **Save for reuse** explicitly stores an
answer in this browser's extension storage, scoped to the dashboard URL and
API key. Key rotation starts a separate library. **Load saved answer** requires
the same question after case and whitespace normalization. Use **Saved screening
answers** to edit or delete entries, including when the original job is closed.

The extension mirrors selected career-ops Apply modules and tests under
`extension/src/background/vendored/apply/`. Update the allowlist in
`extension/scripts/vendor-apply.mjs` and keep browser adaptations in
`extension/src/content/apply/`. Use a clean upstream Git checkout. Set `CAREER_OPS_GIT` to the absolute Git executable path for nonstandard installations. The normal
career-ops sync includes Apply. To update just this mirror, run

```bash
npm run sync:career-ops -- --apply-only --from ../Scratch/career-ops
npm run sync:career-ops:check -- --apply-only --from ../Scratch/career-ops
npm --workspace=extension test
```

Review changes to the recorded revision and file inventory in `upstream.json`.
New modules stay excluded until explicitly selected. In particular,
`greenhouse.ts` uses direct fetch with automatic redirects. Any schema requests
need to go through the extension's safe networking layer.

The upstream label and required-field tests use local Chrome and can skip when it is unavailable.
To test the bundled content script against an intercepted form fixture, run

```bash
npx playwright-core install chromium
npm --workspace=extension run test:apply:browser
```

Set `CHROMIUM_PATH` to use an existing extension-capable Chromium executable.
Playwright runs only in development. The content script responds to the internal
`content:inspectApplicationForm` message and returns field metadata without answers.

## Code Quality

Always run before committing:

```bash
npm run lint           # ESLint (flat config)
npm run format:check   # Prettier check
npm run format         # Auto-format
```

---

## Marketing Site (`site/`)

The docs and marketing site is built with [Astro](https://astro.build):

```bash
cd site
npm run dev    # → http://localhost:4321
npm run build  # → site/dist/
```

---

## Settings & Configuration Precedence

JobFoundry splits configuration into two tiers:

1. **Infrastructure & Boot Config (`.env` / environment variables)**: Paths, ports, security, and process-level flags (`PORT`, `HOST`, `DB_PATH`, `DATA_DIR`, `ARTIFACTS_DIR`, `TRUST_PROXY`, `REGISTRATION_MODE`, `API_KEYS`, `ALLOWED_LLM_BASES`, `LOG_LEVEL`) are read from `process.env` at startup.
2. **Application & LLM Settings (SQLite `system_settings` / `user_settings`)**: Models, API keys, thresholds, worker polling, prompts, and observability settings live in SQLite as the single source of truth.
   - **First-boot env seed**: On database migration (`migrate()`), non-empty environment variables seed `system_settings` via `INSERT OR IGNORE` without overwriting existing DB rows, and seeded keys are tracked in `_env_seeded_keys` so clearing a setting in the UI is not reverted on restart.
   - **Precedence**: `user_settings` (per-user BYOK) → `system_settings` (DB row, seeded from `.env` on first boot) → code default.
   - **Runtime updates**: Edits in the UI take effect immediately without restarting the Node API or Python worker.

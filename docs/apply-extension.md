# Browser Extension Application Assistant

The JobFoundry browser extension assists candidates with inspecting, filling, and recording job applications directly in their active browser tab while keeping CAPTCHAs, legal/eligibility declarations, and final submission strictly in the candidate's hands.

## Portal Coverage

| Portal | Host Patterns | Form Inspection & Autofill | Local Submission Detection | Manual Fallback |
| --- | --- | --- | --- | --- |
| **Greenhouse** | `boards.greenhouse.io`, `job-boards.greenhouse.io`, `boards.eu.greenhouse.io`, `job-boards.eu.greenhouse.io`, `/embed/job_app` | Supported (`apply.content.ts`, `extract.ts`, `fill.ts`) | Supported (`/confirmation`, `/thank_you`, `confirmation=true`, `#application_confirmation` + confirmation text) | Always available |
| **Lever** | `jobs.lever.co`, `jobs.eu.lever.co` | Supported (`apply.content.ts`, `extract.ts`, `fill.ts`) | Supported (`/thanks`, `/confirmation`, `.application-confirmation`, `[data-qa="confirmation"]` + confirmation text) | Always available |
| **Ashby** | `jobs.ashbyhq.com` | Supported (`apply.content.ts`, `extract.ts`, `fill.ts`) | Supported (confirmation heading/text with no open form or validation errors) | Always available |
| **Other / External Portals** | Any other HTTPS employer site | Not auto-inspected | Classifies as `ambiguous` | Supported via **Confirm submission** panel |

## Guardrails & Manual Fallback

- **No unattended submission**: `submit-guard.mjs` prevents autofill from targeting submit controls.
- **No click/navigation false positives**: A submit click, URL navigation, or filled form alone never marks a job `applied`. Visible validation errors block confirmation.
- **Manual confirmation & corrections**: Candidates can always record applications submitted outside the extension, attach/edit CV version and manual answer snapshots (distinguishing `submitted` vs `draft` answers), schedule follow-up reminders, and update existing tracker records via `GET/POST/PATCH /api/v1/jobs/:id/application`.

## Verification

- Unit tests: `npm --workspace=extension test` (includes `apply-review`, `apply-plan`, `apply-screening`, `apply-client`, `apply-submission`, and vendored `apply` library suites).
- Browser harness: `npm --workspace=extension run test:apply:browser` (runs Playwright against the built extension with Greenhouse, Lever, and Ashby fixtures).

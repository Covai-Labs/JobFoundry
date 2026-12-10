<div align="center">

# JobFoundry

**Search job boards. See which roles fit you best. Tailor honest resumes.**

JobFoundry searches major job boards and captures listings across 42+ ATS platforms and boards as you browse, removes duplicates, scores each role 0–100 against your resume, and generates truthful tailored PDFs. Track everything, 100% on your machine.

[![Website](https://img.shields.io/badge/Website-jobfoundry.covai.org-blueviolet)](https://jobfoundry.covai.org/)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Covai-Labs/JobFoundry)](https://github.com/Covai-Labs/JobFoundry/releases)
[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/kacfnebbiekbofdkgfpgmdcncgohhonm?label=Chrome%20Web%20Store)](https://chromewebstore.google.com/detail/jobfoundry/kacfnebbiekbofdkgfpgmdcncgohhonm)
[![Firefox Add-ons](https://img.shields.io/amo/v/jobfoundry?label=Firefox%20Add-ons)](https://addons.mozilla.org/en-US/firefox/addon/jobfoundry/)
[![Edge Add-ons](https://img.shields.io/badge/Edge_Add--ons-Install-0B7BE0?logo=microsoftedge&logoColor=white)](https://microsoftedge.microsoft.com/addons/detail/ldnjhehiegnljjlmajlipldlhdkadnpe)

[Get Started](#get-started) · [Why This Exists](#why-this-exists) · [How It Works](#how-it-works) · [Features](#features) · [Contributing](#contributing)

</div>

> [!TIP]
> **⭐ If this helps your job search, star the repo!** It costs two seconds and helps other job seekers find it.

---

<p align="center">
  <a href="https://youtu.be/tcZ-kSHtYfo">
    <img src="site/public/images/jobfoundry-demo.gif" alt="JobFoundry Overview: Extension, Job Feed, Fit Scoring, Pipeline Funnel, and Local AI" width="800" />
  </a>
  <br />
  <em>🎬 <a href="https://youtu.be/tcZ-kSHtYfo">Click to watch the installation &amp; configuration guide on YouTube</a></em>
</p>

---

## Why This Exists

I built JobFoundry because I was broke, exhausted, and job hunting in a brutal tech market.

Every tool I tried wanted a \$30/month subscription, tried to lock me into their cloud, or burned expensive AI tokens just to read job descriptions, only to hallucinate fake skills, made-up metrics, and invented employers onto my resume. I couldn't afford the subscriptions. I refused to send recruiters fabricated lies.

So I started building my own tools to survive. What began as a small experiment in honest resume tailoring grew into the full pipeline: capture listings straight from the browser, collapse cross-posted duplicates, score how well each job actually fits, and generate truthful resumes under strict schema constraints.

It worked. I stayed selective, letting fit scores filter out noise and only applying to genuinely high-fit roles, and ended up receiving multiple job offers.

I took a pause to polish this and open-source it under AGPL-3.0. If the tool that got me through the hardest stretch of my life can help even one other person going through the same struggle, it'll have been worth it.

> Mass-apply automation is flooding the market: it buries strong candidates and overwhelms hiring teams. JobFoundry bets the other way: **fewer, better, honest applications**.

---

## How It Works

```
Search or browse  →  Extension captures  →  Dedup + Score  →  Tailor + Track
  (42+ boards)        (your session,         (local AI,        (truthful resume,
                       zero cost)             fit 0–100)        Kanban + MCP)
```

1. **Run the app.** One command, your local dashboard is ready.
2. **Search & capture.** Run multi-board searches or browse job sites normally; listings flow into your dashboard automatically.
3. **Review fit scores.** See 0–100 match scores with strengths and skill gaps, then generate tailored PDF + ATS-ready resumes for the roles worth your time.
4. **Apply & track.** Manage every stage on your Kanban board, or query your pipeline from Claude Desktop / Cursor via MCP.

---

## Features

### 🔎 Multi-Board Search & Browser Capture

Search major job boards at once, or browse LinkedIn, Indeed, Greenhouse, Lever, Workday, Ashby, and 42+ supported boards and ATS platforms while the extension captures listings silently. No copy-pasting, and no server scraping: requests run from your own logged-in browser session, so boards that require sign-in still work.

### 🧹 Automatic Dedup

The same job cross-posted on 5 boards? You see it once. Duplicate detection runs automatically so you spend time on jobs, not noise.

### 🎯 AI Fit Scoring

Every job gets a 0–100 fit score with strengths and gap analysis. Works with **free local models via Ollama**, OpenRouter, OpenAI, or Anthropic: your choice, your keys, on your machine.

### 📄 Truthful Resume Tailoring

Your genuine experience, re-ranked and rephrased to match each job. Never invented employers, skills, or metrics. Outputs a polished PDF (via `jsonresume-theme-folio`) and an ATS-optimized plaintext version.

### 🔌 Built-In MCP Server (Claude Desktop, Cursor & AI Tools)

Connect Claude Desktop, Cursor, or any MCP-compatible assistant directly to your local JobFoundry instance to query saved jobs, filter top fit scores, inspect skill gaps, and manage Kanban stages. See the **[MCP Setup Guide](docs/mcp.md)**.

### 📋 Kanban Tracking & Pipeline Analytics

Track every application from Discovered → Applied → Interview → Offer with conversion analytics. Each job keeps its paired artifacts (tailored resume + score) so you can see exactly what you sent.

### 🔒 100% Private, 100% Free

Everything runs on your machine. SQLite storage. Zero telemetry. Zero tracking. When using local models via Ollama, zero data ever leaves your computer; when using cloud LLMs, only necessary inference prompts are sent to your chosen provider. AGPL-3.0 forever.

---

## Supported Boards

| Category             | Examples                                                      |
| :------------------- | :------------------------------------------------------------ |
| **Modern ATS**       | Greenhouse, Lever, Ashby, Workable, SmartRecruiters, BambooHR |
| **Enterprise ATS**   | Workday, SuccessFactors, Taleo, iCIMS, Jobvite, Phenom        |
| **Major Job Boards** | LinkedIn, Indeed, Glassdoor, ZipRecruiter                     |
| **Niche & Remote**   | Wellfound, We Work Remotely, RemoteOK, Remotive, Hacker News  |
| **Regional & Feeds** | Regional job boards, RSS feeds, and aggregators               |

42+ board and ATS adapters ship with the extension. [Browse a sample](https://jobfoundry.covai.org/docs/providers/) or see the full registry with `npm run gen:provider-index` in the extension workspace. Missing a board? [Request it](https://github.com/Covai-Labs/JobFoundry/issues/new?template=provider_request.yml) or [add one yourself](extension/src/background/vendored/providers/ADDING_A_PROVIDER.md) (most adapters are under 100 lines).

---

<a id="quick-install"></a>

## Get Started

### 1. Run the App

One line, works on Linux, macOS, and Windows (WSL2):

```bash
curl -fsSL https://raw.githubusercontent.com/Covai-Labs/JobFoundry/main/install.sh | bash
```

> Auto-detects Docker or Podman (installing missing prerequisites if needed) and launches the dashboard at `http://localhost:8080`. No `.env` file is required (`.env` is optional for advanced overrides; create your admin account and configure LLM API keys directly in the UI).

Or clone and compose directly:

```bash
git clone https://github.com/Covai-Labs/JobFoundry.git && cd JobFoundry
docker compose up -d   # or: podman compose up -d
```

### 2. Add the Browser Extension

[Chrome / Brave](https://chromewebstore.google.com/detail/jobfoundry/kacfnebbiekbofdkgfpgmdcncgohhonm) · [Firefox](https://addons.mozilla.org/en-US/firefox/addon/jobfoundry/) · [Edge](https://microsoftedge.microsoft.com/addons/detail/ldnjhehiegnljjlmajlipldlhdkadnpe)

### 3. Upload Resume & Browse Jobs

Upload your master resume in the dashboard (`http://localhost:8080`), then browse job sites normally. Captured jobs appear on your Kanban board with instant match scores.

Full walkthrough: **[Quickstart Guide](https://jobfoundry.covai.org/docs/getting-started/)**

---

### Alternative: Linux Desktop App (No Docker)

On x86_64 Linux with glibc 2.39+ (e.g. Ubuntu 24.04+, Fedora 40+, Arch), download the `.AppImage` from [Releases](https://github.com/Covai-Labs/JobFoundry/releases), `chmod +x`, and run. It bundles the full stack, with no container runtime needed. On older distributions or ARM Linux, use Docker or Podman instead.

> Other desktop builds (Windows `.msix` / Microsoft Store, macOS Homebrew) are also available on the [Releases](https://github.com/Covai-Labs/JobFoundry/releases) page (convenience builds — the one-line container install above is recommended).
>
> <a href="https://get.microsoft.com/installer/download/9mtqbbsn2hnj?referrer=appbadge">
>   <img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Get it from Microsoft" width="160" />
> </a>

---

### Self-Hosted Panels & MCP

- Coolify, CapRover, and Dokploy templates are in the **[Self-Hosting Guide](docs/self-hosting.md)**.
- Connect Claude Desktop, Cursor, or any MCP client via the **[MCP Server Guide](docs/mcp.md)**.

---

## Contributing

Contributions welcome, especially new job board adapters (most are under 100 lines). Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [provider guide](extension/src/background/vendored/providers/ADDING_A_PROVIDER.md).

How the pieces fit together: [ARCHITECTURE.md](ARCHITECTURE.md) · [DEVELOPMENT.md](DEVELOPMENT.md)

---

## Supporting This Project

No VCs, no subscriptions, no ads, no data selling. Just one developer trying to help.

- ⭐ **[Star this repo](https://github.com/Covai-Labs/JobFoundry)**: takes 2 seconds, helps others find it.
- 🐛 **[Report bugs or give feedback](https://github.com/Covai-Labs/JobFoundry/issues)**: rough edges exist and every report helps.
- 💖 **[Sponsor on GitHub](https://github.com/sponsors/deadrat-in)**: fund testing infra and ongoing dev time.

---

## License

This software is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)** with an additional **FOSS Linking Exception**.

See [LICENSE](LICENSE) for the full AGPL-3.0 license text and [FOSS-EXCEPTION.md](FOSS-EXCEPTION.md) for exception permissions and commercial licensing details.

---

## Acknowledgements

- Browser ATS provider adapters and parsers vendored from the MIT-licensed [career-ops](https://github.com/career-ops-hq/career-ops) project. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and `extension/scripts/ports/README.md` for license details and browser port notes.
- Job search aggregator adapters adapted from the MIT-licensed [JobSpy](https://github.com/speedyapply/JobSpy) project by Cullen Watson and contributors.
- PDF resume output powered by [JSON Resume](https://jsonresume.org/) and [`jsonresume-theme-folio`](https://github.com/cwonrails/jsonresume-theme-folio).
- Thanks to everyone who filed issues, tested providers, and shared feedback during the beta.

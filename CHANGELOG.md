# Changelog

JobFoundry follows [Semantic Versioning](https://semver.org/). The current
version lives in [`VERSION`](VERSION). This file records user-visible changes
per release; the full commit history is in git.

## [0.17.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.16.0...v0.17.0) (2026-12-23)


### Features

* **apply:** confirm application submission and update job tracker ([#322](https://github.com/Covai-Labs/JobFoundry/issues/322)) ([0316531](https://github.com/Covai-Labs/JobFoundry/commit/0316531e075804cff5c72401b4697a6c90ca49b3))
* **apply:** review screening answers and reuse verified résumé highlights ([#321](https://github.com/Covai-Labs/JobFoundry/issues/321)) ([239c2b4](https://github.com/Covai-Labs/JobFoundry/commit/239c2b4eec7332c101acf18d92cabfdefaa24cf9))
* **extension:** preview and fill approved application fields in the active tab ([#320](https://github.com/Covai-Labs/JobFoundry/issues/320)) ([fce78ce](https://github.com/Covai-Labs/JobFoundry/commit/fce78ce652394c2219df82dce5a3b706c53bf119))
* **extension:** reuse career-ops Apply helpers for on-demand form inspection ([#317](https://github.com/Covai-Labs/JobFoundry/issues/317)) ([e4b1313](https://github.com/Covai-Labs/JobFoundry/commit/e4b1313b4adc11b457e74b8f0185729ccc9212fe))
* **extension:** review applications in the current tab from the popup or sidebar ([#318](https://github.com/Covai-Labs/JobFoundry/issues/318)) ([7d69b29](https://github.com/Covai-Labs/JobFoundry/commit/7d69b296d0e112acdc573d50dec40b5a8c440474))
* **spray:** add LinkedIn, Indeed, IIMJobs, and Hirist portal coverage ([#325](https://github.com/Covai-Labs/JobFoundry/issues/325)) ([d90fd87](https://github.com/Covai-Labs/JobFoundry/commit/d90fd87c3adf6abba235dfe8b0fabf6f5c181ae7))
* **ui:** add feed ingested-date filter and settings profile accordion with URLs ([#327](https://github.com/Covai-Labs/JobFoundry/issues/327)) ([c5f9193](https://github.com/Covai-Labs/JobFoundry/commit/c5f91938ad7aebe60e2af31d45739201c2dec911))


### Bug Fixes

* **ci:** pass MSIX file to Store publisher ([#307](https://github.com/Covai-Labs/JobFoundry/issues/307)) ([607184c](https://github.com/Covai-Labs/JobFoundry/commit/607184cd2dd7a8302c904d96e3bb02e71396e314))
* **worker:** decouple scoring and tailoring loops with hard timeout ([#328](https://github.com/Covai-Labs/JobFoundry/issues/328)) ([a6c5d1f](https://github.com/Covai-Labs/JobFoundry/commit/a6c5d1fb49c78dc2a2e7350e55463af7f1477b16))

## [0.16.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.15.3...v0.16.0) (2026-12-13)


### ⚠ BREAKING CHANGES

* **worker:** Start JobFoundry with a fresh data directory. The standalone resume-ops CLI, database, and callback queue were removed. Keep the previous data directory as a backup. No migration is provided.

### Features

* **worker:** finalize the single-database rollout ([#304](https://github.com/Covai-Labs/JobFoundry/issues/304)) ([e5ea688](https://github.com/Covai-Labs/JobFoundry/commit/e5ea688f356a80a03e06e5299db12a2b60cf8282))


### Bug Fixes

* **deps:** update all dependencies ([#302](https://github.com/Covai-Labs/JobFoundry/issues/302)) ([c2d4095](https://github.com/Covai-Labs/JobFoundry/commit/c2d409533cf5cacc61e9339d1fbdcf6c4a467467))

## [0.15.3](https://github.com/Covai-Labs/JobFoundry/compare/v0.15.2...v0.15.3) (2026-12-12)


### Bug Fixes

* **windows:** render PDFs using bundled Node ([#297](https://github.com/Covai-Labs/JobFoundry/issues/297)) ([cddc0f6](https://github.com/Covai-Labs/JobFoundry/commit/cddc0f60273e00556759f9422e5cfde6d34d78e6))

## [0.15.2](https://github.com/Covai-Labs/JobFoundry/compare/v0.15.1...v0.15.2) (2026-12-12)


### Bug Fixes

* **deps:** update all dependencies ([#292](https://github.com/Covai-Labs/JobFoundry/issues/292)) ([ef0e38d](https://github.com/Covai-Labs/JobFoundry/commit/ef0e38dd71913d532518287451bd124a54bf60b3))
* **windows:** select non-freethreaded python-build-standalone archive ([#291](https://github.com/Covai-Labs/JobFoundry/issues/291)) ([36ab98e](https://github.com/Covai-Labs/JobFoundry/commit/36ab98ecf1f640783598b8f038d5819ddf256378))

## [0.15.1](https://github.com/Covai-Labs/JobFoundry/compare/v0.15.0...v0.15.1) (2026-12-10)


### Bug Fixes

* **deps:** update all dependencies ([#285](https://github.com/Covai-Labs/JobFoundry/issues/285)) ([ea547f8](https://github.com/Covai-Labs/JobFoundry/commit/ea547f89e7717e617fa834bf11e7f85801976758))
* **windows:** align MSIX identity with Microsoft Store Partner Center ([#283](https://github.com/Covai-Labs/JobFoundry/issues/283)) ([698c1ba](https://github.com/Covai-Labs/JobFoundry/commit/698c1ba67272e895d678af858644a8015e00ec5c))
* **windows:** rename MSIX launcher binary to JobFoundryLauncher.exe ([#290](https://github.com/Covai-Labs/JobFoundry/issues/290)) ([7889565](https://github.com/Covai-Labs/JobFoundry/commit/78895658ec1d2696f75367bda1540a383caa5dde))

## [0.15.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.14.1...v0.15.0) (2026-12-08)


### Features

* **discovery:** unify board search & portal scan trigger with run audit trail ([#276](https://github.com/Covai-Labs/JobFoundry/issues/276)) ([b45edfa](https://github.com/Covai-Labs/JobFoundry/commit/b45edfaf32c2b33e2681c373001fee081eda3059))


### Bug Fixes

* **deps:** update all dependencies ([#274](https://github.com/Covai-Labs/JobFoundry/issues/274)) ([9654722](https://github.com/Covai-Labs/JobFoundry/commit/9654722f413908af0345df8e079e37a76e0d8541))
* **scorer:** address review findings on max_tokens ceiling, test isolation, and shared job isolation ([#279](https://github.com/Covai-Labs/JobFoundry/issues/279)) ([c623e44](https://github.com/Covai-Labs/JobFoundry/commit/c623e4459c52237ac6e93814548b1533642e6d4c))
* **scorer:** configure max_tokens and retry truncated LLM outputs ([#278](https://github.com/Covai-Labs/JobFoundry/issues/278)) ([6284bd2](https://github.com/Covai-Labs/JobFoundry/commit/6284bd201f059160af549db396b4f9b4bb13c109))

## [0.14.1](https://github.com/Covai-Labs/JobFoundry/compare/v0.14.0...v0.14.1) (2026-12-07)


### Bug Fixes

* normalize OpenRouter models for LiteLLM, port _ip-guard for MV3, and strip empty resume URLs ([#271](https://github.com/Covai-Labs/JobFoundry/issues/271)) ([a7aada4](https://github.com/Covai-Labs/JobFoundry/commit/a7aada4d8cf25d54496a156d00712ceb7b5a5a4a))

## [0.14.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.13.0...v0.14.0) (2026-12-07)


### Features

* **settings:** add collapsible icon-rail sidebar, full-width layout, and PDF new-tab preview ([#268](https://github.com/Covai-Labs/JobFoundry/issues/268)) ([ccd6359](https://github.com/Covai-Labs/JobFoundry/commit/ccd6359b795a5d1f1e287b56de82c4f6d8b8a7c1))


### Bug Fixes

* **ci:** create OpenForge FRS release directly without non-existent list endpoint ([#265](https://github.com/Covai-Labs/JobFoundry/issues/265)) ([2fb1bb2](https://github.com/Covai-Labs/JobFoundry/commit/2fb1bb294576cc9e5f3cb5b447ef1713f36f90b1))

## [0.13.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.12.1...v0.13.0) (2026-12-05)


### Features

* **tailor:** use cvnt for single-page PDFs, drop folio-concise, bump folio to 2.0.0 ([#261](https://github.com/Covai-Labs/JobFoundry/issues/261)) ([eb9a060](https://github.com/Covai-Labs/JobFoundry/commit/eb9a060450cae0c19160b456fad8868d5a40fef1))


### Bug Fixes

* **ci:** address OpenForge mirror & FRS review findings ([#257](https://github.com/Covai-Labs/JobFoundry/issues/257)) ([ec3d0db](https://github.com/Covai-Labs/JobFoundry/commit/ec3d0db21b48a0f4f7c366941a686e5e884f96ff))
* **deps:** update all dependencies ([#254](https://github.com/Covai-Labs/JobFoundry/issues/254)) ([5dff277](https://github.com/Covai-Labs/JobFoundry/commit/5dff277be977bad64ad1aadf88a42cc6f490cd79))

## [0.12.1](https://github.com/Covai-Labs/JobFoundry/compare/v0.12.0...v0.12.1) (2026-11-30)


### Bug Fixes

* resolve custom connection API key when fetching models ([#252](https://github.com/Covai-Labs/JobFoundry/issues/252)) ([990ced0](https://github.com/Covai-Labs/JobFoundry/commit/990ced02b60a92c2b257fd25f309873a1d3694a1))

## [0.12.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.11.1...v0.12.0) (2026-11-29)


### Features

* **extension:** disable sidebar auto-open, add shortcuts with toasts, fix release zip links ([#249](https://github.com/Covai-Labs/JobFoundry/issues/249)) ([0ac529d](https://github.com/Covai-Labs/JobFoundry/commit/0ac529d082631b8946c276ec0a16504fbaa5dc12))

## [0.11.1](https://github.com/Covai-Labs/JobFoundry/compare/v0.11.0...v0.11.1) (2026-11-27)


### Bug Fixes

* **installer:** remove automatic .env setup from install.sh ([#245](https://github.com/Covai-Labs/JobFoundry/issues/245)) ([e60c9e5](https://github.com/Covai-Labs/JobFoundry/commit/e60c9e54bbc92501b0356854912fddf35b7ec71d))

## [0.11.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.10.1...v0.11.0) (2026-11-26)


### Features

* **employers:** vendor career-ops 43k+ employer boards registry with search API and Tracked Company Boards UI ([#240](https://github.com/Covai-Labs/JobFoundry/issues/240)) ([bf8f537](https://github.com/Covai-Labs/JobFoundry/commit/bf8f537e6f09664b32af490a129dfcab23263df3))
* **observability:** admin-only multi-provider tracing for tailor and scorer ([c3db8cf](https://github.com/Covai-Labs/JobFoundry/commit/c3db8cf8fe79f63eaf2550991a67f689f02ebbe0))
* **observability:** admin-only multi-provider tracing for tailor and scorer ([4395277](https://github.com/Covai-Labs/JobFoundry/commit/439527759bd858e340c80b1a934bb2a87365ac35))
* **pipeline:** add furthest_stage tracking and Sankey funnel visualization ([#242](https://github.com/Covai-Labs/JobFoundry/issues/242)) ([aa7eaa4](https://github.com/Covai-Labs/JobFoundry/commit/aa7eaa42996b676b39a76952eba56c1e9322e68a))
* **resume:** overhaul AI converter UI with review step, drag-and-drop, PDF extraction & theme contrast ([#222](https://github.com/Covai-Labs/JobFoundry/issues/222)) ([35668b9](https://github.com/Covai-Labs/JobFoundry/commit/35668b9192bb5b60179c58a6927a1373ae99cce8))
* **resume:** streamline Master Profile with single unified toolbar and segmented control ([#225](https://github.com/Covai-Labs/JobFoundry/issues/225)) ([9c9559a](https://github.com/Covai-Labs/JobFoundry/commit/9c9559a79c4d3536a0f07c11be90aa88545f16ba))
* **resume:** update JSON Resume schema to latest draft-07 and enhance AI parser with full schema & sanitization ([#219](https://github.com/Covai-Labs/JobFoundry/issues/219)) ([019afa4](https://github.com/Covai-Labs/JobFoundry/commit/019afa4de7819d49514eba2805cecf91b3dc374d))
* **scrapers:** AI-powered role keyword suggestions with review and select modal ([#227](https://github.com/Covai-Labs/JobFoundry/issues/227)) ([550ff3f](https://github.com/Covai-Labs/JobFoundry/commit/550ff3f725a34df7bbc81c1164313acfa7f8ec87))
* **settings:** clean redundant header and add modern floating dirty action bar ([#228](https://github.com/Covai-Labs/JobFoundry/issues/228)) ([29ef035](https://github.com/Covai-Labs/JobFoundry/commit/29ef0350d33ec52119acdc25fa9a5296cfccf957))
* **settings:** declutter profile layout with sub-tabs, dismissible quick setup, and enhanced tooltips ([#223](https://github.com/Covai-Labs/JobFoundry/issues/223)) ([08c27b1](https://github.com/Covai-Labs/JobFoundry/commit/08c27b188f1820ad88d4a571fab4e96fcf4a5738))
* **sync:** prioritize Firefox and Chromium extension badges with tooltips ([#226](https://github.com/Covai-Labs/JobFoundry/issues/226)) ([ef86e7e](https://github.com/Covai-Labs/JobFoundry/commit/ef86e7e78d75eeb36c533329023b64a2fa5997ea))
* **ux:** dashboard job discovery toolbar, live ingestion banner, persistent scan state, and theme fixes ([a2a9d73](https://github.com/Covai-Labs/JobFoundry/commit/a2a9d73ec4a253b7ef77d51e610bb8c6ac07aab8))
* **ux:** dashboard job discovery toolbar, live ingestion banner, persistent scan state, and theme fixes ([91acfaf](https://github.com/Covai-Labs/JobFoundry/commit/91acfaf2d5d6025e23e5ff733818d956305c06b3))
* **vendor:** add role-clarity, jd-similarity, and custom JSON Resume fallback ([#238](https://github.com/Covai-Labs/JobFoundry/issues/238)) ([74e1669](https://github.com/Covai-Labs/JobFoundry/commit/74e16697ff658d95f70e8ffcbd107286d2ca9258))
* **vendor:** vendor career-ops skill-gap, fact-audit, fingerprint-core, and posting-close + JSON Resume adapter ([#237](https://github.com/Covai-Labs/JobFoundry/issues/237)) ([18a1160](https://github.com/Covai-Labs/JobFoundry/commit/18a116008264aef397676e083929dbeb93c0911b))


### Bug Fixes

* **ci,installer:** add linux/arm64 container build and auto-install prerequisites ([#243](https://github.com/Covai-Labs/JobFoundry/issues/243)) ([6b3fb66](https://github.com/Covai-Labs/JobFoundry/commit/6b3fb665acd92dd46a7f70d21869d69b37273c6f))
* **deps:** update all dependencies ([#234](https://github.com/Covai-Labs/JobFoundry/issues/234)) ([98686b2](https://github.com/Covai-Labs/JobFoundry/commit/98686b2c44f7e0f728d36f40c515a73bbd74bbc5))
* **deps:** update all dependencies to v0.2.2 ([#218](https://github.com/Covai-Labs/JobFoundry/issues/218)) ([0cd19e2](https://github.com/Covai-Labs/JobFoundry/commit/0cd19e26ac1d30401d95cf8efbf5b237831584ce))
* **feed:** add server pagination, true total count, and windowed rendering for 10k+ jobs ([69b14e0](https://github.com/Covai-Labs/JobFoundry/commit/69b14e09b9e4f868e32fe61df140040a1c090987))
* **feed:** add server pagination, true total count, and windowed rendering for 10k+ jobs ([683272b](https://github.com/Covai-Labs/JobFoundry/commit/683272b5080eb65ca3d80ab0559e840191968c34))
* **feed:** address PR [#232](https://github.com/Covai-Labs/JobFoundry/issues/232) review feedback and prettier formatting ([0ce142a](https://github.com/Covai-Labs/JobFoundry/commit/0ce142a43d59dd9259136599954ba2ee3ac7fe7f))
* **ingest:** chunk job batches by size/count and raise bodyLimit to prevent 413 NetworkError ([4068ac8](https://github.com/Covai-Labs/JobFoundry/commit/4068ac84370639863a5462f03d8946354fdb503c))
* **search:** port JobSpy v1.5.0 fixes for LinkedIn salary ranges and Naukri city lookup ([#239](https://github.com/Covai-Labs/JobFoundry/issues/239)) ([da0e70a](https://github.com/Covai-Labs/JobFoundry/commit/da0e70ac0f4994c8edf4ea5b54b6078d8b439799))
* **security:** add rate limiting to GET /api/v1/jobs ([3e47907](https://github.com/Covai-Labs/JobFoundry/commit/3e479076270ab3e4183c84025e9f0c869491b585))
* **security:** enforce strict origin verification, sanitize scan state, and prevent concurrent operations ([68a3045](https://github.com/Covai-Labs/JobFoundry/commit/68a304595692266bb04e7c002362bf057351cc35))
* **settings:** separate settings and extension dirty states, add stale scan recovery, and paired origin guard ([52db4b6](https://github.com/Covai-Labs/JobFoundry/commit/52db4b614c6fbbbcc7c543e742ab4fd0bfc2a899))
* **ui:** make auth views and role suggestions theme-aware and establish AI agent UI guidelines ([#229](https://github.com/Covai-Labs/JobFoundry/issues/229)) ([c237a52](https://github.com/Covai-Labs/JobFoundry/commit/c237a52dcd177d23915dac12fd00d12dc32cad6b))
* **web:** proxy API to 127.0.0.1 to prevent IPv6 localhost connection drop ([e1417e6](https://github.com/Covai-Labs/JobFoundry/commit/e1417e6ca37a365fdffc779c08c2bbdb9892f02c))
* **web:** reset loadingMore on refresh and adjust nextOffset on delete ([e40ed1c](https://github.com/Covai-Labs/JobFoundry/commit/e40ed1ccc1d76a6ec02aee4b3a9a50178a28f678))

## [0.10.1](https://github.com/Covai-Labs/JobFoundry/compare/v0.10.0...v0.10.1) (2026-11-22)


### Bug Fixes

* **deps:** update all dependencies ([#215](https://github.com/Covai-Labs/JobFoundry/issues/215)) ([8c371d9](https://github.com/Covai-Labs/JobFoundry/commit/8c371d9d84dd06a6fae3113017469886af5039f4))
* **startup:** allow services to start without .env file ([#216](https://github.com/Covai-Labs/JobFoundry/issues/216)) ([f4cc8bf](https://github.com/Covai-Labs/JobFoundry/commit/f4cc8bf2d7671c92b20d538603262bbe67a9d566))

## [0.10.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.9.0...v0.10.0) (2026-11-20)


### Features

* **extension:** add lint:ext, CI PR extension check, and secrets scanning test ([#208](https://github.com/Covai-Labs/JobFoundry/issues/208)) ([27d2f54](https://github.com/Covai-Labs/JobFoundry/commit/27d2f5407496e202e0ff14db84cd5417bf205e4a))
* **resume:** add multi-theme preview and selection for master resume ([#203](https://github.com/Covai-Labs/JobFoundry/issues/203)) ([0f8bdb4](https://github.com/Covai-Labs/JobFoundry/commit/0f8bdb4de435fd17b255a407a7aae1415039b06e))
* **settings:** inline custom connection creation with guidance tips ([#214](https://github.com/Covai-Labs/JobFoundry/issues/214)) ([790efc8](https://github.com/Covai-Labs/JobFoundry/commit/790efc8ea78f3730004c62008aca043842e3eaa1))
* **settings:** named connections for providers and endpoints ([#198](https://github.com/Covai-Labs/JobFoundry/issues/198)) ([#213](https://github.com/Covai-Labs/JobFoundry/issues/213)) ([9161500](https://github.com/Covai-Labs/JobFoundry/commit/91615008171e8b882fe2bc6aa5bb9eaa6a66d2ee))
* **ui,api:** OS-aware keyboard shortcuts & live model endpoint fetching with task guidance tips ([#209](https://github.com/Covai-Labs/JobFoundry/issues/209)) ([8f0a63c](https://github.com/Covai-Labs/JobFoundry/commit/8f0a63cce9947537e7499ea3f93f379d4df7b2a5))
* **web:** declutter top navbar, unify tracker views, and reorder feed triage bar ([#206](https://github.com/Covai-Labs/JobFoundry/issues/206)) ([a0a78c7](https://github.com/Covai-Labs/JobFoundry/commit/a0a78c77ff49502be5380bb6f46496d745a7102e))
* **web:** make the apply action obvious in the feed and triage view ([#211](https://github.com/Covai-Labs/JobFoundry/issues/211)) ([dad99fc](https://github.com/Covai-Labs/JobFoundry/commit/dad99fc0af4aad9f37ff68a28e41c492977ea737))
* **web:** pipeline conversion funnel from user_jobs status ([#152](https://github.com/Covai-Labs/JobFoundry/issues/152)) ([#205](https://github.com/Covai-Labs/JobFoundry/issues/205)) ([f83dc09](https://github.com/Covai-Labs/JobFoundry/commit/f83dc0950175e2f2ecb2d7de27d91c3fed4487b3))


### Bug Fixes

* **copilot:** graceful fallback for Pydantic schema validation failures & flexible answer parsing ([#212](https://github.com/Covai-Labs/JobFoundry/issues/212)) ([da4367e](https://github.com/Covai-Labs/JobFoundry/commit/da4367e373cbf04947738ecf15c6a887d0e017fb))
* **deps:** update all dependencies ([#187](https://github.com/Covai-Labs/JobFoundry/issues/187)) ([d25001a](https://github.com/Covai-Labs/JobFoundry/commit/d25001ac7e202267880f3cdb26460893cb8e0eb3))

## [0.9.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.8.0...v0.9.0) (2026-11-15)


### Features

* add quick URL ingest to pipeline and fix Lever active tab capture ([#191](https://github.com/Covai-Labs/JobFoundry/issues/191)) ([b025aae](https://github.com/Covai-Labs/JobFoundry/commit/b025aae3f531e1f11ae12d649ab4126051ab7a4c))
* **settings:** allow inheriting provider credentials with custom model selection ([#192](https://github.com/Covai-Labs/JobFoundry/issues/192)) ([be2a681](https://github.com/Covai-Labs/JobFoundry/commit/be2a6812a5dd8d512178ef0aeb626e1207e8a969))
* **settings:** replace provider pills with dropdown and lock built-in base URLs ([#198](https://github.com/Covai-Labs/JobFoundry/issues/198)) ([#199](https://github.com/Covai-Labs/JobFoundry/issues/199)) ([f61c481](https://github.com/Covai-Labs/JobFoundry/commit/f61c4813b02e287f40fab6f60101ca87599e675d))
* **tailor,web:** strengthen project tailoring prompt and add projects diff view ([#190](https://github.com/Covai-Labs/JobFoundry/issues/190)) ([01520d6](https://github.com/Covai-Labs/JobFoundry/commit/01520d61d4ab9aac0fae1809401d4e6acf4078ae))
* **tailor:** add render-only endpoint for re-styling resumes ([#175](https://github.com/Covai-Labs/JobFoundry/issues/175)) ([c3babb0](https://github.com/Covai-Labs/JobFoundry/commit/c3babb041c272868537eeb2d6567b817afc11320))
* **tailor:** implement ranked-merit and dynamic density work prompt with anti-dilution ([#193](https://github.com/Covai-Labs/JobFoundry/issues/193)) ([9bf7c3d](https://github.com/Covai-Labs/JobFoundry/commit/9bf7c3d01475d9c64758caa5de77be80ac65064f))
* **tailor:** pipeline resilience with caching, 1-turn self-correction, and node fallback ([#189](https://github.com/Covai-Labs/JobFoundry/issues/189)) ([dc1be27](https://github.com/Covai-Labs/JobFoundry/commit/dc1be277a9b7a2ff5b191f0badd50d94f89a29a3))


### Bug Fixes

* **deps:** update all dependencies ([#164](https://github.com/Covai-Labs/JobFoundry/issues/164)) ([280f594](https://github.com/Covai-Labs/JobFoundry/commit/280f5948fb528635b42c82d68d814ba90e437698))
* **ingest:** rate-limit the login endpoint ([#195](https://github.com/Covai-Labs/JobFoundry/issues/195)) ([0482a11](https://github.com/Covai-Labs/JobFoundry/commit/0482a118e2631cfc1bec5e122f96a6f5ad8553c9))
* **llm:** never pair a feature key with the gateway base URL ([#197](https://github.com/Covai-Labs/JobFoundry/issues/197)) ([ea4af3f](https://github.com/Covai-Labs/JobFoundry/commit/ea4af3f4ac6d8e519a39db4d5e995a3037542095))
* **packaging:** put the bundled node toolchain on PATH on Windows ([#180](https://github.com/Covai-Labs/JobFoundry/issues/180)) ([2577a49](https://github.com/Covai-Labs/JobFoundry/commit/2577a49e0061df295aee48f239a1ce510db4ad9b))
* **scorer:** neutralize control characters in log records ([#194](https://github.com/Covai-Labs/JobFoundry/issues/194)) ([df75941](https://github.com/Covai-Labs/JobFoundry/commit/df75941c7aed2bae51ed61c193d086e1d29ce7e8))
* **tailor:** give each folio theme its own exporter and install it ([#176](https://github.com/Covai-Labs/JobFoundry/issues/176)) ([1796ebf](https://github.com/Covai-Labs/JobFoundry/commit/1796ebfc387b1c87f801528205b57c3b890435fd))
* **tailor:** normalize certificate selection and avoid validation failures on issuer and URL formats ([#188](https://github.com/Covai-Labs/JobFoundry/issues/188)) ([cab0d8d](https://github.com/Covai-Labs/JobFoundry/commit/cab0d8dd640db63897e05f6450ce5c5df9d7003a))

## [0.8.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.7.0...v0.8.0) (2026-11-13)


### Features

* enhance light mode contrast, clean extension options, and add Langfuse & LangSmith observability ([#170](https://github.com/Covai-Labs/JobFoundry/issues/170)) ([c1ad5d3](https://github.com/Covai-Labs/JobFoundry/commit/c1ad5d3c46180d695eb6ceb651f8ae2fbaa92c6c))
* **extension:** improve LinkedIn JD extraction, noise pruning, and formatting ([#173](https://github.com/Covai-Labs/JobFoundry/issues/173)) ([05ec695](https://github.com/Covai-Labs/JobFoundry/commit/05ec69541db64d0fcdfa5840e02ffb8ae2c8eee7))


### Bug Fixes

* **extension,ingest:** address CodeRabbit & Greptile review comments on JD hydration and extraction ([#174](https://github.com/Covai-Labs/JobFoundry/issues/174)) ([d931037](https://github.com/Covai-Labs/JobFoundry/commit/d9310379117ff8592f6015e2e53829cfc2b02536))
* SSRF DNS lookup, nested form submission, sticky save controls, and extension pairing onboarding ([#169](https://github.com/Covai-Labs/JobFoundry/issues/169)) ([8b4720f](https://github.com/Covai-Labs/JobFoundry/commit/8b4720fdaf6a976d92352b10a632379943e8dd95))

## [0.7.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.6.0...v0.7.0) (2026-11-12)


### Features

* **ingest,scorer:** add user_facts store and in-place resume patch API ([#166](https://github.com/Covai-Labs/JobFoundry/issues/166)) ([aac0fb2](https://github.com/Covai-Labs/JobFoundry/commit/aac0fb2a334c8a618d61e13ed29dc7ef37767ea8))
* **web:** add visual resume form editor and candidate facts manager ([#168](https://github.com/Covai-Labs/JobFoundry/issues/168)) ([5db913d](https://github.com/Covai-Labs/JobFoundry/commit/5db913dfa27c0420d87a42bf930079c91a89c97e))

## [0.6.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.5.1...v0.6.0) (2026-11-11)


### Features

* **copilot:** print-ready cover letter PDF export ([#127](https://github.com/Covai-Labs/JobFoundry/issues/127)) ([9ccde5a](https://github.com/Covai-Labs/JobFoundry/commit/9ccde5ae3d4e12ebc74b5056789b113f87bf4e0c))
* **deploy:** add self-hosting templates for Coolify, CapRover, and Dokploy ([#130](https://github.com/Covai-Labs/JobFoundry/issues/130)) ([f9c5b79](https://github.com/Covai-Labs/JobFoundry/commit/f9c5b79ee736e402ce572d011933ce09082b6c4f))
* **docs:** add graphify architecture knowledge graph and ignore rules ([#111](https://github.com/Covai-Labs/JobFoundry/issues/111)) ([591aa32](https://github.com/Covai-Labs/JobFoundry/commit/591aa322e70a2da2cbaf9d7662c10c20b7e7bc01))
* **export:** universal data export for JSON Resume, CSV, and full archive ([#128](https://github.com/Covai-Labs/JobFoundry/issues/128)) ([acf2ca4](https://github.com/Covai-Labs/JobFoundry/commit/acf2ca4d9a81d5f71f5dd18e1d94bffade57aace))
* **extension:** sync upstream ATS providers from career-ops & search improvements from JobSpy ([#104](https://github.com/Covai-Labs/JobFoundry/issues/104)) ([e662ca6](https://github.com/Covai-Labs/JobFoundry/commit/e662ca64b96f5afc529410a9f7bb198c0563532f))
* **ingest:** vendor career-ops parsers & static datasets verbatim ([#163](https://github.com/Covai-Labs/JobFoundry/issues/163)) ([702a818](https://github.com/Covai-Labs/JobFoundry/commit/702a81893480d9742b91f04097a790c586d73bcb))
* **ingest:** wire up repost and ghost job detection ([#149](https://github.com/Covai-Labs/JobFoundry/issues/149)) ([#162](https://github.com/Covai-Labs/JobFoundry/issues/162)) ([1745ee8](https://github.com/Covai-Labs/JobFoundry/commit/1745ee82bc0f3e97ac264f912fff2995db902612))
* **mcp:** Add stdio Model Context Protocol server ([#121](https://github.com/Covai-Labs/JobFoundry/issues/121)) ([#137](https://github.com/Covai-Labs/JobFoundry/issues/137)) ([e21f475](https://github.com/Covai-Labs/JobFoundry/commit/e21f4752a90acfc0d79e7a1b0db7aea33239e016))
* **site:** add unlisted directory listings page for external backlinks ([#106](https://github.com/Covai-Labs/JobFoundry/issues/106)) ([b426136](https://github.com/Covai-Labs/JobFoundry/commit/b426136bc197b4e1076673a207d03a95018030ba))


### Bug Fixes

* **deps:** update all dependencies ([#108](https://github.com/Covai-Labs/JobFoundry/issues/108)) ([0808495](https://github.com/Covai-Labs/JobFoundry/commit/080849535b38bf37ccc139d3c8a126315520fff0))
* **deps:** update all dependencies ([#97](https://github.com/Covai-Labs/JobFoundry/issues/97)) ([9c0b749](https://github.com/Covai-Labs/JobFoundry/commit/9c0b74923a618bd33199325c3736c68e4f4a16be))
* **deps:** update security-updates [security] ([#139](https://github.com/Covai-Labs/JobFoundry/issues/139)) ([89ddf46](https://github.com/Covai-Labs/JobFoundry/commit/89ddf46fc722f38dfdd27342a258da0bb1bf427c))
* **export:** close review gaps from [#128](https://github.com/Covai-Labs/JobFoundry/issues/128) ([#129](https://github.com/Covai-Labs/JobFoundry/issues/129)) ([1cc37e8](https://github.com/Covai-Labs/JobFoundry/commit/1cc37e87a0490476f0471a849c827fdfefba9798))
* **ingest:** require admin auth for diagnostics and drop pytest from runtime deps ([#161](https://github.com/Covai-Labs/JobFoundry/issues/161)) ([d500b42](https://github.com/Covai-Labs/JobFoundry/commit/d500b425c9ad83efb037cc62c2def45f4395ab7a))
* **site:** refine icon.svg styling ([#110](https://github.com/Covai-Labs/JobFoundry/issues/110)) ([9c2dd8f](https://github.com/Covai-Labs/JobFoundry/commit/9c2dd8f681324dd3eae97b2df9d3c68aae3a09f3))


### Performance Improvements

* **docker:** drop the uv build cache and prune the build context ([#156](https://github.com/Covai-Labs/JobFoundry/issues/156)) ([9cf8fd6](https://github.com/Covai-Labs/JobFoundry/commit/9cf8fd67fe8b7a74d73a3e93bddb96263a7c7a7a)), closes [#146](https://github.com/Covai-Labs/JobFoundry/issues/146)

## [0.5.1](https://github.com/Covai-Labs/JobFoundry/compare/v0.5.0...v0.5.1) (2026-10-05)


### Bug Fixes

* automate ghcr release, repair python packaging deps, and respect VERSION ([#94](https://github.com/Covai-Labs/JobFoundry/issues/94)) ([4ace4a1](https://github.com/Covai-Labs/JobFoundry/commit/4ace4a1101e944ba4c435d8b1c4cedb2e8219106))

## [0.5.0](https://github.com/Covai-Labs/JobFoundry/compare/v0.4.1...v0.5.0) (2026-10-05)


### Features

* **tailor:** add custom instructions, sequential cascade, and critic check ([e12798d](https://github.com/Covai-Labs/JobFoundry/commit/e12798df2011856b1765ed87bc53853111df60c8))
* **tailor:** add custom instructions, sequential cascade, and critic check ([111200f](https://github.com/Covai-Labs/JobFoundry/commit/111200f1b323a8c360ed880c7fae67dd521fa5d5))
* **web:** add quick Mark Applied action to feed cards ([113eb3e](https://github.com/Covai-Labs/JobFoundry/commit/113eb3e65ee69b0d007a44a22f65cb294a407c85))
* **web:** elevate export toolbar and add provenance info to job detail ([ce4812e](https://github.com/Covai-Labs/JobFoundry/commit/ce4812e3372c6d00ca4b1abaeb09b617bd19f945))
* **web:** enhance UX navigation, job provenance, quick apply, and document exports ([65c9b68](https://github.com/Covai-Labs/JobFoundry/commit/65c9b68422820b7d9451eee5ded195ed4774d07b))
* **web:** link logo to feed and add heart support modal ([94cac76](https://github.com/Covai-Labs/JobFoundry/commit/94cac76a211de7db946b0b3b1c97e7ec200bf559))


### Bug Fixes

* **tailor:** add work count validation in monolithic_node and use tmp_path in test mock ([66b3108](https://github.com/Covai-Labs/JobFoundry/commit/66b31089dd327a8b6effec97f88d5425d2676369))
* **tailor:** address review feedback on async jobs, monolithic projects, and prompt ordering ([d447464](https://github.com/Covai-Labs/JobFoundry/commit/d447464427109b01f3bac253f0cd8196a0a708f9))
* **web:** address PR review feedback on exports, provenance, and feed status ([7f12b38](https://github.com/Covai-Labs/JobFoundry/commit/7f12b38b4ddee3e3d5e19b50e070b7280b6ef329))
* **web:** polish feed status options, modal shortcut isolation, and copy fallback cleanup ([a09f708](https://github.com/Covai-Labs/JobFoundry/commit/a09f708d9778d020a433a8ad70013756a456fb20))

## [0.4.1] — 2026-09-30

- **macOS Apple Silicon (darwin-arm64) distribution**:
  - Standalone portable tarball release with self-contained Node, Python standalone, Chrome headless shell, and dispatcher CLI.
  - Official Homebrew formula and automated tap release bump workflow.
- **Documentation overhaul**:
  - New Code of Conduct, Support, Architecture, Manifesto, Governance, Privacy-adjacent legal docs, and a non-technical-user-first getting-started guide.

## [0.4.0] — 2026-09-12

First packaged distribution release.

- **Windows 11 MSIX sideload package** (x64) with Start-menu launch and
  `jobfoundry` control CLI (`start` / `status` / `logs` / `stop`).
- **Linux AppImage** (x86_64): single portable file, no Docker required;
  distro-agnostic build on AlmaLinux 10. Data follows XDG conventions under
  `~/.local/share/jobfoundry/`.
- Web dashboard unification: settings with vertical categories, embedded
  profile & sync, onboarding quickstart, split-pane triage station.
- Per-user LLM settings for multi-tenant BYOK; multi-model catalog with
  LiteLLM test endpoint.
- Security: SSRF + credential-leak guard via LLM API base-URL allowlist.
- Scorer daemon self-heal for un-migrated databases.
- Runtime baseline: Node 26.
- Removed the in-container LLM proxy; scoring/tailoring call the configured
  provider directly.

## [0.3.0] — 2026-09-02

The "everything local" consolidation.

- **resume-ops merged into `server/tailor`**: the standalone tailoring
  service became JobFoundry's integrated LangGraph engine (it began life as
  a standalone API designed to sit alongside tools like career-ops; it now
  ships inside the stack).
- Single All-in-One container image published to GHCR with multi-arch
  support; single-command installer (`install.sh`).
- Extension dashboard, side panel with reconnect sync, secure
  extension-to-dashboard auto-connect (heartbeat + API-key UI).
- Universal job decanter, background worker daemon with attempt tracking
  and batch ingestion limits.
- TOON resume formatting for LLM prompts (lower token usage); tailored
  artifacts (PDF + ATS plaintext) with pipeline monitoring endpoints.
- Docs portal (Astro → GitHub Pages), `CONTRIBUTING.md`, `DEVELOPMENT.md`,
  `SECURITY.md`, `AGENTS.md`.

## [0.2.12] — 2026-07-22

- Parameterized LLM retry back-off exposed via environment variables.
- Default PDF theme switched to folio with runtime npm theme loading via
  `NODE_PATH`.

## [0.2.11] — 2026-07-01

- Refactored LLM response cache to a post-validation layer.

## [0.2.10] — 2026-07-01

- LiteLLM caching made configurable (`LLM_CACHE`).

## [0.2.9] — 2026-06-28

- Structured-LLM retry count made configurable (`LLM_MAX_RETRIES`).

## [0.2.8] — 2026-06-25

- Client-side rate limiting and concurrency throttling in the structured
  LLM client.

## [0.2.7] — 2026-06-24

- Plain-text ATS resume output added to the tailoring API.

## [0.2.6] — 2026-06-23

- `drop_params=True` for forward-compatible model routing.

## [0.2.5] — 2026-06-22

- Retry without `response_format` when `json_object` mode fails
  (Claude/OpenRouter compatibility).

## [0.2.4] — 2026-06-16

- Reverted strict verbatim-name instruction for optional resume sections.

## [0.2.3] — 2026-06-16

- Removed strict interest-name verification.

## [0.2.2] — 2026-06-16

- Strict warning to preserve interest names verbatim in prompts.

## [0.2.1] — 2026-06-16

- Ensure `'json'` appears in messages when `response_format` is
  `json_object`.

## [0.2.0] — 2026-06-15

- Pydantic model validators enforcing tailored output consistency against
  the master resume, with test coverage.
- Podman-first volume guidance (rootless `:U` mounts) with Docker
  compatibility notes.

## [0.1.1] — 2026-06-08

- Container build fixes (amd64).

## [0.1.0] — 2026-06-08

Initial public history: monorepo scaffold (AGPL-3.0), ingest API with
SQLite + API-key auth + SimHash dedup, LangGraph tailoring pipeline with
immutable-field protection, prompt-robustness work for structured LLM
output, and GHCR publishing.

# Gemini 4 & Decisions API Optimization Audit: `mincasurong.github.io`

**Date:** 2026-11-15  
**Scope:** Static Astro 5 portfolio, CV, tutorial hub, research archive, and 6-report technical blog (`D:/git/mincasurong.github.io`).  
**Core Verdict:** **Keep the published site 100% static and AI-free at runtime.** Introduce `gemini-decision-1` and tiered Gemini 4 models **strictly in opt-in, offline authoring and pre-publish QA CLI scripts** (`scripts/`), where real manual bottlenecks exist (5-locale translation drift, semantic slop/scope gating, multimodal thumbnail/video QA, and repetitive Zod/SEO/archive metadata authoring).

---

## 1. Current Gemini Usage Inventory

The repository currently has **zero runtime Gemini API calls** and **zero AI SDK dependencies**. Every `gemini` match in `src/` is static portfolio/blog prose or external showcase links.

| Layer / File | Exact Lines | Current Model / SDK | Role | Bottleneck / Risk |
|---|---|---|---|---|
| `package.json` | `12-18` | None (Astro `5.7.0`, `@astrojs/check`, `@fontsource-variable/*`, TypeScript) | Static SSG build dependencies | None at runtime; zero bundle bloat (`0 KB` framework JS). |
| `astro.config.mjs` | `1-9` | Static directory output (`site: 'https://mincasurong.github.io'`) | Static site generation | None; must remain pure static for GitHub Pages. |
| `scripts/verify-build.mjs` | `1-383` (specifically `25-44`, `100-164`, `230-371`) | None (deterministic Node.js) | Structural, media, 5-locale key parity, LaTeX regex, and `BANNED_SLOP_RE` (`351`) build gate | Regex catches only 22 English slop words (`351`) and key presence (`290-335`); **cannot detect** semantic translation drift, dropped metrics in `ko/ja/zh/es`, CV scope leakage, or mismatched diagram/video captions. |
| `scripts/normalize_media.py` | `1-261` | None (Pillow + `ffmpeg`/`ffprobe`) | Raster WebP conversion, PNG quantization, MP4 `+faststart` remux, `dimensions.json` | Deterministic and fast; no AI needed for transcoding, but performs zero visual/caption alignment checks. |
| `scripts/sync-pages-root.mjs` | `1-46` | None (Node `fs`) | Mirrors verified `dist/` to repo root | Pure file sync; zero AI needed. |
| `.github/workflows/deploy.yml` | `20-74` | None | Runs `npm ci && npm run check && npm run build && npm run verify` | Fast and zero-secret; should stay offline-deterministic on every push. |
| `src/content.config.ts` | `13-25`, `91-143` | Zod schemas | Validates 6 blogs, 21 publications, 14 patents, 25 redirects | Hardcoded caps (`slug: z.enum([...6])` at `13-20`, `reportId` `0[1-6]` at `21`, `order.max(21)` at `93`, `code: z.enum(P01..P14)` at `114-129`) create manual friction when onboarding new posts/papers. |
| `src/content/blogs/*.json` (6 files) | `~209-299` lines each (`207` EN keys total, `~110 KB` i18n text) | Static JSON (manually authored/translated) | Full HTML articles + 5-locale (`en/ko/ja/zh/es`) dictionaries + SEO/OG/JSON-LD + video chapters | Highest authoring bottleneck: every new report requires ~25 metadata fields plus 5-locale translation across `23-41` keys, plus duplicated hub copy in `src/pages/blog/index.astro:655-760`. |
| `src/i18n/ui.ts` & page `I18N` maps | `src/i18n/ui.ts:111-602`; `blog/index.astro:655-760`; `vcard/index.astro:1181-1320`; `tutorials/index.astro:1046-1180`; `archive/index.astro:965-1040` | Static inline dictionaries | Client-side 5-locale switching via `localStorage['m9g_portfolio_lang']` | Duplicated manual edits across 5 locales whenever English copy changes. |
| `public/screenshots/*-nanobanana.*` & `videos/blog{2..6}-wrapup-omni.mp4` | `69 MB` across 5 MP4s, 26+ rasters | Generated offline (`gemini-3-pro-image`, `gemini-omni-1.1-flash`) | Blog thumbnails, architecture figures, 40s wrap-up videos | No automated script in `scripts/` verifies that visual assets/timestamps match prose or stay legible after generation. |
| `private/.env` & `private/VLA_MODEL_COMPARISON_REPORT.md` | `VLA_MODEL_COMPARISON_REPORT.md:48-153` | External benchmark report referencing `gemini-robotics-er-2-preview`, `gemini-4-argon`, `gemini-3.5-flash-lite`, `gemini-3-pro-image` | Gitignored API key + external `IsaacSim_Gemini` benchmark notes | Key is already provisioned locally in `private/.env` for offline CLI tooling. |

---

## 2. Where NOT to Add AI (Anti-Hype Boundary)

Keeping AI out of the wrong layers is as valuable as adding it to the right ones:

1. **Zero Runtime LLM/API Calls in `src/pages/**` or `dist/`:**
   - Do **not** add an "Ask My Portfolio" chatbot, runtime translation widget, or client-side Gemini proxy.
   - GitHub Pages has no server runtime (`astro.config.mjs:1-9`). Putting a key in client JS leaks credentials; adding a Cloud Run proxy introduces recurring cost, cold-start latency, prompt-injection exposure, and breaks the site's `0 KB` framework runtime and `<400 ms` load profile.
2. **Keep `scripts/verify-build.mjs` and `.github/workflows/deploy.yml` 100% Deterministic and Offline:**
   - Exact casing (`dist/blog/VLA`, `verify-build.mjs:25-44`), internal link & `#hash` checking (`100-143`), JSON-LD `JSON.parse` (`145-153`), LaTeX regex (`154-164`), binary magic bytes (`230-251`), MP4 `moov < mdat` (`252-260`), and exact `data-i18n` key parity (`279-335`) run in `<0.5 s` at `$0.00` with zero flakiness. Never replace deterministic assertions with probabilistic LLM calls.
3. **Zero AI in `src/pages/rss.xml.ts`, `src/pages/sitemap.xml.ts`, `src/pages/[...redirect].astro`, `scripts/normalize_media.py`, or `scripts/sync-pages-root.mjs`:**
   - All five are deterministic projections over structured JSON/media assets.
4. **Do Not Use `gemini-4-argon` or `gemini-4-carbon` in Repo Authoring Scripts:**
   - Frontier coding/long-horizon models are overkill for blog metadata, 5-locale translation, and archive JSON extraction. `gemini-decision-1` + `gemini-3.5-flash-lite` + `gemini-4-hydrogen` deliver better latency and 2x-15x lower cost.

---

## 3. Concrete `gemini-decision-1` Opportunities

`gemini-decision-1` (`POST https://generativelanguage.googleapis.com/v1beta/decisions`, `$0.10 / 1M` input tokens, **0 output tokens**, text + JSON + image + video) is an ideal fit for an **opt-in pre-publish QA gate** (`npm run audit:content`). A full audit of all 6 blogs, 5 locales, CV/portal copy, diagrams, and 5 wrap-up videos consumes `<150K` input tokens (**`< $0.015` per full run**).

### Opportunity A: 5-Locale Metric Preservation & Translation Quality Gate
- **Target files:** `src/content/blogs/*.json` (`i18n.{en,ko,ja,zh,es}`), `src/i18n/ui.ts`, `src/pages/vcard/index.astro:1181-1320`.
- **Gap closed:** `scripts/verify-build.mjs:290-311` only verifies that keys exist and are non-empty; it misses dropped numbers (`$0.01972`, `610/610`, `720.0/h`), mistranslated technical terms, or untranslated English strings.
- **Decision Schema:**
  - `metrics_preserved` (`noul`): *"Do all numbers, units, percentages, patent/report IDs, and model names in the target translation match the English source?"* -> **Fail if `false` with `confidence >= 0.80`** (warn if `0.60 <= confidence < 0.80`).
  - `translation_register` (`score`, rubric `1..5`: `1=untranslated/corrupt`, `2=major meaning error`, `3=awkward machine translation`, `4=accurate technical prose`, `5=native engineering quality`) -> **Fail if `value <= 3` with `confidence >= 0.75`**.

### Opportunity B: Cross-Locale Unslop & CV Scope Hygiene Gate
- **Target files:** `src/pages/vcard/index.astro` (specifically SAIT experience & bio), `src/content/blogs/*.json`, `src/i18n/ui.ts`, `README.md`.
- **Gap closed:** `scripts/verify-build.mjs:351` (`BANNED_SLOP_RE`) only matches 22 English words. It misses hype phrasing in `ko/ja/zh/es` and cannot verify domain scoping rules (such as keeping the Samsung SAIT CV section strictly on SDL/OPPA/SPLiT/KROS scalable automation with zero personal hackathon/Gemini overlap).
- **Decision Schema:**
  - `contains_ai_slop` (`noul`): *"Does this engineering text rely on marketing puffery, filler transitions, or unbacked superlatives rather than concrete mechanisms and numbers?"* -> **Flag if `true` with `confidence >= 0.80`**.
  - `sait_cv_scope` (`choice`: `["sdl_automation_only", "mixed_with_personal_vla_or_hackathon", "rehab_robotics", "unclear"]`) -> **Fail if SAIT resume/bio returns `mixed_with_personal_vla_or_hackathon` with `confidence >= 0.75`**.

### Opportunity C: Multimodal Figure & Wrap-Up Video Alignment Gate
- **Target files:** `public/screenshots/*-nanobanana.webp`, `public/screenshots/videos/blog{2..6}-wrapup-omni.mp4` paired with `alt`, `fig*Caption`, and `ts1..ts4` strings in `src/content/blogs/*.json` (e.g., `tamp-fast-sim.json:98-115,147-151`).
- **Gap closed:** Offline-generated images (`gemini-3-pro-image`) and videos (`gemini-omni-1.1-flash`) can contain garbled labels, stale metrics, or timestamp drift that no text-only verifier sees.
- **Decision Schema:**
  - `visual_matches_caption` (`noul`): *"Does the image/video content accurately depict the architecture, metrics, or chapter title described in the accompanying caption/timestamps?"* -> **Flag if `false` with `confidence >= 0.80`**.
  - `figure_legibility` (`score`, rubric `1..5`: `1=garbled/unreadable text`, `3=minor label clipping`, `5=crisp, publication-grade diagram`) -> **Flag if `value <= 3` with `confidence >= 0.75`**.

### Opportunity D: Archive & Blog Taxonomy Classification (On Ingestion)
- **Target files:** `src/content/blogs/*.json` (`topic`), `src/content/data/publications.json` (`frontier`), `src/content/data/patents.json` (`jurisdiction`, `status`).
- **Decision Schema:**
  - `blog_topic` (`choice`: `["robotics", "agents"]`, auto-accept at `confidence >= 0.85`, else prompt author).
  - `citation_verbatim_preserved` (`noul`): verifies published paper/patent titles (like `pub-05` JKROS 2026) were never paraphrased during editorial cleanup (**fail if `false` at `confidence >= 0.75`**).

---

## 4. Concrete Gemini 4 Model Tiering (Build & Authoring Scripts Only)

| Authoring Task | Recommended Model | Thinking / Mode | Est. Cost / Run | Why This Tier (vs. Alternatives) |
|---|---|---|---|---|
| **Pre-publish QA gates** (5-locale fidelity, slop, CV scope, diagram/video alignment) | `gemini-decision-1` | Single pass, 0 output tokens | `< $0.015` (entire site) | 15x-75x cheaper than generative judges; calibrated confidence thresholds avoid brittle prompt parsing. |
| **SEO, OG, JSON-LD, RSS, & BibTeX/Patent JSON extraction** (`metaDescription`, `seoKeywords`, `hubDesc`, `publications.json`, `patents.json`) | `gemini-3.5-flash-lite` | `low` / structured JSON | `~$0.008` / blog or `~$0.002` / paper | Ultra-cheap (`$0.30/$2.50`) and fast for extractive summarization where deep reasoning adds zero quality. |
| **Parallel 4-locale translation (`ko/ja/zh/es`) & Demo MP4 chapter synthesis** (`ts1..ts4`, YouTube timestamps, `alt`/`figcaption`) | `gemini-4-hydrogen` | `low` (translation) / `medium` (video chapters), 4x parallel | `~$0.14` / full blog (`~5 s` parallel) | Fast (`4.1 s`), strong multilingual technical register and native video understanding; 2x cheaper than Neon. |
| **Deep technical report drafting from raw benchmark logs/code** (HTML `.telemetry-formula-box` conversion, tables, cross-report synthesis) | `gemini-4-neon` | `high` | `~$0.25` / new report | Dedicated `5M TPM` analytical tier (`$3.00/$15.00`) suited for turning raw engineering benchmarks into error-free technical prose without paying Argon/Carbon overhead. |
| **Reserved / Do Not Automate Here** | `gemini-4-argon`, `gemini-4-carbon` | Interactive PM / coding only | N/A | Overkill for static portfolio scripts; reserve for `IsaacSim_Gemini` TAMP/kinematics engineering. |

---

## 5. Top 3 Prioritized PR-Sized Upgrades

### PR #1 (Highest ROI): Pre-Publish `gemini-decision-1` Content, i18n & Multimodal QA CLI
- **Effort:** Small (~0.5 day)
- **What it does:** Adds an opt-in Node.js CLI (`npm run audit:content`) that reads `GEMINI_API_KEY` from env or `private/.env` and calls `POST https://generativelanguage.googleapis.com/v1beta/decisions` (`gemini-decision-1`) in parallel batches to check:
  1. 5-locale metric preservation & translation register across all 6 `src/content/blogs/*.json`, `src/i18n/ui.ts`, and `src/pages/vcard/index.astro`.
  2. Cross-locale semantic unslop and SAIT CV scope isolation.
  3. Multimodal diagram legibility and caption/timestamp alignment across `public/screenshots/*-nanobanana.webp` and `public/screenshots/videos/blog*-wrapup-omni.mp4`.
- **Expected Gain:** Catches silent translation drift, non-English hype, scope leaks, and garbled figures for **`<$0.015` per full-site audit in ~4-6 s**, while keeping `npm run verify` and `.github/workflows/deploy.yml` 100% offline and deterministic.
- **Exact Files to Touch:**
  - `scripts/audit-content.mjs` (new; uses native Node 22 `fetch`, zero runtime deps)
  - `package.json` (add `"audit:content": "node scripts/audit-content.mjs"`)
  - `.github/workflows/content-audit.yml` (optional `workflow_dispatch`-only manual workflow using repo secret `GEMINI_API_KEY`)

### PR #2 (Highest Authoring Time Savings): Tiered Blog Authoring & 5-Locale Localization Pipeline (`Flash-Lite` + `Hydrogen` + `Decisions`)
- **Effort:** Small-Medium (~1 day)
- **What it does:** Automates publishing `M9G-TR-2026-07+` from an English Markdown/HTML draft (and optional wrap-up `.mp4`):
  1. `gemini-3.5-flash-lite` generates schema-valid `metaDescription`, `ogTitle`, `ogDescription`, `seoKeywords`, `hubTitle`, `hubDesc`, and `jsonLd`.
  2. `gemini-4-hydrogen` fans out 4 parallel calls (`ko`, `ja`, `zh`, `es`) with a strict glossary/no-em-dash contract (and extracts `ts1..ts4` chapter cards if a video is supplied).
  3. `gemini-decision-1` validates `metrics_preserved` (`>= 0.90`) and `contains_ai_slop` (`false`) before writing `src/content/blogs/<slug>.json`; auto-retries only failing keys.
  4. Removes hardcoded 6-post limits in `src/content.config.ts:13-25` and derives `HUB_I18N` blog card entries dynamically from the `blogs` collection in `src/pages/blog/index.astro:655-760` (eliminating duplicate manual hub translations).
- **Expected Gain:** Cuts new-blog metadata + 5-locale authoring from **~1-2 hours of manual JSON editing to ~15 seconds and ~$0.15/post**, with zero runtime bundle impact.
- **Exact Files to Touch:**
  - `scripts/author-blog.mjs` (new)
  - `package.json` (add `"author:blog"` script; add `@google/genai` to `devDependencies` or use native `fetch`)
  - `src/content.config.ts` (`13-25`: replace fixed 6-slug enum and `0[1-6]` regex with extensible validation)
  - `src/pages/blog/index.astro` (`655-760`: generate `b{order}Title`/`b{order}Desc` from collection `i18n` fields instead of hardcoded duplicates)

### PR #3 (Archive & Demo Velocity): Automated Paper, Patent & Demo Video Enricher (`Flash-Lite` + `Hydrogen` + `Decisions`)
- **Effort:** Small (~0.5 day)
- **What it does:** Adds `npm run enrich:archive` to ingest a raw paper PDF/BibTeX, Google Patents URL/text, or raw robotics demo `.mp4` and output ready-to-merge entries for `src/content/data/publications.json`, `src/content/data/patents.json`, or `src/i18n/ui.ts` demo cards:
  1. `gemini-3.5-flash-lite` extracts structured fields matching `src/content.config.ts:89-142` (`publications`/`patents`) from PDF/BibTeX/text.
  2. `gemini-4-hydrogen` inspects raw demo `.mp4` recordings (e.g., future Isaac Sim / Fast-Sim / hackathon demos) to generate concise 5-locale demo card copy, alt text, and YouTube chapter descriptions.
  3. `gemini-decision-1` classifies `frontier` / `jurisdiction` / `status` (`choice`) and enforces `citation_verbatim_preserved` (`noul`) so published titles (such as `pub-05` JKROS 2026) are never altered.
- **Expected Gain:** Reduces archive/demo onboarding to `<10 s` and `<$0.03` per item while preventing schema breaks when adding Publication #22 or Patent #15.
- **Exact Files to Touch:**
  - `scripts/enrich-archive.mjs` (new)
  - `package.json` (add `"enrich:archive"` script)
  - `src/content.config.ts` (`93`: lift `order.max(21)`; `114-130`: replace `P01..P14` enum with `/^P\d{2,}$/` regex)

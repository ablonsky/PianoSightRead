# Development Strategy, Roadmap & Repo Practices

This document defines **how we build, test, ship, and collaborate** on PianoSightRead—specifically tailored for **AI-assisted / vibe-coding experimentation on Windows** without letting frontend, backend, and pipeline changes tangle into a mess.

---

## 1. Phased Implementation Roadmap

Build vertically in small, verifiable milestones so you have a working app on Windows early and a real iPad `.ipa` before adding polish.

### Phase -1: Windows Dev Environment & Toolchain Setup
Before writing code on a personal Windows laptop, install and verify the required local toolchains:
- **Git** (version control & GitHub sync)
- **Python 3.11+** + **`uv`** (or `pip`/`venv`) for `pipeline/` (`music21`, `pytest`)
- **Node.js LTS (20/22+)** + **`pnpm`** for `frontend/` (React, Vite, OSMD, Playwright BDD)
- **Rust (`rustup` + `cargo`)** + **`wasm32-unknown-unknown`** target + **`wasm-pack`** for `engine/`
- **Visual Studio C++ Build Tools** ("Desktop development with C++", required by Rust's MSVC linker on Windows)
- **Recommended VS Code Extensions:** `rust-analyzer`, `bierner.markdown-mermaid`, `ms-python.python`, `dbaeumer.vscode-eslint`
- **Exit Criteria:** `git`, `python`, `node`, `pnpm`, `rustc`, `cargo`, and `wasm-pack` all run cleanly from PowerShell.

### Milestone 0: Repo Skeleton & Tooling Verification
- Initialize workspace folders (`pipeline/`, `engine/`, `frontend/`, `ios/`).
- Set up Rust + `wasm-pack` + `tsify` "Hello World" call from React/Vite on Windows.
- Set up minimal `pytest` (Python), `cargo test` (Rust), `vitest` (TS), and `.github/workflows/ci.yml`.
- **Exit Criteria:** One command builds Rust WASM and launches the Vite app on Windows showing a typed response from Rust.

### Milestone 1: Tiny Corpus + Sheet Music Rendering
- Build `pipeline/` MVP ingesting a small starter batch (e.g., ~30–50 KernScores + pedagogical public-domain pieces → `corpus_dev.db`).
- Wire up `sql.js` Web SQLite adapter in `frontend/`.
- Render `.mxl` excerpts cleanly in **OSMD** with 1-screen zoom fitting and verify `note_id → SVG element` coloring works on click/test data.
- **Exit Criteria:** Browser loads real excerpts from `corpus_dev.db`, displays clean grand-staff notation, and colors specific noteheads green/yellow/red on demand.

### Milestone 2: Rust Core Engine (Evaluation, Wait Mode, Rating & Selector)
- Implement `midi.rs`, `score.rs`, `evaluator/tempo_guided.rs`, `evaluator/wait_mode.rs`, `rating/glicko2.rs`, `rating/skills.rs`, and `selector/mod.rs` in Rust with comprehensive `cargo test` fixtures.
- Wire up `DevMidiSimulator` (Auto-Play 100% / ~88% / Sloppy + QWERTY + Web MIDI) and `metronome.ts` (1-bar Web Audio count-in, continuous toggle) in the frontend.
- Complete the full **Preview → Count-In → Play → Review → Next / Wait Mode** loop in Chrome on Windows, persisting progress to `user.db`.
- **Exit Criteria:** You can sit on Windows (with Mock MIDI or a connected MIDI keyboard), run a full multi-piece sight-reading session, see accurate green/yellow/red reviews, and watch your Glicko-2 rating adapt!

### Milestone 3: iPad Native Shell & Free Sideloading Pipeline
- Initialize Capacitor iOS (`ios/`) with `@capacitor-community/sqlite`, `@capacitor-community/keep-awake`, and our ~120-line Swift `CapacitorCoreMidi` plugin (`CABTMIDICentralViewController` + `CoreMIDI`).
- Add `.github/workflows/build-ipa.yml` on free `macos-latest` runners (`workflow_dispatch` + version tags).
- Sideload the generated `.ipa` onto your iPad via **SideStore / AltStore** and verify real Bluetooth MIDI piano playback & offline persistence!
- **Exit Criteria:** Airplane mode ON on iPad + Bluetooth MIDI piano connected → smooth end-to-end sight-reading session.

### Milestone 4: Full Curated Corpus & Dashboard Polish (MVP Complete)
- Scale `pipeline/` to full KernScores + filtered PDMX + OpenScore (~1,500–2,500 balanced Grade 1–8 excerpts), validate difficulty calibration against anchor pieces, and bundle production `corpus.db`.
- Finish Dashboard screen (rating trend chart, Grade 1–8 badge, per-skill strength/weakness bars, Target Weaknesses toggle) and Settings screen (live vs. post-play coloring, metronome options, recalibrate).

### Phase 1.5 & Phase 2 (Post-MVP Expansion)
- **Phase 1.5:** Lightweight offline Web Audio piano synth for post-play reference playback; configurable `~7+ day` unseen cooldown recycling; smooth measure-following auto-scroll when longer excerpts exceed single-screen legibility; hands-separate Wait Mode; MIDI extreme-key hands-free Start/Next triggers.
- **Phase 2:** Full-piece library browser ("Total Playing") with "Ready to Sight-Read" badges (`works.overall_difficulty` / `peak_difficulty`), optional setting to mix long pieces into sight-reading (while still allowing subparts/excerpts to re-appear), full-piece auto-scroll/page turns, custom `.mxl` import.

---

## 2. Keeping Frontend & Backend Cleanly Split (Anti-Chaos Guardrails)

Since you specifically want to avoid losing your mind assessing changes across the repo, we enforce **balanced, high-leverage guardrails**:

1. **One Layer Per Change / PR:**
   - Avoid mixing Python pipeline changes, Rust engine logic changes, and React UI changes in the same commit unless updating a shared contract.
   - Use conventional commit prefixes by layer so `git log` is instantly scannable:
     - `engine:` (Rust WASM core)
     - `frontend:` (React / OSMD / TS adapters)
     - `ios:` (Capacitor / Swift MIDI plugin)
     - `pipeline:` (Python corpus ETL)
     - `docs:` (Planning & architecture docs)
2. **Contract-First Boundary (`engine/src/types.rs`):**
   - Rust structs with `tsify` are the **single source of truth** for types shared between backend and frontend.
   - If a frontend change touches scoring math, rating formulas, or excerpt ranking → **stop and move it into `engine/`**.
3. **No XML Parsing or DB Logic in React Components:**
   - React components (`screens/`, `components/`) only read from `practiceStore` and trigger actions. They never touch raw SQL, OSMD internals, or WASM memory directly.
4. **Adapter Symmetry:**
   - Every native iPad capability (`MidiTransport`, `CorpusRepo`, `UserRepo`) must have a Windows browser counterpart implementing the exact same TypeScript interface, so nothing is "iPad-only to test."

---

## 3. Testing Strategy (Balanced & Fast)

We focus heavy automated test effort where bugs are subtle and costly (Rust math & Python slicing), and keep UI tests lightweight:

| Layer | Tool | What We Test | Target Speed |
| :--- | :--- | :--- | :--- |
| **Rust Core Engine (`engine/`)** | `cargo test` | Alignment edge cases (chord roll, ±12% tempo drift, skipped bar, wrong pitch, extra note, tied notes), Wait Mode FSM, Glicko-2 convergence & bounds, Selector unseen/weakness logic. | `< 3s` |
| **Python Pipeline (`pipeline/`)** | `pytest` | Clean MusicXML/Kern import, phrase slicing (no broken ties, explicit key/time on bar 1), feature extraction sanity (Grade 1 piece scores lower than Grade 7 piece!), `score_events_json` schema validation. | `< 10s` |
| **Frontend Unit (`frontend/`)** | `vitest` + `tsc --noEmit` | Type safety against generated WASM `.d.ts` types, `practiceStore` state transitions using Mock MIDI + in-memory DB. | `< 10s` |
| **UI Behavior / BDD (`frontend/features/`)** | **Playwright + `playwright-bdd` (Cucumber / Gherkin `.feature` files)** | Human-readable `Given / When / Then` behavioral scenarios (e.g., *"Given a user finishes a sight-reading attempt, Then the annotated score stays visible while the next excerpt preloads, And clicking Next displays it instantly"*), driven via Mock MIDI in headless Chromium. | `< 20s` |
| **iPad Hardware Integration** | Manual Checklist | BLE MIDI pairing via native sheet, latency check, Airplane Mode offline persistence, screen stay-awake, orientation/zoom fit. | Per `.ipa` build |

---

## 4. CI/CD & Free iPad Sideloading Workflow

### `.github/workflows/ci.yml` (Runs on Every Push / PR — Free Linux Runner)
1. **Rust job:** `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`, `wasm-pack build`.
2. **Python job:** `ruff check`, `pytest` (using small checked-in test fixtures).
3. **Frontend job:** `pnpm typecheck`, `pnpm test`, `pnpm build`.

### `.github/workflows/build-ipa.yml` (Manual Trigger or `v*` Tag — Free Public-Repo `macos-latest` Runner)
1. Builds Rust WASM bundle (`wasm-pack build --release --target web`).
2. Fetches/attaches `corpus.db` (from GitHub Release asset or pipeline artifact so huge binary DBs don't bloat git history!).
3. Builds frontend (`pnpm build`) and syncs Capacitor (`npx cap sync ios`).
4. Compiles unsigned `.ipa` via `xcodebuild` (`CODE_SIGNING_ALLOWED=NO`).
5. Uploads `PianoSightRead-<version>.ipa` as a workflow artifact.

### Sideloading to iPad ($0)
- **Recommended Tool:** **SideStore** (install once via Windows PC + free Apple ID; afterwards refreshes the 7-day signature automatically directly on the iPad over Wi-Fi—no need to plug into Windows every week).
- **Alternative:** **AltStore** or **Sideloadly** on Windows.

> [!TIP]
> **Keep `corpus.db` Out of Git History:**
> Only commit the tiny ~300 KB `corpus_dev.db` (or generate it from a few tiny fixture files). Store full multi-megabyte `corpus.db` builds as **GitHub Release assets** (e.g., `corpus-v1.0.db`) that `build-ipa.yml` downloads at build time—this keeps `git clone` and diffs fast forever.

---

## 5. Vibe-Coding & AI-Session Best Practices

To make AI-assisted coding sessions smooth, reviewable, and fun (especially while picking up Rust):
1. **Reference the Docs:** Start each coding session by pointing the agent at the specific milestone and relevant doc (`docs/BACKEND.md`, `docs/FRONTEND.md`, or `docs/MUSIC_PIPELINE.md`).
2. **Keep Prompts Scoped to One Layer:** Ask for e.g. *"Implement `engine/src/rating/glicko2.rs` with unit tests"* or *"Implement `frontend/src/adapters/audio/metronome.ts`"*, rather than modifying Rust, React, and Python simultaneously.
3. **Test Before Moving On:** After any Rust or Python change, run `cargo test` / `pytest` before wiring up UI—catching logic bugs in headless unit tests is 10x easier than debugging them through a sheet-music UI.
4. **Use Mock MIDI Fixtures for Debugging Alignment:** Whenever the grader feels unfair on a real piano run, add a quick "Export Last Attempt JSON" dev button to capture the exact `(score_events, played_midi)` pair and drop it straight into `engine/tests/` as a permanent regression test!
5. **Update Docs When Decisions Evolve:** If an experiment reveals a better approach (e.g., swapping OSMD for Verovio, or tweaking the difficulty formula), update the corresponding `docs/*.md` file in the same commit so the docs remain a reliable source of truth.

# PianoSightRead

An open-source, fully offline **iPad piano sight-reading trainer** built from Windows at **$0 cost**.

Connect a Bluetooth MIDI digital piano to an iPad, sight-read real public-domain sheet music matched to your exact skill threshold, get instant note-by-note pitch and rhythm feedback, and watch your adaptive sight-reading rating evolve over time.

---

## Core Design Principles

1. **100% Local at Runtime:** No backend server, no subscriptions, no network calls during practice. Music, grading, and progress live entirely on the iPad.
2. **$0 Cost from Windows to iPad:** Built on open-source tooling and compiled to an iPad `.ipa` using **free GitHub Actions macOS runners** (public repo) and sideloaded with a free Apple ID via SideStore/AltStore.
3. **Hard Frontend / Backend Split:** Domain logic lives in a pure **Rust (WebAssembly)** core engine with zero UI or I/O dependencies, while the **React + TypeScript** frontend owns rendering and platform adapters.
4. **Don't Reinvent the Wheel:** Uses `music21` (Python) for offline score analysis, `OpenSheetMusicDisplay (OSMD)` for MusicXML engraving, `@capacitor-community/sqlite` for local storage, and native iOS `CoreMIDI` / `CoreBluetooth` via Capacitor.
5. **Fast Windows Dev Loop:** Runs identically in Chrome/Edge on Windows with Web MIDI, an in-browser Mock Piano Simulator, and WASM SQLite (`sql.js`)—no waiting on macOS builds for everyday iteration.

---

## High-Level Architecture

```mermaid
flowchart LR
    subgraph Offline["Offline on Windows (Python)"]
        Sources["Public Domain Sources<br/>(PDMX, KernScores, OpenScore)"] --> Pipeline["pipeline/ (Python + music21)<br/>Filter, Slice, Analyze, Compress"]
        Pipeline --> CorpusDB[("corpus.db<br/>(Read-Only SQLite + .mxl)")]
    end

    subgraph App["On-Device App (iPad via Capacitor / Browser on Windows)"]
        UI["frontend/ (React + TS)<br/>OSMD Sheet Renderer & Controls"]
        Adapters["Platform Adapters (TS + Swift)<br/>MIDI Transport · SQLite · Audio"]
        Engine["engine/ (Rust → WASM)<br/>Alignment · Grading · Glicko-2 · Selector"]
        UserDB[("user.db<br/>(Read-Write SQLite)")]

        UI <-->|"Typed Contract (tsify)"| Engine
        UI <--> Adapters
        Adapters <--> CorpusDB
        Adapters <--> UserDB
        Piano["Bluetooth MIDI Piano<br/>(or Windows Mock/Web MIDI)"] --> Adapters
    end
```

---

## Documentation Index

| Document | Purpose |
| :--- | :--- |
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Functional & non-functional requirements, practice session UX flow, and MVP vs. future phases |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System boundaries, 4-layer repo structure, SQLite database schemas (`corpus.db` & `user.db`), and iPad deployment architecture |
| [docs/BACKEND.md](docs/BACKEND.md) | Rust (WASM) Core Engine design: typed contracts, forgiving tempo-guided alignment, Wait Mode, Glicko-2 rating, and adaptive piece selection |
| [docs/FRONTEND.md](docs/FRONTEND.md) | React + TypeScript UI architecture, OSMD engraving & note coloring, platform adapters (iPad vs. Windows), and Web Audio count-in |
| [docs/MUSIC_PIPELINE.md](docs/MUSIC_PIPELINE.md) | Python offline ETL pipeline: public-domain datasets, `music21` cleaning, phrase-aware excerpt slicing, and calibrated difficulty scoring |
| [docs/STRATEGY_AND_PRACTICES.md](docs/STRATEGY_AND_PRACTICES.md) | Milestone roadmap, testing pyramid, GitHub Actions CI/CD, sideloading workflow, and AI/vibe-coding guardrails |
| [docs/IPAD_SIDELOADING.md](docs/IPAD_SIDELOADING.md) | Step-by-step guide to trigger the free macOS `.ipa` workflow and sideload onto iPad via SideStore/AltStore |

---

## Current Project Status

**Milestone 3 Complete:** Native iPad Capacitor 9 shell wired up! Includes our custom Swift `CoreMidiPlugin` (`ios-plugin/capacitor-core-midi/` using Apple's `CoreMIDI`, `CABTMIDICentralViewController` BLE MIDI picker, and screen keep-awake), native iOS `Documents/user.db` persistence via `@capacitor/filesystem`, and a free GitHub Actions `macos-latest` workflow (`.github/workflows/build-ipa.yml`) producing sideload-ready `.ipa` artifacts for SideStore/AltStore. Ready to test on your iPad and move into **Milestone 4** (full curated Grade 1–8 corpus & dashboard polish)!

### Quickstart on Windows (PowerShell)

First-time dependency setup (after installing Python/`uv`, Node/`pnpm`, Rust/`wasm-pack`, and optionally GNU Make via `winget install -e --id ezwinports.make`):

```powershell
uv sync --directory pipeline
pnpm --dir frontend install
```

### Makefile Shortcuts

Run `make help` to see all available commands. Both hyphen (`test-back`) and underscore (`test_back`) forms work:

| Command | What It Does |
| :--- | :--- |
| `make dev` | Builds Rust WASM and starts the Vite dev server (`http://localhost:5173`) |
| `make wasm` | Compiles `engine/` (Rust → WASM + `tsify` types) into `frontend/src/wasm-pkg` |
| `make corpus-dev` | Generates the starter offline `frontend/public/corpus_dev.db` via Python (`music21`) |
| `make corpus-full` | Builds the full Grade 1–8 `frontend/public/corpus.db` (PDMX + Popular G1–3 + Fake Book Lead Sheets + DaCapo + Rexiano + MuseTrainer + OpenHymnal + Nottingham + optional gitignored `pipeline/local_custom/`) |
| `make corpus-pd` | Builds an **App-Store-safe** `corpus.db` (`--exclude-gpl --strict-us-pd`: omits GPL-3.0 scores, PDMX `license_conflict` files, post-1930 US copyright works, and `pipeline/local_custom/`) |
| `make build` | Builds Rust WASM + production frontend bundle (`frontend/dist/`) |
| `make test` | Runs **all** checks and tests (backend, WASM build, pipeline, frontend, behavior) |
| `make test-back` / `make test_back` | Rust `cargo fmt --check`, `cargo clippy -- -D warnings`, and `cargo test` |
| `make test-pipeline` / `make test_pipeline` | Python `uv` `ruff check` and `pytest` |
| `make test-front` / `make test_front` | Frontend `tsc --noEmit` typecheck and Vitest unit tests (against real WASM) |
| `make test-behavior` / `make test_behavior` | Cucumber / Playwright BDD browser tests (`frontend/features/*.feature`) |
| `make deploy` | Downloads the latest GitHub Release `.ipa`, checks USB iPad connection interactively, signs & installs via portable `.tools/plumesign.exe` |
| `make deploy-check` | Runs USB iPad, Apple driver (`usbmuxd`), Apple ID, and latest Release preflight checks without installing |

### Cutting SemVer Releases & Publishing the iPad `.ipa`

Versions are kept synchronized across `engine/Cargo.toml`, `pipeline/pyproject.toml`, `frontend/package.json`, and `ios-plugin/capacitor-core-midi/package.json` using Semantic Versioning (`MAJOR.MINOR.PATCH`, tagged `vX.Y.Z`), with automatic [CHANGELOG.md](CHANGELOG.md) updates:

| Command | What It Does |
| :--- | :--- |
| `make release-dry` | Preview the next patch bump & generated changelog entry without modifying files |
| `make patch` | Bump patch (`0.1.0` → `0.1.1`), update `CHANGELOG.md` & lockfiles, run full tests, commit & tag `v0.1.1` |
| `make minor-release` | Bump minor (`0.1.0` → `0.2.0`), update `CHANGELOG.md` & lockfiles, run full tests, commit & tag `v0.2.0` |
| `make major-release` | Bump major (`0.1.0` → `1.0.0`), update `CHANGELOG.md` & lockfiles, run full tests, commit & tag `v1.0.0` |
| `make release VERSION=0.2.0` | Cut an explicit SemVer release (`v0.2.0`) |

Releases never auto-push—review the commit & changelog locally, then run:
```powershell
git push origin main --follow-tags
```
Pushing any `v*` tag automatically compiles the iPad `.ipa` on GitHub Actions and publishes a **GitHub Release** (`Releases` tab on GitHub) with the changelog notes and a 1-tap downloadable **`PianoSightRead-vX.Y.Z.ipa`** asset!

---

## Licensing, Attributions & Distribution Hygiene

* **Application Code:** Licensed under **GNU GPL-3.0** (see [LICENSE](LICENSE)).
* **Score Datasets & Attributions:** See [NOTICE.md](NOTICE.md) for complete citations, including **PDMX** (Long et al., 2024, Zenodo `15571083`, dataset **CC BY 4.0**, individual scores CC0 1.0 / Public Domain Mark 1.0), **DaCapo** (MIT), **Rexiano** (GPL-3.0, optional), **MuseTrainer**, **Open Hymnal Project**, **Nottingham Music Database**, and **music21 / CCARH** (Public Domain).
* **App Store / Permissive Corpus Build:** Run `make corpus-pd` (`--exclude-gpl --strict-us-pd`) to automatically exclude GPL-3.0 score packs, PDMX `license_conflict` files, and post-1930 US copyright works.

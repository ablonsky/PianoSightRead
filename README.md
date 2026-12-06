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

---

## Current Project Status

**Milestone 0 Complete:** Repo skeleton, `pipeline/` (`uv` + `music21`), `engine/` (Rust → WASM + `tsify`), `frontend/` (React + Vite + Vitest + Cucumber/Playwright BDD), and `.github/workflows/ci.yml` are all wired up and verified.

### Quickstart on Windows (PowerShell)

```powershell
# 1. Rust Core Engine tests + WASM build
cargo test --manifest-path engine/Cargo.toml
wasm-pack build engine --target web --out-dir ../frontend/src/wasm-pkg --no-opt

# 2. Python Offline Pipeline (isolated uv venv)
uv sync --directory pipeline
uv run --directory pipeline pytest

# 3. Frontend dev server & tests
pnpm --dir frontend install
pnpm --dir frontend test          # Vitest unit tests (against real Rust WASM)
pnpm --dir frontend test:bdd      # Cucumber / Playwright browser behavior tests
pnpm --dir frontend dev           # Open http://localhost:5173
```

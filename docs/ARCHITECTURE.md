# System Architecture

This document defines the overall architecture, strict layer boundaries, database design, platform abstraction strategy, and Windows-to-iPad deployment pipeline for **PianoSightRead**.

---

## 1. Architectural Pattern: "Functional Core, Imperative Shell"

To keep the frontend and backend unmistakably separated—and to make learning Rust clean and enjoyable—the on-device application follows **Functional Core, Imperative Shell**:

- **Functional Core (`engine/` — Rust → WebAssembly):**
  - Pure, deterministic domain logic.
  - **Zero I/O:** Does not touch the DOM, SQLite, Bluetooth, audio hardware, or system clock directly (timestamps are passed in as explicit parameters).
  - **100% deterministic & testable:** Every algorithm (alignment, grading, Glicko-2 math, excerpt selection) can be tested in milliseconds via `cargo test` with recorded or synthetic MIDI fixtures.
- **Imperative Shell (`frontend/` — React + TypeScript + Capacitor):**
  - Handles all UI rendering (React + OSMD), side effects, platform I/O (BLE MIDI, SQLite, Web Audio metronome), and clock ticks.
  - Communicates with `engine/` exclusively through a small, typed WASM boundary (TypeScript types auto-generated from Rust structs via `tsify`).
- **Offline Data Pipeline (`pipeline/` — Python):**
  - Runs strictly offline on Windows (or CI) to ingest, clean, slice, grade, and package public-domain MusicXML into a read-only SQLite file (`corpus.db`) bundled into the app.
- **Native Shell (`ios/` — Capacitor + Minimal Swift):**
  - Wraps the built frontend + WASM bundle + `corpus.db` into an iPadOS `.ipa`.
  - Exposes only two native capabilities to JS: **CoreMIDI / BLE MIDI** and **Native SQLite**.

---

## 2. Repository & Package Layout

```text
PianoSightRead/
├── README.md
├── docs/                          # Architecture, requirements, pipeline & practices docs
├── pipeline/                      # [PYTHON] Offline corpus ETL & difficulty grading
│   ├── pyproject.toml
│   ├── src/sightread_pipeline/    # Fetchers, cleaners, slicers, analyzers, DB builder
│   ├── tests/                     # pytest unit & golden-file tests
│   └── output/                    # Generated corpus.db (gitignored; published as artifact)
├── engine/                        # [RUST -> WASM] Pure Backend Core Engine
│   ├── Cargo.toml
│   ├── src/
│   │   ├── lib.rs                 # wasm-bindgen entrypoints & exported API
│   │   ├── types.rs               # Shared DTOs (with tsify TS generation)
│   │   ├── midi.rs                # MIDI/BLE packet parsing & note event normalization
│   │   ├── score.rs               # Expected score timeline representation
│   │   ├── evaluator/             # Tempo-guided alignment, grading & Wait Mode FSM
│   │   ├── rating/                # Glicko-2 math & per-skill tracking
│   │   └── selector/              # Adaptive unseen excerpt selection
│   └── tests/                     # Integration tests with JSON MIDI fixtures
├── frontend/                      # [TYPESCRIPT + REACT] UI, OSMD & Platform Adapters
│   ├── package.json
│   ├── vite.config.ts
│   ├── src/
│   │   ├── adapters/              # Platform abstractions (MIDI, SQLite, Audio, Engine)
│   │   ├── renderer/              # OSMD wrapper & note-coloring adapter
│   │   ├── state/                 # Practice session store (calls Engine + Adapters)
│   │   ├── screens/               # Practice, Review, Dashboard, Settings
│   │   └── components/            # Reusable UI widgets & Windows Dev Mock Piano
│   └── tests/                     # Vitest unit & UI smoke tests
├── ios/                           # [CAPACITOR / SWIFT] Generated iOS project + BLE MIDI plugin
│   └── ...                        # Thin Swift CoreMIDI/CABTMIDICentralViewController bridge
└── .github/
    └── workflows/
        ├── ci.yml                 # Fast Linux CI (cargo test, pytest, vitest, tsc)
        └── build-ipa.yml          # On-demand macOS runner -> unsigned/sideloadable .ipa
```

### Hard Boundary Rules
1. `engine/` **never** imports JS/browser APIs (`web-sys` DOM, `Date.now()`, SQLite, etc.)—all inputs (events, timestamps, candidate excerpts) are passed in explicitly.
2. `frontend/` **never** computes accuracy scores, rating deltas, or piece-selection math—it delegates all domain decisions to `engine/`.
3. `pipeline/` **never** runs on the iPad; its sole output contract with the app is the versioned `corpus.db` SQLite schema.

---

## 3. Data Flow During a Sight-Reading Session

```mermaid
sequenceDiagram
    actor Pianist
    participant MIDI as MIDI Adapter<br/>(CoreMIDI / WebMIDI / Mock)
    participant UI as Frontend UI<br/>(React + OSMD)
    participant DB as SQLite Adapter<br/>(corpus.db & user.db)
    participant Core as Rust WASM Engine

    UI->>DB: Fetch user rating, skill stats, candidate unseen excerpts
    UI->>Core: select_next_excerpt(user_profile, candidates)
    Core-->>UI: Selected excerpt_id
    UI->>DB: Load compressed .mxl + pre-extracted score_events JSON
    UI->>UI: Render .mxl in OSMD (clean sheet music)
    UI->>Core: start_session(score_events, config)

    Note over Pianist,UI: Preview & 1-Bar Web Audio Count-In

    loop While Playing
        Pianist->>MIDI: Plays piano keys (BLE MIDI)
        MIDI->>UI: Normalized MidiEvent (pitch, velocity, timestamp_ms)
        UI->>Core: push_midi_event(event)
        Core-->>UI: Live feedback delta (optional if live-coloring enabled)
    end

    UI->>Core: finish_session(end_timestamp_ms)
    Core-->>UI: SessionResult (note grades, pitch%, rhythm%, new Glicko-2, skill deltas)
    UI->>UI: Color OSMD noteheads (green/yellow/red) & show Review Card
    UI->>DB: Persist Attempt + updated UserProfile into user.db
```

---

## 4. Database Architecture (`corpus.db` vs. `user.db`)

Splitting storage into **two separate SQLite databases** is a critical architectural choice:
- **`corpus.db` (Read-Only, Bundled into the App):** Generated offline by `pipeline/` and packaged directly inside the app bundle (both `frontend/public/` in dev and inside the iPad `.ipa` resources). It holds the actual compressed `.mxl` scores (both short excerpts and optional full works for "Total Playing" / configurable long-piece sight-reading), pre-extracted `score_events_json`, and calibrated difficulty metadata. Because it is separate from `user.db`, we can replace or upgrade the music library cleanly without risking user progress!
- **`user.db` (Read-Write, Persistent on Device):** Stores user rating, attempt history, and settings. References `corpus.db` items by stable deterministic IDs (`excerpt_id`, `work_id`), tracking full-piece plays independently so playing a full piece still allows its subparts to appear in excerpt practice.

### `corpus.db` Schema (Read-Only)

```sql
-- Metadata about the pipeline build
CREATE TABLE corpus_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL -- e.g., schema_version='1', built_at, excerpt_count
);

-- Parent musical works (supports Phase 2 full-piece browsing cleanly!)
CREATE TABLE works (
    work_id TEXT PRIMARY KEY,       -- Stable hash (e.g., source + canonical ID)
    source TEXT NOT NULL,           -- 'pdmx' | 'kernscores' | 'openscore'
    source_license TEXT NOT NULL,   -- 'CC0' | 'Public Domain'
    title TEXT NOT NULL,
    composer TEXT NOT NULL,
    era TEXT,                       -- 'Baroque' | 'Classical' | 'Romantic' | 'Modern'
    total_measures INTEGER NOT NULL,
    overall_difficulty REAL,        -- Calibrated rating (e.g., 400..2400)
    peak_difficulty REAL,           -- Hardest excerpt rating (for Phase 2 readiness badges)
    full_mxl BLOB                   -- Optional in MVP; populated for short works & Phase 2
);

-- Sight-reading excerpts (4-16 bars or naturally short works)
CREATE TABLE excerpts (
    excerpt_id TEXT PRIMARY KEY,    -- Stable deterministic ID (work_id + measure_start + measure_end)
    work_id TEXT NOT NULL REFERENCES works(work_id),
    measure_start INTEGER NOT NULL,
    measure_end INTEGER NOT NULL,
    measure_count INTEGER NOT NULL,
    is_full_work INTEGER NOT NULL DEFAULT 0,

    -- Musical properties
    key_fifths INTEGER NOT NULL,    -- -7..+7 (Circle of fifths)
    mode TEXT NOT NULL,             -- 'major' | 'minor'
    time_sig_num INTEGER NOT NULL,
    time_sig_den INTEGER NOT NULL,
    suggested_bpm INTEGER NOT NULL, -- Sensible sight-reading BPM
    note_count INTEGER NOT NULL,

    -- Calibrated difficulty & skill vector
    difficulty_rating REAL NOT NULL, -- Glicko-2 compatible scale (e.g. 600 = Grade 1, 2000 = Grade 8)
    grade_band INTEGER NOT NULL,     -- 1..8 human-friendly equivalent
    skill_tags_json TEXT NOT NULL,   -- JSON array e.g. ["flat_keys","rh_chords","dotted_rhythm"]
    feature_vector_json TEXT NOT NULL, -- Raw extracted features for future recalibration

    -- Payloads
    mxl_blob BLOB NOT NULL,          -- Compressed MusicXML (.mxl) for OSMD rendering
    score_events_json TEXT NOT NULL  -- Pre-extracted canonical note timeline for Rust Engine!
);

CREATE INDEX idx_excerpts_difficulty ON excerpts(difficulty_rating);
CREATE INDEX idx_excerpts_grade ON excerpts(grade_band);
CREATE INDEX idx_excerpts_work ON excerpts(work_id);
```

> [!TIP]
> **Why store `score_events_json` alongside `mxl_blob`?**
> MusicXML is notoriously complex (voices, repeats, ties, pickup bars, grace notes, divisions). By having Python's `music21` pre-extract the exact canonical note list (expected MIDI pitch, onset beat, duration, hand/staff, measure index, and OSMD mapping key) into `score_events_json` once offline, the Rust engine **never has to parse XML at runtime**! That eliminates an entire class of bugs and keeps the WASM binary tiny and fast.

### `user.db` Schema (Read-Write)

```sql
CREATE TABLE user_profile (
    profile_id INTEGER PRIMARY KEY CHECK (profile_id = 1),
    rating REAL NOT NULL DEFAULT 1000.0,       -- Glicko-2 rating
    rating_rd REAL NOT NULL DEFAULT 350.0,     -- High initial uncertainty for auto-calibration
    rating_vol REAL NOT NULL DEFAULT 0.06,     -- Glicko-2 volatility
    attempts_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE skill_stats (
    skill_tag TEXT PRIMARY KEY,                -- e.g. 'sharp_keys', 'sixteenth_notes', 'lh_density'
    ema_accuracy REAL NOT NULL DEFAULT 0.85,   -- Exponential moving average accuracy (0..1)
    sample_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE attempts (
    attempt_id INTEGER PRIMARY KEY AUTOINCREMENT,
    excerpt_id TEXT NOT NULL,                  -- References corpus.db excerpts.excerpt_id
    mode TEXT NOT NULL,                        -- 'rated_tempo' | 'unrated_wait' | 'unrated_tempo'
    played_at TEXT NOT NULL,
    bpm_used INTEGER NOT NULL,
    pitch_accuracy REAL NOT NULL,              -- 0.0..1.0
    rhythm_accuracy REAL NOT NULL,             -- 0.0..1.0
    composite_score REAL NOT NULL,             -- 0.0..1.0
    rating_before REAL,
    rating_after REAL,
    summary_json TEXT NOT NULL                 -- Compact error summary (missed/wrong/extra counts)
);

CREATE INDEX idx_attempts_excerpt ON attempts(excerpt_id);
CREATE INDEX idx_attempts_played_at ON attempts(played_at);

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
```

---

## 5. Platform Abstraction (Windows Dev vs. iPad Runtime)

Because 95% of development happens on Windows, the frontend talks to clean TypeScript interfaces (`adapters/`) whose implementation swaps automatically at startup (`Capacitor.isNativePlatform()`):

| Capability | Windows Browser (Dev Mode) | iPadOS App (Capacitor Native) |
| :--- | :--- | :--- |
| **Core Engine** | Rust compiled to WASM (`wasm-pack`) | Identical Rust WASM binary |
| **Sheet Music** | OSMD (in Chrome/Edge) | Identical OSMD (in WKWebView) |
| **SQLite** | `sql.js` (WASM SQLite) + IndexedDB persistence for `user.db` | `@capacitor-community/sqlite` (native iOS SQLite) |
| **MIDI Input** | Web MIDI API (for real USB/BLE piano on Windows) + **Built-in Mock Piano / Auto-Play Simulator** | Custom thin Capacitor Swift plugin using iOS **CoreMIDI** + `CABTMIDICentralViewController` (native Apple BLE MIDI pairing sheet!) |
| **Metronome Audio** | Web Audio API synthesized click | Web Audio API synthesized click (with iOS audio session unlock on first tap) |

> [!NOTE]
> **Why `CABTMIDICentralViewController` on iPad is a huge win:**
> Apple provides a built-in UIKit view controller (`CoreAudioKit.CABTMIDICentralViewController`) specifically for scanning and connecting Bluetooth MIDI pianos! Wrapping that in ~100 lines of Swift inside a local Capacitor plugin avoids reinventing BLE GATT parsing *and* handles standard iOS BLE MIDI reconnection automatically through CoreMIDI.

---

## 6. Zero-Cost Windows → iPad Deployment Pipeline

1. **Develop & Test on Windows:** Run Vite dev server + `cargo test` + `pytest`. Iterate instantly with hot reload and Mock/Web MIDI.
2. **Push to GitHub (Public Repo):** Linux GitHub Actions workflow runs all tests automatically.
3. **Build iPad `.ipa` in the Cloud (Free):** Trigger the `build-ipa.yml` workflow (`workflow_dispatch` or git tag) on GitHub's free `macos-latest` runner:
   - Compiles Rust → WASM (`wasm-pack build --target web`)
   - Builds React frontend (`pnpm build`)
   - Copies `corpus.db` into iOS bundle resources
   - Syncs Capacitor (`npx cap sync ios`)
   - Builds an unsigned `.xcarchive` / `.ipa` with `xcodebuild -sdk iphoneos CODE_SIGNING_ALLOWED=NO`
   - Uploads `PianoSightRead.ipa` as a downloadable GitHub Actions artifact.
4. **Sideload to iPad ($0):**
   - Download `PianoSightRead.ipa` onto Windows or directly onto the iPad.
   - Install via **SideStore** (recommended: auto-refreshes the free 7-day Apple ID signature directly on the iPad over Wi-Fi) or **AltStore / Sideloadly** from Windows.

# Frontend & Native Shell Design (`frontend/` & `ios/`)

The frontend is a **React + TypeScript + Vite** single-page app designed specifically for **iPad landscape** (with clean portrait fallback), wrapped into a native iPadOS app using **Ionic Capacitor**.

It acts as the **Imperative Shell**: it owns UI, sheet music engraving (OSMD), Web Audio count-in, and platform adapters (SQLite + MIDI), while delegating all evaluation, grading, rating, and selection logic to the Rust WASM `engine/`.

---

## 1. Frontend Architecture & Directory Structure

```text
frontend/
├── package.json
├── vite.config.ts
├── capacitor.config.ts
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   ├── adapters/                  # Platform abstraction layer (Windows Dev vs. iPad Native)
│   │   ├── engine.ts              # Loads & wraps Rust WASM exports (typed via tsify)
│   │   ├── midi/
│   │   │   ├── types.ts           # MidiTransport interface
│   │   │   ├── nativeMidi.ts      # Capacitor CoreMIDI/BLE MIDI plugin wrapper (iPad)
│   │   │   ├── webMidi.ts         # Browser Web MIDI API wrapper (Windows USB/BLE piano)
│   │   │   └── mockMidi.ts        # Simulated piano + auto-play tester (Windows desk dev)
│   │   ├── db/
│   │   │   ├── types.ts           # CorpusRepo & UserRepo interfaces
│   │   │   ├── nativeSqlite.ts    # @capacitor-community/sqlite (iPad)
│   │   │   └── webSqlite.ts       # sql.js WASM SQLite + IndexedDB save (Windows browser)
│   │   └── audio/
│   │       └── metronome.ts       # Zero-asset Web Audio API count-in & optional click
│   ├── renderer/                  # Sheet Music Abstraction (OSMD)
│   │   ├── types.ts               # SheetRenderer interface (swappable if ever needed)
│   │   ├── osmdRenderer.ts        # OpenSheetMusicDisplay wrapper + note_id -> GNote lookup
│   │   └── coloring.ts            # Applies green/yellow/red SVG notehead styles cleanly
│   ├── state/                     # Lightweight Zustand store orchestrating Session lifecycle
│   │   └── practiceStore.ts       # IDLE -> PREVIEW -> COUNT_IN -> PLAYING -> REVIEW -> WAIT_MODE
│   ├── screens/
│   │   ├── PracticeScreen.tsx     # Primary full-bleed sheet music + compact top toolbar
│   │   ├── DashboardScreen.tsx    # Rating, Grade band, history chart, skill breakdown
│   │   └── SettingsScreen.tsx     # Feedback mode, metronome, BLE MIDI, calibration reset
│   └── components/
│       ├── TopControlBar.tsx      # BPM, Key/Time badge, Start/Stop, MIDI status dot
│       ├── ReviewOverlay.tsx      # Post-play score card (Pitch%, Rhythm%, Rating delta, Next/Wait)
│       ├── MidiConnectModal.tsx   # Triggers Apple BLE MIDI picker (iPad) or device list (Win)
│       └── DevMidiSimulator.tsx   # Dev-only floating bar on Windows (QWERTY / Auto-Play 95%/75%/Sloppy)
└── tests/
    └── ...                        # Vitest adapter & UI smoke tests
```

---

## 2. Core UI Screens & iPad UX Design

Design priorities for sitting at a piano with an iPad on a music stand:
- **Maximum Sheet Music Real Estate:** High contrast (warm off-white/paper background + crisp black notation), minimal chrome, large touch targets (`≥ 44×44pt`) reachable with one hand from the keyboard.
- **No Mid-Play Distractions:** Top bar dims subtly during `PLAYING` state; default feedback is **post-play reveal** (clean notation while reading, instant colored breakdown on completion).
- **Zero Accidental Screen Sleep:** Keep screen awake during practice sessions (`@capacitor-community/keep-awake` on iPad).

### Screen 1: Practice Screen (Home / Default)
```text
+---------------------------------------------------------------------------------+
| [≡ Stats]   Grade 3 (1042)   |  ♩= 84  3/4  D Maj  |  [● BLE Piano] [⚙ Settings] |
+---------------------------------------------------------------------------------+
|                                                                                 |
|                 [  OpenSheetMusicDisplay (OSMD) Grand Staff  ]                  |
|                      (4–16 bars cleanly fitted to 1 screen)                     |
|                                                                                 |
|                  (During Review: notes colored Green / Yellow / Red)            |
+---------------------------------------------------------------------------------+
|  [Preview: Ready]          [ ▶ Start Count-In ]            [ Skip / Unrated ]   |
+---------------------------------------------------------------------------------+
```

### Session State Machine (`practiceStore.ts`)
1. **`LOADING`**: Queries `CorpusRepo` + `UserRepo` → calls Rust `select_next_excerpt()` → loads `.mxl` into OSMD and `score_events_json` into Rust `PracticeSession`.
2. **`PREVIEW`**: Sheet music visible, clean & uncolored. User scans freely (optional scan timer). Metronome preview tap optional.
3. **`COUNT_IN`**: 1 full bar of Web Audio metronome clicks plays at `suggested_bpm` with a clean visual beat indicator (`1 - 2 - 3 - 4`).
4. **`PLAYING`**:
   - Records beat-0 timestamp (`performance.now()`).
   - Metronome stops automatically after count-in (unless user enabled *Continuous Metronome* in Settings).
   - Every incoming MIDI event is forwarded to Rust `session.push_midi(event)`.
   - If *Live Coloring* is toggled ON, OSMD updates note colors in real time; otherwise the score stays clean until completion.
   - Automatically transitions to `REVIEW` shortly after the final beat elapses (e.g., `+1.5` beats grace window) or when user taps **Finish**.
5. **`REVIEW`**:
   - Calls Rust `session.finish(...)` → receives authoritative `SessionResult`.
   - Colors all noteheads on the OSMD SVG (**Green** = accurate, **Amber** = right pitch / off-rhythm, **Red** = missed or wrong pitch).
   - Persists attempt & updated profile into `user.db`.
   - **Background Preload:** Immediately queries `CorpusRepo` + Rust `select_next_excerpt()` in the background to buffer the next excerpt's `.mxl` and `score_events` into memory—*without* changing the displayed score—so the user can study their mistakes for as long as they want and then switch instantaneously on tap.
   - Displays a compact bottom **Review Drawer** (doesn't cover the sheet music!) showing:
     - Pitch %, Rhythm %, Overall %, Rating Delta (`1042 → 1058 (+16)`).
     - Buttons: **[ Next Excerpt → ]** (primary, instant swap from preload buffer), **[ Practice in Wait Mode (Unrated) ]**, and *(Phase 1.5)* **[ 🔊 Hear Reference ]**.
6. **`WAIT_MODE` (Unrated)**:
   - Reuses the same OSMD render with OSMD's built-in cursor active.
   - Calls Rust Wait Mode evaluator; cursor advances chord-by-chord as the pianist presses the exact required keys.

### Screen 2: Progress Dashboard
- Current Sight-Reading Rating & Grade 1–8 badge (with "Calibrating — X/8 pieces" indicator while `RD > 120`).
- Rating progression line chart over recent sessions.
- **Skill Profile Breakdown:** Simple horizontal bars for tracked skills (`Flat Keys`, `Sharp Keys`, `Accidentals`, `Rhythm/16ths`, `Chords`, `LH Density`, `Leaps`) + toggle for **Target Weaknesses Mode**.
- Recent attempts log (work title, composer, date, accuracy, rating change).

### Screen 3: Settings & MIDI Setup
- **Bluetooth MIDI Connection:** Opens native iOS BLE MIDI device sheet on iPad (shows live pressed-key visual tester: e.g., `C4 (vel 78)` so you immediately verify connection!).
- **Feedback Display:** `Post-Play Reveal (Default)` vs. `Live Coloring While Playing`.
- **Metronome:** `Count-In Only (Default)` vs. `Continuous Click Through Piece`, plus volume slider.
- **Practice Mode:** `Balanced Adaptive (Default)` vs. `Target Weaknesses`.
- **Calibration:** Option to re-run calibration (`RD = 350`) or pick a starting Grade 1–8 estimate.

---

## 3. Sheet Music Rendering & Note Coloring (`renderer/osmdRenderer.ts`)

### Why OSMD + Deterministic `note_id` Mapping Works Cleanly
To color individual notes accurately after Rust grades them, we need a rock-solid link between `ExpectedNote.note_id` (from `pipeline/`) and OSMD's rendered SVG elements:
1. During `pipeline/` export, we assign each non-rest note a deterministic key based on its canonical musical coordinates:
   `note_id = "m{measure_idx}_s{staff}_b{onset_ticks}_p{midi_pitch}"` (with tie-index suffix if needed).
2. Right after `osmd.render()` completes in `osmdRenderer.ts`, we walk OSMD's `GraphicSheet` (`measureList → staffEntries → graphicalVoiceEntries → graphicalNotes`) **once** and build an in-memory map:
   `Map<string, SVGElement[]>` mapping each `note_id` to its rendered SVG `<g class="vf-stavenote">` / notehead elements.
3. Coloring a note is then an `O(1)` DOM attribute update (`element.style.fill = color` / CSS class toggle)—zero re-rendering of OSMD required, taking `< 2ms` for an entire 16-bar excerpt!

### OSMD Layout Settings for 1-Screen iPad Sight-Reading (and Auto-Scroll Roadmap)
- Disable verbose title/subtitle/composer margins inside OSMD (render a sleek 1-line header in React instead to save vertical staff space).
- Auto-fit `osmd.zoom` based on viewport height and excerpt measure count so standard 4–16 bar excerpts always fit comfortably on a single iPad screen without vertical scrolling.
- **Phase 1.5 / Phase 2 Auto-Scroll:** When an excerpt or full piece exceeds comfortable single-screen readability (minimum legible zoom threshold), allow smooth measure-following vertical auto-scroll driven by the active beat/cursor position rather than shrinking notation below readable size.

---

## 4. Native iPad Shell & Platform Adapters (`ios/` & `adapters/`)

### Bluetooth MIDI on iPad (`ios/` Custom Capacitor Plugin — ~120 Lines of Swift)
Rather than fighting raw BLE GATT UUIDs in JS, our minimal local Capacitor plugin (`CapacitorCoreMidi`) uses Apple's native frameworks:
- **`CoreAudioKit.CABTMIDICentralViewController`**: One method `openBluetoothMidiPicker()` presents Apple's official iOS Bluetooth MIDI pairing popup right over the app.
- **`CoreMIDI` (`MIDIClientCreateWithBlock` + `MIDIInputPortCreateWithProtocol`)**: Automatically listens to *every* connected BLE MIDI and USB MIDI source on the iPad and emits `midiPacket` events (`{ bytes: number[], timestampMs: number }`) straight to JS with sub-millisecond hardware timestamps!

### Windows Dev-Mode MIDI Simulator (`DevMidiSimulator.tsx`)
Only bundled/visible in dev mode (`import.meta.env.DEV`) on Windows:
- **Web MIDI Toggle:** Connect a real piano to Windows via USB/Bluetooth and play directly in Chrome/Edge.
- **Auto-Play Test Buttons:** One-click simulated performances fed directly through the exact same `MidiTransport` pipeline:
  - `Simulate Perfect (100%)`
  - `Simulate Good Sight-Read (~88%, slight rubato)`
  - `Simulate Struggling (~62%, missed LH + wrong notes)`
- **Computer Keyboard Piano:** Optional QWERTY octave mapping for quick Wait Mode sanity checks.

### Audio Engine (`adapters/audio/metronome.ts`)
- **MVP:** Pure Web Audio API oscillator/envelope click generator (accented high tick on beat 1, softer tick on beats 2–N) scheduled ahead via Web Audio `AudioContext.currentTime` lookahead (rock-solid timing, zero audio files needed!).
- **iOS Audio Gotcha Handled:** Unlocks `AudioContext.resume()` inside the user's "Start" tap gesture so iPadOS Safari/WKWebView never mutes the count-in.
- **Phase 1.5 Nice-to-Have:** Plug in a lightweight offline Web Audio piano synth (e.g., `smplr` with a compact local Acoustic Grand Piano sample bank bundled in `public/assets/`) strictly for optional post-play reference playback.

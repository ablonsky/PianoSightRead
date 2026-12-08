# Requirements & Feature Specification

This document captures the functional requirements, non-functional constraints, core user flows, and phased scope for **PianoSightRead**.

---

## 1. Non-Functional Requirements & Hard Constraints

| ID | Constraint | Decision / Requirement |
| :--- | :--- | :--- |
| **NFR-1** | **Zero Cost** | $0 ongoing or upfront cost. No paid Apple Developer license ($99/yr), no paid APIs, no paid sheet-music licenses. |
| **NFR-2** | **Windows Dev → iPad Target** | Primary development happens on Windows 10/11; target runtime device is an iPad (iPadOS). Personal use only (no App Store distribution). |
| **NFR-3** | **100% Offline Runtime** | Zero external network calls during practice. All scores, difficulty metadata, evaluation logic, and user progress reside locally on the iPad. |
| **NFR-4** | **Open Source & Legal Music** | Repo remains open source (GitHub). All bundled sheet music must be public domain or CC0-licensed. |
| **NFR-5** | **Strict Frontend / Backend Split** | Business logic (MIDI evaluation, scoring, rating, selection) must be physically separated from UI rendering so changes can be reviewed and tested independently. |
| **NFR-6** | **Reuse Proven Libraries** | Prefer mature open-source packages (`music21`, `OSMD`, `Capacitor`, SQLite plugins) over building engraving, MusicXML parsing, or BLE MIDI stacks from scratch. |
| **NFR-7** | **Low-Latency Responsiveness** | MIDI note ingestion and audio count-in should feel instantaneous (< 30ms perceived latency). Sheet music rendering for a 4–16 bar excerpt should complete in < 500ms on iPad. |
| **NFR-8** | **Compact Storage Footprint** | Store scores as compressed MusicXML (`.mxl`) blobs inside SQLite so 2,000–5,000 excerpts fit comfortably within ~15–40 MB. |

---

## 2. Core Functional Requirements (MVP)

### FR-1: Bluetooth MIDI Connectivity
- Discover, pair/connect, and reconnect to standard **BLE MIDI** digital pianos on iPadOS via native CoreMIDI / CoreBluetooth.
- Display clear connection status (connected device name, live key-press indicator / sanity check).
- Support USB MIDI on iPad (via CoreMIDI automatically) and Web MIDI / simulated piano input during Windows browser development.

### FR-2: Sheet Music Display
- Render standard piano grand-staff sheet music (treble + bass clefs, key signatures, time signatures, dynamics/articulations, ties, chords, ledger lines) from compressed `.mxl` files using **OpenSheetMusicDisplay (OSMD)**.
- Optimize layout for **iPad landscape** (and gracefully handle portrait) so a single 4–16 bar excerpt fits on one screen without mid-play page turns.
- Support visual note feedback by coloring rendered noteheads (e.g., **green** = correct, **yellow/amber** = right pitch but off-rhythm, **red** = missed/wrong pitch, plus indicator for extra notes).

### FR-3: Onboard Public-Domain Music Library
- Ship a pre-built, read-only SQLite database (`corpus.db`) generated offline by the Python pipeline.
- Contain real public-domain solo piano repertoire sliced cleanly into **4–16 bar musical excerpts** (plus naturally short full pieces like chorales/minuets).
- Track metadata per excerpt: parent work/composer, measure range, key signature, time signature, target sight-reading BPM, estimated difficulty rating (continuous score + Grade 1–8 equivalent), and musical skill tags.
- Maintain a separate read-write SQLite database (`user.db`) for user rating history, per-skill statistics, attempt logs, and "seen/unseen" freshness tracking.

### FR-4: Practice Session Flow (Tempo-Guided Sight-Reading)
1. **Excerpt Presentation & Preview:**
   - App selects an **unseen** excerpt near the user's current sight-reading threshold.
   - Displays sheet music, title/composer (optional/subtle), key/time signature, and target sight-reading BPM.
   - User can scan the score freely before starting (optional configurable preview timer).
2. **Count-In & Performance:**
   - User initiates play via on-screen **Start** button (or optional MIDI trigger key).
   - **1-bar Web Audio metronome count-in** plays at target BPM.
   - By default, **metronome stops after count-in** so the player keeps internal pulse (configurable toggle to keep metronome ticking through the excerpt).
   - User plays continuously through the excerpt without stopping.
3. **Evaluation & Feedback:**
   - Core engine evaluates **pitch accuracy** and **rhythmic timing** using a forgiving alignment algorithm (handling slight tempo drift and preventing one mistake from cascading across subsequent measures).
   - **Feedback Display Mode (Configurable):**
     - *Default:* Clean score while playing, full green/yellow/red note coloring revealed immediately upon completion (prevents mid-read distraction).
     - *Optional:* Live real-time note coloring as each beat passes.
   - Displays summary card: Pitch %, Rhythm %, Composite Score %, Rating Change (`+14` / `-8`), and highlighted trouble spots.
   - **Background Preload:** As soon as the Review screen appears, the app silently selects and loads the next excerpt in memory—keeping the current annotated score on screen until the user finishes reviewing and taps **Next**, making transitions instant.
4. **Post-Attempt Actions:**
   - **Next Sight-Reading Piece:** Immediately displays the already-preloaded unseen excerpt calibrated to the updated rating.
   - **Practice in Wait Mode (Unrated):** Replay the same excerpt with the cursor waiting at each beat/chord until the right keys are pressed—strictly unrated so repeating a seen piece never inflates sight-reading rating.

### FR-5: Adaptive User Rating & Skill Profiling
- Maintain a continuous **Glicko-2** sight-reading rating (with rating deviation `RD` and volatility) mapped to familiar **Grade 1–8** labels for readability.
- **Auto-Calibration:** New users start with high uncertainty (`RD`), so the first ~5–10 attempts act as a rapid placement test that converges quickly to their true sight-reading threshold (~80–90% first-try fluency).
- Update user rating after every completed **first-sight** rated attempt based on actual performance vs. expected performance given the excerpt's difficulty rating.
- Track lightweight **per-skill accuracy profiles** (e.g., Sharp/Flat Key Signatures, Accidentals, Rhythm/Subdivisions, Left-Hand Density, Chords/Polyphony, Melodic Leaps).
- Support two selection modes:
  - **Balanced Adaptive (Default):** Picks unseen excerpts near the user's rating across varied styles/keys.
  - **Target Weaknesses (Optional Toggle):** Biases selection toward excerpts containing skills where the user underperforms.

### FR-6: Progress & History
- View current sight-reading rating, Grade equivalent, rating trend over time, recent sessions, and per-skill strength/weakness radar or bar summary.
- Reset calibration / adjust starting level manually if desired.

---

## 3. Phased Scope & Explicitly Deferred Features

To prevent scope creep while keeping the architecture future-proof, features are grouped into clear phases:

### Phase 1 — Core MVP
- Python pipeline ingesting clean solo-piano public-domain corpus → `corpus.db` (initial ~500–2,000 curated excerpts).
- Rust WASM Core Engine: MIDI decoder, Tempo-Guided forgiving evaluator, unrated Wait Mode, Glicko-2 rating + skill tags, adaptive unseen excerpt selector.
- React + OSMD Frontend: Practice screen, Post-play/Live coloring toggle, Count-in metronome (continuous click toggle), BLE MIDI connection modal, Rating/Skills dashboard.
- Windows dev adapters (Web MIDI + Mock Piano Simulator + `sql.js`) and iPad Capacitor shell (native CoreMIDI/BLE MIDI + SQLite) built via GitHub Actions.

### Phase 1.5 — Polish & Nice-to-Haves
- **Enhanced Count-In UX (Non-4/4 Clarity):** Stronger visual pre-roll / compound-meter accenting (e.g., 6/8 two-beat vs. six-beat feel, animated cursor lead-in on bar 1) so starting on the exact downbeat is effortless in every time signature.
- **Lightweight Offline Piano Synth (Review Playback):** Bundled compact Web Audio synth / tiny SF2 sample set to play back the reference excerpt during the post-play review screen (and optionally compare "your recording vs. reference").
- **Smart Unseen Cooldown & Recycling:** Preserve strictly unseen priority over the long term, with a configurable cooldown (e.g., `~7+ days`) allowing older excerpts to recycle gracefully once a rating band's unseen pool is exhausted or stale.
- **Auto-Scroll for Longer Excerpts:** Keep single-screen fit as the default, while enabling smooth vertical/measure-following auto-scroll whenever a musically coherent excerpt won't comfortably fit on one screen.
- **Practice Filters:** Let the user temporarily focus a session on specific key signatures, composers, eras, or tempo caps (rated or unrated).
- **Hands-Separate Practice Mode (Unrated):** Isolate Left Hand or Right Hand during Wait Mode review.
- **MIDI Start/Next Shortcuts:** Tap lowest A0 / highest C8 key on the piano to start count-in or advance to the next excerpt hands-free!

### Phase 2 — Full-Piece Library & Playthroughs
- **Library Browser ("Total Playing"):** Browse full works stored in `corpus.db` grouped by composer, era, and difficulty—served separately from standard short-excerpt sight-reading.
- **"Ready to Sight-Read" Highlights:** Visually badge full works whose overall & peak-measure difficulty falls within the user's current sight-reading rating.
- **Configurable Long Pieces in Sight-Reading:** Optional setting allowing full/long pieces to appear inside regular sight-reading rotation. Playing a full piece tracks its completion independently so its **subparts (individual excerpts)** are still allowed to appear in excerpt practice.
- **Full-Piece Auto-Scroll / Page Turns:** Multi-page / smooth measure-following OSMD auto-scroll for playing complete pieces from start to finish.
- **Custom MusicXML Import:** Allow importing personal `.mxl`/`.musicxml` files from the iPad Files app into `user.db` for unrated practice.

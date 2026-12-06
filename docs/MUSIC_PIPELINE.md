# Offline Music Ingestion & Grading Pipeline (`pipeline/`)

The offline pipeline is written in **Python** (your home turf!) and runs locally on Windows to transform raw public-domain music corpora into the compact, pre-analyzed, read-only **`corpus.db`** SQLite file bundled into the iPad app.

Using **`music21`**—the gold-standard Python computational musicology library—saves us from reinventing MusicXML parsing, tie resolution, key/meter analysis, or score slicing.

---

## 1. Public-Domain Music Sources & Licensing

To keep the repo legally clean, $0 cost, and high quality (avoiding noisy PDF/OCR scans), the pipeline ingests from **three curated public-domain / CC0 digital-symbolic datasets**:

| Source | Format | License | Strengths for Piano Sight-Reading |
| :--- | :--- | :--- | :--- |
| **1. KernScores / Humdrum (Stanford CCARH)** | `.krn` (native `music21` import!) | Public Domain / Academic Open Data | Spotless, human-verified classical encodings: Bach (Chorales, Anna Magdalena, 2/3-Part Inventions, WTC), Mozart/Haydn/Beethoven Sonatas, Chopin Preludes & Mazurkas, Scott Joplin Rags. **Best starting dataset for MVP!** |
| **2. PDMX (Public Domain MusicXML)** | `.mxl` + `PDMX.csv` metadata | CC0 / Public Domain | Massive curated subset (~250k scores) of public-domain MuseScore uploads with **built-in quality, rating, and deduplication columns**. Filtering `is_best_unique_arrangement == True`, `subset:rated_deduplicated`, and solo piano (`n_tracks == 1`, piano instrument) yields thousands of graded pedagogical pieces (Beyer, Czerny, Burgmüller, Clementi, Gurlitt, Schumann, Diabelli) that cover **Grades 1–4** where classical sonatas are often too hard! |
| **3. OpenScore (GitHub)** | `.mscx` / `.mxl` | CC0 | Human-engraved, proofread public-domain scores with clean dynamics, slurs, and layout—great for high-quality additions and Phase 2 full-piece browsing. |

> [!IMPORTANT]
> **Why combining KernScores + PDMX (filtered) is essential:**
> Pure concert repertoire (Beethoven/Chopin/WTC) clusters heavily in **Grades 5–8**. Including filtered public-domain pedagogical works from **PDMX** (Beyer Op. 101, Czerny Op. 599/823, Burgmüller Op. 100, Clementi Op. 36, Schumann Op. 68, Gurlitt, Bach Anna Magdalena) ensures smooth, dense coverage across **Grades 1 through 8+**.

---

## 2. Pipeline Architecture & Stages

```text
pipeline/
├── pyproject.toml                 # Dependencies: music21, pandas, pydantic, sqlite3, pytest
├── config/
│   ├── sources.yaml               # Download URLs / local raw dataset paths & license metadata
│   └── calibration_anchors.yaml   # Known Grade 1-8 benchmark pieces for calibrating difficulty math
├── src/sightread_pipeline/
│   ├── cli.py                     # CLI entrypoint: fetch -> ingest -> slice -> analyze -> build-db
│   ├── ingest/
│   │   ├── kernscores.py          # Downloads/loads .krn collections
│   │   ├── pdmx.py                # Filters PDMX.csv metadata for clean solo piano CC0 .mxl
│   │   └── openscore.py           # Loads OpenScore piano works
│   ├── clean.py                   # Validation: 2-staff grand staff, pitch bounds, measure integrity
│   ├── slicer.py                  # Phrase-aware 4-16 bar excerpt slicing + short-work retention
│   ├── analyzer.py                # Extracts difficulty features, skill tags, target sight-read BPM
│   ├── calibrator.py              # Fits/maps raw feature vector -> Glicko-2 rating (600..2200) & Grade 1-8
│   ├── event_extractor.py         # Exports canonical score_events_json (matched to OSMD note_ids)
│   └── db_builder.py              # Compresses .mxl blobs & writes versioned corpus.db + QA report
└── tests/
    └── ...                        # pytest tests on sample .mxl/.krn fixtures
```

### Stage-by-Stage Processing Flow

#### Stage 1: Ingestion & Strict Quality Filtering (`ingest/` + `clean.py`)
Every raw score must pass strict automated sanity checks before entering the pipeline (garbage in = miserable sight-reading):
- **Instrumentation:** Strictly solo piano (exactly 2 staves: treble + bass; reject orchestral reductions, 4-hand duets, vocal+piano unless explicitly stripped cleanly).
- **Duration & Measure Integrity:** Every measure's beat durations match its time signature (ignoring legal pickup/anacrusis and final incomplete bars); reject corrupted/overfilled measures.
- **Playability Sanity:** All pitches within standard 88-key range (`MIDI 21..108`), no impossible 2-octave single-hand chords, no empty/all-rest stretches (> 2 consecutive full-rest bars).
- **Clean Export Normalization:** Expand or strip ambiguous repeats/DC/DS markings inside sliced excerpts so sight-reading flows strictly left-to-right; keep key/time signatures and clefs explicit on bar 1 of every excerpt!

#### Stage 2: Phrase-Aware Excerpt Slicing (`slicer.py`)
Goal: Every excerpt must fit cleanly on **one iPad screen** and feel musically coherent (never chopped awkwardly mid-phrase or mid-tie).
- **Short Complete Works (`≤ 16` measures):** Kept intact with `is_full_work = 1` (e.g., Bach Chorales, easy Minuets, Preludes, short Czerny/Beyer studies).
- **Longer Works (`> 16` measures):**
  - Slice into **8-bar** (default) or **12-bar / 16-bar** windows (4-bar windows allowed for dense Grade 7–8 passages or slow 12/8 Adagios).
  - Align boundaries to **hypermetric / phrase boundaries** (preferring multiples of 4 or 8 bars, double barlines, rehearsal marks, cadence rests, or phrase endings).
  - **Tie & Boundary Hygiene:** Never start an excerpt on a tied-over note from the previous bar (either shift boundary or detach incoming tie cleanly); clear trailing ties on the final beat; ensure explicit clef, key signature, and time signature appear at Measure 1 of the sliced `.mxl`.
  - **Deduplication:** Hash the pitch/rhythm contour of each excerpt so identical repeated themes (e.g., Sonata exposition vs. recapitulation) don't flood the database with duplicates.

#### Stage 3: Musical Feature Extraction (`analyzer.py`)
Using `music21`, compute an interpretable feature vector per excerpt:

| Dimension | Extracted Features |
| :--- | :--- |
| **Pitch & Key** | Circle-of-fifths distance (`abs(key_fifths)`), accidental density (out-of-key accidentals per bar), ledger-line frequency (notes outside staff), clef changes within a staff. |
| **Rhythm & Meter** | Shortest note value rank (quarter=1, eighth=2, sixteenth=3, 32nd=4), rhythmic variety (distinct duration types), syncopation / dotted / tuplet ratio, compound or irregular meter flag (`6/8`, `9/8`, `5/4`), notes-per-beat density. |
| **Texture & Polyphony** | Max simultaneous notes per hand, average chord size, **hand independence index** (proportion of beats where LH and RH have different onset rhythms or opposing contrapuntal voices). |
| **Spatial / Motor** | Mean and 90th-percentile melodic interval size (leaps > octave), max single-hand chord span (in semitones), large position shifts per bar. |
| **Target Sight-Reading BPM** | Derived from score tempo marking if present, **clamped** to realistic sight-reading speeds based on note density (e.g., preventing a Prestissimo 180 BPM sixteenth-note passage from forcing an impossible sight-read tempo; typically scaled to ~70–85% of concert tempo or derived cleanly from notes-per-second targets). |

#### Stage 4: Difficulty Calibration (`calibrator.py`)
Rather than guessing arbitrary weights:
1. Maintain a small YAML list of **~40–60 known graded anchor pieces** across ABRSM / Henle Grades 1 through 8 (e.g., Beyer Op. 101 ≈ Grade 1 / 600, Burgmüller *Arabesque* ≈ Grade 2–3 / 900, Clementi Op. 36 No. 1 ≈ Grade 3 / 1000, Bach Invention No. 1 ≈ Grade 4–5 / 1300, Mozart K.545 ≈ Grade 5 / 1450, Chopin Prelude Op. 28 No. 4 ≈ Grade 5 / 1400, Bach WTC Fugues ≈ Grade 7–8 / 1900).
2. Fit a simple, transparent regularized linear/ridge regression (or monotonic weighted formula) on our normalized feature vector against these anchor grades so every excerpt gets a calibrated `difficulty_rating` on the **600–2200 Glicko-2 scale** and a `grade_band` (`1..8`).
3. Assign **Skill Tags** via clear thresholds (e.g., `key_fifths >= 3` → `sharp_keys`, `key_fifths <= -3` → `flat_keys`, `accidental_rate > 0.4` → `accidentals`, `has_16ths` → `sixteenths`, `max_chord_size >= 3` → `chords_3plus`, `lh_note_ratio > 0.45` → `lh_density`, `leap_rate > 0.15` → `wide_leaps`).
4. **Future-Proofing:** Because raw `feature_vector_json` is saved in `corpus.db`, we can recalibrate weights anytime—and even log personal empirical accuracy trends later to spot mis-rated excerpts!

#### Stage 5: Canonical Event Extraction & `.mxl` Packaging (`event_extractor.py` + `db_builder.py`)
- Extract `score_events_json` directly from the cleaned `music21.Score` of each excerpt, assigning each note its deterministic `note_id` (`m{measure}_s{staff}_b{ticks}_p{midi}`) and accurately marking `is_tied_continuation` so tied notes aren't double-expected.
- Write each excerpt to standard compressed **`.mxl`** (ZIP-compressed MusicXML, typically ~3–8 KB per 8-bar excerpt!).
- Populate `works` and `excerpts` tables in `corpus.db` (storing `overall_difficulty` and `peak_difficulty` on `works` ready for Phase 2 full-piece browsing).
- Output a **Corpus QA Summary Report** (Markdown/CLI table): total works, total excerpts, histogram of excerpts per Grade 1–8, distribution of keys/meters, and any rejected files with rejection reasons.

---

## 3. Target MVP Corpus Sizing

- **MVP Target:** **~1,000–2,500 curated excerpts** balanced evenly across **Grades 1–8** (at least 150–300 excerpts per grade band).
- **Estimated `corpus.db` Size:** ~10–25 MB total (compressed `.mxl` + JSON + SQLite indexes)—easily fits inside the iPad `.ipa` bundle with fast load times.
- **Dev Subset (`corpus_dev.db`):** A tiny ~30-excerpt fixture database (~300 KB) checked into the repo or generated in 5 seconds so Windows dev & CI tests never need to download the full PDMX archive!

# Changelog

All notable changes to **PianoSightRead** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.10.0] - 2026-12-19

### Frontend & Practice UI
- add local multi-user profiles, lead sheet Wait Mode/Free Play/filtered Next, BLE status UI, layout and bass clef fixes (`f1d4dcc`)

### iPad Native / CoreMIDI
- harden BLE MIDI connection timeout, error teardown, status events, and reset recovery (`c643747`)

### Music Pipeline (Python)
- add Grade 1-2 simple LH pack, strip metronome marks, and refine LH accompaniment grading (`1561fa0`)

## [0.9.0] - 2026-12-18

### Frontend & Practice UI
- add secure in-app MusicXML importer, iPad Imports/ auto-sync, and Broadway Fake Book filter (`551a4a7`)

### iPad Native / CoreMIDI
- add make push-uploads USB script for pushing personal MusicXML files to iPad Imports/ (`7b99981`)

### Music Pipeline (Python)
- add curated Christmas/Broadway lead sheets, popular G1-3 pack, and local_custom importer (`4d47ffa`)

## [0.8.1] - 2026-12-17

### Core Engine (Rust / WASM)
- eliminate one-note live coloring delay for missed, skipped, and wrong-pitch notes (`99c056c`)

### Frontend & Practice UI
- speed up live SVG coloring, show full lead-sheet bar counts, and add Pair New Piano and Forget UI (`8bdb6fc`)
- display PDMX CC BY 4.0 and score source credits in Settings (`c649a76`)

### iPad Native / CoreMIDI
- add broad BLE piano sweep, saved piano persistence, and disconnect/forget support (`97d103d`)

### Music Pipeline (Python)
- keep full-piece lead sheets and trim trailing pickup beats in sliced excerpts (`13aa481`)
- tag PDMX license/US-PD flags and add --strict-us-pd to make corpus-pd (`14b4b0e`)

### Documentation
- add NOTICE.md and README score dataset attributions and App Store hygiene checklist (`5f6fbb9`)

## [0.8.0] - 2026-12-11

### Core Engine (Rust / WASM)
- soften unwanted-note ELO penalty and avoid double-counting held-note re-strikes (`44aa32d`)

### Frontend & Practice UI
- render red unwanted-note dots directly on OSMD sheet music SVG (`c8554e7`)

### Music Pipeline (Python)
- add phrase-aware 6-16 bar slicing, repair ties, strip cheat-sheet words, and prune misattributed PDMX entries (`5307439`)

## [0.7.0] - 2026-12-10

### Core Engine (Rust / WASM)
- flag and penalize unwanted extra notes and held-note re-strikes (`885a26c`)

### Frontend & Practice UI
- fix 6/8 & cut-time metronome pulse, add tempo stepper, show unwanted notes, and keep Next button inline (`891f40d`)

### Music Pipeline (Python)
- calm tempos and expand Grade 1-3 piano & Fake Book repertoire via PDMX, DaCapo, and Nottingham (`2df71fa`)
- add --exclude-gpl flag and make corpus-pd for App-Store-safe Public-Domain builds (`911a9d9`)

## [0.6.0] - 2026-12-09

### Frontend & Practice UI
- add 4-Voice Chorale badge in Library and Stats and allow GPL-3.0 source provenance (`57a1e2b`)

### Music Pipeline (Python)
- fix 4-voice SATB polyphony grading and add 84 two-hand Grade 1-3 piano works (Beyer, Czerny, Burgmuller, easy Christmas) (`c9bc435`)

### Maintenance
- switch repository license to GNU GPL-3.0 (`bfa1634`)

## [0.5.0] - 2026-12-09

### Core Engine (Rust / WASM)
- add flexible-voicing ChordReadingSession evaluator for Fake Book mode (`9d59d33`)

### Frontend & Practice UI
- add separate Chord Reading (Fake Book) mode, OSMD chord/transpose rendering, and Fake Book library (`6693258`)

### Music Pipeline (Python)
- expand Christmas carols and ingest public-domain Fake Book lead sheets with chord symbols (`56f6f68`)

## [0.4.0] - 2026-12-09

### Frontend & Practice UI
- add Home Music Library browser with search, filters, played badges, and Unrated-first launch (`167db8a`)

### Music Pipeline (Python)
- ingest 17 public-domain Open Hymnal Christmas carols & hymns and tag Christmas works (`d37b2b5`)

## [0.3.0] - 2026-12-09

### Core Engine (Rust / WASM)
- alternate single-hand exercises and avoid chaining 1-hand pieces (`3e27614`)

### Frontend & Practice UI
- add Rating Trend chart, corpus.db loader fallback, MIDI dedup guard, and repertoire stats (`09d6a20`)

### iPad Native / CoreMIDI
- release CoreBluetooth fallback when CoreMIDI is online to prevent duplicate notes (`5048f06`)

### Music Pipeline (Python)
- add full lower-grade public-domain corpus builder, LH/RH balance, contour dedup, and authentic tempos (`190a7e5`)

### CI & Releases
- bundle full lower-grade public-domain corpus.db into iPad IPA builds (`f0757eb`)

## [0.2.0] - 2026-12-08

### Core Engine (Rust / WASM)
- let final measure play out completely before auto-finishing (`cbf6d2a`)

### Frontend & Practice UI
- add Home screen, fix iPad scrolling/measure layout/metronome, and show piece provenance (`cf08e5a`)

### Music Pipeline (Python)
- replace synthetic studies with real human Grade 1-2 folk songs and Mozart/Bach works (`1109e90`)

## [0.1.3] - 2026-12-08

### Frontend & Practice UI
- add Clear Log button to MIDI debug panel (`994a5c8`)

### iPad Native / CoreMIDI
- add clearLogs plugin method to reset MIDI diagnostic buffer (`2d46ccb`)

## [0.1.2] - 2026-12-08

### Frontend & Practice UI
- add top-bar piano badge, seamless MIDI connect flow, and opt-in MIDI debug toggle (`2660191`)

### iPad Native / CoreMIDI
- auto-reconnect saved/OS-connected BLE-MIDI piano when CoreMIDI finds no online source (`2808826`)

## [0.1.1] - 2026-12-08

### Core Engine (Rust / WASM)
- add standard BLE-MIDI 1.0 packet decoder and unit tests (`bc3d42a`)

### Frontend & Practice UI
- add MIDI diagnostics panel, BLE inspector, and Copy Log button in Settings (`f4e92a8`)

### iPad Native / CoreMIDI
- harden CoreMidiPlugin with CoreMIDI/BLE diagnostics, swipe-dismiss refresh, and BLE fallback (`f3d5eb9`)

### Maintenance
- prompt for Apple ID email in deploy_ipad.py account login (`4b33547`)
- add interactive make deploy script for portable USB iPad sideloading (`6bd8b4b`)

## [0.1.0] - 2026-12-06

### Added
- **Architecture & Docs:** Complete system architecture, requirements, Rust backend, React frontend, Python music pipeline, development strategy, and iPad sideloading guides.
- **Rust Core Engine (`engine/`):** Pure WASM engine with `tsify` TypeScript type generation, MIDI 1.0 packet decoder, Tempo-Guided forgiving evaluator (chord roll + gentle rubato tolerance + snappy auto-finish), unrated Wait Mode FSM, Glicko-2 adaptive rating, per-skill EMA tracking, and unseen excerpt selector.
- **Python Offline Pipeline (`pipeline/`):** Isolated `uv` pipeline using `music21` to normalize solo-piano & 4-part Bach chorale scores onto a grand staff, slice 4–16 bar excerpts, extract calibrated Grade 1–8 difficulty features, export canonical `score_events_json`, and package `corpus_dev.db`.
- **React + OSMD Frontend (`frontend/`):** Local `sql.js` corpus & persistent `user.db` adapters, OpenSheetMusicDisplay `.mxl` engraving with deterministic green/amber/red notehead coloring, Web Audio 1-bar count-in metronome, Review drawer with background next-excerpt preloading, unrated tempo/Wait Mode retries, Stats & Settings modals, and Windows Dev Mock/QWERTY MIDI simulator with Web Audio piano synth.
- **Native iPad Shell (`ios-plugin/` & CI):** Capacitor 9 setup, custom Swift `CoreMidiPlugin` (CoreMIDI BLE/USB MIDI + Apple's native Bluetooth MIDI picker + screen keep-awake), iOS `Documents/user.db` persistence, and free GitHub Actions macOS `.ipa` build workflow.

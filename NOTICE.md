# Third-Party Notices, Attributions & Distribution Hygiene

PianoSightRead is licensed under the **GNU General Public License v3.0** (`LICENSE`).
All musical repertoire bundled by the offline corpus pipeline consists of real human-composed
scores with explicit source and license provenance stored per work in `corpus.db` and displayed
inside the app.

---

## Musical Score Datasets & Attributions

### 1. PDMX (Public Domain MusicXML Dataset)
* **Citation:** Phillip Long, Zachary Novack, Taylor Berg-Kirkpatrick, and Julian McAuley (2024),
  *PDMX: A Large-Scale Public Domain MusicXML Dataset for Symbolic Music Processing*,
  arXiv:2409.10831 — Zenodo Record [15571083](https://zenodo.org/records/15571083)
  (and accompanying repository [`pnlong/PDMX`](https://github.com/pnlong/PDMX)).
* **Dataset License:** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
* **Individual Score Licenses:** Each selected score carries either
  [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/) or
  [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/) per `PDMX.csv`.
* **Modifications Made:** Selected solo piano works were normalized to a 2-staff grand staff,
  stripped of vocal lyrics and user-added cheat-sheet text annotations, repaired for internal
  ties, and sliced into phrase-aware 6–16 measure sight-reading excerpts.
* **US Public-Domain / App Store Filtering:** Every entry in `pipeline/data/pdmx_grade1_3_pack.zip`,
  `pipeline/data/pdmx_popular_grade1_3_pack.zip`, `pipeline/data/pdmx_simple_lh_grade1_2_pack.zip`,
  and `pipeline/data/pdmx_leadsheets_pack.zip`
  tracks `pdmx_license`, `license_conflict`, and `us_public_domain_safe`. Building with
  `--strict-us-pd` (included in `make corpus-pd`) excludes all entries where
  `license_conflict == true` or whose underlying composition may remain under US copyright
  (e.g., post-1930 Béla Bartók editions), as well as any local personal files in gitignored
  `pipeline/local_custom/`.

### 2. DaCapo Open Piano Library
* **Source:** [`ya-luotao/dacapo`](https://github.com/ya-luotao/dacapo)
* **License:** MIT License (permissive; compatible with both GPL-3.0 and App Store builds).

### 3. Rexiano Open-Source Piano Library
* **Source:** [`EndeavorYen/Rexiano`](https://github.com/EndeavorYen/Rexiano)
* **License:** GNU GPL-3.0.
* **App Store Note:** Cleanly isolated in `pipeline/config/rexiano_beginner.json` and excluded
  automatically when building with `--exclude-gpl` (`make corpus-pd`).

### 4. MuseTrainer Public Domain Library
* **Source:** [`musetrainer/library`](https://github.com/musetrainer/library)
* **License:** Public Domain solo piano scores (`pipeline/config/sources.json`).

### 5. Open Hymnal Project
* **Source:** [`mzealey/openhymnal`](https://github.com/mzealey/openhymnal)
* **License:** Public Domain Christmas carols & classic hymns (`pipeline/config/christmas_carols.json`).

### 6. Nottingham Music Database (Fake Book Lead Sheets)
* **Source:** [`jukedeck/nottingham-dataset`](https://github.com/jukedeck/nottingham-dataset)
* **License:** Public Domain folk tunes, Christmas carols, waltzes, Playford dances, and jigs.

### 7. music21 Corpus & CCARH Collections
* **Source:** MIT `music21` corpus (BSD-3-Clause library), including CCARH / Stanford KernScores,
  J.S. Bach Chorales, Essen Folksong Collection, and Aird's Airs (Public Domain scores).

---

## App Store / Permissive Distribution Checklist

Because Apple's App Store Terms of Service are incompatible with GNU GPL-3.0, if PianoSightRead
is ever prepared for Apple App Store distribution:

1. **Corpus Build:** Run `make corpus-pd` (`sightread-pipeline build-full --exclude-gpl --strict-us-pd`)
   to omit all GPL-3.0 Rexiano scores, all PDMX `license_conflict` files, and all post-1930 US
   copyright works (leaving strictly Public Domain, CC0 1.0, MIT, and CC BY 4.0 PDMX compilation works).
2. **Code License:** Any App Store binary must be distributed under a permissive or dual license
   by the copyright holder(s) of the repository code (not GPL-3.0).
3. **Keep In-App Attribution:** Preserve the **Score Sources & Licenses** section in Settings
   (crediting PDMX under CC BY 4.0 and all other score libraries) and per-piece provenance badges.

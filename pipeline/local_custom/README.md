# Personal Local Custom Scores (Gitignored)

Drop your own legally purchased or personally transcribed MusicXML / ABC scores here to bundle
them into your **local** `corpus.db` (e.g. for sideloading onto your personal iPad) without ever
committing copyrighted files to GitHub.

> **Git Hygiene:** Everything inside `pipeline/local_custom/` (except this `README.md`) is
> ignored by `.gitignore`, and `make corpus-pd` (`--strict-us-pd`) automatically skips this folder.

## Option A: Push Straight to Your USB-Connected iPad (Recommended — Keeps `.ipa` & `corpus.db` 100% Clean!)

Put your personal `.mxl` / `.musicxml` / `.xml` files in `pipeline/local_custom/uploads/`
organized by category subfolder:

```text
pipeline/local_custom/uploads/
├── Broadway/
│   └── My_Showtune.mxl
├── Christmas/
│   └── My_Holiday_Song.mxl
└── SightReading/
    └── My_Piano_Score.mxl
```

Plug in your iPad over USB and run:

```powershell
make push-uploads
# Preview first without copying:
python scripts/push_uploads.py --dry-run
```

This copies the files into `On My iPad → PianoSightRead → Imports/` via Apple File Sharing. The
next time you open PianoSightRead (or tap **`+ Import MusicXML` → `Sync iPad Imports/ Folder`**),
the app runs every file through the exact same client-side validator/sanitizer and saves them into
your private `user.db` (`My Uploads`), without ever touching `corpus.db` or the distributable `.ipa`.

## Option B: Bake Into a Local-Only `corpus.db` Build

```text
pipeline/local_custom/
├── lead_sheets/          # Single-staff melody + chord-symbol charts (.mxl, .musicxml, .xml, .abc)
│   ├── Broadway/         # Subfolder name becomes the category/era (shows under "Broadway / Songbook")
│   │   └── My_Showtune.mxl
│   └── Christmas/        # Shows under "Christmas" filter in Fake Book
│       └── My_Holiday_Song.mxl
├── sight_reading/        # Two-hand solo piano scores (.mxl, .musicxml, .xml, .abc, .krn)
│   └── Broadway/
│       └── My_Piano_Score.mxl
└── metadata.json         # Optional overrides for title / composer / era
```

## Optional `metadata.json`

By default, titles and composers are read from each file's embedded MusicXML/ABC metadata (falling
back to the filename), and subfolder names become the `era` label. You can optionally override any
entry with `pipeline/local_custom/metadata.json`:

```json
{
  "Broadway/I_Dreamed_a_Dream.mxl": {
    "title": "I Dreamed a Dream (Les Misérables)",
    "composer": "Claude-Michel Schönberg",
    "era": "Broadway"
  }
}
```

## Rebuilding Your Local Corpus

```powershell
make corpus-full
```

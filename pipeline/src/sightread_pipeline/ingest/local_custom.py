"""Optional local/personal custom score ingester (gitignored `pipeline/local_custom/`).

Lets a user drop their own legally purchased or personally transcribed `.mxl`, `.musicxml`,
`.xml`, or `.abc` files into:
  - `pipeline/local_custom/lead_sheets/` (Fake Book melody + chord-symbol charts)
  - `pipeline/local_custom/sight_reading/` (2-hand solo piano sight-reading scores)

Subfolder names automatically become the `era` label (e.g. `lead_sheets/Broadway/Song.mxl`
-> era `"Broadway"`, `lead_sheets/Christmas/Song.mxl` -> era `"Christmas"`).
Files under `pipeline/local_custom/` (other than `README.md`) are gitignored and are
automatically excluded whenever `--strict-us-pd` (`make corpus-pd`) is set.
"""

from __future__ import annotations

import hashlib
import json
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path

from music21 import abcFormat, converter, exceptions21, stream

from sightread_pipeline.clean import ScoreValidationError, normalize_to_grand_staff
from sightread_pipeline.ingest.lead_sheets import _extract_lead_sheet_record
from sightread_pipeline.models import LeadSheetRecord

LEAD_SHEET_EXTS = {".mxl", ".musicxml", ".xml", ".abc"}
SIGHT_READING_EXTS = {".mxl", ".musicxml", ".xml", ".abc", ".krn"}
SLUG_RE = re.compile(r"[^a-z0-9]+")


@dataclass(frozen=True)
class LoadedCustomWork:
    work_id: str
    title: str
    composer: str
    era: str
    source: str
    source_license: str
    max_excerpts: int
    grand_staff: stream.Score


def _slugify(text: str) -> str:
    slug = SLUG_RE.sub("_", text.lower()).strip("_")
    return slug[:40] or "score"


def _humanize_stem(stem: str) -> str:
    cleaned = stem.replace("_", " ").replace("-", " ")
    cleaned = " ".join(cleaned.split())
    return cleaned or "Untitled Score"


def _load_metadata_overrides(custom_dir: Path) -> dict[str, dict[str, str]]:
    meta_path = custom_dir / "metadata.json"
    if not meta_path.exists():
        return {}
    try:
        raw = json.loads(meta_path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            return {str(k): v for k, v in raw.items() if isinstance(v, dict)}
    except (OSError, ValueError):
        pass
    return {}


def _iter_score_files(root: Path, allowed_exts: set[str]) -> list[Path]:
    if not root.exists():
        return []
    files = [
        p
        for p in sorted(root.rglob("*"))
        if p.is_file() and p.suffix.lower() in allowed_exts and not p.name.startswith(".")
    ]
    return files


def _resolve_meta(
    file_path: Path,
    base_dir: Path,
    score: stream.Score,
    overrides: dict[str, dict[str, str]],
    default_era: str,
) -> tuple[str, str, str]:
    rel_key = file_path.relative_to(base_dir).as_posix()
    ov = overrides.get(rel_key) or overrides.get(file_path.name) or {}

    md_title = (score.metadata.title if score.metadata else None) or ""
    md_comp = (score.metadata.composer if score.metadata else None) or ""

    title = ov.get("title") or (" ".join(md_title.strip().split()) or _humanize_stem(file_path.stem))
    composer = ov.get("composer") or (" ".join(md_comp.strip().split()) or "Personal Collection")

    # Infer era from first subfolder name if present (e.g., Broadway/, Christmas/)
    rel_parts = file_path.relative_to(base_dir).parts
    folder_era = rel_parts[0].replace("_", " ").strip() if len(rel_parts) > 1 else ""
    era = ov.get("era") or folder_era or default_era
    return title, composer, era


def _make_stable_id(prefix: str, rel_posix: str, stem: str) -> str:
    short_hash = hashlib.sha1(rel_posix.encode("utf-8")).hexdigest()[:8]
    return f"{prefix}_{_slugify(stem)}_{short_hash}"


def collect_local_custom_lead_sheets(
    custom_dir: Path,
) -> tuple[list[LeadSheetRecord], list[tuple[str, str]]]:
    """Ingest user-supplied local Fake Book lead sheets from `custom_dir/lead_sheets/`."""
    ls_dir = custom_dir / "lead_sheets"
    files = _iter_score_files(ls_dir, LEAD_SHEET_EXTS)
    if not files:
        return [], []

    overrides = _load_metadata_overrides(custom_dir)
    records: list[LeadSheetRecord] = []
    rejections: list[tuple[str, str]] = []

    for path in files:
        rel_posix = path.relative_to(ls_dir).as_posix()
        ls_id = _make_stable_id("ls_custom", rel_posix, path.stem)
        try:
            parsed = converter.parse(path)
            scores: list[stream.Score]
            if isinstance(parsed, stream.Opus):
                scores = [s for s in parsed.scores if isinstance(s, stream.Score)]
            elif isinstance(parsed, stream.Score):
                scores = [parsed]
            else:
                rejections.append((rel_posix, f"Unsupported parsed type: {type(parsed).__name__}"))
                continue

            for idx, sc in enumerate(scores):
                item_id = ls_id if len(scores) == 1 else f"{ls_id}_{idx + 1}"
                title, composer, era = _resolve_meta(
                    path, ls_dir, sc, overrides, default_era="Custom"
                )
                rec = _extract_lead_sheet_record(
                    sc,
                    lead_sheet_id=item_id,
                    title=title,
                    composer=composer,
                    era=era,
                    source="Personal Local Library",
                    source_license="Personal Use Only",
                )
                if rec is None:
                    rejections.append(
                        (
                            rel_posix,
                            "No usable melody + chord symbols found (needs >=8 melody notes and >=3 chord symbols)",
                        )
                    )
                else:
                    records.append(rec)
        except (
            OSError,
            ValueError,
            zipfile.BadZipFile,
            abcFormat.ABCHandlerException,
            exceptions21.Music21Exception,
        ) as exc:
            rejections.append((rel_posix, str(exc)))

    return records, rejections


def collect_local_custom_works(
    custom_dir: Path,
) -> tuple[list[LoadedCustomWork], list[tuple[str, str]]]:
    """Ingest user-supplied local 2-hand piano scores from `custom_dir/sight_reading/`."""
    sr_dir = custom_dir / "sight_reading"
    files = _iter_score_files(sr_dir, SIGHT_READING_EXTS)
    if not files:
        return [], []

    overrides = _load_metadata_overrides(custom_dir)
    loaded: list[LoadedCustomWork] = []
    rejections: list[tuple[str, str]] = []

    for path in files:
        rel_posix = path.relative_to(sr_dir).as_posix()
        work_id = _make_stable_id("custom", rel_posix, path.stem)
        try:
            parsed = converter.parse(path)
            if isinstance(parsed, stream.Opus):
                parsed = parsed.scores[0] if parsed.scores else None
            if not isinstance(parsed, stream.Score):
                rejections.append((rel_posix, f"Unsupported parsed type: {type(parsed).__name__}"))
                continue

            title, composer, era = _resolve_meta(
                path, sr_dir, parsed, overrides, default_era="Custom"
            )
            grand = normalize_to_grand_staff(parsed)
            loaded.append(
                LoadedCustomWork(
                    work_id=work_id,
                    title=title,
                    composer=composer,
                    era=era,
                    source="Personal Local Library",
                    source_license="Personal Use Only",
                    max_excerpts=4,
                    grand_staff=grand,
                )
            )
        except (
            OSError,
            ValueError,
            zipfile.BadZipFile,
            ScoreValidationError,
            abcFormat.ABCHandlerException,
            exceptions21.Music21Exception,
        ) as exc:
            rejections.append((rel_posix, str(exc)))

    return loaded, rejections

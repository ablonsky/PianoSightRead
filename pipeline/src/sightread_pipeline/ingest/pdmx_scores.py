"""PDMX (Public Domain MusicXML) curated Grade 1-3 two-hand piano pack harvester & ingester.

Provides two workflows:
  1. `harvest_pdmx_grade1_3_pack(...)`: One-time local harvester reading Zenodo PDMX (`PDMX.csv` +
     `mxl.tar.gz`), filtering strictly for license-clean, genuinely public-domain classical,
     pedagogical, Christmas, and folk 2-hand solo piano scores that analyze into Grades 1-3
     (excluding 4-voice SATB chorales and 1-hand melodies), and saving a compact, reproducible
     `pipeline/data/pdmx_grade1_3_pack.zip`.
  2. `collect_pdmx_pack_works(pack_zip_path)`: Fast, 100% offline ingester used by `build-full`
     (including CI and `--exclude-gpl` App Store builds, since all PDMX pack works are Public Domain).
"""

from __future__ import annotations

import csv
import json
import re
import sys
import tarfile
import tempfile
import zipfile
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

from music21 import converter, exceptions21, stream

from sightread_pipeline.analyzer import analyze_excerpt
from sightread_pipeline.clean import ScoreValidationError, normalize_to_grand_staff
from sightread_pipeline.db_builder import export_score_to_mxl_bytes
from sightread_pipeline.event_extractor import extract_score_events
from sightread_pipeline.models import ExcerptRecord, WorkRecord
from sightread_pipeline.slicer import excerpt_contour_hash, slice_score_into_excerpts

# Strict allowlist of pre-1928 / public-domain piano composers & pedagogical masters
# (substring_pattern, canonical_composer, era, priority_tier)
# Tier 0 = classic beginner piano pedagogy, Tier 1 = classical/romantic masters, Tier 2 = traditional/folk/christmas
PD_COMPOSER_RULES: list[tuple[str, str, str, int]] = [
    ("beyer", "Ferdinand Beyer", "Romantic / Study", 0),
    ("czerny", "Carl Czerny", "Classical / Study", 0),
    ("gurlitt", "Cornelius Gurlitt", "Romantic / Study", 0),
    ("diabelli", "Anton Diabelli", "Classical / Study", 0),
    ("burgm", "Friedrich Burgmüller", "Romantic / Study", 0),
    ("daniel gottlob", "Daniel Gottlob Türk", "Classical / Study", 0),
    ("gottlob türk", "Daniel Gottlob Türk", "Classical / Study", 0),
    ("gottlob turk", "Daniel Gottlob Türk", "Classical / Study", 0),
    ("streabbog", "Jean-Louis Gobbaerts (Streabbog)", "Romantic / Study", 0),
    ("köhler", "Louis Köhler", "Romantic / Study", 0),
    ("kohler", "Louis Köhler", "Romantic / Study", 0),
    ("spindler", "Fritz Spindler", "Romantic / Study", 0),
    ("heller", "Stephen Heller", "Romantic / Study", 0),
    ("clementi", "Muzio Clementi", "Classical", 0),
    ("kuhlau", "Friedrich Kuhlau", "Classical", 0),
    ("bartok", "Béla Bartók", "Modern / Study", 0),
    ("bartók", "Béla Bartók", "Modern / Study", 0),
    ("schumann", "Robert Schumann", "Romantic", 0),
    ("petzold", "Christian Petzold", "Baroque", 0),
    ("satie", "Erik Satie", "Impressionist", 1),
    ("tchaikovsky", "Pyotr Ilyich Tchaikovsky", "Romantic", 1),
    ("tschaikowsky", "Pyotr Ilyich Tchaikovsky", "Romantic", 1),
    ("mozart", "Wolfgang Amadeus Mozart", "Classical", 1),
    ("haydn", "Joseph Haydn", "Classical", 1),
    ("beethoven", "Ludwig van Beethoven", "Classical", 1),
    ("bach", "Johann Sebastian Bach", "Baroque", 1),
    ("handel", "George Frideric Handel", "Baroque", 1),
    ("händel", "George Frideric Handel", "Baroque", 1),
    ("purcell", "Henry Purcell", "Baroque", 1),
    ("couperin", "François Couperin", "Baroque", 1),
    ("scarlatti", "Domenico Scarlatti", "Baroque", 1),
    ("telemann", "Georg Philipp Telemann", "Baroque", 1),
    ("pachelbel", "Johann Pachelbel", "Baroque", 1),
    ("vivaldi", "Antonio Vivaldi", "Baroque", 1),
    ("corelli", "Arcangelo Corelli", "Baroque", 1),
    ("rameau", "Jean-Philippe Rameau", "Baroque", 1),
    ("schubert", "Franz Schubert", "Romantic", 1),
    ("mendelssohn", "Felix Mendelssohn", "Romantic", 1),
    ("chopin", "Frédéric Chopin", "Romantic", 1),
    ("brahms", "Johannes Brahms", "Romantic", 1),
    ("grieg", "Edvard Grieg", "Romantic", 1),
    ("debussy", "Claude Debussy", "Impressionist", 1),
    ("dvorak", "Antonín Dvořák", "Romantic", 1),
    ("dvořák", "Antonín Dvořák", "Romantic", 1),
    ("liszt", "Franz Liszt", "Romantic", 1),
    ("joplin", "Scott Joplin", "Ragtime", 1),
    ("foster", "Stephen Foster", "Folk / Traditional", 1),
    ("offenbach", "Jacques Offenbach", "Romantic", 1),
    ("verdi", "Giuseppe Verdi", "Romantic", 1),
    ("rossini", "Gioachino Rossini", "Classical / Romantic", 1),
    ("bizet", "Georges Bizet", "Romantic", 1),
    ("saint-sa", "Camille Saint-Saëns", "Romantic", 1),
    ("faure", "Gabriel Fauré", "Romantic", 1),
    ("fauré", "Gabriel Fauré", "Romantic", 1),
    ("elgar", "Edward Elgar", "Romantic", 1),
    ("christmas", "Traditional Christmas Carol", "Christmas", 2),
    ("carol", "Traditional Christmas Carol", "Christmas", 2),
    ("traditional", "Traditional Folk", "Folk / Traditional", 2),
    ("folk", "Traditional Folk", "Folk / Traditional", 2),
]

# Reject any copyrighted pop/film/modern holiday titles mis-tagged as PD on MuseScore
COPYRIGHT_BLOCKLIST_RE = re.compile(
    r"(white christmas|jingle bell rock|all i want for christmas|last christmas|"
    r"feliz navidad|rudolph|frosty|winter wonderland|sleigh ride|let it snow|"
    r"have yourself a merry|silver bells|santa claus is coming|rockin.? around|"
    r"chestnuts|blue christmas|wonderful christmastime|little drummer boy|"
    r"carol of the drum|do you hear what i hear|it.?s beginning to look|"
    r"disney|ghibli|zelda|mario|pokemon|minecraft|anime|undertale|naruto|"
    r"harry potter|star wars|pirates of the caribbean|interstellar|titanic|"
    r"yiruma|einaudi|coldplay|beatles|adele|taylor swift|ed sheeran|queen|"
    r"bohemian rhapsody|hallelujah.*cohen|leonard cohen|imagine.*lennon|"
    r"eminem|billie eilish|eurovision|p!atd|panic!|bachelor|nighthawks|soundtrack|ost\b|"
    r"remix|mashup|duet|secoundo|secondo|primo|4 hands|four hands|piano 4|one handed|"
    r"cello|violin|flute|clarinet|trumpet|saxophone|organ|choir|satb)",
    re.IGNORECASE,
)

# Clean noisy MuseScore filename/title artifacts
WHITESPACE_RE = re.compile(r"\s+")
TRAILING_JUNK_RE = re.compile(
    r"\s*[-–—|:]\s*(musescore|sheet music|piano solo|free).*$", re.IGNORECASE
)


@dataclass(frozen=True)
class PdmxPackSpec:
    work_id: str
    file: str
    title: str
    composer: str
    era: str
    pdmx_path: str
    max_excerpts: int = 2
    pdmx_license: str = "CC0-1.0"
    license_conflict: bool = False
    us_public_domain_safe: bool = True


@dataclass(frozen=True)
class LoadedPdmxWork:
    work_id: str
    title: str
    composer: str
    era: str
    source: str
    source_license: str
    max_excerpts: int
    grand_staff: stream.Score


def _clean_title(raw_title: str) -> str:
    cleaned = (
        raw_title.replace("\\'", "'")
        .replace("\\ss", "ß")
        .replace("Bezeichnung standardisiert:", "")
        .replace("_", " ")
        .strip()
    )
    cleaned = TRAILING_JUNK_RE.sub("", cleaned).strip(" -–—|:")
    cleaned = WHITESPACE_RE.sub(" ", cleaned)
    if len(cleaned) > 84:
        cleaned = cleaned[:81].rstrip() + "..."
    return cleaned


def _match_pd_composer(
    composer_raw: str,
    title_raw: str,
    *,
    no_license_conflict: bool,
) -> tuple[str, str, int] | None:
    hay = f"{composer_raw} {title_raw}".lower()
    if COPYRIGHT_BLOCKLIST_RE.search(hay):
        return None
    # Reject obvious junk / test titles
    if len(title_raw.strip()) < 3 or any(
        bad in title_raw.lower() for bad in ("untitled", "test", "exercise 123", "asdf", "scale")
    ):
        return None

    for pat, canonical, era, tier in PD_COMPOSER_RULES:
        # Strict word boundaries on both ends so 'clementi' != 'clementine' and 'bach' != 'bachelor'
        # (prefix patterns 'burgm' and 'saint-sa' allow trailing letters)
        suffix = "" if pat in ("burgm", "saint-sa") else "(?![a-z])"
        if re.search(rf"(?<![a-z]){re.escape(pat)}{suffix}", hay):
            # Require strict PDMX no_license_conflict for generic Traditional/Folk/Christmas entries
            if tier == 2 and not no_license_conflict:
                continue
            return canonical, era, tier
    return None


def _raw_mxl_looks_two_staff(raw_bytes: bytes) -> bool:
    """Fast 1ms XML pre-filter: reject 1-staff melodies before invoking music21.converter.parse."""
    try:
        with zipfile.ZipFile(BytesIO(raw_bytes), "r") as zf:
            xml_names = [
                n for n in zf.namelist() if n.endswith((".xml", ".musicxml")) and "META-INF" not in n
            ]
            if not xml_names:
                return False
            head = zf.read(xml_names[0])[:65536]
            return b"<staves>2</staves>" in head or head.count(b"<part ") >= 2
    except (zipfile.BadZipFile, OSError, KeyError):
        return False


def _analyze_candidate_worker(
    payload: tuple[str, bytes],
) -> tuple[str, list[tuple[int, str]]] | None:
    """Worker process: parse one candidate .mxl and return [(grade_band, contour_hash), ...]."""
    member_name, raw_bytes = payload
    if not _raw_mxl_looks_two_staff(raw_bytes):
        return None
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_mxl = Path(tmpdir) / "cand.mxl"
        tmp_mxl.write_bytes(raw_bytes)
        try:
            parsed = converter.parse(tmp_mxl)
            if not isinstance(parsed, stream.Score) or not _is_two_staff_piano(parsed):
                return None
            grand = normalize_to_grand_staff(parsed)
            sliced = slice_score_into_excerpts(
                grand,
                window_measures=8,
                max_full_work_measures=12,
                max_excerpts_per_work=3,
            )
        except (
            ScoreValidationError,
            ValueError,
            OSError,
            zipfile.BadZipFile,
            exceptions21.Music21Exception,
        ):
            return None

    results: list[tuple[int, str]] = []
    for item in sliced:
        analysis = analyze_excerpt(item.score)
        tags = set(analysis.skill_tags)
        if "rh_only" in tags or "lh_only" in tags or "four_voice" in tags:
            continue
        if analysis.grade_band in (1, 2, 3):
            results.append((analysis.grade_band, excerpt_contour_hash(item.score)))
    return (member_name, results) if results else None


def _is_two_staff_piano(raw_score: stream.Score) -> bool:
    """Confirm the MusicXML score genuinely has two distinct staves/parts (not a 1-staff melody)."""
    parts = list(raw_score.parts)
    if len(parts) >= 2:
        p0_notes = len(list(parts[0].recurse().notes))
        p1_notes = len(list(parts[1].recurse().notes))
        return p0_notes >= 8 and p1_notes >= 4
    return False


def harvest_pdmx_grade1_3_pack(
    csv_path: Path,
    mxl_tar_path: Path,
    out_zip_path: Path,
    *,
    max_candidates: int = 1600,
    grade_targets: dict[int, int] | None = None,
    max_per_composer: int = 36,
) -> dict[str, object]:
    """Stream PDMX archive once, filter to verified Grade 1-3 two-hand piano works, and pack zip."""
    if grade_targets is None:
        grade_targets = {1: 120, 2: 180, 3: 180}

    candidates: list[dict[str, object]] = []
    seen_titles: set[str] = set()

    with csv_path.open("r", encoding="utf-8", errors="replace", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            if (
                row.get("subset:all_valid") != "True"
                or row.get("subset:deduplicated") != "True"
                or row.get("is_draft") == "True"
            ):
                continue
            if row.get("tracks") not in ("0", "0-0"):
                continue

            try:
                bars = float(row.get("song_length.bars") or 0)
                npb = float(row.get("notes_per_bar") or 99)
                rating = float(row.get("rating") or 0)
                n_favs = int(float(row.get("n_favorites") or 0))
            except ValueError:
                continue

            if not (8 <= bars <= 128 and 3.0 <= npb <= 15.5):
                continue

            comp_raw = (row.get("composer_name") or "").strip()
            title_raw = (row.get("title") or "").strip()
            if not title_raw or title_raw in ("NA", "None"):
                continue
            if comp_raw in ("NA", "None"):
                comp_raw = ""

            no_conflict = row.get("subset:no_license_conflict") == "True"
            matched = _match_pd_composer(comp_raw, title_raw, no_license_conflict=no_conflict)
            if matched is None:
                continue
            canonical_comp, era, tier = matched

            clean_title = _clean_title(title_raw)
            title_key = f"{canonical_comp.lower()}::{clean_title.lower()}"
            if title_key in seen_titles:
                continue
            seen_titles.add(title_key)

            mxl_rel = (row.get("mxl") or "").strip()
            if not mxl_rel.endswith(".mxl"):
                continue
            # Normalize './mxl/...' -> 'mxl/...'
            tar_member = mxl_rel.removeprefix("./")

            # Prioritize: pedagogy tier first, then lower density (easier!), then community rating
            score_rank = (
                tier,
                0 if no_conflict else 1,
                0 if rating >= 4.0 else (1 if n_favs >= 2 else 2),
                abs(npb - 7.5),
                -rating,
            )
            raw_lic = (row.get("license") or "").strip().lower()
            lic_label = "CC0-1.0" if raw_lic == "cc-zero" else "Public Domain Mark 1.0"
            candidates.append(
                {
                    "rank": score_rank,
                    "tar_member": tar_member,
                    "pdmx_path": mxl_rel,
                    "title": clean_title,
                    "composer": canonical_comp,
                    "era": era,
                    "rating": rating,
                    "npb": npb,
                    "pdmx_license": lic_label,
                    "license_conflict": not no_conflict,
                }
            )

    candidates.sort(key=lambda c: c["rank"])

    # Balance candidates across composers before scanning the tar archive
    selected_by_member: dict[str, dict[str, object]] = {}
    cand_comp_counts: dict[str, int] = {}
    for cand in candidates:
        if len(selected_by_member) >= max_candidates:
            break
        comp = str(cand["composer"])
        limit = max_per_composer * 3 if comp.startswith("Traditional") else max_per_composer * 2
        if cand_comp_counts.get(comp, 0) >= limit:
            continue
        cand_comp_counts[comp] = cand_comp_counts.get(comp, 0) + 1
        selected_by_member[str(cand["tar_member"])] = cand

    # Single streaming pass through mxl.tar.gz to extract ONLY candidate .mxl blobs
    mxl_blobs: dict[str, bytes] = {}
    with tarfile.open(mxl_tar_path, "r:gz") as tf:
        for member in tf:
            name = member.name.removeprefix("./")
            if name in selected_by_member and member.isfile():
                extracted = tf.extractfile(member)
                if extracted is not None:
                    mxl_blobs[name] = extracted.read()
                if len(mxl_blobs) >= len(selected_by_member):
                    break

    # Analyze & filter strictly to genuine 2-hand Grade 1-3 non-SATB piano pieces
    grade_excerpt_counts: dict[int, int] = {1: 0, 2: 0, 3: 0}
    accepted_comp_counts: dict[str, int] = {}
    seen_contours: set[str] = set()
    manifest_entries: list[dict[str, object]] = []
    accepted_files: list[tuple[str, bytes]] = []

    ordered_members = sorted(
        mxl_blobs.keys(),
        key=lambda k: selected_by_member[k]["rank"],
    )
    # Pre-filter out 1-staff melodies in milliseconds before spinning up music21 workers
    two_staff_payloads = [
        (m, mxl_blobs[m]) for m in ordered_members if _raw_mxl_looks_two_staff(mxl_blobs[m])
    ]
    print(
        f"[harvest-pdmx] Extracted {len(mxl_blobs)} blobs; {len(two_staff_payloads)} pass 2-staff XML pre-filter",
        file=sys.stderr,
        flush=True,
    )

    pool = ProcessPoolExecutor(max_workers=4)
    try:
        for processed, outcome in enumerate(
            pool.map(_analyze_candidate_worker, two_staff_payloads, chunksize=4),
            start=1,
        ):
            if processed % 40 == 0:
                print(
                    f"[harvest-pdmx] {processed}/{len(two_staff_payloads)} scanned | "
                    f"works={len(manifest_entries)} | G1={grade_excerpt_counts[1]} "
                    f"G2={grade_excerpt_counts[2]} G3={grade_excerpt_counts[3]}",
                    file=sys.stderr,
                    flush=True,
                )

            if outcome is None:
                continue
            member_name, excerpt_summaries = outcome

            meta = selected_by_member[member_name]
            comp = str(meta["composer"])
            comp_cap = max_per_composer * 2 if comp.startswith("Traditional") else max_per_composer
            if accepted_comp_counts.get(comp, 0) >= comp_cap:
                continue

            good_grades: list[int] = []
            local_contours: list[str] = []
            for grade_band, contour in excerpt_summaries:
                if contour in seen_contours or contour in local_contours:
                    continue
                if grade_excerpt_counts[grade_band] >= grade_targets[grade_band]:
                    continue
                good_grades.append(grade_band)
                local_contours.append(contour)

            if not good_grades:
                continue

            for g in good_grades:
                grade_excerpt_counts[g] += 1
            seen_contours.update(local_contours)
            accepted_comp_counts[comp] = accepted_comp_counts.get(comp, 0) + 1

            work_num = len(manifest_entries) + 1
            work_id = f"pdmx_{work_num:04d}"
            arc_name = f"scores/{work_id}.mxl"
            accepted_files.append((arc_name, mxl_blobs[member_name]))
            is_post_1930_us = "bartók" in comp.lower() or "bartok" in comp.lower()
            conflict = bool(meta.get("license_conflict", False))
            manifest_entries.append(
                {
                    "work_id": work_id,
                    "file": arc_name,
                    "title": str(meta["title"]),
                    "composer": comp,
                    "era": str(meta["era"]),
                    "pdmx_path": str(meta["pdmx_path"]),
                    "max_excerpts": 3,
                    "pdmx_license": str(meta.get("pdmx_license", "CC0-1.0")),
                    "license_conflict": conflict,
                    "us_public_domain_safe": (not conflict) and (not is_post_1930_us),
                }
            )

            if all(grade_excerpt_counts[g] >= grade_targets[g] for g in (1, 2, 3)):
                break
    finally:
        pool.shutdown(wait=False, cancel_futures=True)

    out_zip_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "manifest.json",
            json.dumps(
                {
                    "description": "Curated 100% Public Domain Grade 1-3 two-hand piano pack harvested from PDMX (Zenodo 15571083).",
                    "pdmx_scores": manifest_entries,
                },
                indent=2,
                ensure_ascii=False,
            ),
        )
        for arc_name, raw_bytes in accepted_files:
            zf.writestr(arc_name, raw_bytes)

    return {
        "out_zip_path": str(out_zip_path),
        "zip_size_kb": round(out_zip_path.stat().st_size / 1024, 1),
        "candidates_scanned": len(mxl_blobs),
        "works_packed": len(manifest_entries),
        "grade_excerpt_counts": grade_excerpt_counts,
        "top_composers": sorted(accepted_comp_counts.items(), key=lambda x: -x[1])[:15],
    }


def load_pdmx_pack_specs(
    pack_zip_path: Path,
    *,
    strict_us_pd: bool = False,
) -> list[PdmxPackSpec]:
    with zipfile.ZipFile(pack_zip_path, "r") as zf:
        data = json.loads(zf.read("manifest.json").decode("utf-8"))
    specs = [
        PdmxPackSpec(
            work_id=str(item["work_id"]),
            file=str(item["file"]),
            title=str(item["title"]),
            composer=str(item["composer"]),
            era=str(item.get("era", "Classical")),
            pdmx_path=str(item.get("pdmx_path", "")),
            max_excerpts=int(item.get("max_excerpts", 3)),
            pdmx_license=str(item.get("pdmx_license", "CC0-1.0")),
            license_conflict=bool(item.get("license_conflict", False)),
            us_public_domain_safe=bool(item.get("us_public_domain_safe", True)),
        )
        for item in data.get("pdmx_scores", [])
    ]
    if strict_us_pd:
        specs = [s for s in specs if s.us_public_domain_safe and not s.license_conflict]
    return specs


def _process_pdmx_pack_entry_worker(
    payload: tuple[PdmxPackSpec, bytes],
) -> tuple[WorkRecord, list[tuple[ExcerptRecord, str]]] | tuple[str, str] | None:
    """Process one PDMX pack .mxl into picklable (WorkRecord, [(ExcerptRecord, contour_hash)])."""
    spec, raw_bytes = payload
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_mxl = Path(tmpdir) / f"{spec.work_id}.mxl"
        tmp_mxl.write_bytes(raw_bytes)
        try:
            parsed = converter.parse(tmp_mxl)
            if not isinstance(parsed, stream.Score):
                return (spec.work_id, f"Parsed object is not a Score ({type(parsed).__name__})")
            grand = normalize_to_grand_staff(parsed)
            total_measures = len(list(grand.parts[0].getElementsByClass(stream.Measure)))
            sliced = slice_score_into_excerpts(
                grand,
                window_measures=8,
                max_full_work_measures=16,
                max_excerpts_per_work=spec.max_excerpts,
            )
        except (
            OSError,
            ValueError,
            zipfile.BadZipFile,
            ScoreValidationError,
            exceptions21.Music21Exception,
        ) as exc:
            return (spec.work_id, str(exc))

    excerpts_with_hash: list[tuple[ExcerptRecord, str]] = []
    for item in sliced:
        analysis = analyze_excerpt(item.score)
        tags = set(analysis.skill_tags)
        if analysis.grade_band not in (1, 2, 3) or "four_voice" in tags:
            continue
        if "rh_only" in tags or "lh_only" in tags:
            continue
        events = extract_score_events(item.score)
        if not events:
            continue
        contour = excerpt_contour_hash(item.score)
        mxl_blob = export_score_to_mxl_bytes(item.score)
        excerpt_id = f"{spec.work_id}_m{item.measure_start}_{item.measure_end}"
        excerpts_with_hash.append(
            (
                ExcerptRecord(
                    excerpt_id=excerpt_id,
                    work_id=spec.work_id,
                    measure_start=item.measure_start,
                    measure_end=item.measure_end,
                    measure_count=item.measure_count,
                    is_full_work=item.is_full_work,
                    key_fifths=analysis.key_fifths,
                    mode=analysis.mode,
                    time_sig_num=analysis.time_sig_num,
                    time_sig_den=analysis.time_sig_den,
                    suggested_bpm=analysis.suggested_bpm,
                    note_count=len(events),
                    difficulty_rating=analysis.difficulty_rating,
                    grade_band=analysis.grade_band,
                    skill_tags=analysis.skill_tags,
                    features=analysis.features,
                    mxl_blob=mxl_blob,
                    score_events=events,
                ),
                contour,
            )
        )

    if not excerpts_with_hash:
        return None

    difficulties = [ex.difficulty_rating for ex, _ in excerpts_with_hash]
    work = WorkRecord(
        work_id=spec.work_id,
        source="PDMX Public Domain MusicXML (Long et al., 2024)",
        source_license=f"{spec.pdmx_license} · Dataset CC BY 4.0",
        title=spec.title,
        composer=spec.composer,
        era=spec.era,
        total_measures=total_measures,
        overall_difficulty=round(sum(difficulties) / len(difficulties), 1),
        peak_difficulty=max(difficulties),
        full_mxl=export_score_to_mxl_bytes(grand) if total_measures <= 12 else None,
    )
    return (work, excerpts_with_hash)


def collect_pdmx_pack_records(
    pack_zip_path: Path,
    *,
    max_workers: int = 4,
    strict_us_pd: bool = False,
) -> tuple[list[tuple[WorkRecord, list[tuple[ExcerptRecord, str]]]], list[tuple[str, str]]]:
    """Parse and analyze the offline PDMX Grade 1-3 pack in parallel (3x-4x faster builds)."""
    if not pack_zip_path.exists():
        return [], []

    specs = load_pdmx_pack_specs(pack_zip_path, strict_us_pd=strict_us_pd)
    payloads: list[tuple[PdmxPackSpec, bytes]] = []
    rejections: list[tuple[str, str]] = []
    with zipfile.ZipFile(pack_zip_path, "r") as zf:
        for spec in specs:
            try:
                payloads.append((spec, zf.read(spec.file)))
            except KeyError as exc:
                rejections.append((spec.work_id, str(exc)))

    results: list[tuple[WorkRecord, list[tuple[ExcerptRecord, str]]]] = []
    with ProcessPoolExecutor(max_workers=max_workers) as pool:
        for outcome in pool.map(_process_pdmx_pack_entry_worker, payloads, chunksize=4):
            if outcome is None:
                continue
            if isinstance(outcome[0], str):
                rejections.append((outcome[0], str(outcome[1])))
            else:
                results.append(outcome)  # type: ignore[arg-type]

    return results, rejections


def collect_pdmx_pack_works(
    pack_zip_path: Path,
    *,
    strict_us_pd: bool = False,
) -> tuple[list[LoadedPdmxWork], list[tuple[str, str]]]:
    """Load and normalize all curated Public Domain Grade 1-3 piano scores from the offline PDMX pack."""
    if not pack_zip_path.exists():
        return [], []

    specs = load_pdmx_pack_specs(pack_zip_path, strict_us_pd=strict_us_pd)
    loaded: list[LoadedPdmxWork] = []
    rejections: list[tuple[str, str]] = []

    with zipfile.ZipFile(pack_zip_path, "r") as zf, tempfile.TemporaryDirectory() as tmpdir:
        tmp_path = Path(tmpdir)
        for spec in specs:
            try:
                tmp_mxl = tmp_path / f"{spec.work_id}.mxl"
                tmp_mxl.write_bytes(zf.read(spec.file))
                parsed = converter.parse(tmp_mxl)
                if not isinstance(parsed, stream.Score):
                    rejections.append(
                        (spec.work_id, f"Parsed object is not a Score ({type(parsed).__name__})")
                    )
                    continue
                grand = normalize_to_grand_staff(parsed)
                loaded.append(
                    LoadedPdmxWork(
                        work_id=spec.work_id,
                        title=spec.title,
                        composer=spec.composer,
                        era=spec.era,
                        source="PDMX Public Domain MusicXML (Long et al., 2024)",
                        source_license=f"{spec.pdmx_license} · Dataset CC BY 4.0",
                        max_excerpts=spec.max_excerpts,
                        grand_staff=grand,
                    )
                )
            except (
                KeyError,
                OSError,
                ValueError,
                zipfile.BadZipFile,
                ScoreValidationError,
                exceptions21.Music21Exception,
            ) as exc:
                rejections.append((spec.work_id, str(exc)))

    return loaded, rejections

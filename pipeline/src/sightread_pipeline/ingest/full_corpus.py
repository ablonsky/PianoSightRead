"""Full lower-grade-focused public-domain corpus builder for PianoSightRead.

Combines 100% real human-composed public-domain music from:
  1. Traditional folk songs, lullabies & airs (music21 Essen Folksong & Aird's Airs) — Grades 1-2
  2. Curated public-domain solo piano classics (sources.json manifest: Greensleeves, Petzold
     Minuet in G, Carol of the Bells, Ode to Joy, Canon in D, Satie, Mozart, Chopin, Joplin)
  3. J.S. Bach Lutheran hymns & Christmas Oratorio chorales (music21 CCARH) — Grades 3-5
  4. Modest upper-grade classical/romantic ceiling works (music21) — Grades 5-8

Applies pitch/rhythm contour deduplication, validates calibration anchors, writes corpus.db,
and emits a Markdown QA report.
"""

from __future__ import annotations

from pathlib import Path

from music21 import corpus, stream

from sightread_pipeline.analyzer import analyze_excerpt
from sightread_pipeline.calibrator import format_qa_markdown, validate_calibration_anchors
from sightread_pipeline.clean import ScoreValidationError, normalize_to_grand_staff
from sightread_pipeline.db_builder import build_corpus_db, export_score_to_mxl_bytes
from sightread_pipeline.event_extractor import extract_score_events
from sightread_pipeline.ingest.bach_hymns import collect_bach_hymn_works
from sightread_pipeline.ingest.dacapo_scores import collect_dacapo_works
from sightread_pipeline.ingest.folk_collections import (
    FolkOpusSpec,
    collect_beginner_folk_works,
)
from sightread_pipeline.ingest.lead_sheets import (
    collect_bundled_lead_sheets,
    collect_nottingham_lead_sheets,
)
from sightread_pipeline.ingest.local_custom import (
    collect_local_custom_lead_sheets,
    collect_local_custom_works,
)
from sightread_pipeline.ingest.manifest_scores import collect_manifest_works
from sightread_pipeline.ingest.openhymnal import collect_openhymnal_works
from sightread_pipeline.ingest.pdmx_leadsheets import collect_pdmx_leadsheet_pack
from sightread_pipeline.ingest.pdmx_scores import collect_pdmx_pack_records
from sightread_pipeline.ingest.rexiano_scores import collect_rexiano_works
from sightread_pipeline.models import ExcerptRecord, LeadSheetRecord, WorkRecord
from sightread_pipeline.slicer import excerpt_contour_hash, slice_score_into_excerpts

PIPELINE_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_MANIFEST_PATH = PIPELINE_ROOT / "config" / "sources.json"
DEFAULT_DACAPO_PATH = PIPELINE_ROOT / "config" / "dacapo_beginner.json"
DEFAULT_REXIANO_PATH = PIPELINE_ROOT / "config" / "rexiano_beginner.json"
DEFAULT_PDMX_PACK_PATH = PIPELINE_ROOT / "data" / "pdmx_grade1_3_pack.zip"
DEFAULT_PDMX_POPULAR_PACK_PATH = PIPELINE_ROOT / "data" / "pdmx_popular_grade1_3_pack.zip"
DEFAULT_PDMX_SIMPLE_LH_PACK_PATH = PIPELINE_ROOT / "data" / "pdmx_simple_lh_grade1_2_pack.zip"
DEFAULT_PDMX_LEADSHEETS_PACK_PATH = PIPELINE_ROOT / "data" / "pdmx_leadsheets_pack.zip"
DEFAULT_CHRISTMAS_PATH = PIPELINE_ROOT / "config" / "christmas_carols.json"
DEFAULT_ANCHORS_PATH = PIPELINE_ROOT / "config" / "calibration_anchors.json"
DEFAULT_LOCAL_CUSTOM_DIR = PIPELINE_ROOT / "local_custom"
DEFAULT_CACHE_DIR = PIPELINE_ROOT / ".cache" / "scores"

# Moderate 1-hand warmup folk pool so Grades 1-2 stay predominantly two-hand beginner piano
BALANCED_FOLK_SPECS: list[FolkOpusSpec] = [
    FolkOpusSpec(
        prefix="folk_kinder",
        opus_path="essenFolksong/kinder0.abc",
        composer="Traditional German Folk Song",
        source="Essen Folksong Collection (CCARH / music21)",
        limit=14,
    ),
    FolkOpusSpec(
        prefix="folk_irl",
        opus_path="essenFolksong/irl.abc",
        composer="Traditional Irish Folk Song",
        source="Essen Folksong Collection (CCARH / music21)",
        limit=6,
    ),
    FolkOpusSpec(
        prefix="folk_airds1",
        opus_path="airdsAirs/book1.abc",
        composer="Traditional Scottish / British Air",
        source="Aird's Selection of Scotch, English, Irish & Foreign Airs (1782, music21)",
        limit=8,
    ),
]

# Modest Grade 5-8 ceiling repertoire from bundled music21.corpus (light density by design)
UPPER_GRADE_CLASSICS: list[tuple[str, str, str, str, str, str, int]] = [
    (
        "m21_bach_bwv846",
        "bach/bwv846.mxl",
        "Prelude in C Major, BWV 846",
        "Johann Sebastian Bach",
        "Baroque",
        "music21 Corpus (Well-Tempered Clavier)",
        3,
    ),
    (
        "m21_mozart_k545",
        "mozart/k545/movement1_exposition.mxl",
        "Piano Sonata No. 16 in C Major, K. 545 (I. Allegro)",
        "Wolfgang Amadeus Mozart",
        "Classical",
        "music21 Corpus (Mozart)",
        2,
    ),
    (
        "m21_clara_schumann_op1_1",
        "schumann_clara/polonaise_op1n1.mxl",
        "Polonaise in E-flat Major, Op. 1 No. 1",
        "Clara Schumann",
        "Romantic",
        "music21 Corpus (Clara Schumann)",
        2,
    ),
    (
        "m21_chopin_op6_no2",
        "chopin/mazurka06-2.krn",
        "Mazurka in C-sharp Minor, Op. 6 No. 2",
        "Frédéric Chopin",
        "Romantic",
        "KernScores (CCARH, Stanford)",
        2,
    ),
    (
        "m21_joplin_maple_leaf",
        "joplin/maple_leaf_rag.mxl",
        "Maple Leaf Rag",
        "Scott Joplin",
        "Ragtime",
        "music21 Corpus (Joplin)",
        2,
    ),
]


def _process_deduped_work(
    *,
    work_id: str,
    source: str,
    source_license: str,
    title: str,
    composer: str,
    era: str,
    grand_staff: stream.Score,
    max_excerpts: int,
    max_full_work_measures: int,
    seen_hashes: set[str],
    grade_caps: dict[int, int] | None = None,
    grade_counts: dict[int, int] | None = None,
) -> tuple[WorkRecord | None, list[ExcerptRecord], int]:
    """Slice, analyze, deduplicate, and package one normalized grand-staff work."""
    total_measures = len(list(grand_staff.parts[0].getElementsByClass(stream.Measure)))
    sliced = slice_score_into_excerpts(
        grand_staff,
        window_measures=8,
        max_full_work_measures=max_full_work_measures,
        max_excerpts_per_work=max_excerpts,
    )

    excerpts: list[ExcerptRecord] = []
    dups_skipped = 0
    for item in sliced:
        contour = excerpt_contour_hash(item.score)
        if contour in seen_hashes:
            dups_skipped += 1
            continue

        analysis = analyze_excerpt(item.score)
        if grade_caps is not None and grade_counts is not None:
            cap = grade_caps.get(analysis.grade_band)
            if cap is not None and grade_counts.get(analysis.grade_band, 0) >= cap:
                continue

        events = extract_score_events(item.score)
        if not events:
            continue

        mxl_blob = export_score_to_mxl_bytes(item.score)
        seen_hashes.add(contour)
        if grade_counts is not None:
            grade_counts[analysis.grade_band] = grade_counts.get(analysis.grade_band, 0) + 1

        excerpt_id = f"{work_id}_m{item.measure_start}_{item.measure_end}"
        excerpts.append(
            ExcerptRecord(
                excerpt_id=excerpt_id,
                work_id=work_id,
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
            )
        )

    if not excerpts:
        return None, [], dups_skipped

    difficulties = [ex.difficulty_rating for ex in excerpts]
    work = WorkRecord(
        work_id=work_id,
        source=source,
        source_license=source_license,
        title=title,
        composer=composer,
        era=era,
        total_measures=total_measures,
        overall_difficulty=round(sum(difficulties) / len(difficulties), 1),
        peak_difficulty=max(difficulties),
        full_mxl=export_score_to_mxl_bytes(grand_staff) if total_measures <= 16 else None,
    )
    return work, excerpts, dups_skipped


def _normalize_lead_sheet_title_key(title: str) -> str:
    """Normalize a lead-sheet title (ignoring parentheticals & punctuation) for deduplication."""
    base = title.split("(", 1)[0].lower()
    return "".join(ch for ch in base if ch.isalnum())


def build_full_corpus(
    output_path: Path,
    *,
    manifest_path: Path = DEFAULT_MANIFEST_PATH,
    dacapo_path: Path = DEFAULT_DACAPO_PATH,
    rexiano_path: Path = DEFAULT_REXIANO_PATH,
    pdmx_pack_path: Path = DEFAULT_PDMX_PACK_PATH,
    pdmx_popular_pack_path: Path = DEFAULT_PDMX_POPULAR_PACK_PATH,
    pdmx_simple_lh_pack_path: Path = DEFAULT_PDMX_SIMPLE_LH_PACK_PATH,
    pdmx_leadsheets_pack_path: Path = DEFAULT_PDMX_LEADSHEETS_PACK_PATH,
    christmas_path: Path = DEFAULT_CHRISTMAS_PATH,
    anchors_path: Path = DEFAULT_ANCHORS_PATH,
    local_custom_dir: Path | None = DEFAULT_LOCAL_CUSTOM_DIR,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    report_path: Path | None = None,
    allow_download: bool = True,
    include_gpl: bool = True,
    strict_us_pd: bool = False,
) -> dict[str, object]:
    """Build the lower-grade-focused full corpus.db and optional Markdown QA report."""
    works: list[WorkRecord] = []
    excerpts: list[ExcerptRecord] = []
    seen_hashes: set[str] = set()
    duplicates_skipped = 0
    rejections: list[tuple[str, str]] = []

    # Generous capacity for Grades 1-3 (two-hand beginner, simple-LH accompaniment, PDMX, popular classics, Türk, Beyer, Schumann & Christmas)
    grade_caps: dict[int, int] = {
        1: 700,
        2: 800,
        3: 600,
        4: 130,
        5: 55,
        6: 24,
        7: 14,
        8: 10,
    }
    grade_counts: dict[int, int] = {g: 0 for g in range(1, 9)}

    # 0. Iconic upper-grade classical/romantic ceiling works (always included first before caps fill)
    for work_id, corpus_path, title, composer, era, source, max_ex in UPPER_GRADE_CLASSICS:
        try:
            raw = corpus.parse(corpus_path)
            grand = normalize_to_grand_staff(raw)
        except (ScoreValidationError, FileNotFoundError, OSError, ValueError) as exc:
            rejections.append((work_id, str(exc)))
            continue
        w, exs, dups = _process_deduped_work(
            work_id=work_id,
            source=source,
            source_license="Public Domain",
            title=title,
            composer=composer,
            era=era,
            grand_staff=grand,
            max_excerpts=max_ex,
            max_full_work_measures=16,
            seen_hashes=seen_hashes,
            grade_caps=grade_caps,
            grade_counts=grade_counts,
        )
        duplicates_skipped += dups
        if w is not None:
            works.append(w)
            excerpts.extend(exs)

    # 1a. MIT-licensed two-hand Grade 1-3 beginner piano library (Türk, Beyer, Czerny Op. 599, Schumann Op. 68)
    # Included in BOTH GPL-3.0 and permissive (--exclude-gpl) App Store builds!
    if dacapo_path.exists():
        dc_works, dc_rej = collect_dacapo_works(
            dacapo_path,
            cache_dir / "dacapo",
            allow_download=allow_download,
        )
        rejections.extend(dc_rej)
        for item in dc_works:
            w, exs, dups = _process_deduped_work(
                work_id=item.work_id,
                source=item.source,
                source_license=item.source_license,
                title=item.title,
                composer=item.composer,
                era=item.era,
                grand_staff=item.grand_staff,
                max_excerpts=item.max_excerpts,
                max_full_work_measures=16,
                seen_hashes=seen_hashes,
                grade_caps=grade_caps,
                grade_counts=grade_counts,
            )
            duplicates_skipped += dups
            if w is not None:
                works.append(w)
                excerpts.extend(exs)

    # 1b. Two-hand Grade 1-3 beginner piano library (GPL-3.0 pack, omitted when --exclude-gpl is set)
    if include_gpl and rexiano_path.exists():
        rex_works, rex_rej = collect_rexiano_works(
            rexiano_path,
            cache_dir / "rexiano",
            allow_download=allow_download,
        )
        rejections.extend(rex_rej)
        for item in rex_works:
            w, exs, dups = _process_deduped_work(
                work_id=item.work_id,
                source=item.source,
                source_license=item.source_license,
                title=item.title,
                composer=item.composer,
                era=item.era,
                grand_staff=item.grand_staff,
                max_excerpts=item.max_excerpts,
                max_full_work_measures=16,
                seen_hashes=seen_hashes,
                grade_caps=grade_caps,
                grade_counts=grade_counts,
            )
            duplicates_skipped += dups
            if w is not None:
                works.append(w)
                excerpts.extend(exs)

    # 1c. Curated Public Domain Grade 1-3 two-hand piano packs harvested from PDMX (parallel offline zips)
    for pack_path in (pdmx_pack_path, pdmx_popular_pack_path, pdmx_simple_lh_pack_path):
        if pack_path.exists():
            pdmx_records, pdmx_rej = collect_pdmx_pack_records(
                pack_path,
                strict_us_pd=strict_us_pd,
            )
            rejections.extend(pdmx_rej)
            for work_rec, ex_pairs in pdmx_records:
                kept_ex: list[ExcerptRecord] = []
                for ex_rec, contour in ex_pairs:
                    if contour in seen_hashes:
                        duplicates_skipped += 1
                        continue
                    cap = grade_caps.get(ex_rec.grade_band)
                    if cap is not None and grade_counts.get(ex_rec.grade_band, 0) >= cap:
                        continue
                    seen_hashes.add(contour)
                    grade_counts[ex_rec.grade_band] = grade_counts.get(ex_rec.grade_band, 0) + 1
                    kept_ex.append(ex_rec)
                if kept_ex:
                    works.append(work_rec)
                    excerpts.extend(kept_ex)

    # 2. Curated public-domain 2-hand piano classics (Greensleeves, Petzold Minuet, Carols, etc.)
    if manifest_path.exists():
        manifest_works, manifest_rej = collect_manifest_works(
            manifest_path,
            cache_dir,
            allow_download=allow_download,
        )
        rejections.extend(manifest_rej)
        for item in manifest_works:
            w, exs, dups = _process_deduped_work(
                work_id=item.work_id,
                source=item.source,
                source_license=item.source_license,
                title=item.title,
                composer=item.composer,
                era=item.era,
                grand_staff=item.grand_staff,
                max_excerpts=item.max_excerpts,
                max_full_work_measures=16,
                seen_hashes=seen_hashes,
                grade_caps=grade_caps,
                grade_counts=grade_counts,
            )
            duplicates_skipped += dups
            if w is not None:
                works.append(w)
                excerpts.extend(exs)

    # 1b. Public-domain Christmas Carols & Classic Hymns (Open Hymnal Project)
    if christmas_path.exists():
        oh_works, oh_rej = collect_openhymnal_works(
            christmas_path,
            cache_dir / "openhymnal",
            allow_download=allow_download,
        )
        rejections.extend(oh_rej)
        for carol in oh_works:
            w, exs, dups = _process_deduped_work(
                work_id=carol.work_id,
                source=carol.source,
                source_license=carol.source_license,
                title=carol.title,
                composer=carol.composer,
                era=carol.era,
                grand_staff=carol.grand_staff,
                max_excerpts=2,
                max_full_work_measures=16,
                seen_hashes=seen_hashes,
                grade_caps=grade_caps,
                grade_counts=grade_counts,
            )
            duplicates_skipped += dups
            if w is not None:
                works.append(w)
                excerpts.extend(exs)

    # 3. Balanced 1-hand traditional folk warmup pool (RH & LH melodies without drowning out 2-hand piano)
    for folk in collect_beginner_folk_works(BALANCED_FOLK_SPECS):
        w, exs, dups = _process_deduped_work(
            work_id=folk.work_id,
            source=folk.source,
            source_license="Public Domain",
            title=folk.title,
            composer=folk.composer,
            era=folk.era,
            grand_staff=folk.grand_staff,
            max_excerpts=2,
            max_full_work_measures=16,
            seen_hashes=seen_hashes,
            grade_caps=grade_caps,
            grade_counts=grade_counts,
        )
        duplicates_skipped += dups
        if w is not None:
            works.append(w)
            excerpts.extend(exs)

    # 4. J.S. Bach Lutheran hymns & Christmas Oratorio chorales (Grades 3-5)
    hymn_works, hymn_rej = collect_bach_hymn_works(max_works=45)
    rejections.extend(hymn_rej)
    for hymn in hymn_works:
        w, exs, dups = _process_deduped_work(
            work_id=hymn.work_id,
            source=hymn.source,
            source_license="Public Domain",
            title=hymn.title,
            composer=hymn.composer,
            era=hymn.era,
            grand_staff=hymn.grand_staff,
            max_excerpts=2,
            max_full_work_measures=16,
            seen_hashes=seen_hashes,
            grade_caps=grade_caps,
            grade_counts=grade_counts,
        )
        duplicates_skipped += dups
        if w is not None:
            works.append(w)
            excerpts.extend(exs)

    # 4b. Optional personal/local custom sight-reading scores (gitignored; omitted in --strict-us-pd)
    if not strict_us_pd and local_custom_dir is not None and local_custom_dir.exists():
        custom_works, custom_work_rej = collect_local_custom_works(local_custom_dir)
        rejections.extend(custom_work_rej)
        for item in custom_works:
            w, exs, dups = _process_deduped_work(
                work_id=item.work_id,
                source=item.source,
                source_license=item.source_license,
                title=item.title,
                composer=item.composer,
                era=item.era,
                grand_staff=item.grand_staff,
                max_excerpts=item.max_excerpts,
                max_full_work_measures=16,
                seen_hashes=seen_hashes,
                grade_caps=None,
                grade_counts=None,
            )
            duplicates_skipped += dups
            if w is not None:
                works.append(w)
                excerpts.extend(exs)

    # 5. Fake Book / Chord Reading lead sheets (separate table — never mixed with Sight-Reading)
    raw_lead_sheets: list[LeadSheetRecord] = []
    if not strict_us_pd and local_custom_dir is not None and local_custom_dir.exists():
        custom_ls, custom_ls_rej = collect_local_custom_lead_sheets(local_custom_dir)
        rejections.extend(custom_ls_rej)
        raw_lead_sheets.extend(custom_ls)

    if pdmx_leadsheets_pack_path.exists():
        pdmx_ls, pdmx_ls_rej = collect_pdmx_leadsheet_pack(
            pdmx_leadsheets_pack_path,
            strict_us_pd=strict_us_pd,
        )
        rejections.extend(pdmx_ls_rej)
        raw_lead_sheets.extend(pdmx_ls)

    raw_lead_sheets.extend(collect_bundled_lead_sheets(limit_nottingham=8))
    nott_sheets, nott_rej = collect_nottingham_lead_sheets(
        cache_dir / "nottingham",
        allow_download=allow_download,
    )
    rejections.extend(nott_rej)
    raw_lead_sheets.extend(nott_sheets)

    lead_sheets: list[LeadSheetRecord] = []
    seen_ls_titles: set[str] = set()
    for sheet in raw_lead_sheets:
        norm_key = _normalize_lead_sheet_title_key(sheet.title)
        if norm_key and norm_key in seen_ls_titles:
            continue
        if norm_key:
            seen_ls_titles.add(norm_key)
        lead_sheets.append(sheet)

    db_summary = build_corpus_db(output_path, works, excerpts, lead_sheets=lead_sheets)
    calibration = validate_calibration_anchors(excerpts, anchors_path)

    if report_path is not None:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        qa_md = format_qa_markdown(
            db_summary=db_summary,
            works=works,
            excerpts=excerpts,
            calibration=calibration,
            duplicates_skipped=duplicates_skipped,
            rejections=rejections,
        )
        report_path.write_text(qa_md, encoding="utf-8")

    return {
        **db_summary,
        "duplicates_skipped": duplicates_skipped,
        "rejections": len(rejections),
        "calibration_passed": calibration.all_passed,
        "report_path": str(report_path) if report_path is not None else None,
    }

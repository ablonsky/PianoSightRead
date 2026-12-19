"""Unit and integration tests for the offline music ingestion pipeline."""

from __future__ import annotations

import json
import sqlite3
import zipfile
from io import BytesIO
from pathlib import Path

from music21 import clef, corpus, expressions, key, meter, note, stream, tempo, tie

from sightread_pipeline.analyzer import analyze_excerpt
from sightread_pipeline.calibrator import format_qa_markdown, validate_calibration_anchors
from sightread_pipeline.clean import normalize_to_grand_staff
from sightread_pipeline.event_extractor import extract_score_events
from sightread_pipeline.ingest.dacapo_scores import load_dacapo_specs
from sightread_pipeline.ingest.dev_corpus import DEV_FOLK_SOURCES, build_dev_corpus
from sightread_pipeline.ingest.folk_collections import FolkOpusSpec, collect_beginner_folk_works
from sightread_pipeline.ingest.full_corpus import (
    DEFAULT_ANCHORS_PATH,
    DEFAULT_CHRISTMAS_PATH,
    DEFAULT_DACAPO_PATH,
    DEFAULT_MANIFEST_PATH,
    DEFAULT_PDMX_LEADSHEETS_PACK_PATH,
    DEFAULT_PDMX_PACK_PATH,
    DEFAULT_PDMX_POPULAR_PACK_PATH,
    DEFAULT_PDMX_SIMPLE_LH_PACK_PATH,
    DEFAULT_REXIANO_PATH,
    _normalize_lead_sheet_title_key,
)
from sightread_pipeline.ingest.lead_sheets import collect_bundled_lead_sheets
from sightread_pipeline.ingest.local_custom import (
    collect_local_custom_lead_sheets,
    collect_local_custom_works,
)
from sightread_pipeline.ingest.manifest_scores import load_manifest_specs
from sightread_pipeline.ingest.openhymnal import load_openhymnal_specs, parse_openhymnal_abc
from sightread_pipeline.ingest.pdmx_leadsheets import (
    collect_pdmx_leadsheet_pack,
    load_pdmx_leadsheet_specs,
)
from sightread_pipeline.ingest.pdmx_scores import load_pdmx_pack_specs
from sightread_pipeline.ingest.rexiano_scores import load_rexiano_specs
from sightread_pipeline.slicer import excerpt_contour_hash, slice_score_into_excerpts


def test_normalizes_four_part_bach_chorale_to_grand_staff() -> None:
    raw = corpus.parse("bach/bwv66.6.mxl")
    grand = normalize_to_grand_staff(raw)
    assert len(list(grand.parts)) == 2


def test_merged_chorale_enforces_non_colliding_voice_stem_directions() -> None:
    raw = corpus.parse("bach/bwv269.mxl")
    grand = normalize_to_grand_staff(raw)
    lh = list(grand.parts)[1]
    # Measure 4 (index 3, original m3 with C4 Tenor paired with C3 Bass)
    m4 = list(lh.getElementsByClass("Measure"))[3]
    voices = list(m4.voices)
    assert len(voices) == 2
    assert all(n.stemDirection == "up" for n in voices[0].notes)
    assert all(n.stemDirection == "down" for n in voices[1].notes)


def test_sliced_excerpt_has_explicit_bar1_context_and_clean_ties() -> None:
    raw = corpus.parse("bach/bwv846.mxl")
    grand = normalize_to_grand_staff(raw)
    excerpts = slice_score_into_excerpts(grand, window_measures=8, max_excerpts_per_work=3)
    assert len(excerpts) == 3

    # Check the second slice (starts at measure 9) still carries explicit clef/key/time on bar 1
    second = excerpts[1]
    assert second.measure_start == 9
    assert second.measure_count == 8

    for part in second.score.parts:
        first_m = next(iter(part.getElementsByClass("Measure")))
        assert list(first_m.getElementsByClass(clef.Clef)), "Missing explicit clef on bar 1"
        assert list(first_m.getElementsByClass(key.KeySignature)), "Missing explicit key on bar 1"
        assert list(first_m.getElementsByClass(meter.TimeSignature)), "Missing time sig on bar 1"
        for n in first_m.recurse().notes:
            if n.tie is not None:
                assert n.tie.type not in ("stop", "continue")


def test_difficulty_orders_beginner_study_below_chopin_and_joplin() -> None:
    folk_entry = DEV_FOLK_SOURCES[0]
    folk_opus = corpus.parse(folk_entry.opus_path)
    beginner = normalize_to_grand_staff(folk_opus.scores[folk_entry.entry_index])
    chopin = slice_score_into_excerpts(
        normalize_to_grand_staff(corpus.parse("chopin/mazurka06-2.krn")),
        max_excerpts_per_work=1,
    )[0].score
    joplin = slice_score_into_excerpts(
        normalize_to_grand_staff(corpus.parse("joplin/maple_leaf_rag.mxl")),
        max_excerpts_per_work=1,
    )[0].score

    beginner_analysis = analyze_excerpt(beginner)
    chopin_analysis = analyze_excerpt(chopin)
    joplin_analysis = analyze_excerpt(joplin)

    assert beginner_analysis.difficulty_rating < chopin_analysis.difficulty_rating
    assert beginner_analysis.difficulty_rating < joplin_analysis.difficulty_rating
    assert beginner_analysis.grade_band <= 2
    assert chopin_analysis.grade_band >= 4
    assert 48 <= beginner_analysis.suggested_bpm <= 90


def test_event_extractor_produces_sorted_deterministic_ids() -> None:
    folk_entry = DEV_FOLK_SOURCES[0]
    folk_opus = corpus.parse(folk_entry.opus_path)
    beginner = normalize_to_grand_staff(folk_opus.scores[folk_entry.entry_index])
    events = extract_score_events(beginner)
    assert len(events) > 20
    assert events[0].note_id.startswith("m0_s1_b0_p")
    # Verify monotonic onset ordering
    onsets = [e.onset_beats for e in events]
    assert onsets == sorted(onsets)
    # Verify unique note_ids
    assert len({e.note_id for e in events}) == len(events)


def test_build_dev_corpus_creates_valid_sqlite_with_mxl_blobs(tmp_path: Path) -> None:
    db_path = tmp_path / "corpus_dev.db"
    summary = build_dev_corpus(db_path)

    assert db_path.exists()
    assert summary["works"] >= 8
    assert summary["excerpts"] >= 15

    conn = sqlite3.connect(db_path)
    try:
        schema_ver = conn.execute(
            "SELECT value FROM corpus_meta WHERE key = 'schema_version'"
        ).fetchone()[0]
        assert schema_ver == "1"

        rows = conn.execute(
            "SELECT excerpt_id, mxl_blob, score_events_json, note_count FROM excerpts"
        ).fetchall()
        assert len(rows) == summary["excerpts"]

        for excerpt_id, mxl_blob, events_json, note_count in rows:
            # Verify every mxl_blob is a valid ZIP archive (.mxl)
            with zipfile.ZipFile(BytesIO(mxl_blob)) as zf:
                names = zf.namelist()
                assert any(name.endswith(".xml") for name in names), f"Bad mxl for {excerpt_id}"

            events = json.loads(events_json)
            assert len(events) == note_count
            assert len(events) >= 4
    finally:
        conn.close()


def test_contour_hash_is_deterministic_and_sensitive_to_pitch_changes() -> None:
    folk_entry = DEV_FOLK_SOURCES[0]
    folk_opus = corpus.parse(folk_entry.opus_path)
    score_a = normalize_to_grand_staff(folk_opus.scores[folk_entry.entry_index])
    score_b = normalize_to_grand_staff(folk_opus.scores[folk_entry.entry_index])
    assert excerpt_contour_hash(score_a) == excerpt_contour_hash(score_b)

    first_note = next(iter(score_b.parts[0].recurse().notes))
    first_note.pitch.midi += 2
    assert excerpt_contour_hash(score_a) != excerpt_contour_hash(score_b)


def test_folk_ingester_prioritizes_easiest_beginner_melodies() -> None:
    works = collect_beginner_folk_works(
        [
            FolkOpusSpec(
                prefix="folk_kinder",
                opus_path="essenFolksong/kinder0.abc",
                composer="Traditional German Folk Song",
                source="Essen Folksong Collection (CCARH / music21)",
                limit=8,
            )
        ]
    )
    assert len(works) == 8
    # First melody should be quarter-note based with a narrow beginner pitch span
    assert works[0].min_duration_ql >= 1.0
    assert works[0].pitch_span_semitones <= 12


def test_manifest_and_anchor_configs_parse_cleanly() -> None:
    specs = load_manifest_specs(DEFAULT_MANIFEST_PATH)
    assert len(specs) >= 10
    assert any("greensleeves" in s.work_id for s in specs)
    for spec in specs:
        assert spec.composer.strip()
        assert spec.source.strip()
        assert spec.source_license == "Public Domain"

    report = validate_calibration_anchors([], DEFAULT_ANCHORS_PATH)
    assert report.all_passed is True
    md = format_qa_markdown(
        db_summary={"output_path": "corpus.db", "size_kb": 1.0},
        works=[],
        excerpts=[],
        calibration=report,
        duplicates_skipped=0,
        rejections=[],
    )
    assert "PianoSightRead Corpus QA Report" in md


def test_openhymnal_parser_and_christmas_manifest() -> None:
    carol_specs = load_openhymnal_specs(DEFAULT_CHRISTMAS_PATH)
    assert len(carol_specs) >= 15
    assert any("silent_night" in s.work_id for s in carol_specs)

    sample_abc = """X: 1
T: Test Carol
M: 3/4
L: 1/4
K: C
[V: S1] [Q:1/4=96] E G G | F E D | C E G | G3 |]
[V: S2] C,2 C, | G,,2 G,, | C,2 C, | C,3 |]
"""
    score = parse_openhymnal_abc(sample_abc)
    assert len(list(score.parts)) == 2
    assert len(list(score.parts[0].recurse().notes)) >= 10
    assert len(list(score.parts[1].recurse().notes)) >= 6


def test_bundled_lead_sheets_extract_chords_and_harmony_mxl() -> None:
    sheets = collect_bundled_lead_sheets(limit_nottingham=3)
    assert len(sheets) >= 3
    first = sheets[0]
    assert first.measure_count > 16, "Lead sheets should be full pieces, not 16-bar excerpts"
    assert len(first.chord_events) >= 8
    assert len(first.melody_events) >= 20
    assert first.mxl_blob[:2] == b"PK"
    with zipfile.ZipFile(BytesIO(first.mxl_blob)) as zf:
        xml_files = [
            n for n in zf.namelist() if n.endswith((".xml", ".musicxml")) and "container" not in n
        ]
        assert xml_files
        xml_text = zf.read(xml_files[0]).decode("utf-8", errors="ignore")
        assert "<harmony" in xml_text


def test_rexiano_beginner_manifest_loads_cleanly() -> None:
    specs = load_rexiano_specs(DEFAULT_REXIANO_PATH)
    assert len(specs) >= 80
    assert any("beyer_101" in s.work_id for s in specs)
    assert any("jingle_bells" in s.work_id for s in specs)
    assert any("silent_night" in s.work_id for s in specs)


def test_dacapo_beginner_manifest_loads_cleanly() -> None:
    specs = load_dacapo_specs(DEFAULT_DACAPO_PATH)
    assert len(specs) >= 18
    assert any("turk_" in s.work_id for s in specs)
    assert any("schumann_melodie" in s.work_id for s in specs)
    assert any("czerny_599" in s.work_id for s in specs)


def test_pdmx_curated_pack_loads_cleanly() -> None:
    specs = load_pdmx_pack_specs(DEFAULT_PDMX_PACK_PATH)
    assert len(specs) >= 140
    assert any("Bartók" in s.composer for s in specs)
    assert any("Mozart" in s.composer for s in specs)
    assert all("bachelor" not in s.title.lower() for s in specs)
    assert all("clementine" not in s.title.lower() for s in specs)
    assert all("christmas melody" not in s.title.lower() for s in specs)

    # Strict US Public-Domain / App-Store mode excludes license_conflict and post-1930 works (e.g. Bartók)
    strict_specs = load_pdmx_pack_specs(DEFAULT_PDMX_PACK_PATH, strict_us_pd=True)
    assert len(strict_specs) >= 115
    assert len(strict_specs) < len(specs)
    assert all(s.us_public_domain_safe and not s.license_conflict for s in strict_specs)
    assert all("bartók" not in s.composer.lower() for s in strict_specs)


def test_clean_strips_cheat_sheet_text_expressions() -> None:
    raw = corpus.parse("bach/bwv66.6.mxl")
    first_m = next(iter(raw.parts[0].getElementsByClass(stream.Measure)))
    first_m.insert(0.0, expressions.TextExpression("C"))
    first_m.insert(1.0, expressions.TextExpression("D"))
    first_m.insert(2.0, tempo.MetronomeMark(number=108))
    grand = normalize_to_grand_staff(raw)
    remaining_words = list(grand.recurse().getElementsByClass(expressions.TextExpression))
    remaining_tempos = list(grand.recurse().getElementsByClass(tempo.TempoIndication))
    assert remaining_words == []
    assert remaining_tempos == []


def test_phrase_aware_slicer_prefers_12_bar_phrases_and_avoids_pickups() -> None:
    # Build a synthetic 24-bar 3/4 score with clear cadences at bars 12 & 24 and a pickup at bar 8
    sc = stream.Score()
    rh = stream.Part(id="RH")
    lh = stream.Part(id="LH")
    for idx in range(1, 25):
        m_r = stream.Measure(number=idx)
        m_l = stream.Measure(number=idx)
        if idx == 1:
            m_r.insert(0, clef.TrebleClef())
            m_r.insert(0, meter.TimeSignature("3/4"))
            m_l.insert(0, clef.BassClef())
            m_l.insert(0, meter.TimeSignature("3/4"))
        if idx == 8:
            # Cadence half-note followed by 2 eighth-note pickups into bar 9 (bad cut point!)
            m_r.append(note.Note("G4", quarterLength=2.0))
            m_r.append(note.Note("A4", quarterLength=0.5))
            m_r.append(note.Note("B4", quarterLength=0.5))
        elif idx in (12, 24):
            # Clean whole-bar dotted-half cadence
            m_r.append(note.Note("C5", quarterLength=3.0))
        else:
            m_r.append(note.Note("E4", quarterLength=1.0))
            m_r.append(note.Note("F4", quarterLength=1.0))
            m_r.append(note.Note("G4", quarterLength=1.0))
        m_l.append(note.Note("C3", quarterLength=3.0))
        rh.append(m_r)
        lh.append(m_l)
    sc.insert(0, rh)
    sc.insert(0, lh)

    excerpts = slice_score_into_excerpts(sc, window_measures=8, max_full_work_measures=16)
    assert [(e.measure_start, e.measure_end) for e in excerpts] == [(1, 12), (13, 24)]


def test_slicer_repairs_dangling_internal_ties() -> None:
    sc = stream.Score()
    rh = stream.Part(id="RH")
    lh = stream.Part(id="LH")
    for idx in range(1, 5):
        m_r = stream.Measure(number=idx)
        m_l = stream.Measure(number=idx)
        if idx == 1:
            m_r.insert(0, clef.TrebleClef())
            m_r.insert(0, meter.TimeSignature("4/4"))
            m_l.insert(0, clef.BassClef())
            m_l.insert(0, meter.TimeSignature("4/4"))
        n1 = note.Note("C5", quarterLength=4.0)
        if idx == 2:
            # Deliberately dangling tie="stop" with no preceding start
            n1.tie = tie.Tie("stop")
        m_r.append(n1)
        m_l.append(note.Note("C3", quarterLength=4.0))
        rh.append(m_r)
        lh.append(m_l)
    sc.insert(0, rh)
    sc.insert(0, lh)

    excerpts = slice_score_into_excerpts(sc, max_full_work_measures=16)
    assert len(excerpts) == 1
    rh_notes = list(excerpts[0].score.parts[0].recurse().notes)
    assert all(n.tie is None for n in rh_notes)


def test_slicer_trims_trailing_eighth_pickup_on_mid_work_slice_but_keeps_true_ending() -> None:
    # Build a 24-bar 3/4 piece where EVERY phrase boundary (bar 8, 12, 16) ends with a half note + two 8th pickups
    sc = stream.Score()
    rh = stream.Part(id="RH")
    lh = stream.Part(id="LH")
    for idx in range(1, 25):
        m_r = stream.Measure(number=idx)
        m_l = stream.Measure(number=idx)
        if idx == 1:
            m_r.insert(0, clef.TrebleClef())
            m_r.insert(0, meter.TimeSignature("3/4"))
            m_l.insert(0, clef.BassClef())
            m_l.insert(0, meter.TimeSignature("3/4"))
        if idx < 24:
            # Half note cadence + two 8th-note pickups on beat 3
            m_r.append(note.Note("G4", quarterLength=2.0))
            m_r.append(note.Note("A4", quarterLength=0.5))
            m_r.append(note.Note("B4", quarterLength=0.5))
            m_l.append(note.Note("C3", quarterLength=2.0))
            m_l.append(note.Note("G3", quarterLength=1.0))
        else:
            # Final bar of the piece has an intentional final beat
            m_r.append(note.Note("C5", quarterLength=2.0))
            m_r.append(note.Note("E5", quarterLength=1.0))
            m_l.append(note.Note("C3", quarterLength=3.0))
        rh.append(m_r)
        lh.append(m_l)
    sc.insert(0, rh)
    sc.insert(0, lh)

    excerpts = slice_score_into_excerpts(sc, window_measures=8, max_full_work_measures=16)
    assert len(excerpts) >= 2

    # First slice (mid-work) should have its trailing beat-3 pickup trimmed into a quarter rest
    first_last_rh = list(excerpts[0].score.parts[0].getElementsByClass(stream.Measure))[-1]
    first_last_lh = list(excerpts[0].score.parts[1].getElementsByClass(stream.Measure))[-1]
    assert [float(n.offset) for n in first_last_rh.notes] == [0.0]
    assert [float(n.offset) for n in first_last_lh.notes] == [0.0]
    assert float(first_last_rh.duration.quarterLength) == 3.0
    assert float(first_last_lh.duration.quarterLength) == 3.0

    # Last slice (true end of piece) must NOT be trimmed
    last_last_rh = list(excerpts[-1].score.parts[0].getElementsByClass(stream.Measure))[-1]
    assert [float(n.offset) for n in last_last_rh.notes] == [0.0, 2.0]


def test_pdmx_leadsheets_pack_loads_christmas_and_broadway() -> None:
    specs = load_pdmx_leadsheet_specs(DEFAULT_PDMX_LEADSHEETS_PACK_PATH, strict_us_pd=True)
    assert len(specs) >= 60
    assert all(s.us_public_domain_safe and not s.license_conflict for s in specs)
    titles_lower = {s.title.lower() for s in specs}
    assert any("silent night" in t for t in titles_lower)
    assert any("jingle bells" in t for t in titles_lower)
    assert any("first noel" in t for t in titles_lower)
    assert any("puttin' on the ritz" in t for t in titles_lower)
    assert any("swanee" in t for t in titles_lower)

    # Verify lead-sheet title deduplication helper merges parenthetical subtitle variants
    assert _normalize_lead_sheet_title_key("Deck the Halls") == _normalize_lead_sheet_title_key(
        "Deck the Halls (Nos Galan)"
    )

    # Spot-check full end-to-end extraction of the pack
    records, rejections = collect_pdmx_leadsheet_pack(
        DEFAULT_PDMX_LEADSHEETS_PACK_PATH,
        strict_us_pd=True,
    )
    assert len(records) >= 60
    assert len(rejections) == 0


def test_pdmx_popular_grade1_3_pack_loads_cleanly() -> None:
    specs = load_pdmx_pack_specs(DEFAULT_PDMX_POPULAR_PACK_PATH, strict_us_pd=True)
    assert len(specs) >= 20
    assert all(s.us_public_domain_safe and not s.license_conflict for s in specs)


def test_pdmx_simple_lh_grade1_2_pack_loads_cleanly() -> None:
    specs = load_pdmx_pack_specs(DEFAULT_PDMX_SIMPLE_LH_PACK_PATH, strict_us_pd=True)
    assert len(specs) >= 15
    assert all(s.us_public_domain_safe and not s.license_conflict for s in specs)


def test_local_custom_ingester_reads_lead_sheets_and_sight_reading(tmp_path: Path) -> None:
    # 1. Custom lead sheet in Broadway/ subfolder
    ls_dir = tmp_path / "lead_sheets" / "Broadway"
    ls_dir.mkdir(parents=True)
    (ls_dir / "My_Showtune.abc").write_text(
        """X: 1
T: Original Embedded Title
M: 4/4
L: 1/4
K: C
"C" C E G c | "F" A F C A | "G7" B G D B | "C" c2 G2 |
"C" E G c e | "F" d c A F | "G7" G F D B, | "C" C4 |]
""",
        encoding="utf-8",
    )

    # 2. Custom 2-hand sight-reading score in Christmas/ subfolder
    sr_dir = tmp_path / "sight_reading" / "Christmas"
    sr_dir.mkdir(parents=True)
    raw = corpus.parse("bach/bwv66.6.mxl")
    raw.write("mxl", fp=sr_dir / "My_Holiday_Piece.mxl")

    # 3. Optional metadata.json override
    (tmp_path / "metadata.json").write_text(
        json.dumps(
            {
                "Broadway/My_Showtune.abc": {
                    "title": "My Custom Showtune",
                    "composer": "Test Composer",
                }
            }
        ),
        encoding="utf-8",
    )

    ls_records, ls_rej = collect_local_custom_lead_sheets(tmp_path)
    assert ls_rej == []
    assert len(ls_records) == 1
    assert ls_records[0].title == "My Custom Showtune"
    assert ls_records[0].composer == "Test Composer"
    assert ls_records[0].era == "Broadway"
    assert ls_records[0].source == "Personal Local Library"
    assert len(ls_records[0].chord_events) >= 4

    sr_works, sr_rej = collect_local_custom_works(tmp_path)
    assert sr_rej == []
    assert len(sr_works) == 1
    assert sr_works[0].era == "Christmas"
    assert sr_works[0].source == "Personal Local Library"
    assert len(list(sr_works[0].grand_staff.parts)) == 2

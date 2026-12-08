"""Unit and integration tests for the offline music ingestion pipeline."""

from __future__ import annotations

import json
import sqlite3
import zipfile
from io import BytesIO
from pathlib import Path

from music21 import clef, corpus, key, meter

from sightread_pipeline.analyzer import analyze_excerpt
from sightread_pipeline.clean import normalize_to_grand_staff
from sightread_pipeline.event_extractor import extract_score_events
from sightread_pipeline.ingest.dev_corpus import DEV_FOLK_SOURCES, build_dev_corpus
from sightread_pipeline.slicer import slice_score_into_excerpts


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

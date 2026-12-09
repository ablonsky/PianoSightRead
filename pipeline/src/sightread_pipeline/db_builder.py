"""SQLite corpus.db writer and compressed .mxl exporter matching docs/ARCHITECTURE.md."""

from __future__ import annotations

import json
import sqlite3
import tempfile
from datetime import UTC, datetime
from pathlib import Path

from music21 import stream

from sightread_pipeline import CORPUS_SCHEMA_VERSION
from sightread_pipeline.models import ExcerptRecord, LeadSheetRecord, WorkRecord

SCHEMA_SQL = """
CREATE TABLE corpus_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE works (
    work_id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    source_license TEXT NOT NULL,
    title TEXT NOT NULL,
    composer TEXT NOT NULL,
    era TEXT,
    total_measures INTEGER NOT NULL,
    overall_difficulty REAL,
    peak_difficulty REAL,
    full_mxl BLOB
);

CREATE TABLE excerpts (
    excerpt_id TEXT PRIMARY KEY,
    work_id TEXT NOT NULL REFERENCES works(work_id),
    measure_start INTEGER NOT NULL,
    measure_end INTEGER NOT NULL,
    measure_count INTEGER NOT NULL,
    is_full_work INTEGER NOT NULL DEFAULT 0,

    key_fifths INTEGER NOT NULL,
    mode TEXT NOT NULL,
    time_sig_num INTEGER NOT NULL,
    time_sig_den INTEGER NOT NULL,
    suggested_bpm INTEGER NOT NULL,
    note_count INTEGER NOT NULL,

    difficulty_rating REAL NOT NULL,
    grade_band INTEGER NOT NULL,
    skill_tags_json TEXT NOT NULL,
    feature_vector_json TEXT NOT NULL,

    mxl_blob BLOB NOT NULL,
    score_events_json TEXT NOT NULL
);

CREATE INDEX idx_excerpts_difficulty ON excerpts(difficulty_rating);
CREATE INDEX idx_excerpts_grade ON excerpts(grade_band);
CREATE INDEX idx_excerpts_work ON excerpts(work_id);

CREATE TABLE lead_sheets (
    lead_sheet_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    composer TEXT NOT NULL,
    era TEXT,
    source TEXT NOT NULL,
    source_license TEXT NOT NULL,
    measure_count INTEGER NOT NULL,
    key_fifths INTEGER NOT NULL,
    mode TEXT NOT NULL,
    time_sig_num INTEGER NOT NULL,
    time_sig_den INTEGER NOT NULL,
    suggested_bpm INTEGER NOT NULL,
    difficulty_rating REAL NOT NULL,
    grade_band INTEGER NOT NULL,
    chord_symbols_json TEXT NOT NULL,
    mxl_blob BLOB NOT NULL,
    melody_events_json TEXT NOT NULL,
    chord_events_json TEXT NOT NULL
);

CREATE INDEX idx_lead_sheets_difficulty ON lead_sheets(difficulty_rating);
CREATE INDEX idx_lead_sheets_grade ON lead_sheets(grade_band);
"""


def export_score_to_mxl_bytes(score: stream.Score) -> bytes:
    """Serialize a music21 Score to compressed MusicXML (.mxl) bytes."""
    with tempfile.TemporaryDirectory() as tmp_dir:
        out_path = Path(tmp_dir) / "excerpt.mxl"
        score.write("mxl", fp=out_path)
        return out_path.read_bytes()


def build_corpus_db(
    output_path: Path,
    works: list[WorkRecord],
    excerpts: list[ExcerptRecord],
    lead_sheets: list[LeadSheetRecord] | None = None,
) -> dict[str, object]:
    """Write a fresh read-only corpus.db SQLite file and return a QA summary dict."""
    active_lead_sheets = lead_sheets or []
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if output_path.exists():
        output_path.unlink()

    conn = sqlite3.connect(output_path)
    try:
        conn.executescript(SCHEMA_SQL)

        grade_hist = {g: 0 for g in range(1, 9)}
        for ex in excerpts:
            grade_hist[ex.grade_band] = grade_hist.get(ex.grade_band, 0) + 1

        meta_rows = [
            ("schema_version", str(CORPUS_SCHEMA_VERSION)),
            ("built_at", datetime.now(UTC).isoformat()),
            ("work_count", str(len(works))),
            ("excerpt_count", str(len(excerpts))),
            ("lead_sheet_count", str(len(active_lead_sheets))),
        ]
        conn.executemany("INSERT INTO corpus_meta (key, value) VALUES (?, ?)", meta_rows)

        conn.executemany(
            """
            INSERT INTO works (
                work_id, source, source_license, title, composer, era,
                total_measures, overall_difficulty, peak_difficulty, full_mxl
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    w.work_id,
                    w.source,
                    w.source_license,
                    w.title,
                    w.composer,
                    w.era,
                    w.total_measures,
                    w.overall_difficulty,
                    w.peak_difficulty,
                    w.full_mxl,
                )
                for w in works
            ],
        )

        conn.executemany(
            """
            INSERT INTO excerpts (
                excerpt_id, work_id, measure_start, measure_end, measure_count, is_full_work,
                key_fifths, mode, time_sig_num, time_sig_den, suggested_bpm, note_count,
                difficulty_rating, grade_band, skill_tags_json, feature_vector_json,
                mxl_blob, score_events_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    ex.excerpt_id,
                    ex.work_id,
                    ex.measure_start,
                    ex.measure_end,
                    ex.measure_count,
                    1 if ex.is_full_work else 0,
                    ex.key_fifths,
                    ex.mode,
                    ex.time_sig_num,
                    ex.time_sig_den,
                    ex.suggested_bpm,
                    ex.note_count,
                    ex.difficulty_rating,
                    ex.grade_band,
                    json.dumps(ex.skill_tags),
                    ex.features.model_dump_json(),
                    ex.mxl_blob,
                    json.dumps([ev.model_dump() for ev in ex.score_events]),
                )
                for ex in excerpts
            ],
        )

        if active_lead_sheets:
            conn.executemany(
                """
                INSERT INTO lead_sheets (
                    lead_sheet_id, title, composer, era, source, source_license,
                    measure_count, key_fifths, mode, time_sig_num, time_sig_den,
                    suggested_bpm, difficulty_rating, grade_band, chord_symbols_json,
                    mxl_blob, melody_events_json, chord_events_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        ls.lead_sheet_id,
                        ls.title,
                        ls.composer,
                        ls.era,
                        ls.source,
                        ls.source_license,
                        ls.measure_count,
                        ls.key_fifths,
                        ls.mode,
                        ls.time_sig_num,
                        ls.time_sig_den,
                        ls.suggested_bpm,
                        ls.difficulty_rating,
                        ls.grade_band,
                        json.dumps(ls.chord_symbols),
                        ls.mxl_blob,
                        json.dumps([ev.model_dump() for ev in ls.melody_events]),
                        json.dumps([ch.model_dump() for ch in ls.chord_events]),
                    )
                    for ls in active_lead_sheets
                ],
            )

        conn.commit()
    finally:
        conn.close()

    return {
        "output_path": str(output_path),
        "size_kb": round(output_path.stat().st_size / 1024, 1),
        "works": len(works),
        "excerpts": len(excerpts),
        "lead_sheets": len(active_lead_sheets),
        "grade_distribution": grade_hist,
    }

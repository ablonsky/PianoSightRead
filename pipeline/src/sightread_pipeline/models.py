"""Pydantic data models for the PianoSightRead offline music pipeline."""

from __future__ import annotations

from pydantic import BaseModel, Field


class ExpectedNote(BaseModel):
    """Canonical expected note event consumed by the Rust WASM engine and OSMD renderer."""

    note_id: str
    measure_index: int = Field(ge=0)
    staff: int = Field(ge=1, le=2)  # 1 = Treble (RH), 2 = Bass (LH)
    midi_pitch: int = Field(ge=21, le=108)
    onset_beats: float = Field(ge=0.0)
    duration_beats: float = Field(gt=0.0)
    is_tied_continuation: bool = False
    skill_tags: list[str] = Field(default_factory=list)


class ExcerptFeatures(BaseModel):
    """Objective musical features extracted from an excerpt for difficulty calibration."""

    key_fifths: int = Field(ge=-7, le=7)
    accidental_rate: float = Field(ge=0.0)
    ledger_rate: float = Field(ge=0.0, le=1.0)
    shortest_duration_rank: int = Field(ge=1, le=4)  # 1=quarter+, 2=eighth, 3=sixteenth, 4=32nd
    notes_per_beat: float = Field(ge=0.0)
    max_chord_size: int = Field(ge=1)
    hand_independence: float = Field(ge=0.0, le=1.0)
    leap_rate: float = Field(ge=0.0, le=1.0)
    lh_note_ratio: float = Field(ge=0.0, le=1.0)
    compound_meter: bool = False


class WorkRecord(BaseModel):
    """Parent musical work metadata stored in corpus.db `works` table."""

    work_id: str
    source: str
    source_license: str
    title: str
    composer: str
    era: str | None = None
    total_measures: int = Field(ge=1)
    overall_difficulty: float | None = None
    peak_difficulty: float | None = None
    full_mxl: bytes | None = None


class ExcerptRecord(BaseModel):
    """Sight-reading excerpt record stored in corpus.db `excerpts` table."""

    excerpt_id: str
    work_id: str
    measure_start: int = Field(ge=1)
    measure_end: int = Field(ge=1)
    measure_count: int = Field(ge=1)
    is_full_work: bool = False

    key_fifths: int = Field(ge=-7, le=7)
    mode: str
    time_sig_num: int = Field(ge=1)
    time_sig_den: int = Field(ge=1)
    suggested_bpm: int = Field(ge=40, le=180)
    note_count: int = Field(ge=1)

    difficulty_rating: float = Field(ge=400.0, le=2400.0)
    grade_band: int = Field(ge=1, le=8)
    skill_tags: list[str]
    features: ExcerptFeatures

    mxl_blob: bytes
    score_events: list[ExpectedNote]


class ExpectedChordSpan(BaseModel):
    """Canonical chord-symbol span for Fake Book / Chord Reading mode."""

    chord_id: str
    symbol: str
    measure_index: int = Field(ge=0)
    onset_beats: float = Field(ge=0.0)
    duration_beats: float = Field(gt=0.0)
    root_pc: int = Field(ge=0, le=11)
    bass_pc: int = Field(ge=0, le=11)
    chord_pcs: list[int]


class LeadSheetRecord(BaseModel):
    """Fake Book / Chord Reading lead sheet stored separately from sight-reading excerpts."""

    lead_sheet_id: str
    title: str
    composer: str
    era: str | None = None
    source: str
    source_license: str
    measure_count: int = Field(ge=1)
    key_fifths: int = Field(ge=-7, le=7)
    mode: str
    time_sig_num: int = Field(ge=1)
    time_sig_den: int = Field(ge=1)
    suggested_bpm: int = Field(ge=40, le=180)
    difficulty_rating: float = Field(ge=400.0, le=2400.0)
    grade_band: int = Field(ge=1, le=8)
    chord_symbols: list[str]
    mxl_blob: bytes
    melody_events: list[ExpectedNote]
    chord_events: list[ExpectedChordSpan]

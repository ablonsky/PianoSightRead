"""Phrase-aware excerpt slicing for 1-screen iPad sight-reading."""

from __future__ import annotations

import copy
import hashlib
from dataclasses import dataclass

from music21 import bar, chord, clef, instrument, key, layout, meter, stream, tempo

from sightread_pipeline.clean import ScoreValidationError, validate_excerpt_playable


@dataclass(frozen=True)
class SlicedExcerpt:
    measure_start: int  # 1-based inclusive
    measure_end: int  # 1-based inclusive
    measure_count: int
    is_full_work: bool
    score: stream.Score


def _latest_context(
    measures: list[stream.Measure],
    up_to_idx: int,
    cls: type,
    default_obj: object,
) -> object:
    """Find the most recent Clef / KeySignature / TimeSignature active at measure `up_to_idx`."""
    found = None
    for m in measures[: up_to_idx + 1]:
        items = list(m.recurse().getElementsByClass(cls))
        if items:
            found = items[-1]
    return copy.deepcopy(found) if found is not None else copy.deepcopy(default_obj)


def _clean_measure_boundaries(excerpt: stream.Score) -> None:
    """Ensure bar 1 has explicit clef/key/time, remove mid-excerpt repeats, and sanitize boundary ties."""
    for part in excerpt.parts:
        measures = list(part.getElementsByClass(stream.Measure))
        if not measures:
            continue

        # Clean incoming ties on measure 1 so player isn't expected to hold from a missing prior bar
        for el in measures[0].recurse().notes:
            if el.tie is not None and el.tie.type in ("stop", "continue"):
                el.tie = None

        # Clean outgoing ties on the final measure
        for el in measures[-1].recurse().notes:
            if el.tie is not None and el.tie.type in ("start", "continue"):
                el.tie = None

        # Strip repeat barlines inside sliced excerpts so playback is strictly linear left-to-right
        for m in measures:
            for r in list(m.getElementsByClass(bar.Repeat)):
                m.remove(r)
            if m.leftBarline is not None and isinstance(m.leftBarline, bar.Repeat):
                m.leftBarline = None
            if m.rightBarline is not None and isinstance(m.rightBarline, bar.Repeat):
                m.rightBarline = None


def _build_slice(
    grand_staff: stream.Score,
    start_idx: int,
    end_idx: int,
    *,
    is_full_work: bool,
) -> SlicedExcerpt:
    """Build a standalone 2-staff score from 0-based inclusive indices [start_idx, end_idx]."""
    src_rh, src_lh = list(grand_staff.parts)[:2]
    rh_measures = list(src_rh.getElementsByClass(stream.Measure))
    lh_measures = list(src_lh.getElementsByClass(stream.Measure))

    out_rh = stream.Part(id="RH")
    out_lh = stream.Part(id="LH")
    out_rh.insert(0, instrument.Piano())
    out_lh.insert(0, instrument.Piano())

    rh_clef = _latest_context(rh_measures, start_idx, clef.Clef, clef.TrebleClef())
    lh_clef = _latest_context(lh_measures, start_idx, clef.Clef, clef.BassClef())
    active_key = _latest_context(rh_measures, start_idx, key.KeySignature, key.KeySignature(0))
    active_ts = _latest_context(
        rh_measures, start_idx, meter.TimeSignature, meter.TimeSignature("4/4")
    )
    # Preserve the parent score's active tempo marking on bar 1 of every slice
    active_tempo = None
    for m in rh_measures[: start_idx + 1]:
        marks = list(m.recurse().getElementsByClass(tempo.MetronomeMark))
        if marks:
            active_tempo = marks[-1]
    if active_tempo is None:
        active_tempo = grand_staff.recurse().getElementsByClass(tempo.MetronomeMark).first()

    for offset_idx, src_idx in enumerate(range(start_idx, end_idx + 1)):
        m_rh = copy.deepcopy(rh_measures[src_idx])
        m_lh = copy.deepcopy(lh_measures[src_idx])
        m_rh.number = offset_idx + 1
        m_lh.number = offset_idx + 1
        # Reset measure offsets cleanly when appending sequentially
        m_rh.offset = 0.0
        m_lh.offset = 0.0

        if offset_idx == 0:
            if not list(m_rh.getElementsByClass(clef.Clef)):
                m_rh.insert(0, copy.deepcopy(rh_clef))
            if not list(m_lh.getElementsByClass(clef.Clef)):
                m_lh.insert(0, copy.deepcopy(lh_clef))
            if not list(m_rh.getElementsByClass(key.KeySignature)):
                m_rh.insert(0, copy.deepcopy(active_key))
            if not list(m_lh.getElementsByClass(key.KeySignature)):
                m_lh.insert(0, copy.deepcopy(active_key))
            if not list(m_rh.getElementsByClass(meter.TimeSignature)):
                m_rh.insert(0, copy.deepcopy(active_ts))
            if not list(m_lh.getElementsByClass(meter.TimeSignature)):
                m_lh.insert(0, copy.deepcopy(active_ts))
            if active_tempo is not None and not list(
                m_rh.recurse().getElementsByClass(tempo.MetronomeMark)
            ):
                m_rh.insert(0, copy.deepcopy(active_tempo))

        out_rh.append(m_rh)
        out_lh.append(m_lh)

    excerpt = stream.Score()
    excerpt.insert(0, out_rh)
    excerpt.insert(0, out_lh)
    excerpt.insert(
        0,
        layout.StaffGroup([out_rh, out_lh], name="Piano", abbreviation="Pno.", symbol="brace"),
    )
    _clean_measure_boundaries(excerpt)
    validate_excerpt_playable(excerpt)

    return SlicedExcerpt(
        measure_start=start_idx + 1,
        measure_end=end_idx + 1,
        measure_count=(end_idx - start_idx) + 1,
        is_full_work=is_full_work,
        score=excerpt,
    )


def slice_score_into_excerpts(
    grand_staff: stream.Score,
    *,
    window_measures: int = 8,
    max_full_work_measures: int = 16,
    max_excerpts_per_work: int = 6,
) -> list[SlicedExcerpt]:
    """Slice a normalized 2-staff score into 1-screen musical excerpts (4-16 bars)."""
    rh_measures = list(grand_staff.parts[0].getElementsByClass(stream.Measure))
    total = len(rh_measures)
    if total == 0:
        return []

    # Skip leading empty pickup measure if it has zero notes in both staves
    start_offset = 0
    if total > 4:
        m0_rh = rh_measures[0]
        m0_lh = next(iter(grand_staff.parts[1].getElementsByClass(stream.Measure)))
        if (
            m0_rh.barDuration.quarterLength > 0
            and m0_rh.duration.quarterLength < m0_rh.barDuration.quarterLength * 0.75
            and len(list(m0_rh.recurse().notes)) + len(list(m0_lh.recurse().notes)) <= 2
        ):
            start_offset = 1

    usable_total = total - start_offset
    if usable_total <= max_full_work_measures:
        try:
            return [
                _build_slice(
                    grand_staff,
                    start_offset,
                    total - 1,
                    is_full_work=(start_offset == 0),
                )
            ]
        except ScoreValidationError:
            return []

    excerpts: list[SlicedExcerpt] = []
    pos = start_offset
    while pos + 4 <= total and len(excerpts) < max_excerpts_per_work:
        end = min(pos + window_measures - 1, total - 1)
        if (end - pos + 1) < 4:
            break
        try:
            excerpts.append(_build_slice(grand_staff, pos, end, is_full_work=False))
        except ScoreValidationError:
            pass
        pos += window_measures

    return excerpts


def excerpt_contour_hash(excerpt: stream.Score) -> str:
    """Compute a deterministic pitch+rhythm contour hash for deduplicating repeated sections."""
    tokens: list[str] = []
    for staff_idx, part in enumerate(list(excerpt.parts)[:2], start=1):
        for m_idx, m in enumerate(part.getElementsByClass(stream.Measure)):
            for el in m.recurse().notes:
                if el.tie is not None and el.tie.type in ("stop", "continue"):
                    continue
                onset_bucket = round(float(el.offset) * 12)
                dur_bucket = round(float(el.duration.quarterLength) * 12)
                pitches = (
                    sorted(p.midi for p in el.pitches)
                    if isinstance(el, chord.Chord)
                    else [el.pitch.midi]
                )
                pitch_str = ",".join(str(p) for p in pitches)
                tokens.append(f"{staff_idx}:{m_idx}:{onset_bucket}:{dur_bucket}:{pitch_str}")
    payload = "|".join(tokens).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:16]

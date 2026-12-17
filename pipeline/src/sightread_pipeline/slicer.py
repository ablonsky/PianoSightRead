"""Phrase-aware excerpt slicing for 1-screen iPad sight-reading."""

from __future__ import annotations

import copy
import hashlib
from dataclasses import dataclass

from music21 import bar, chord, clef, instrument, key, layout, meter, note, stream, tempo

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


def _repair_internal_ties(part: stream.Part) -> None:
    """Ensure every tie inside an excerpt has a valid start->stop pair so OSMD never drops ties."""
    # Track open ties keyed by (voice_id, midi_pitch) -> note element
    open_ties: dict[tuple[str, int], note.Note] = {}

    for m in part.getElementsByClass(stream.Measure):
        voices = list(m.voices)
        containers: list[tuple[str, stream.Stream]] = (
            [(str(v.id or idx), v) for idx, v in enumerate(voices)]
            if voices
            else [("0", m)]
        )
        for v_id, container in containers:
            for el in container.notes:
                if isinstance(el, note.Note):
                    notes_in_el = [el]
                elif isinstance(el, chord.Chord):
                    notes_in_el = list(el.notes)
                else:
                    continue

                for n in notes_in_el:
                    key_id = (v_id, n.pitch.midi)
                    if n.tie is None:
                        # A non-tied note of the same pitch breaks any stale unclosed tie
                        prev = open_ties.pop(key_id, None)
                        if prev is not None:
                            prev.tie = None
                        continue

                    t_type = n.tie.type
                    if t_type == "start":
                        prev = open_ties.pop(key_id, None)
                        if prev is not None:
                            prev.tie = None
                        open_ties[key_id] = n
                    elif t_type == "continue":
                        if key_id not in open_ties:
                            n.tie.type = "start"
                        open_ties[key_id] = n
                    elif t_type == "stop":
                        if key_id in open_ties:
                            open_ties.pop(key_id, None)
                        else:
                            n.tie = None

    # Any tie still open at the very end of the excerpt cannot resolve — clear it cleanly
    for dangling in open_ties.values():
        if dangling.tie is not None:
            if dangling.tie.type == "continue":
                dangling.tie.type = "stop"
            else:
                dangling.tie = None


def _clean_measure_boundaries(excerpt: stream.Score) -> None:
    """Ensure bar 1 has explicit clef/key/time, remove mid-excerpt repeats, and sanitize ties."""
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

        _repair_internal_ties(part)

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

    out_rh_measures = list(out_rh.getElementsByClass(stream.Measure))
    out_lh_measures = list(out_lh.getElementsByClass(stream.Measure))
    has_following_measures = end_idx < (min(len(rh_measures), len(lh_measures)) - 1)
    if has_following_measures and out_rh_measures and out_lh_measures:
        cutoff = _detect_trailing_pickup_cutoff(out_rh_measures[-1])
        if cutoff is not None:
            _trim_trailing_pickup_in_final_bar(out_rh_measures[-1], out_lh_measures[-1], cutoff)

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


def _measure_has_outgoing_tie(m: stream.Measure) -> bool:
    """Return True if any note near the end of measure `m` ties across the right barline."""
    bar_ql = max(float(m.barDuration.quarterLength), float(m.duration.quarterLength), 1.0)
    for el in m.recurse().notes:
        if el.tie is not None and el.tie.type in ("start", "continue"):
            end_pos = float(el.offset) + float(el.duration.quarterLength)
            if end_pos >= bar_ql - 0.15:
                return True
    return False


def _detect_trailing_pickup_cutoff(m: stream.Measure) -> float | None:
    """Detect a phrase-ending cadence followed by trailing anacrusis/pickup notes into the next bar.

    Returns the quarter-length offset within `m` where the trailing pickup begins (so the slicer
    can cut off a beat early and replace the pickup with rests), or None if no trailing pickup.
    """
    bar_ql = max(float(m.barDuration.quarterLength), float(m.duration.quarterLength), 1.0)
    items = [
        el
        for el in m.notesAndRests
        if not el.duration.isGrace and float(el.duration.quarterLength) > 0.0
    ]
    if not items and m.voices:
        items = [
            el
            for el in m.voices[0].notesAndRests
            if not el.duration.isGrace and float(el.duration.quarterLength) > 0.0
        ]
    if len(items) < 2:
        return None

    # Allow up to 1 beat of trailing pickup (e.g. beat 3 in 3/4, beat 4 in 4/4, final 8th(s) in 2/4 or 6/8)
    pickup_max_ql = min(1.0, bar_ql * 0.50)

    # Ensure the measure ends near the right barline (not already ending in a rest)
    if items[-1].isRest:
        return None
    last_end = float(items[-1].offset) + float(items[-1].duration.quarterLength)
    if last_end < bar_ql - 0.55:
        return None

    # Collect contiguous short tail notes right up against the end of the bar (up to pickup_max_ql)
    pickup_notes: list[object] = []
    idx = len(items) - 1
    while idx >= 0 and not items[idx].isRest:
        el = items[idx]
        ql = float(el.duration.quarterLength)
        tail_span = bar_ql - float(el.offset)
        if ql <= pickup_max_ql + 1e-4 and tail_span <= pickup_max_ql + 1e-4 and len(pickup_notes) < 3:
            pickup_notes.append(el)
            idx -= 1
        else:
            break

    if not pickup_notes or idx < 0:
        return None

    # Must still have at least one earlier sounded note before the pickup so the cadence survives
    if not any(not it.isRest for it in items[: idx + 1]):
        return None

    prev = items[idx]
    prev_ql = float(prev.duration.quarterLength)
    max_tail_ql = max(float(n.duration.quarterLength) for n in pickup_notes)
    tail_start = float(pickup_notes[-1].offset)
    if tail_start <= 0.0:
        return None

    is_cadence_before_pickup = bool(
        prev.isRest
        or prev_ql >= bar_ql * 0.45
        or (prev_ql >= 1.0 and prev_ql >= max_tail_ql * 2.0 - 1e-4)
    )
    return tail_start if is_cadence_before_pickup else None


def _replace_trailing_notes_with_rests(container: stream.Stream, cutoff_offset: float) -> None:
    """Replace notes starting at or after `cutoff_offset` with clean rests preserving bar duration."""
    to_replace: list[tuple[float, float, object]] = []
    for el in list(container.notes):
        if el.duration.isGrace or float(el.duration.quarterLength) <= 0.0:
            continue
        if float(el.offset) >= cutoff_offset - 1e-4:
            to_replace.append((float(el.offset), float(el.duration.quarterLength), el))

    if not to_replace:
        return

    for _, _, el in to_replace:
        container.remove(el)

    # Also coalesce any existing rests starting at or after cutoff_offset into clean rest durations
    trailing_rests: list[tuple[float, float, object]] = [
        (float(r.offset), float(r.duration.quarterLength), r)
        for r in list(container.getElementsByClass(note.Rest))
        if float(r.offset) >= cutoff_offset - 1e-4
    ]
    for _, _, r in trailing_rests:
        container.remove(r)

    spans = sorted(
        [(off, dur) for off, dur, _ in to_replace] + [(off, dur) for off, dur, _ in trailing_rests],
        key=lambda x: x[0],
    )
    merged: list[tuple[float, float]] = []
    clean_rest_durs = {0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0}
    for off, dur in spans:
        if merged:
            prev_off, prev_dur = merged[-1]
            combined = round(prev_dur + dur, 4)
            if abs((prev_off + prev_dur) - off) <= 1e-3 and combined in clean_rest_durs:
                merged[-1] = (prev_off, combined)
                continue
        merged.append((off, dur))

    for off, dur in merged:
        container.insert(off, note.Rest(quarterLength=dur))


def _trim_trailing_pickup_in_final_bar(
    m_rh: stream.Measure,
    m_lh: stream.Measure,
    cutoff_offset: float,
) -> None:
    """Cut off a trailing pickup beat at the end of a mid-work slice, replacing it with rests."""
    # Ensure at least one sounded note remains before cutoff_offset across RH+LH
    remaining_notes = sum(
        1
        for m in (m_rh, m_lh)
        for el in m.recurse().notes
        if not el.duration.isGrace and float(el.offset) < cutoff_offset - 1e-4
    )
    if remaining_notes == 0:
        return

    for m in (m_rh, m_lh):
        voices = list(m.voices)
        if voices:
            for v in voices:
                _replace_trailing_notes_with_rests(v, cutoff_offset)
        else:
            _replace_trailing_notes_with_rests(m, cutoff_offset)


def _measure_has_trailing_pickup(m: stream.Measure) -> bool:
    """Detect a phrase-ending cadence followed by 1-3 short anacrusis/pickup notes into the next bar."""
    return _detect_trailing_pickup_cutoff(m) is not None


def _measure_has_clean_cadence(m: stream.Measure) -> bool:
    """Return True if a measure finishes on a rest or long sustained note without trailing pickup."""
    bar_ql = max(float(m.barDuration.quarterLength), float(m.duration.quarterLength), 1.0)
    items = [
        el
        for el in m.notesAndRests
        if not el.duration.isGrace and float(el.duration.quarterLength) > 0.0
    ]
    if not items and m.voices:
        items = [
            el
            for el in m.voices[0].notesAndRests
            if not el.duration.isGrace and float(el.duration.quarterLength) > 0.0
        ]
    if not items:
        return True
    last = items[-1]
    if last.isRest:
        return True
    return float(last.duration.quarterLength) >= bar_ql * 0.45


def _score_phrase_cut(
    rh_measures: list[stream.Measure],
    lh_measures: list[stream.Measure],
    start_idx: int,
    end_idx: int,
    *,
    preferred_window: int,
) -> float:
    """Score how musically natural it is to end an excerpt at `end_idx` (0-based inclusive)."""
    total = len(rh_measures)
    span = (end_idx - start_idx) + 1
    m_rh = rh_measures[end_idx]
    m_lh = lh_measures[end_idx]
    score = 0.0

    # 1. Explicit structural barlines (double bar, final bar, repeat end, or repeat start on next bar)
    rbar = m_rh.rightBarline
    if rbar is not None and getattr(rbar, "type", None) in ("double", "final"):
        score += 95.0
    if any(r.direction == "end" for r in m_rh.getElementsByClass(bar.Repeat)):
        score += 100.0
    if end_idx + 1 < total and any(
        r.direction == "start" for r in rh_measures[end_idx + 1].getElementsByClass(bar.Repeat)
    ):
        score += 75.0

    # 2. Reaching the actual end of the work cleanly
    remaining_after = total - (end_idx + 1)
    if remaining_after == 0:
        score += 60.0
    elif 1 <= remaining_after <= 4:
        # Never strand a tiny 1-4 bar cadence tail (e.g. bar 17 of a 17-bar Silent Night!)
        score -= 85.0

    # 3. Tie across barline or dangling anacrusis/pickup notes into the next phrase
    if _measure_has_outgoing_tie(m_rh) or _measure_has_outgoing_tie(m_lh):
        score -= 95.0
    if _measure_has_trailing_pickup(m_rh):
        score -= 80.0
    elif _measure_has_clean_cadence(m_rh):
        score += 45.0

    # 4. Musical hypermeter alignment (4 / 8 / 12 / 16 bar phrases)
    remaining_from_start = total - start_idx
    if span == preferred_window:
        score += 24.0
    elif span in (8, 12, 16):
        score += 20.0
    elif span % 4 == 0:
        score += 14.0
    else:
        score -= 10.0

    # If the remaining piece divides cleanly by 12 (e.g. 24-bar 12+12 hymns/carols), favor 12-bar cuts
    if remaining_from_start % 12 == 0 and span == 12:
        score += 22.0
    elif remaining_from_start % 16 == 0 and span == 16:
        score += 18.0

    # Gentle preference for keeping excerpts in a comfortable 8-12 bar sight-reading sweet spot
    score -= abs(span - preferred_window) * 1.5
    return score


def slice_score_into_excerpts(
    grand_staff: stream.Score,
    *,
    window_measures: int = 8,
    max_full_work_measures: int = 16,
    max_excerpts_per_work: int = 6,
) -> list[SlicedExcerpt]:
    """Slice a normalized 2-staff score into phrase-aware 1-screen musical excerpts (6-16 bars)."""
    rh_measures = list(grand_staff.parts[0].getElementsByClass(stream.Measure))
    lh_measures = list(grand_staff.parts[1].getElementsByClass(stream.Measure))
    total = min(len(rh_measures), len(lh_measures))
    if total == 0:
        return []

    # Skip leading incomplete pickup measure (keeps beat-1 count-in aligned, even for chordal pickups)
    start_offset = 0
    if total > 4:
        m0_rh = rh_measures[0]
        m0_lh = lh_measures[0]
        m0_onsets = {
            round(float(n.offset), 3)
            for n in (*m0_rh.recurse().notes, *m0_lh.recurse().notes)
            if not n.duration.isGrace
        }
        if (
            m0_rh.barDuration.quarterLength > 0
            and m0_rh.duration.quarterLength < m0_rh.barDuration.quarterLength * 0.75
            and len(m0_onsets) <= 3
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

    min_span = max(6, min(window_measures, 8))
    max_span = max(window_measures, 16)
    excerpts: list[SlicedExcerpt] = []
    pos = start_offset

    while pos + 4 <= total and len(excerpts) < max_excerpts_per_work:
        remaining = total - pos
        if remaining <= max_span:
            end = total - 1
        else:
            cand_min = min(pos + min_span - 1, total - 1)
            cand_max = min(pos + max_span - 1, total - 1)
            best_end = min(pos + window_measures - 1, total - 1)
            best_score = float("-inf")
            for cand_end in range(cand_min, cand_max + 1):
                sc = _score_phrase_cut(
                    rh_measures,
                    lh_measures,
                    pos,
                    cand_end,
                    preferred_window=window_measures,
                )
                if sc > best_score:
                    best_score = sc
                    best_end = cand_end
            end = best_end

        if (end - pos + 1) < 4:
            break
        try:
            excerpts.append(_build_slice(grand_staff, pos, end, is_full_work=False))
        except ScoreValidationError:
            pass
        pos = end + 1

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

"""Score validation and normalization to a clean 2-staff Piano Grand Staff."""

from __future__ import annotations

import copy

from music21 import (
    chord,
    clef,
    expressions,
    harmony,
    instrument,
    layout,
    meter,
    note,
    stream,
    tempo,
    text,
)

MIN_PIANO_MIDI = 21  # A0
MAX_PIANO_MIDI = 108  # C8


class ScoreValidationError(ValueError):
    """Raised when a score cannot be cleanly normalized for solo piano sight-reading."""


def _merge_two_voices_to_part(
    upper_part: stream.Part,
    lower_part: stream.Part,
    part_id: str,
    target_clef: clef.Clef,
) -> stream.Part:
    """Merge two single-line vocal parts (e.g. S+A or T+B) into one piano staff using Voices."""
    merged = stream.Part(id=part_id)
    merged.insert(0, instrument.Piano())

    upper_measures = list(upper_part.getElementsByClass(stream.Measure))
    lower_measures = list(lower_part.getElementsByClass(stream.Measure))
    count = min(len(upper_measures), len(lower_measures))

    for idx in range(count):
        m_up = upper_measures[idx]
        m_low = lower_measures[idx]
        m_new = stream.Measure(number=idx + 1)

        if idx == 0:
            m_new.insert(0, copy.deepcopy(target_clef))
            ks = m_up.keySignature or upper_part.recurse().getElementsByClass("KeySignature").first()
            if ks is not None:
                m_new.insert(0, copy.deepcopy(ks))
            ts = m_up.timeSignature or upper_part.recurse().getElementsByClass(meter.TimeSignature).first()
            if ts is not None:
                m_new.insert(0, copy.deepcopy(ts))
        else:
            if m_up.keySignature is not None:
                m_new.insert(0, copy.deepcopy(m_up.keySignature))
            if m_up.timeSignature is not None:
                m_new.insert(0, copy.deepcopy(m_up.timeSignature))

        v1 = stream.Voice(id="1")
        for el in m_up.notesAndRests:
            cloned = copy.deepcopy(el)
            if isinstance(cloned, (note.Note, chord.Chord)):
                cloned.stemDirection = "up"
            v1.insert(el.offset, cloned)

        v2 = stream.Voice(id="2")
        for el in m_low.notesAndRests:
            cloned = copy.deepcopy(el)
            if isinstance(cloned, (note.Note, chord.Chord)):
                cloned.stemDirection = "down"
            v2.insert(el.offset, cloned)

        m_new.insert(0, v1)
        m_new.insert(0, v2)
        merged.append(m_new)

    return merged


def _normalize_single_line_to_grand_staff(
    melody_part: stream.Part,
    *,
    target_hand: str = "rh",
) -> tuple[stream.Part, stream.Part]:
    """Place a single-staff traditional melody on treble (RH) or bass (LH, down an octave) with rests opposite."""
    rh = stream.Part(id="RH")
    lh = stream.Part(id="LH")
    rh.insert(0, instrument.Piano())
    lh.insert(0, instrument.Piano())

    measures = list(melody_part.getElementsByClass(stream.Measure))
    first_ks = melody_part.recurse().getElementsByClass("KeySignature").first()
    first_ts = melody_part.recurse().getElementsByClass(meter.TimeSignature).first()
    current_bar_qlen = float(first_ts.barDuration.quarterLength) if first_ts is not None else 4.0

    # For LH placement, transpose down 1 octave (or 2 if very high) so melody sits comfortably on Bass Clef
    lh_transpose_semitones = 0
    if target_hand == "lh":
        pitches = [
            n.pitch.midi
            for n in melody_part.recurse().notes
            if isinstance(n, note.Note) and not n.duration.isGrace
        ]
        if pitches:
            mean_pitch = sum(pitches) / len(pitches)
            lh_transpose_semitones = -24 if mean_pitch >= 74 else -12

    for idx, src_m in enumerate(measures):
        m_rh = stream.Measure(number=idx + 1)
        m_lh = stream.Measure(number=idx + 1)

        if idx == 0:
            m_rh.insert(0, clef.TrebleClef())
            m_lh.insert(0, clef.BassClef())
            ks = src_m.keySignature or first_ks
            if ks is not None:
                m_rh.insert(0, copy.deepcopy(ks))
                m_lh.insert(0, copy.deepcopy(ks))
            ts = src_m.timeSignature or first_ts
            if ts is not None:
                m_rh.insert(0, copy.deepcopy(ts))
                m_lh.insert(0, copy.deepcopy(ts))
                current_bar_qlen = float(ts.barDuration.quarterLength)
        else:
            if src_m.keySignature is not None:
                m_rh.insert(0, copy.deepcopy(src_m.keySignature))
                m_lh.insert(0, copy.deepcopy(src_m.keySignature))
            if src_m.timeSignature is not None:
                m_rh.insert(0, copy.deepcopy(src_m.timeSignature))
                m_lh.insert(0, copy.deepcopy(src_m.timeSignature))
                current_bar_qlen = float(src_m.timeSignature.barDuration.quarterLength)

        active_measure = m_lh if target_hand == "lh" else m_rh
        rest_measure = m_rh if target_hand == "lh" else m_lh

        for el in src_m.notesAndRests:
            cloned = copy.deepcopy(el)
            if isinstance(cloned, (note.Note, chord.Chord)):
                cloned.lyrics = []
                if lh_transpose_semitones != 0:
                    cloned.transpose(lh_transpose_semitones, inPlace=True)
            active_measure.insert(el.offset, cloned)

        bar_qlen = float(src_m.duration.quarterLength)
        if bar_qlen <= 0.0:
            bar_qlen = current_bar_qlen
        rest_measure.insert(0, note.Rest(quarterLength=bar_qlen))

        rh.append(m_rh)
        lh.append(m_lh)

    return rh, lh


def _sanitize_part_elements(part: stream.Part) -> None:
    """Remove grace notes, vocal lyrics, cheat-sheet TextExpressions, stray BPM marks, and chord symbols."""
    for container in [part, *part.recurse().getElementsByClass((stream.Measure, stream.Voice))]:
        for el in list(container.notes):
            if el.duration.isGrace or float(el.duration.quarterLength) <= 0.0:
                container.remove(el)
            else:
                el.lyrics = []
        for te in list(container.getElementsByClass(expressions.TextExpression)):
            container.remove(te)
        for tm in list(container.getElementsByClass(tempo.TempoIndication)):
            container.remove(tm)
        for tb in list(container.getElementsByClass(text.TextBox)):
            container.remove(tb)
        for hs in list(container.getElementsByClass(harmony.Harmony)):
            container.remove(hs)


def normalize_to_grand_staff(
    raw_score: stream.Score,
    *,
    single_line_hand: str = "rh",
) -> stream.Score:
    """Normalize a 1-staff melody, 2-part piano score, or 4-part SATB chorale into a 2-staff Piano Score."""
    parts = list(raw_score.parts)
    if len(parts) == 1:
        rh, lh = _normalize_single_line_to_grand_staff(parts[0], target_hand=single_line_hand)
    elif len(parts) == 2:
        rh = copy.deepcopy(parts[0])
        lh = copy.deepcopy(parts[1])
        rh.id = "RH"
        lh.id = "LH"
        if not rh.getElementsByClass(instrument.Instrument):
            rh.insert(0, instrument.Piano())
        if not lh.getElementsByClass(instrument.Instrument):
            lh.insert(0, instrument.Piano())
    elif len(parts) == 4:
        # Reduce standard 4-part SATB chorale onto a 2-staff Piano Grand Staff
        rh = _merge_two_voices_to_part(parts[0], parts[1], "RH", clef.TrebleClef())
        lh = _merge_two_voices_to_part(parts[2], parts[3], "LH", clef.BassClef())
    else:
        raise ScoreValidationError(f"Expected 1 melody staff, 2 piano staves, or 4 SATB parts, got {len(parts)}")

    _sanitize_part_elements(rh)
    _sanitize_part_elements(lh)

    rh_measures = list(rh.getElementsByClass(stream.Measure))
    lh_measures = list(lh.getElementsByClass(stream.Measure))
    if not rh_measures or not lh_measures:
        raise ScoreValidationError("Score contains no measures")

    min_measures = min(len(rh_measures), len(lh_measures))
    if len(rh_measures) != len(lh_measures):
        rh = rh.measures(1, min_measures)
        lh = lh.measures(1, min_measures)

    # Validate piano pitch range and ensure at least some notes exist
    note_count = 0
    for part in (rh, lh):
        for el in part.recurse().notes:
            pitches = el.pitches if isinstance(el, chord.Chord) else [el.pitch]
            for p in pitches:
                if not (MIN_PIANO_MIDI <= p.midi <= MAX_PIANO_MIDI):
                    raise ScoreValidationError(
                        f"Pitch {p.nameWithOctave} (MIDI {p.midi}) outside 88-key piano range"
                    )
                note_count += 1

    if note_count == 0:
        raise ScoreValidationError("Score contains no notes")

    out = stream.Score()
    if raw_score.metadata is not None:
        out.metadata = copy.deepcopy(raw_score.metadata)
    out.insert(0, rh)
    out.insert(0, lh)
    out.insert(
        0,
        layout.StaffGroup([rh, lh], name="Piano", abbreviation="Pno.", symbol="brace"),
    )
    return out


def is_empty_measure(m: stream.Measure) -> bool:
    """Return True if a measure has zero sounded notes."""
    return len(list(m.recurse().notes)) == 0


def validate_excerpt_playable(excerpt: stream.Score) -> None:
    """Verify a sliced excerpt is clean, non-empty, and has two synchronized staves."""
    parts = list(excerpt.parts)
    if len(parts) != 2:
        raise ScoreValidationError(f"Excerpt must have 2 staves, got {len(parts)}")

    rh_measures = list(parts[0].getElementsByClass(stream.Measure))
    lh_measures = list(parts[1].getElementsByClass(stream.Measure))
    if not rh_measures or len(rh_measures) != len(lh_measures):
        raise ScoreValidationError("Excerpt staves have mismatched or empty measure counts")

    # Reject excerpts with >2 consecutive completely silent measures
    silent_streak = 0
    total_notes = 0
    for m_rh, m_lh in zip(rh_measures, lh_measures, strict=True):
        m_notes = len(list(m_rh.recurse().notes)) + len(list(m_lh.recurse().notes))
        total_notes += m_notes
        if m_notes == 0:
            silent_streak += 1
            if silent_streak > 2:
                raise ScoreValidationError("Excerpt has >2 consecutive empty measures")
        else:
            silent_streak = 0

    if total_notes < 4:
        raise ScoreValidationError(f"Excerpt has too few notes ({total_notes})")

    # Verify all remaining elements are valid note/chord pitches
    for part in parts:
        for el in part.recurse().notes:
            if isinstance(el, note.Note):
                if not (MIN_PIANO_MIDI <= el.pitch.midi <= MAX_PIANO_MIDI):
                    raise ScoreValidationError("Out-of-range pitch")
            elif isinstance(el, chord.Chord):
                for p in el.pitches:
                    if not (MIN_PIANO_MIDI <= p.midi <= MAX_PIANO_MIDI):
                        raise ScoreValidationError("Out-of-range chord pitch")

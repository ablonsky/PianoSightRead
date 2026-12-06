"""Canonical note timeline extraction with deterministic OSMD-aligned note IDs."""

from __future__ import annotations

from music21 import chord, stream

from sightread_pipeline.models import ExpectedNote

TICKS_PER_QUARTER = 480


def make_note_id(
    measure_index: int,
    staff: int,
    onset_in_measure_beats: float,
    midi_pitch: int,
) -> str:
    """Deterministic ID linking Python score_events to rendered OSMD SVG noteheads.

    Format: m{measure_index}_s{staff}_b{onset_ticks}_p{midi_pitch}
    """
    onset_ticks = round(onset_in_measure_beats * TICKS_PER_QUARTER)
    return f"m{measure_index}_s{staff}_b{onset_ticks}_p{midi_pitch}"


def extract_score_events(excerpt: stream.Score) -> list[ExpectedNote]:
    """Extract sorted ExpectedNote timeline from a normalized 2-staff Piano excerpt."""
    rh, lh = list(excerpt.parts)[:2]
    events: list[ExpectedNote] = []

    for staff_idx, part in enumerate((rh, lh), start=1):
        measure_start_beat = 0.0
        seen_ids: set[str] = set()

        for m_idx, m in enumerate(part.getElementsByClass(stream.Measure)):
            # Compute measure length in quarter notes from time signature or actual duration
            m_len = float(m.duration.quarterLength)
            if m_len <= 0 and m.barDuration is not None:
                m_len = float(m.barDuration.quarterLength)

            for el in m.recurse().notes:
                onset_in_measure = float(el.offset)
                onset_beats = round(measure_start_beat + onset_in_measure, 6)
                duration_beats = max(float(el.duration.quarterLength), 0.0625)
                is_tied_cont = el.tie is not None and el.tie.type in ("stop", "continue")

                pitches = list(el.pitches) if isinstance(el, chord.Chord) else [el.pitch]
                is_chord = len(pitches) >= 3

                for p in pitches:
                    note_id = make_note_id(m_idx, staff_idx, onset_in_measure, p.midi)
                    if note_id in seen_ids:
                        # Avoid duplicate event if two voices share identical unison pitch at same beat
                        continue
                    seen_ids.add(note_id)

                    tags: list[str] = []
                    if p.accidental is not None and p.accidental.displayStatus:
                        tags.append("accidentals")
                    if is_chord:
                        tags.append("chords_3plus")
                    if staff_idx == 2:
                        tags.append("lh_density")

                    events.append(
                        ExpectedNote(
                            note_id=note_id,
                            measure_index=m_idx,
                            staff=staff_idx,
                            midi_pitch=p.midi,
                            onset_beats=onset_beats,
                            duration_beats=round(duration_beats, 6),
                            is_tied_continuation=is_tied_cont,
                            skill_tags=tags,
                        )
                    )

            measure_start_beat += m_len

    events.sort(key=lambda e: (e.onset_beats, e.staff, e.midi_pitch))
    return events

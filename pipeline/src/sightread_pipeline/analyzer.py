"""Objective musical feature extraction, skill tagging, and Grade 1-8 difficulty estimation."""

from __future__ import annotations

from dataclasses import dataclass

from music21 import analysis as m21_analysis
from music21 import chord, key, meter, stream, tempo

from sightread_pipeline.models import ExcerptFeatures


@dataclass(frozen=True)
class ExcerptAnalysis:
    key_fifths: int
    mode: str
    time_sig_num: int
    time_sig_den: int
    suggested_bpm: int
    difficulty_rating: float
    grade_band: int
    skill_tags: list[str]
    features: ExcerptFeatures


def _rating_to_grade_band(rating: float) -> int:
    """Matches engine/src/lib.rs Grade 1-8 thresholds."""
    if rating < 700.0:
        return 1
    if rating < 900.0:
        return 2
    if rating < 1100.0:
        return 3
    if rating < 1300.0:
        return 4
    if rating < 1500.0:
        return 5
    if rating < 1750.0:
        return 6
    if rating < 2000.0:
        return 7
    return 8


def _is_ledger_line_pitch(midi_pitch: int, staff: int) -> bool:
    """Return True if a note requires ledger lines outside standard Treble (RH) or Bass (LH) staves."""
    if staff == 1:
        return midi_pitch < 62 or midi_pitch > 79  # Below D4 or above G5
    return midi_pitch < 41 or midi_pitch > 59  # Below F2 or above B3


def _duration_rank(quarter_length: float) -> int:
    if quarter_length >= 0.9:
        return 1  # quarter or longer
    if quarter_length >= 0.45:
        return 2  # eighth
    if quarter_length >= 0.2:
        return 3  # sixteenth
    return 4  # 32nd or faster


def analyze_excerpt(excerpt: stream.Score) -> ExcerptAnalysis:
    """Extract musical features, skill tags, target sight-reading BPM, and calibrated difficulty."""
    rh, lh = list(excerpt.parts)[:2]
    measures_rh = list(rh.getElementsByClass(stream.Measure))
    measure_count = max(len(measures_rh), 1)

    # Key signature & mode
    ks = rh.recurse().getElementsByClass(key.KeySignature).first()
    key_fifths = int(ks.sharps) if ks is not None else 0
    try:
        analyzed_key = excerpt.analyze("key")
        mode = str(analyzed_key.mode)
    except (m21_analysis.discrete.DiscreteAnalysisException, ValueError, AttributeError):
        mode = "major"

    # Time signature
    ts = rh.recurse().getElementsByClass(meter.TimeSignature).first()
    ts_num = int(ts.numerator) if ts is not None else 4
    ts_den = int(ts.denominator) if ts is not None else 4
    compound_meter = ts_den == 8 and ts_num in (6, 9, 12)

    # Collect per-staff note statistics
    total_notes = 0
    rh_notes = 0
    lh_notes = 0
    accidentals = 0
    ledger_notes = 0
    shortest_rank = 1
    max_chord_size = 1
    total_intervals = 0
    wide_leaps = 0

    rh_onsets: set[int] = set()
    lh_onsets: set[int] = set()
    staff_onset_counts: dict[tuple[int, int], int] = {}
    multi_voice_staves: set[int] = set()
    total_quarter_length = max(float(rh.duration.quarterLength), 1.0)

    for staff_idx, part in enumerate((rh, lh), start=1):
        prev_pitch: int | None = None
        for m_idx, m in enumerate(part.getElementsByClass(stream.Measure)):
            m_base_ticks = m_idx * 4800  # Unique per-measure onset bucket
            nonempty_voices = sum(1 for v in m.voices if len(list(v.notes)) > 0)
            if nonempty_voices >= 2:
                multi_voice_staves.add(staff_idx)

            for el in m.recurse().notes:
                if el.tie is not None and el.tie.type in ("stop", "continue"):
                    continue
                qlen = float(el.duration.quarterLength)
                if qlen > 0:
                    shortest_rank = max(shortest_rank, _duration_rank(qlen))

                onset_bucket = m_base_ticks + round(float(el.offset) * 480)
                if staff_idx == 1:
                    rh_onsets.add(onset_bucket)
                else:
                    lh_onsets.add(onset_bucket)

                pitches = list(el.pitches) if isinstance(el, chord.Chord) else [el.pitch]
                key_onset = (staff_idx, onset_bucket)
                staff_onset_counts[key_onset] = staff_onset_counts.get(key_onset, 0) + len(pitches)

                # Melodic leap tracking using top pitch of each onset
                top_midi = max(p.midi for p in pitches)
                if prev_pitch is not None:
                    total_intervals += 1
                    if abs(top_midi - prev_pitch) >= 8:  # Minor 6th or wider leap
                        wide_leaps += 1
                prev_pitch = top_midi

                for p in pitches:
                    total_notes += 1
                    if staff_idx == 1:
                        rh_notes += 1
                    else:
                        lh_notes += 1

                    if p.accidental is not None and p.accidental.displayStatus:
                        accidentals += 1
                    if _is_ledger_line_pitch(p.midi, staff_idx):
                        ledger_notes += 1

    max_chord_size = max(staff_onset_counts.values(), default=1)
    safe_notes = max(total_notes, 1)
    accidental_rate = round(accidentals / measure_count, 3)
    ledger_rate = round(ledger_notes / safe_notes, 3)
    notes_per_beat = round(total_notes / total_quarter_length, 3)
    leap_rate = round(wide_leaps / max(total_intervals, 1), 3)
    lh_note_ratio = round(lh_notes / safe_notes, 3)

    union_onsets = rh_onsets | lh_onsets
    shared_onsets = rh_onsets & lh_onsets
    hand_independence = round(
        1.0 - (len(shared_onsets) / max(len(union_onsets), 1)),
        3,
    )

    features = ExcerptFeatures(
        key_fifths=key_fifths,
        accidental_rate=accidental_rate,
        ledger_rate=ledger_rate,
        shortest_duration_rank=shortest_rank,
        notes_per_beat=notes_per_beat,
        max_chord_size=max_chord_size,
        hand_independence=hand_independence,
        leap_rate=leap_rate,
        lh_note_ratio=lh_note_ratio,
        compound_meter=compound_meter,
    )

    # Calibrated linear difficulty score mapped to Glicko-2 scale [450..2250]
    # Single-hand or alternating-hand excerpts get a gentler floor; multi-voice contrapuntal
    # staves (e.g. 4-part SATB church hymns/chorales) get an explicit polyphony reading penalty.
    both_hands_simultaneous = len(shared_onsets) > 0
    two_hand_bonus = 65.0 if both_hands_simultaneous else 0.0
    lh_onsets_per_bar = len(lh_onsets) / measure_count
    lh_off_rh_rate = len(lh_onsets - rh_onsets) / measure_count
    # Sustained LH accompaniment (<= 2.2 onsets/bar landing mostly with RH) is much simpler
    # than independent contrapuntal or off-beat LH rhythms, so don't over-penalize it.
    if both_hands_simultaneous and lh_onsets_per_bar <= 2.2 and lh_off_rh_rate <= 0.5:
        effective_independence = hand_independence * 0.35
    else:
        effective_independence = hand_independence if both_hands_simultaneous else 0.0
    multi_voice_penalty = 115.0 * len(multi_voice_staves)

    raw_score = (
        390.0
        + two_hand_bonus
        + multi_voice_penalty
        + abs(key_fifths) * 70.0
        + min(accidental_rate, 4.0) * 90.0
        + ledger_rate * 250.0
        + (shortest_rank - 1) * 150.0
        + min(notes_per_beat, 8.0) * 52.0
        + (max_chord_size - 1) * 75.0
        + effective_independence * 150.0
        + leap_rate * 230.0
        + (85.0 if compound_meter else 0.0)
    )
    difficulty_rating = round(max(450.0, min(2250.0, raw_score)), 1)
    grade_band = _rating_to_grade_band(difficulty_rating)

    # Skill tags for weakness tracking & hand-variety selection
    skill_tags: list[str] = []
    if lh_notes == 0 and rh_notes > 0:
        skill_tags.append("rh_only")
    elif rh_notes == 0 and lh_notes > 0:
        skill_tags.append("lh_only")
    if len(multi_voice_staves) >= 2:
        skill_tags.append("four_voice")
    if key_fifths >= 3:
        skill_tags.append("sharp_keys")
    elif key_fifths <= -3:
        skill_tags.append("flat_keys")
    if accidental_rate >= 0.5:
        skill_tags.append("accidentals")
    if shortest_rank >= 3:
        skill_tags.append("sixteenths")
    if compound_meter:
        skill_tags.append("compound_meter")
    if max_chord_size >= 3:
        skill_tags.append("chords_3plus")
    if lh_note_ratio >= 0.42 and rh_notes > 0:
        skill_tags.append("lh_density")
    if leap_rate >= 0.15:
        skill_tags.append("wide_leaps")
    if hand_independence >= 0.45 and both_hands_simultaneous:
        skill_tags.append("hand_independence")
    if not skill_tags or all(t in ("rh_only", "lh_only") for t in skill_tags):
        skill_tags.append("fundamentals")

    # Calm, sight-reading-friendly BPM: scale explicit concert tempos down slightly for first-pass
    # sight-reading, or derive a relaxed authentic tempo from meter, density, and grade band.
    mm = excerpt.recurse().getElementsByClass(tempo.MetronomeMark).first()
    explicit_bpm = mm.getQuarterBPM() if mm is not None else None
    if explicit_bpm is not None and explicit_bpm > 0:
        raw_bpm = float(explicit_bpm)
        if grade_band <= 2 or shortest_rank >= 3 or notes_per_beat >= 4.0:
            suggested_bpm = max(48, min(80, round(raw_bpm * 0.72)))
        elif notes_per_beat >= 2.5:
            suggested_bpm = max(52, min(88, round(raw_bpm * 0.78)))
        else:
            suggested_bpm = max(52, min(96, round(raw_bpm * 0.82)))
    else:
        # Derive relaxed sight-reading tempo from meter, chordal texture, and rhythmic density
        if compound_meter:
            # 6/8 lullabies, sicilianas, and folk tunes (quarter BPM ~50-66 -> eighth ~100-132)
            base = 66.0 - notes_per_beat * 3.5
        elif ts_num == 2 and ts_den == 4:
            # 2/4 marches & folk dances
            base = 86.0 - notes_per_beat * 5.5
        elif ts_num == 3 and ts_den == 4:
            # 3/4 minuets, waltzes & lyric airs
            base = 80.0 - notes_per_beat * 5.5
        else:
            # 4/4 / 2/2 hymns, studies, and melodies
            base = 78.0 - notes_per_beat * 5.5

        if max_chord_size >= 2 and both_hands_simultaneous:
            base -= 6.0
        if shortest_rank >= 3:
            base -= 10.0
        elif shortest_rank == 2:
            base -= 4.0
        if mode == "minor":
            base -= 4.0
        if grade_band <= 2:
            base -= 4.0

        # Round to clean metronome notches (multiples of 2 BPM) within comfortable sight-reading bounds
        clamped = max(48.0, min(94.0, base))
        suggested_bpm = int(round(clamped / 2.0) * 2)

    return ExcerptAnalysis(
        key_fifths=key_fifths,
        mode=mode,
        time_sig_num=ts_num,
        time_sig_den=ts_den,
        suggested_bpm=suggested_bpm,
        difficulty_rating=difficulty_rating,
        grade_band=grade_band,
        skill_tags=skill_tags,
        features=features,
    )

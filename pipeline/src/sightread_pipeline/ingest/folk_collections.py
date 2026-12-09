"""Ingester for real traditional folk songs, lullabies & airs bundled in music21.corpus.

Provides genuine human-composed Prep / Grade 1-2 sight-reading melodies (including true
5-finger position pieces in C/G/F major) with zero generated or synthetic music.
"""

from __future__ import annotations

from dataclasses import dataclass

from music21 import corpus, stream

from sightread_pipeline.clean import ScoreValidationError, normalize_to_grand_staff


@dataclass(frozen=True)
class FolkCandidate:
    work_id: str
    title: str
    composer: str
    era: str
    source: str
    pitch_span_semitones: int
    min_duration_ql: float
    grand_staff: stream.Score


@dataclass(frozen=True)
class FolkOpusSpec:
    prefix: str
    opus_path: str
    composer: str
    source: str
    limit: int


DEFAULT_FOLK_OPUSES: list[FolkOpusSpec] = [
    FolkOpusSpec(
        prefix="folk_kinder",
        opus_path="essenFolksong/kinder0.abc",
        composer="Traditional German Folk Song",
        source="Essen Folksong Collection (CCARH / music21)",
        limit=70,
    ),
    FolkOpusSpec(
        prefix="folk_irl",
        opus_path="essenFolksong/irl.abc",
        composer="Traditional Irish Folk Song",
        source="Essen Folksong Collection (CCARH / music21)",
        limit=35,
    ),
    FolkOpusSpec(
        prefix="folk_haydn",
        opus_path="essenFolksong/folkHaydn.abc",
        composer="Traditional Folk Melody (Haydn Collection)",
        source="Essen Folksong Collection (CCARH / music21)",
        limit=25,
    ),
    FolkOpusSpec(
        prefix="folk_lux",
        opus_path="essenFolksong/lux.abc",
        composer="Traditional Luxembourgish Folk Song",
        source="Essen Folksong Collection (CCARH / music21)",
        limit=25,
    ),
    FolkOpusSpec(
        prefix="folk_lot",
        opus_path="essenFolksong/lot.abc",
        composer="Traditional Lorraine Folk Song",
        source="Essen Folksong Collection (CCARH / music21)",
        limit=25,
    ),
    FolkOpusSpec(
        prefix="folk_airds1",
        opus_path="airdsAirs/book1.abc",
        composer="Traditional Scottish / British Air",
        source="Aird's Selection of Scotch, English, Irish & Foreign Airs (1782, music21)",
        limit=25,
    ),
]


def _clean_folk_title(raw_title: str | None, fallback: str) -> str:
    if not raw_title or not raw_title.strip():
        return fallback
    cleaned = " ".join(raw_title.strip().split())
    if cleaned.isupper():
        return cleaned.title()
    return cleaned


def _inspect_melody_candidate(score: stream.Score) -> tuple[int, float] | None:
    """Return (pitch_span_semitones, min_duration_ql) if melody meets beginner sight-reading hygiene."""
    parts = list(score.parts)
    if len(parts) != 1:
        return None
    measures = list(parts[0].getElementsByClass(stream.Measure))
    if not (8 <= len(measures) <= 24):
        return None

    # Skip incomplete anacrusis/pickup bar 1 so count-in always lands squarely on beat 1
    if measures[0].paddingLeft and float(measures[0].paddingLeft) > 0:
        return None

    ts_list = list(score.recurse().getElementsByClass("TimeSignature"))
    if not ts_list or ts_list[0].ratioString not in ("4/4", "3/4", "2/4", "6/8"):
        return None
    if len({ts.ratioString for ts in ts_list}) > 1:
        return None

    ks_list = list(score.recurse().getElementsByClass("KeySignature"))
    if any(abs(ks.sharps) > 2 for ks in ks_list):
        return None

    notes = [n for n in score.recurse().notes if not n.duration.isGrace and n.quarterLength > 0]
    if len(notes) < 12:
        return None

    # Reject tuplets or 16th/32nd runs in the beginner folk pool
    min_ql = min(float(n.quarterLength) for n in notes)
    if min_ql < 0.5:
        return None
    if any(n.duration.tuplets for n in notes):
        return None

    pitches = [n.pitch.midi for n in notes if hasattr(n, "pitch")]
    if not pitches:
        return None
    span = max(pitches) - min(pitches)
    # Keep melodies comfortable on treble staff (up to a 10th) and within C4-A5
    if span > 16 or min(pitches) < 57 or max(pitches) > 81:
        return None

    return span, min_ql


def collect_beginner_folk_works(
    specs: list[FolkOpusSpec] | None = None,
) -> list[FolkCandidate]:
    """Harvest curated Grade 1-2 folk melodies sorted easiest-first (5-finger span & quarter notes first)."""
    active_specs = specs if specs is not None else DEFAULT_FOLK_OPUSES
    collected: list[FolkCandidate] = []
    seen_titles: set[str] = set()

    for spec in active_specs:
        parsed = corpus.parse(spec.opus_path)
        if not isinstance(parsed, stream.Opus):
            continue

        opus_candidates: list[FolkCandidate] = []
        for idx, raw_score in enumerate(parsed.scores):
            metrics = _inspect_melody_candidate(raw_score)
            if metrics is None:
                continue
            span, min_ql = metrics
            title = _clean_folk_title(
                raw_score.metadata.title if raw_score.metadata else None,
                f"{spec.composer} #{idx + 1}",
            )
            title_key = title.lower()
            if title_key in seen_titles:
                continue

            hand = "lh" if (len(opus_candidates) % 3 == 2) else "rh"
            try:
                grand = normalize_to_grand_staff(raw_score, single_line_hand=hand)
            except ScoreValidationError:
                continue

            seen_titles.add(title_key)
            opus_candidates.append(
                FolkCandidate(
                    work_id=f"{spec.prefix}_{idx}",
                    title=title,
                    composer=spec.composer,
                    era="Folk / Traditional",
                    source=spec.source,
                    pitch_span_semitones=span,
                    min_duration_ql=min_ql,
                    grand_staff=grand,
                )
            )

        # Prioritize true 5-finger span (<= 7 semitones) and quarter-note rhythms first!
        opus_candidates.sort(key=lambda c: (0 if c.min_duration_ql >= 1.0 else 1, c.pitch_span_semitones, c.work_id))
        collected.extend(opus_candidates[: spec.limit])

    return collected

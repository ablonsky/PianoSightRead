"""Fake Book / Chord Reading lead-sheet ingester (100% real public-domain human music).

Ingests authentic single-staff melody + `<harmony>` chord-symbol lead sheets from:
  1. Bundled music21.corpus lead sheets (Stephen Foster, Irving Berlin, Nottingham reelsa-c)
  2. Public-domain Nottingham Music Database (xmas.abc Christmas carols, waltzes.abc, playford.abc)
"""

from __future__ import annotations

import copy
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from music21 import (
    abcFormat,
    bar,
    chord,
    clef,
    converter,
    corpus,
    harmony,
    instrument,
    key,
    meter,
    note,
    stream,
)

from sightread_pipeline.analyzer import _rating_to_grade_band
from sightread_pipeline.db_builder import export_score_to_mxl_bytes
from sightread_pipeline.models import ExpectedChordSpan, ExpectedNote, LeadSheetRecord

NOTTINGHAM_RAW_BASE = "https://raw.githubusercontent.com/jukedeck/nottingham-dataset/master/ABC_cleaned/"
TICKS_PER_QUARTER = 480

# Readable canonical titles for abbreviated entries in Nottingham xmas.abc
XMAS_TITLE_OVERRIDES: dict[str, str] = {
    "GKW": "Good King Wenceslas",
    "W3KOOA": "We Three Kings of Orient Are",
    "Nos Galan": "Deck the Halls (Nos Galan)",
    "On Christmas Night": "Sussex Carol (On Christmas Night)",
    "Ding Dong": "Ding Dong! Merrily on High",
    "God rest you, merry gentlemen": "God Rest Ye Merry, Gentlemen",
    "Good Christian Men Rejoice": "Good Christian Men, Rejoice",
}


@dataclass(frozen=True)
class NottinghamCollectionSpec:
    prefix: str
    filename: str
    era: str
    composer: str
    source: str
    limit: int


NOTTINGHAM_COLLECTIONS: list[NottinghamCollectionSpec] = [
    NottinghamCollectionSpec(
        prefix="ls_nott_xmas",
        filename="xmas.abc",
        era="Christmas",
        composer="Traditional Christmas Carol",
        source="Nottingham Music Database (Public Domain)",
        limit=24,
    ),
    NottinghamCollectionSpec(
        prefix="ls_nott_waltz",
        filename="waltzes.abc",
        era="Folk / Waltz",
        composer="Traditional Folk Waltz",
        source="Nottingham Music Database (Public Domain)",
        limit=32,
    ),
    NottinghamCollectionSpec(
        prefix="ls_nott_playford",
        filename="playford.abc",
        era="English Country Dance",
        composer="John Playford Collection (1651, Traditional)",
        source="Nottingham Music Database (Public Domain)",
        limit=28,
    ),
    NottinghamCollectionSpec(
        prefix="ls_nott_ashover",
        filename="ashover.abc",
        era="English Country Dance",
        composer="Ashover Book (1764, Traditional)",
        source="Nottingham Music Database (Public Domain)",
        limit=24,
    ),
    NottinghamCollectionSpec(
        prefix="ls_nott_jigs",
        filename="jigs.abc",
        era="Folk / 6/8 Jig",
        composer="Traditional Jig",
        source="Nottingham Music Database (Public Domain)",
        limit=28,
    ),
    NottinghamCollectionSpec(
        prefix="ls_nott_morris",
        filename="morris.abc",
        era="English Folk Dance",
        composer="Traditional Morris Dance",
        source="Nottingham Music Database (Public Domain)",
        limit=18,
    ),
    NottinghamCollectionSpec(
        prefix="ls_nott_hpps",
        filename="hpps.abc",
        era="Folk / Hornpipe",
        composer="Traditional Hornpipe",
        source="Nottingham Music Database (Public Domain)",
        limit=18,
    ),
]


def _format_chord_symbol(cs: harmony.ChordSymbol) -> str:
    """Format a music21 ChordSymbol figure cleanly for UI pills (e.g., 'B-' -> 'Bb')."""
    fig = (cs.figure or "").strip()
    if not fig:
        return cs.root().name.replace("-", "b")
    # Convert music21 flat '-' (e.g. B-, E-7, F#m7) to standard 'b' without corrupting minor 'm'
    parts = fig.split("/")
    cleaned_parts = []
    for p in parts:
        if len(p) >= 2 and p[1] == "-":
            cleaned_parts.append(p[0] + "b" + p[2:])
        else:
            cleaned_parts.append(p)
    return "/".join(cleaned_parts)


def _extract_lead_sheet_record(
    raw_score: stream.Score,
    *,
    lead_sheet_id: str,
    title: str,
    composer: str,
    era: str,
    source: str,
    source_license: str = "Public Domain",
    max_measures: int | None = None,
) -> LeadSheetRecord | None:
    """Clean a single-staff score with ChordSymbols into a self-contained full-piece LeadSheetRecord."""
    parts = list(raw_score.parts)
    if not parts:
        return None
    src_part = parts[0]
    src_measures = list(src_part.getElementsByClass(stream.Measure))
    if len(src_measures) < 4:
        return None

    # Skip incomplete pickup measure 0 if tiny (< 75% of bar) so count-in always lands cleanly on beat 1
    start_idx = 0
    first_ts = src_part.recurse().getElementsByClass(meter.TimeSignature).first()
    bar_ql_default = float(first_ts.barDuration.quarterLength) if first_ts is not None else 4.0
    if len(src_measures) > 6:
        m0_ql = float(src_measures[0].duration.quarterLength)
        if 0 < m0_ql < bar_ql_default * 0.75:
            start_idx = 1

    end_idx = len(src_measures) if max_measures is None else min(len(src_measures), start_idx + max_measures)
    sliced_measures = src_measures[start_idx:end_idx]
    if len(sliced_measures) < 4:
        return None

    first_ks = src_part.recurse().getElementsByClass(key.KeySignature).first()
    active_key = copy.deepcopy(first_ks) if first_ks is not None else key.KeySignature(0)
    active_ts = copy.deepcopy(first_ts) if first_ts is not None else meter.TimeSignature("4/4")

    clean_part = stream.Part(id="LeadSheet")
    clean_part.insert(0, instrument.Piano())

    melody_events: list[ExpectedNote] = []
    raw_chords: list[tuple[int, float, str, int, int, list[int]]] = []
    seen_note_ids: dict[str, int] = {}
    cumulative_beats = 0.0

    for m_idx, src_m in enumerate(sliced_measures):
        m_new = stream.Measure(number=m_idx + 1)
        if m_idx == 0:
            m_new.insert(0, clef.TrebleClef())
            m_new.insert(0, copy.deepcopy(active_key))
            m_new.insert(0, copy.deepcopy(active_ts))
        else:
            if src_m.keySignature is not None:
                m_new.insert(0, copy.deepcopy(src_m.keySignature))
            if src_m.timeSignature is not None:
                m_new.insert(0, copy.deepcopy(src_m.timeSignature))

        # Copy chord symbols cleanly onto the measure
        for cs in src_m.recurse().getElementsByClass(harmony.ChordSymbol):
            try:
                pitches = list(cs.pitches)
                if not pitches:
                    continue
                root_pc = int(cs.root().pitchClass)
                bass_pc = int(cs.bass().pitchClass)
                chord_pcs = sorted({int(p.pitchClass) for p in pitches})
                sym = _format_chord_symbol(cs)
                cs_copy = copy.deepcopy(cs)
                cs_copy.writeAsChord = False
                m_new.insert(float(cs.offset), cs_copy)
                raw_chords.append(
                    (m_idx, round(cumulative_beats + float(cs.offset), 4), sym, root_pc, bass_pc, chord_pcs)
                )
            except (ValueError, AttributeError):
                continue

        # Copy melody notes & rests (strip grace notes, lyrics, repeats)
        for el in src_m.notesAndRests:
            if el.duration.isGrace or float(el.duration.quarterLength) <= 0.0:
                continue
            cloned = copy.deepcopy(el)
            if isinstance(cloned, (note.Note, chord.Chord)):
                cloned.lyrics = []
                if m_idx == 0 and cloned.tie is not None and cloned.tie.type in ("stop", "continue"):
                    cloned.tie = None
                if (
                    m_idx == len(sliced_measures) - 1
                    and cloned.tie is not None
                    and cloned.tie.type in ("start", "continue")
                ):
                    cloned.tie = None
            m_new.insert(float(el.offset), cloned)

            if isinstance(cloned, (note.Note, chord.Chord)):
                is_tied_cont = cloned.tie is not None and cloned.tie.type in ("stop", "continue")
                ticks = round(float(el.offset) * TICKS_PER_QUARTER)
                onset_beats = round(cumulative_beats + float(el.offset), 4)
                dur_beats = round(float(cloned.duration.quarterLength), 4)
                pitches = list(cloned.pitches) if isinstance(cloned, chord.Chord) else [cloned.pitch]
                # Keep top melody note if a lead sheet briefly has a double-stop
                top_pitch = max(pitches, key=lambda p: p.midi)
                if not (21 <= top_pitch.midi <= 108):
                    return None
                base_id = f"m{m_idx}_s1_b{ticks}_p{top_pitch.midi}"
                occ = seen_note_ids.get(base_id, 0)
                seen_note_ids[base_id] = occ + 1
                note_id = base_id if occ == 0 else f"{base_id}_v{occ + 1}"
                melody_events.append(
                    ExpectedNote(
                        note_id=note_id,
                        measure_index=m_idx,
                        staff=1,
                        midi_pitch=int(top_pitch.midi),
                        onset_beats=onset_beats,
                        duration_beats=max(dur_beats, 0.0625),
                        is_tied_continuation=is_tied_cont,
                        skill_tags=["lead_sheet"],
                    )
                )

        # Strip repeat barlines so lead-sheet playback is linear
        for r in list(m_new.getElementsByClass(bar.Repeat)):
            m_new.remove(r)

        bar_len = float(src_m.duration.quarterLength)
        if bar_len <= 0.0:
            bar_len = float(active_ts.barDuration.quarterLength)
        cumulative_beats += bar_len
        clean_part.append(m_new)

    if len(melody_events) < 8 or len(raw_chords) < 3:
        return None

    # Sort chord spans and compute each span's duration up to the next chord change (or piece end)
    raw_chords.sort(key=lambda c: c[1])
    deduped_chords: list[tuple[int, float, str, int, int, list[int]]] = []
    for item in raw_chords:
        if deduped_chords and abs(deduped_chords[-1][1] - item[1]) < 0.05:
            deduped_chords[-1] = item
        else:
            deduped_chords.append(item)

    chord_events: list[ExpectedChordSpan] = []
    for idx, (m_idx, onset, sym, root_pc, bass_pc, chord_pcs) in enumerate(deduped_chords):
        next_onset = deduped_chords[idx + 1][1] if idx + 1 < len(deduped_chords) else cumulative_beats
        dur = max(0.5, round(next_onset - onset, 4))
        chord_events.append(
            ExpectedChordSpan(
                chord_id=f"c{idx}_m{m_idx}_b{round(onset * TICKS_PER_QUARTER)}",
                symbol=sym,
                measure_index=m_idx,
                onset_beats=onset,
                duration_beats=dur,
                root_pc=root_pc,
                bass_pc=bass_pc,
                chord_pcs=chord_pcs,
            )
        )

    out_score = stream.Score()
    out_score.insert(0, clean_part)
    mxl_blob = export_score_to_mxl_bytes(out_score)

    key_fifths = int(active_key.sharps)
    ts_num = int(active_ts.numerator)
    ts_den = int(active_ts.denominator)
    try:
        mode = str(out_score.analyze("key").mode)
    except (ValueError, AttributeError):
        mode = "major"

    distinct_symbols = list(dict.fromkeys(c.symbol for c in chord_events))
    has_sevenths = any("7" in s or "dim" in s or "m7" in s for s in distinct_symbols)
    has_slashes = any("/" in s for s in distinct_symbols)
    chords_per_bar = len(chord_events) / max(len(sliced_measures), 1)
    melody_density = len(melody_events) / max(cumulative_beats, 1.0)

    raw_diff = (
        520.0
        + abs(key_fifths) * 65.0
        + min(len(distinct_symbols), 10) * 38.0
        + chords_per_bar * 95.0
        + melody_density * 70.0
        + (95.0 if has_sevenths else 0.0)
        + (70.0 if has_slashes else 0.0)
    )
    difficulty_rating = round(max(480.0, min(1950.0, raw_diff)), 1)
    grade_band = _rating_to_grade_band(difficulty_rating)

    # Relaxed sight-reading Fake Book tempo by meter & density
    if ts_num == 3 and ts_den == 4:
        base_bpm = 84.0 - melody_density * 7.0
    elif ts_num == 6 and ts_den == 8:
        base_bpm = 68.0 - melody_density * 4.5
    elif ts_num == 2 and ts_den == 4:
        base_bpm = 82.0 - melody_density * 6.0
    else:
        base_bpm = 80.0 - melody_density * 6.5
    suggested_bpm = int(round(max(52.0, min(92.0, base_bpm)) / 2.0) * 2)

    return LeadSheetRecord(
        lead_sheet_id=lead_sheet_id,
        title=title,
        composer=composer,
        era=era,
        source=source,
        source_license=source_license,
        measure_count=len(sliced_measures),
        key_fifths=key_fifths,
        mode=mode,
        time_sig_num=ts_num,
        time_sig_den=ts_den,
        suggested_bpm=suggested_bpm,
        difficulty_rating=difficulty_rating,
        grade_band=grade_band,
        chord_symbols=distinct_symbols,
        mxl_blob=mxl_blob,
        melody_events=melody_events,
        chord_events=chord_events,
    )


def collect_bundled_lead_sheets(limit_nottingham: int = 8) -> list[LeadSheetRecord]:
    """Collect 100% offline real lead sheets bundled directly in music21.corpus."""
    records: list[LeadSheetRecord] = []

    bundled_mxl = [
        (
            "ls_foster_brown_hair",
            "leadSheet/fosterBrownHair.mxl",
            "Jeanie with the Light Brown Hair",
            "Stephen Foster",
            "Romantic / Songbook",
            "music21 Corpus (Public Domain)",
        ),
        (
            "ls_berlin_alexanders_ragtime",
            "leadSheet/berlinAlexandersRagtime.mxl",
            "Alexander's Ragtime Band",
            "Irving Berlin",
            "Ragtime / Songbook",
            "music21 Corpus (Public Domain)",
        ),
    ]

    for ls_id, path, title, composer, era, source in bundled_mxl:
        try:
            raw = corpus.parse(path)
            if isinstance(raw, stream.Score):
                rec = _extract_lead_sheet_record(
                    raw,
                    lead_sheet_id=ls_id,
                    title=title,
                    composer=composer,
                    era=era,
                    source=source,
                    max_measures=None,
                )
                if rec is not None:
                    records.append(rec)
        except (ValueError, OSError):
            continue

    # Also pull curated tunes with chord symbols from bundled nottingham-dataset/reelsa-c.abc
    try:
        opus = corpus.parse("nottingham-dataset/reelsa-c.abc")
        if isinstance(opus, stream.Opus):
            added = 0
            for idx, sc in enumerate(opus.scores):
                if added >= limit_nottingham:
                    break
                raw_title = (sc.metadata.title if sc.metadata else None) or f"Traditional Reel #{idx + 1}"
                rec = _extract_lead_sheet_record(
                    sc,
                    lead_sheet_id=f"ls_nott_bundled_{idx}",
                    title=" ".join(raw_title.strip().split()),
                    composer="Traditional Folk Tune",
                    era="Folk / Reel",
                    source="Nottingham Music Database (music21)",
                    max_measures=None,
                )
                if rec is not None:
                    records.append(rec)
                    added += 1
    except (ValueError, OSError, abcFormat.ABCHandlerException):
        pass

    return records


def collect_nottingham_lead_sheets(
    cache_dir: Path,
    *,
    allow_download: bool = True,
) -> tuple[list[LeadSheetRecord], list[tuple[str, str]]]:
    """Fetch/cache and parse real public-domain Nottingham lead sheets (Christmas, Waltzes, Playford)."""
    records: list[LeadSheetRecord] = []
    rejections: list[tuple[str, str]] = []
    seen_titles: set[str] = set()

    for spec in NOTTINGHAM_COLLECTIONS:
        cache_file = cache_dir / spec.filename
        try:
            if not (cache_file.exists() and cache_file.stat().st_size > 100):
                if not allow_download:
                    rejections.append((spec.filename, "Not cached locally and --offline enabled"))
                    continue
                cache_file.parent.mkdir(parents=True, exist_ok=True)
                req = urllib.request.Request(
                    NOTTINGHAM_RAW_BASE + spec.filename,
                    headers={
                        "User-Agent": "PianoSightRead-CorpusPipeline/0.5 (+https://github.com/ablonsky/PianoSightRead)"
                    },
                )
                with urllib.request.urlopen(req, timeout=25) as resp:
                    cache_file.write_bytes(resp.read())

            raw_text = cache_file.read_text(encoding="utf-8", errors="replace")
            # Split multi-tune ABC book into individual X: tune blocks so we only parse the
            # tunes we need instead of parsing 300+ unused tunes (4x-5x faster CI builds).
            tune_blocks: list[str] = []
            current_lines: list[str] = []
            for line in raw_text.splitlines():
                if line.startswith("X:") and current_lines:
                    tune_blocks.append("\n".join(current_lines))
                    current_lines = [line]
                else:
                    if line.startswith("X:") or current_lines:
                        current_lines.append(line)
            if current_lines:
                tune_blocks.append("\n".join(current_lines))

            added = 0
            for idx, block in enumerate(tune_blocks):
                if added >= spec.limit:
                    break
                try:
                    sc = converter.parseData(block, format="abc")
                except (ValueError, abcFormat.ABCHandlerException):
                    continue
                if isinstance(sc, stream.Opus):
                    sc = sc.scores[0] if sc.scores else None
                if not isinstance(sc, stream.Score):
                    continue
                raw_title = (sc.metadata.title if sc.metadata else None) or f"{spec.composer} #{idx + 1}"
                clean_title = " ".join(raw_title.strip().split())
                clean_title = XMAS_TITLE_OVERRIDES.get(clean_title, clean_title)
                if clean_title.lower() in seen_titles:
                    continue

                rec = _extract_lead_sheet_record(
                    sc,
                    lead_sheet_id=f"{spec.prefix}_{idx}",
                    title=clean_title,
                    composer=spec.composer,
                    era=spec.era,
                    source=spec.source,
                    max_measures=None,
                )
                if rec is not None:
                    seen_titles.add(clean_title.lower())
                    records.append(rec)
                    added += 1
        except (urllib.error.URLError, TimeoutError, OSError, ValueError, abcFormat.ABCHandlerException) as exc:
            rejections.append((spec.filename, str(exc)))

    return records, rejections

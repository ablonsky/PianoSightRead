"""Offline dev corpus builder using public-domain music21.corpus works + graded starter studies."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from music21 import clef, corpus, instrument, key, layout, meter, note, stream

from sightread_pipeline.analyzer import analyze_excerpt
from sightread_pipeline.clean import normalize_to_grand_staff
from sightread_pipeline.db_builder import build_corpus_db, export_score_to_mxl_bytes
from sightread_pipeline.event_extractor import extract_score_events
from sightread_pipeline.models import ExcerptRecord, WorkRecord
from sightread_pipeline.slicer import slice_score_into_excerpts


@dataclass(frozen=True)
class CuratedSource:
    work_id: str
    corpus_path: str
    title: str
    composer: str
    era: str
    source: str
    max_excerpts: int = 3


DEV_CORPUS_SOURCES: list[CuratedSource] = [
    CuratedSource(
        work_id="m21_bach_bwv846",
        corpus_path="bach/bwv846.mxl",
        title="Prelude in C Major, BWV 846",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21_corpus",
        max_excerpts=3,
    ),
    CuratedSource(
        work_id="m21_bach_bwv66_6",
        corpus_path="bach/bwv66.6.mxl",
        title="Chorale: Christ ist erstanden, BWV 66.6",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21_corpus",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_bach_bwv269",
        corpus_path="bach/bwv269.mxl",
        title="Chorale: Aus meines Herzens Grunde, BWV 269",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21_corpus",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_bach_bwv270",
        corpus_path="bach/bwv270.mxl",
        title="Chorale: Befiehl du deine Wege, BWV 270",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21_corpus",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_bach_bwv281",
        corpus_path="bach/bwv281.mxl",
        title="Chorale: Christus, der ist mein Leben, BWV 281",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21_corpus",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_chopin_op6_no2",
        corpus_path="chopin/mazurka06-2.krn",
        title="Mazurka in C-sharp Minor, Op. 6 No. 2",
        composer="Frédéric Chopin",
        era="Romantic",
        source="kernscores",
        max_excerpts=3,
    ),
    CuratedSource(
        work_id="m21_joplin_maple_leaf",
        corpus_path="joplin/maple_leaf_rag.mxl",
        title="Maple Leaf Rag",
        composer="Scott Joplin",
        era="Romantic",
        source="music21_corpus",
        max_excerpts=3,
    ),
]


def _build_pedagogical_study(
    *,
    key_fifths: int,
    time_sig: str,
    rh_bars: list[list[tuple[str, float]]],
    lh_bars: list[list[tuple[str, float]]],
) -> stream.Score:
    """Create a clean 2-staff beginner public-domain study (Grade 1-2 coverage for dev corpus)."""
    rh = stream.Part(id="RH")
    lh = stream.Part(id="LH")
    rh.insert(0, instrument.Piano())
    lh.insert(0, instrument.Piano())

    for idx, (rh_items, lh_items) in enumerate(zip(rh_bars, lh_bars, strict=True), start=1):
        m_rh = stream.Measure(number=idx)
        m_lh = stream.Measure(number=idx)
        if idx == 1:
            m_rh.insert(0, clef.TrebleClef())
            m_lh.insert(0, clef.BassClef())
            m_rh.insert(0, key.KeySignature(key_fifths))
            m_lh.insert(0, key.KeySignature(key_fifths))
            m_rh.insert(0, meter.TimeSignature(time_sig))
            m_lh.insert(0, meter.TimeSignature(time_sig))

        for pitch_name, qlen in rh_items:
            el = note.Rest(quarterLength=qlen) if pitch_name == "R" else note.Note(pitch_name, quarterLength=qlen)
            m_rh.append(el)
        for pitch_name, qlen in lh_items:
            el = note.Rest(quarterLength=qlen) if pitch_name == "R" else note.Note(pitch_name, quarterLength=qlen)
            m_lh.append(el)

        rh.append(m_rh)
        lh.append(m_lh)

    s = stream.Score()
    s.insert(0, rh)
    s.insert(0, lh)
    s.insert(0, layout.StaffGroup([rh, lh], name="Piano", abbreviation="Pno.", symbol="brace"))
    return s


def _starter_pedagogical_works() -> list[tuple[str, str, str, str, stream.Score]]:
    """Three clean Grade 1-2 exercises so corpus_dev.db covers early grades alongside classical works."""
    study_c = _build_pedagogical_study(
        key_fifths=0,
        time_sig="4/4",
        rh_bars=[
            [("C4", 1), ("D4", 1), ("E4", 1), ("F4", 1)],
            [("G4", 2), ("E4", 2)],
            [("F4", 1), ("E4", 1), ("D4", 1), ("C4", 1)],
            [("D4", 2), ("R", 2)],
            [("E4", 1), ("F4", 1), ("G4", 1), ("E4", 1)],
            [("F4", 2), ("D4", 2)],
            [("E4", 1), ("D4", 1), ("C4", 1), ("D4", 1)],
            [("C4", 4)],
        ],
        lh_bars=[
            [("C3", 4)],
            [("C3", 2), ("G2", 2)],
            [("F2", 2), ("G2", 2)],
            [("G2", 2), ("R", 2)],
            [("C3", 2), ("E3", 2)],
            [("D3", 2), ("G2", 2)],
            [("C3", 2), ("G2", 2)],
            [("C3", 4)],
        ],
    )

    study_g = _build_pedagogical_study(
        key_fifths=1,
        time_sig="3/4",
        rh_bars=[
            [("G4", 1), ("A4", 1), ("B4", 1)],
            [("C5", 2), ("B4", 1)],
            [("A4", 1), ("B4", 1), ("G4", 1)],
            [("A4", 3)],
            [("B4", 1), ("C5", 1), ("D5", 1)],
            [("C5", 1), ("B4", 1), ("A4", 1)],
            [("B4", 1), ("A4", 1), ("F#4", 1)],
            [("G4", 3)],
        ],
        lh_bars=[
            [("G3", 3)],
            [("A3", 2), ("G3", 1)],
            [("D3", 2), ("G3", 1)],
            [("D3", 3)],
            [("G3", 2), ("B3", 1)],
            [("C3", 2), ("D3", 1)],
            [("D3", 2), ("D3", 1)],
            [("G3", 3)],
        ],
    )

    study_f = _build_pedagogical_study(
        key_fifths=-1,
        time_sig="4/4",
        rh_bars=[
            [("F4", 1), ("G4", 0.5), ("A4", 0.5), ("B-4", 1), ("A4", 1)],
            [("G4", 1), ("A4", 1), ("F4", 2)],
            [("A4", 1), ("B-4", 0.5), ("C5", 0.5), ("D5", 1), ("C5", 1)],
            [("C5", 2), ("R", 2)],
            [("B-4", 1), ("A4", 0.5), ("G4", 0.5), ("A4", 1), ("F4", 1)],
            [("G4", 1), ("F4", 1), ("E4", 2)],
            [("F4", 1), ("A4", 1), ("G4", 1), ("E4", 1)],
            [("F4", 4)],
        ],
        lh_bars=[
            [("F3", 2), ("C3", 2)],
            [("C3", 2), ("F3", 2)],
            [("F3", 2), ("B-2", 2)],
            [("C3", 2), ("R", 2)],
            [("B-2", 2), ("F3", 2)],
            [("C3", 2), ("C3", 2)],
            [("F3", 2), ("C3", 2)],
            [("F3", 4)],
        ],
    )

    return [
        ("ped_c_major_1", "Five-Finger Study in C Major", "Public Domain Pedagogy", "Classical", study_c),
        ("ped_g_major_2", "Minuet Study in G Major", "Public Domain Pedagogy", "Classical", study_g),
        ("ped_f_major_3", "Lyric Study in F Major", "Public Domain Pedagogy", "Classical", study_f),
    ]


def _process_work(
    *,
    work_id: str,
    source: str,
    title: str,
    composer: str,
    era: str,
    grand_staff: stream.Score,
    max_excerpts: int,
) -> tuple[WorkRecord, list[ExcerptRecord]]:
    total_measures = len(list(grand_staff.parts[0].getElementsByClass(stream.Measure)))
    sliced = slice_score_into_excerpts(
        grand_staff,
        window_measures=8,
        max_full_work_measures=16,
        max_excerpts_per_work=max_excerpts,
    )

    excerpts: list[ExcerptRecord] = []
    for item in sliced:
        analysis = analyze_excerpt(item.score)
        events = extract_score_events(item.score)
        if not events:
            continue
        mxl_blob = export_score_to_mxl_bytes(item.score)
        excerpt_id = f"{work_id}_m{item.measure_start}_{item.measure_end}"
        excerpts.append(
            ExcerptRecord(
                excerpt_id=excerpt_id,
                work_id=work_id,
                measure_start=item.measure_start,
                measure_end=item.measure_end,
                measure_count=item.measure_count,
                is_full_work=item.is_full_work,
                key_fifths=analysis.key_fifths,
                mode=analysis.mode,
                time_sig_num=analysis.time_sig_num,
                time_sig_den=analysis.time_sig_den,
                suggested_bpm=analysis.suggested_bpm,
                note_count=len(events),
                difficulty_rating=analysis.difficulty_rating,
                grade_band=analysis.grade_band,
                skill_tags=analysis.skill_tags,
                features=analysis.features,
                mxl_blob=mxl_blob,
                score_events=events,
            )
        )

    difficulties = [ex.difficulty_rating for ex in excerpts]
    work = WorkRecord(
        work_id=work_id,
        source=source,
        source_license="Public Domain",
        title=title,
        composer=composer,
        era=era,
        total_measures=total_measures,
        overall_difficulty=round(sum(difficulties) / len(difficulties), 1) if difficulties else None,
        peak_difficulty=max(difficulties) if difficulties else None,
        full_mxl=export_score_to_mxl_bytes(grand_staff) if total_measures <= 24 else None,
    )
    return work, excerpts


def build_dev_corpus(output_path: Path) -> dict[str, object]:
    """Generate a compact, 100%-offline corpus_dev.db spanning Grades 1-8 for dev & CI."""
    works: list[WorkRecord] = []
    excerpts: list[ExcerptRecord] = []

    for work_id, title, composer, era, study_score in _starter_pedagogical_works():
        w, exs = _process_work(
            work_id=work_id,
            source="pedagogy_starter",
            title=title,
            composer=composer,
            era=era,
            grand_staff=study_score,
            max_excerpts=1,
        )
        works.append(w)
        excerpts.extend(exs)

    for src in DEV_CORPUS_SOURCES:
        raw = corpus.parse(src.corpus_path)
        grand = normalize_to_grand_staff(raw)
        w, exs = _process_work(
            work_id=src.work_id,
            source=src.source,
            title=src.title,
            composer=src.composer,
            era=src.era,
            grand_staff=grand,
            max_excerpts=src.max_excerpts,
        )
        works.append(w)
        excerpts.extend(exs)

    return build_corpus_db(output_path, works, excerpts)

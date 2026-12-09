"""Offline dev corpus builder using 100% real human-composed public-domain music21.corpus works."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from music21 import corpus, stream

from sightread_pipeline.analyzer import analyze_excerpt
from sightread_pipeline.clean import normalize_to_grand_staff
from sightread_pipeline.db_builder import build_corpus_db, export_score_to_mxl_bytes
from sightread_pipeline.event_extractor import extract_score_events
from sightread_pipeline.ingest.lead_sheets import collect_bundled_lead_sheets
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


@dataclass(frozen=True)
class CuratedOpusEntry:
    work_id: str
    opus_path: str
    entry_index: int
    title: str
    composer: str
    era: str
    source: str
    max_excerpts: int = 1


# Real traditional folk songs & lullabies from the Essen Folksong Collection (Helmut Schaffrath / CCARH).
# These provide genuine human-composed Prep / Grade 1-2 sight-reading melodies with zero synthetic notes.
DEV_FOLK_SOURCES: list[CuratedOpusEntry] = [
    CuratedOpusEntry(
        work_id="essen_kinder_193",
        opus_path="essenFolksong/kinder0.abc",
        entry_index=193,
        title="Blinde Kuh, soll dir's gelingen",
        composer="Traditional German Folk Song",
        era="Folk / Traditional",
        source="Essen Folksong Collection (CCARH / music21)",
        max_excerpts=1,
    ),
    CuratedOpusEntry(
        work_id="essen_kinder_211",
        opus_path="essenFolksong/kinder0.abc",
        entry_index=211,
        title="Eins, zwei, drei, vier, fünf, sechs, sieben",
        composer="Traditional German Folk Song",
        era="Folk / Traditional",
        source="Essen Folksong Collection (CCARH / music21)",
        max_excerpts=1,
    ),
    CuratedOpusEntry(
        work_id="essen_kinder_153",
        opus_path="essenFolksong/kinder0.abc",
        entry_index=153,
        title="Jetz woll mer",
        composer="Traditional German Folk Song",
        era="Folk / Traditional",
        source="Essen Folksong Collection (CCARH / music21)",
        max_excerpts=1,
    ),
    CuratedOpusEntry(
        work_id="essen_kinder_119",
        opus_path="essenFolksong/kinder0.abc",
        entry_index=119,
        title="Wir fahren auf die See",
        composer="Traditional German Folk Song",
        era="Folk / Traditional",
        source="Essen Folksong Collection (CCARH / music21)",
        max_excerpts=2,
    ),
    CuratedOpusEntry(
        work_id="essen_kinder_24",
        opus_path="essenFolksong/kinder0.abc",
        entry_index=24,
        title="Schlaf, Kindchen, schlaf",
        composer="Traditional German Lullaby",
        era="Folk / Traditional",
        source="Essen Folksong Collection (CCARH / music21)",
        max_excerpts=1,
    ),
    CuratedOpusEntry(
        work_id="essen_kinder_140",
        opus_path="essenFolksong/kinder0.abc",
        entry_index=140,
        title="Adam hatte sieben Söhne",
        composer="Traditional German Folk Song",
        era="Folk / Traditional",
        source="Essen Folksong Collection (CCARH / music21)",
        max_excerpts=1,
    ),
]


DEV_CORPUS_SOURCES: list[CuratedSource] = [
    CuratedSource(
        work_id="m21_bach_bwv248_5",
        corpus_path="bach/bwv248.5.mxl",
        title="Christmas Oratorio: Wie soll ich dich empfangen, BWV 248/5",
        composer="Johann Sebastian Bach",
        era="Christmas / Baroque",
        source="music21 Bach Chorales Corpus (CCARH)",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_bach_bwv846",
        corpus_path="bach/bwv846.mxl",
        title="Prelude in C Major, BWV 846",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21 Corpus (Well-Tempered Clavier)",
        max_excerpts=3,
    ),
    CuratedSource(
        work_id="m21_bach_bwv66_6",
        corpus_path="bach/bwv66.6.mxl",
        title="Chorale: Christ ist erstanden, BWV 66.6",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21 Bach Chorales Corpus (CCARH)",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_bach_bwv269",
        corpus_path="bach/bwv269.mxl",
        title="Chorale: Aus meines Herzens Grunde, BWV 269",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21 Bach Chorales Corpus (CCARH)",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_bach_bwv270",
        corpus_path="bach/bwv270.mxl",
        title="Chorale: Befiehl du deine Wege, BWV 270",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21 Bach Chorales Corpus (CCARH)",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_bach_bwv281",
        corpus_path="bach/bwv281.mxl",
        title="Chorale: Christus, der ist mein Leben, BWV 281",
        composer="Johann Sebastian Bach",
        era="Baroque",
        source="music21 Bach Chorales Corpus (CCARH)",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_mozart_k545",
        corpus_path="mozart/k545/movement1_exposition.mxl",
        title="Piano Sonata No. 16 in C Major, K. 545 (I. Allegro)",
        composer="Wolfgang Amadeus Mozart",
        era="Classical",
        source="music21 Corpus (Mozart)",
        max_excerpts=2,
    ),
    CuratedSource(
        work_id="m21_chopin_op6_no2",
        corpus_path="chopin/mazurka06-2.krn",
        title="Mazurka in C-sharp Minor, Op. 6 No. 2",
        composer="Frédéric Chopin",
        era="Romantic",
        source="KernScores (CCARH, Stanford)",
        max_excerpts=3,
    ),
    CuratedSource(
        work_id="m21_joplin_maple_leaf",
        corpus_path="joplin/maple_leaf_rag.mxl",
        title="Maple Leaf Rag",
        composer="Scott Joplin",
        era="Romantic",
        source="music21 Corpus (Joplin)",
        max_excerpts=3,
    ),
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
    """Generate a compact, 100%-offline corpus_dev.db of real human-composed works spanning Grades 1-8."""
    works: list[WorkRecord] = []
    excerpts: list[ExcerptRecord] = []

    opus_cache: dict[str, stream.Opus] = {}
    for folk_idx, folk in enumerate(DEV_FOLK_SOURCES):
        if folk.opus_path not in opus_cache:
            parsed = corpus.parse(folk.opus_path)
            if not isinstance(parsed, stream.Opus):
                raise TypeError(f"Expected stream.Opus for {folk.opus_path}")
            opus_cache[folk.opus_path] = parsed
        raw_melody = opus_cache[folk.opus_path].scores[folk.entry_index]
        hand = "lh" if (folk_idx % 3 == 1) else "rh"
        grand = normalize_to_grand_staff(raw_melody, single_line_hand=hand)
        w, exs = _process_work(
            work_id=folk.work_id,
            source=folk.source,
            title=folk.title,
            composer=folk.composer,
            era=folk.era,
            grand_staff=grand,
            max_excerpts=folk.max_excerpts,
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

    lead_sheets = collect_bundled_lead_sheets(limit_nottingham=6)
    return build_corpus_db(output_path, works, excerpts, lead_sheets=lead_sheets)

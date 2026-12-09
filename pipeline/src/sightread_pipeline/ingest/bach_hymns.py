"""Ingester for real J.S. Bach Lutheran hymns & Christmas Oratorio chorales in music21.corpus."""

from __future__ import annotations

from dataclasses import dataclass

from music21 import corpus, stream

from sightread_pipeline.clean import ScoreValidationError, normalize_to_grand_staff


@dataclass(frozen=True)
class BachHymnCandidate:
    work_id: str
    title: str
    composer: str
    era: str
    source: str
    grand_staff: stream.Score


# Curated approachable Lutheran hymns & Christmas Oratorio chorales (easier keys & cleaner textures)
PRIORITY_BACH_HYMNS: list[tuple[str, str]] = [
    ("bach/bwv248.5.mxl", "Christmas Oratorio: Wie soll ich dich empfangen, BWV 248/5"),
    ("bach/bwv248.28.mxl", "Christmas Oratorio: Dies hat er alles uns getan, BWV 248/28"),
    ("bach/bwv248.33-3.mxl", "Christmas Oratorio: Ich will dich mit Fleiß bewahren, BWV 248/33"),
    ("bach/bwv248.53-5.mxl", "Christmas Oratorio: Zwar ist solche Herzensstube, BWV 248/53"),
    ("bach/bwv269.mxl", "Chorale: Aus meines Herzens Grunde, BWV 269"),
    ("bach/bwv270.mxl", "Chorale: Befiehl du deine Wege, BWV 270"),
    ("bach/bwv281.mxl", "Chorale: Christus, der ist mein Leben, BWV 281"),
    ("bach/bwv66.6.mxl", "Chorale: Christ ist erstanden, BWV 66.6"),
    ("bach/bwv369.mxl", "Chorale: Keinen hat Gott verlassen, BWV 369"),
    ("bach/bwv389.mxl", "Chorale: Nun lob, mein Seel, den Herren, BWV 389"),
    ("bach/bwv302.mxl", "Chorale: Ein feste Burg ist unser Gott, BWV 302"),
    ("bach/bwv253.mxl", "Chorale: Ach bleib bei uns, Herr Jesu Christ, BWV 253"),
    ("bach/bwv254.mxl", "Chorale: Ach Gott, erhör mein Seufzen, BWV 254"),
    ("bach/bwv259.mxl", "Chorale: Ach was soll ich Sünder machen, BWV 259"),
    ("bach/bwv260.mxl", "Chorale: Allein Gott in der Höh sei Ehr, BWV 260"),
    ("bach/bwv262.mxl", "Chorale: Alle Menschen müssen sterben, BWV 262"),
    ("bach/bwv264.mxl", "Chorale: Als der gütige Gott, BWV 264"),
    ("bach/bwv267.mxl", "Chorale: An Wasserflüssen Babylon, BWV 267"),
    ("bach/bwv268.mxl", "Chorale: Auf, auf, mein Herz, BWV 268"),
    ("bach/bwv271.mxl", "Chorale: Befiehl du deine Wege, BWV 271"),
    ("bach/bwv276.mxl", "Chorale: Christ ist erstanden, BWV 276"),
    ("bach/bwv277.mxl", "Chorale: Christ lag in Todesbanden, BWV 277"),
    ("bach/bwv280.mxl", "Chorale: Christ, unser Herr, zum Jordan kam, BWV 280"),
    ("bach/bwv283.mxl", "Chorale: Christus, der uns selig macht, BWV 283"),
    ("bach/bwv285.mxl", "Chorale: Da der Herr Christ zu Tische saß, BWV 285"),
    ("bach/bwv290.mxl", "Chorale: Das walt Gott Vater und Gott Sohn, BWV 290"),
    ("bach/bwv291.mxl", "Chorale: Das walt mein Gott, BWV 291"),
    ("bach/bwv292.mxl", "Chorale: Den Vater dort oben, BWV 292"),
    ("bach/bwv295.mxl", "Chorale: Des heil'gen Geistes reiche Gnad, BWV 295"),
    ("bach/bwv299.mxl", "Chorale: Dir, dir, Jehova, will ich singen, BWV 299"),
    ("bach/bwv306.mxl", "Chorale: Erstanden ist der heil'ge Christ, BWV 306"),
    ("bach/bwv311.mxl", "Chorale: Es woll uns Gott genädig sein, BWV 311"),
    ("bach/bwv314.mxl", "Chorale: Gelobet seist du, Jesu Christ, BWV 314"),
    ("bach/bwv325.mxl", "Chorale: Heilig, heilig, BWV 325"),
    ("bach/bwv328.mxl", "Chorale: Herr Gott, dich loben wir, BWV 328"),
    ("bach/bwv332.mxl", "Chorale: Herr Jesu Christ, dich zu uns wend, BWV 332"),
    ("bach/bwv334.mxl", "Chorale: Herr Jesu Christ, du höchstes Gut, BWV 334"),
    ("bach/bwv336.mxl", "Chorale: Herr Jesu Christ, wahr'r Mensch und Gott, BWV 336"),
    ("bach/bwv340.mxl", "Chorale: Herzlich lieb hab ich dich, o Herr, BWV 340"),
    ("bach/bwv345.mxl", "Chorale: Ich bin ja, Herr, in deiner Macht, BWV 345"),
    ("bach/bwv346.mxl", "Chorale: Ich dank dir, Gott, für all Wohltat, BWV 346"),
    ("bach/bwv347.mxl", "Chorale: Ich dank dir, lieber Herre, BWV 347"),
    ("bach/bwv351.mxl", "Chorale: Ich hab mein Sach Gott heimgestellt, BWV 351"),
    ("bach/bwv366.mxl", "Chorale: Ihr Gestirn, ihr hohen Lüfte, BWV 366"),
    ("bach/bwv367.mxl", "Chorale: In allen meinen Taten, BWV 367"),
    ("bach/bwv368.mxl", "Chorale: In dulci jubilo, BWV 368"),
    ("bach/bwv370.mxl", "Chorale: Komm, Gott Schöpfer, heiliger Geist, BWV 370"),
    ("bach/bwv371.mxl", "Chorale: Kyrie, Gott Vater in Ewigkeit, BWV 371"),
    ("bach/bwv378.mxl", "Chorale: Mein Augen schließ ich jetzt, BWV 378"),
    ("bach/bwv381.mxl", "Chorale: Meines Lebens letzte Zeit, BWV 381"),
    ("bach/bwv386.mxl", "Chorale: Nun danket alle Gott, BWV 386"),
    ("bach/bwv392.mxl", "Chorale: Nun ruhen alle Wälder, BWV 392"),
    ("bach/bwv407.mxl", "Chorale: O wir armen Sünder, BWV 407"),
    ("bach/bwv415.mxl", "Chorale: Singen wir aus Herzensgrund, BWV 415"),
    ("bach/bwv421.mxl", "Chorale: Warum betrübst du dich, mein Herz, BWV 421"),
    ("bach/bwv428.mxl", "Chorale: Wenn mein Stündlein vorhanden ist, BWV 428"),
    ("bach/bwv434.mxl", "Chorale: Wer nur den lieben Gott läßt walten, BWV 434"),
]


def collect_bach_hymn_works(
    max_works: int = 45,
) -> tuple[list[BachHymnCandidate], list[tuple[str, str]]]:
    """Load real 4-part J.S. Bach hymns & Christmas chorales normalized to grand staff."""
    collected: list[BachHymnCandidate] = []
    rejections: list[tuple[str, str]] = []

    for corpus_path, title in PRIORITY_BACH_HYMNS:
        if len(collected) >= max_works:
            break
        work_id = "m21_" + corpus_path.replace("/", "_").replace(".", "_").replace("-", "_")
        try:
            raw = corpus.parse(corpus_path)
            if len(list(raw.parts)) != 4:
                rejections.append((corpus_path, f"Skipped non-SATB part count ({len(list(raw.parts))})"))
                continue
            grand = normalize_to_grand_staff(raw)
            is_christmas = any(
                tag in corpus_path for tag in ("bwv248.", "bwv314", "bwv368")
            )
            collected.append(
                BachHymnCandidate(
                    work_id=work_id,
                    title=title,
                    composer="Johann Sebastian Bach",
                    era="Christmas / Baroque" if is_christmas else "Baroque / Hymn",
                    source="music21 Bach Chorales Corpus (CCARH)",
                    grand_staff=grand,
                )
            )
        except (ScoreValidationError, FileNotFoundError, OSError, ValueError) as exc:
            rejections.append((corpus_path, str(exc)))

    return collected, rejections

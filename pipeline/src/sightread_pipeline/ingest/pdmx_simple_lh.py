"""PDMX curated Grade 1-2 Simple Left-Hand Accompaniment piano pack harvester.

Targets genuinely beginner-friendly (Grade 1-2) 2-hand 100% US public-domain piano pieces
where the left hand plays a supportive, low-complexity accompaniment (block chords, sustained
whole/half-note harmonies, or gentle bass+chord patterns with <= 3.5 LH onsets/bar, mean LH
duration >= 0.9 beats, and no fast 16th-note LH runs).

Saves `pipeline/data/pdmx_simple_lh_grade1_2_pack.zip` in the exact `pdmx_scores` manifest
format loaded offline via `collect_pdmx_pack_records`.
"""

from __future__ import annotations

import csv
import itertools
import json
import re
import sys
import tarfile
import tempfile
import zipfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from music21 import chord, converter, exceptions21, stream

from sightread_pipeline.analyzer import analyze_excerpt
from sightread_pipeline.clean import ScoreValidationError, normalize_to_grand_staff
from sightread_pipeline.ingest.pdmx_scores import (
    COPYRIGHT_BLOCKLIST_RE,
    _clean_title,
    _is_two_staff_piano,
    _match_pd_composer,
    _raw_mxl_looks_two_staff,
)
from sightread_pipeline.slicer import excerpt_contour_hash, slice_score_into_excerpts

# Extra blocklist for modern game/pop/club titles that occasionally contain "folk" or "hymn"
EXTRA_BLOCKLIST_RE = re.compile(
    r"(animal crossing|video game|nintendo|kirby|hollow knight|celeste|stardew|"
    r"genshin|final fantasy|kingdom hearts|persona|skyrim|witcher|undertale|"
    r"atl[eé]tico|madrid|barcelona|football|soccer|champions league|"
    r"harry potter|lord of the rings|game of thrones|studio ghibli|miyazaki|"
    r"how to train|frozen|encanto|moana|lion king|aladdin|beauty and the beast|"
    r"let it go|katyusha|happy birthday.*jazz|jazz version|boogie|synth|lofi|lo-fi|"
    r"christmas melody|demonstration:|fundamentos da composi|tuba mirum)",
    re.IGNORECASE,
)

# Strictly pre-1931 public-domain pedagogy/classical/hymn composers beyond PD_COMPOSER_RULES
EXTRA_PD_COMPOSER_RULES: list[tuple[str, str, str]] = [
    ("reinecke", "Carl Reinecke", "Romantic / Study"),
    ("oesten", "Theodor Oesten", "Romantic / Study"),
    ("lichner", "Heinrich Lichner", "Romantic / Study"),
    ("biehl", "Albert Biehl", "Romantic / Study"),
    ("berens", "Hermann Berens", "Romantic / Study"),
    ("bertini", "Henri Bertini", "Romantic / Study"),
    ("duvernoy", "Jean-Baptiste Duvernoy", "Romantic / Study"),
    ("gustav lange", "Gustav Lange", "Romantic / Study"),
    ("baumfelder", "Friedrich Baumfelder", "Romantic / Study"),
    ("pleyel", "Ignaz Pleyel", "Classical"),
    ("hummel", "Johann Nepomuk Hummel", "Classical"),
    ("carl maria von weber", "Carl Maria von Weber", "Romantic"),
    ("neefe", "Christian Gottlob Neefe", "Classical"),
    ("krieger", "Johann Krieger", "Baroque"),
    ("duncombe", "William Duncombe", "Classical / Study"),
    ("james hook", "James Hook", "Classical / Study"),
    ("attwood", "Thomas Attwood", "Classical"),
    ("haslinger", "Tobias Haslinger", "Classical / Study"),
    ("leopold mozart", "Leopold Mozart", "Classical"),
    ("johann strauss", "Johann Strauss II", "Romantic"),
    ("sousa", "John Philip Sousa", "March / Classical"),
    ("arthur sullivan", "Arthur Sullivan", "Romantic"),
    ("macdowell", "Edward MacDowell", "Romantic"),
    ("chaminade", "Cécile Chaminade", "Romantic"),
    ("granados", "Enrique Granados", "Romantic"),
    ("albeniz", "Isaac Albéniz", "Romantic"),
    ("albéniz", "Isaac Albéniz", "Romantic"),
    ("mussorgsky", "Modest Mussorgsky", "Romantic"),
    ("rimsky", "Nikolai Rimsky-Korsakov", "Romantic"),
    ("borodin", "Alexander Borodin", "Romantic"),
    ("glinka", "Mikhail Glinka", "Romantic"),
    ("grechaninov", "Alexander Gretchaninov", "Romantic / Study"),
    ("moszkowski", "Moritz Moszkowski", "Romantic"),
    ("kullak", "Theodor Kullak", "Romantic / Study"),
    ("puccini", "Giacomo Puccini", "Romantic"),
    ("donizetti", "Gaetano Donizetti", "Romantic"),
    ("bellini", "Vincenzo Bellini", "Romantic"),
    ("gounod", "Charles Gounod", "Romantic"),
    ("massenet", "Jules Massenet", "Romantic"),
    ("delibes", "Léo Delibes", "Romantic"),
    ("franz gruber", "Franz Xaver Gruber", "Christmas"),
    ("lowell mason", "Lowell Mason", "Hymn / Traditional"),
    ("john bacchus dykes", "John Bacchus Dykes", "Hymn / Traditional"),
    ("william bradbury", "William B. Bradbury", "Hymn / Traditional"),
    ("william henry monk", "William Henry Monk", "Hymn / Traditional"),
    ("samuel a. ward", "Samuel A. Ward", "Traditional / Patriotic"),
    ("thomas hastings", "Thomas Hastings", "Hymn / Traditional"),
    ("james r. murray", "James R. Murray", "Christmas"),
    ("robert lowry", "Robert Lowry", "Hymn / Traditional"),
    ("playford", "John Playford", "Baroque / Folk"),
    ("jeremiah clarke", "Jeremiah Clarke", "Baroque"),
]

# Unambiguously pre-1931 public-domain classic melodies/songs/carols/hymns
PD_CLASSIC_TITLE_RE = re.compile(
    r"\b(twinkle twinkle|ode to joy|amazing grace|greensleeves|silent night|jingle bells|"
    r"we wish you a merry|deck the halls|joy to the world|o come all ye faithful|first noel|"
    r"hark the herald|away in a manger|what child is this|god rest ye merry|auld lang syne|"
    r"au clair de la lune|fr[eè]re jacques|london bridge|mary had a little lamb|"
    r"row.*your boat|yankee doodle|oh susanna|camptown races|home on the range|danny boy|"
    r"scarborough fair|house of the rising sun|aura lee|shenandoah|loch lomond|"
    r"red river valley|turkey in the straw|old macdonald|three blind mice|baa baa black sheep|"
    r"pop goes the weasel|swan lake|f[uü]r elise|moonlight sonata|canon in d|"
    r"minuet in g|clair de lune|gymnop[eé]die|gnossienne|morning mood|mountain king|"
    r"blue danube|can-?can|william tell|new world symphony|ave maria|pomp and circumstance|"
    r"the entertainer|maple leaf rag|star-?spangled|america the beautiful|battle hymn|"
    r"when the saints|swing low|simple gifts|my bonnie|alouette|la cucaracha|cielito lindo|"
    r"santa lucia|o sole mio|korobeiniki|kalinka|sakura|arirang|jasmine flower|"
    r"wiegenlied|o christmas tree|o tannenbaum|o holy night|angels we have heard|"
    r"good king wenceslas|we three kings|it came upon the midnight|o little town of bethlehem|"
    r"up on the housetop|jolly old st|pat-a-pan|coventry carol|in the bleak midwinter|"
    r"abide with me|be thou my vision|holy holy holy|nearer my god|rock of ages|"
    r"it is well|blessed assurance|come thou fount|fairest lord jesus|"
    r"what a friend we have|shall we gather|jesus loves me)\b",
    re.IGNORECASE,
)

EASY_HINT_RE = re.compile(r"\b(easy|beginner|simple|elementary|level 1|grade 1|for kids|children)\b", re.IGNORECASE)


def _has_mojibake(text: str) -> bool:
    """Reject garbled Latin-1/UTF-8 mojibake titles from MuseScore exports."""
    return any(tok in text for tok in ("Ð", "Ñ", "Ã", "Â", "â€", "Ì", "È", "ð"))


def _match_strict_us_pd(composer_raw: str, title_raw: str) -> tuple[str, str, int] | None:
    """Return (canonical_composer, era, priority_tier) for strictly US-PD works."""
    hay = f"{composer_raw} {title_raw}"
    if COPYRIGHT_BLOCKLIST_RE.search(hay) or EXTRA_BLOCKLIST_RE.search(hay):
        return None
    if _has_mojibake(title_raw) or _has_mojibake(composer_raw):
        return None
    if len(title_raw.strip()) < 3:
        return None

    low = hay.lower()
    if "bartók" in low or "bartok" in low:
        return None

    matched = _match_pd_composer(composer_raw, title_raw, no_license_conflict=True)
    if matched is not None:
        return matched

    for pat, canonical, era in EXTRA_PD_COMPOSER_RULES:
        if re.search(rf"(?<![a-z]){re.escape(pat)}(?![a-z])", low):
            return canonical, era, 0 if "Study" in era else 1

    if PD_CLASSIC_TITLE_RE.search(title_raw):
        t_low = title_raw.lower()
        if any(
            k in t_low
            for k in (
                "christmas",
                "manger",
                "silent night",
                "jingle bells",
                "noel",
                "wenceslas",
                "three kings",
                "bethlehem",
                "tannenbaum",
                "holy night",
                "angels we have",
                "deck the halls",
                "joy to the world",
                "hark the herald",
                "god rest",
                "what child",
                "housetop",
                "midwinter",
                "coventry",
            )
        ):
            return "Traditional Christmas Carol", "Christmas", 2
        return "Traditional / Public Domain", "Folk / Traditional", 2

    return None


def _has_simple_lh_accompaniment(excerpt: stream.Score) -> tuple[bool, float]:
    """Return (is_simple_lh, chord_accompaniment_score) for a 2-staff piano excerpt.

    Criteria for beginner-friendly LH accompaniment:
      - Genuine LH presence (>= 0.5 LH onset events per bar)
      - Low-to-moderate LH onset density (<= 3.5 unique beat onsets per bar — whole/half notes,
        block chords, or gentle 3/4 waltz / quarter-note chord patterns)
      - Sustained LH durations (mean LH duration >= 0.9 beat, <= 10% fast notes < 0.5 beat)
      - Reasonable LH bass range/leaps (max consecutive bass leap <= 16 semitones)
    """
    parts = list(excerpt.parts)
    if len(parts) < 2:
        return False, 0.0

    lh = parts[1]
    measures = list(lh.getElementsByClass(stream.Measure))
    n_bars = max(len(measures), 1)

    lh_notes_and_chords = [
        el
        for el in lh.recurse().notes
        if not el.duration.isGrace and float(el.duration.quarterLength) > 0
    ]
    if len(lh_notes_and_chords) < max(4, n_bars // 2):
        return False, 0.0

    unique_onsets: set[tuple[int, int]] = set()
    durations: list[float] = []
    bass_pitches: list[int] = []
    chord_count = 0
    fast_count = 0

    for m_idx, m in enumerate(measures):
        for el in m.recurse().notes:
            if el.duration.isGrace:
                continue
            ql = float(el.duration.quarterLength)
            if ql <= 0.0:
                continue
            unique_onsets.add((m_idx, round(float(el.offset) * 24)))
            durations.append(ql)
            if ql < 0.48:
                fast_count += 1
            if isinstance(el, chord.Chord):
                chord_count += 1
                bass_pitches.append(min(p.midi for p in el.pitches))
            else:
                bass_pitches.append(el.pitch.midi)

    if not durations:
        return False, 0.0

    onsets_per_bar = len(unique_onsets) / n_bars
    mean_dur = sum(durations) / len(durations)
    fast_ratio = fast_count / len(durations)

    if not (0.5 <= onsets_per_bar <= 3.5):
        return False, 0.0
    if mean_dur < 0.9 or fast_ratio > 0.10:
        return False, 0.0

    max_leap = 0
    for a, b in itertools.pairwise(bass_pitches):
        leap = abs(b - a)
        max_leap = max(max_leap, leap)
    if max_leap > 16:
        return False, 0.0

    chord_ratio = chord_count / len(durations)
    # Higher score = cleaner, more sustained/chordal LH accompaniment
    simplicity_score = (4.0 - onsets_per_bar) + mean_dur * 0.8 + chord_ratio * 2.5
    return True, simplicity_score


def _analyze_simple_lh_worker(
    payload: tuple[str, bytes],
) -> tuple[str, list[tuple[int, str, float]]] | None:
    """Worker: parse candidate .mxl and return [(grade_band, contour_hash, lh_score)] for G1-2 simple-LH hits."""
    member_name, raw_bytes = payload
    if not _raw_mxl_looks_two_staff(raw_bytes):
        return None
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_mxl = Path(tmpdir) / "cand.mxl"
        tmp_mxl.write_bytes(raw_bytes)
        try:
            parsed = converter.parse(tmp_mxl)
            if not isinstance(parsed, stream.Score) or not _is_two_staff_piano(parsed):
                return None
            grand = normalize_to_grand_staff(parsed)
            sliced = slice_score_into_excerpts(
                grand,
                window_measures=8,
                max_full_work_measures=16,
                max_excerpts_per_work=3,
            )
        except (
            ScoreValidationError,
            ValueError,
            OSError,
            zipfile.BadZipFile,
            exceptions21.Music21Exception,
        ):
            return None

    hits: list[tuple[int, str, float]] = []
    for item in sliced:
        analysis = analyze_excerpt(item.score)
        tags = set(analysis.skill_tags)
        if analysis.grade_band not in (1, 2):
            continue
        if "rh_only" in tags or "lh_only" in tags or "four_voice" in tags:
            continue
        ok_lh, lh_score = _has_simple_lh_accompaniment(item.score)
        if ok_lh:
            hits.append((analysis.grade_band, excerpt_contour_hash(item.score), lh_score))

    return (member_name, hits) if hits else None


def _collect_existing_pdmx_paths(existing_pack_paths: list[Path]) -> set[str]:
    paths: set[str] = set()
    for zp in existing_pack_paths:
        if not zp.exists():
            continue
        try:
            with zipfile.ZipFile(zp, "r") as zf:
                data = json.loads(zf.read("manifest.json").decode("utf-8"))
            for item in data.get("pdmx_scores", []):
                p = str(item.get("pdmx_path", "")).strip()
                if p:
                    paths.add(p.removeprefix("./"))
        except (OSError, KeyError, ValueError, zipfile.BadZipFile):
            continue
    return paths


def harvest_pdmx_simple_lh_grade1_2_pack(
    csv_path: Path,
    mxl_tar_path: Path,
    out_zip_path: Path,
    *,
    existing_packs: list[Path] | None = None,
    max_candidates: int = 3600,
    target_grade1: int = 60,
    target_grade2: int = 100,
    max_per_composer: int = 24,
    max_workers: int = 4,
) -> dict[str, object]:
    """Stream PDMX once, harvest verified Grade 1-2 simple-LH two-hand piano works, and pack zip."""
    already_packed = _collect_existing_pdmx_paths(existing_packs or [])

    candidates: list[dict[str, object]] = []
    seen_titles: set[str] = set()

    with csv_path.open("r", encoding="utf-8", errors="replace", newline="") as fh:
        for row in csv.DictReader(fh):
            if (
                row.get("subset:all_valid") != "True"
                or row.get("subset:deduplicated") != "True"
                or row.get("is_draft") == "True"
                or row.get("subset:no_license_conflict") != "True"
            ):
                continue
            if row.get("tracks") not in ("0", "0-0"):
                continue

            try:
                bars = float(row.get("song_length.bars") or 0)
                npb = float(row.get("notes_per_bar") or 99)
                complexity = float(row.get("complexity") or 9)
                rating = float(row.get("rating") or 0)
                favs = int(float(row.get("n_favorites") or 0))
            except ValueError:
                continue

            if not (8 <= bars <= 96 and 2.0 <= npb <= 18.0 and complexity <= 2.0):
                continue

            mxl_rel = (row.get("mxl") or "").strip()
            if not mxl_rel.endswith(".mxl"):
                continue
            tar_member = mxl_rel.removeprefix("./")
            if tar_member in already_packed:
                continue

            comp_raw = (row.get("composer_name") or "").strip()
            title_raw = (row.get("title") or "").strip()
            if not title_raw or title_raw in ("NA", "None"):
                continue
            if comp_raw in ("NA", "None"):
                comp_raw = ""

            matched = _match_strict_us_pd(comp_raw, title_raw)
            if matched is None:
                continue
            canonical_comp, era, tier = matched

            clean_title = _clean_title(title_raw)
            if not clean_title or len(clean_title) < 3:
                continue
            title_key = f"{canonical_comp.lower()}::{clean_title.lower()}"
            if title_key in seen_titles:
                continue
            seen_titles.add(title_key)

            is_easy_title = bool(EASY_HINT_RE.search(title_raw))
            # Prioritize explicit easy/beginner piano pieces, PDMX complexity==1 (Beginner),
            # popular/rated scores, and melody+simple-chord note density (~6-9 notes/bar)
            rank = (
                0 if is_easy_title else 1,
                0 if complexity == 1.0 else (1 if complexity == 2.0 else 2),
                0 if (favs >= 2 or rating >= 3.5) else 1,
                0 if tier == 0 else (1 if tier == 2 else 2),
                abs(npb - 7.8),
                -favs,
                -rating,
            )
            raw_lic = (row.get("license") or "").strip().lower()
            lic_label = "CC0-1.0" if raw_lic == "cc-zero" else "Public Domain Mark 1.0"
            candidates.append(
                {
                    "rank": rank,
                    "tar_member": tar_member,
                    "pdmx_path": mxl_rel,
                    "title": clean_title,
                    "composer": canonical_comp,
                    "era": era,
                    "pdmx_license": lic_label,
                }
            )

    candidates.sort(key=lambda c: c["rank"])

    selected_by_member: dict[str, dict[str, object]] = {}
    cand_comp_counts: dict[str, int] = {}
    for cand in candidates:
        if len(selected_by_member) >= max_candidates:
            break
        comp = str(cand["composer"])
        limit = max_per_composer * 12 if comp.startswith("Traditional") else max_per_composer * 4
        if cand_comp_counts.get(comp, 0) >= limit:
            continue
        cand_comp_counts[comp] = cand_comp_counts.get(comp, 0) + 1
        selected_by_member[str(cand["tar_member"])] = cand

    print(
        f"[harvest-simple-lh] Selected {len(selected_by_member)} candidates (from {len(candidates)} matched); streaming tar...",
        file=sys.stderr,
        flush=True,
    )

    mxl_blobs: dict[str, bytes] = {}
    with tarfile.open(mxl_tar_path, "r:gz") as tf:
        seen = 0
        for member in tf:
            name = member.name.removeprefix("./")
            if name in selected_by_member and member.isfile():
                seen += 1
                extracted = tf.extractfile(member)
                if extracted is not None:
                    raw = extracted.read()
                    if _raw_mxl_looks_two_staff(raw):
                        mxl_blobs[name] = raw
                if seen >= len(selected_by_member):
                    break

    ordered_members = sorted(mxl_blobs.keys(), key=lambda k: selected_by_member[k]["rank"])
    payloads = [(m, mxl_blobs[m]) for m in ordered_members]
    print(
        f"[harvest-simple-lh] Extracted {len(payloads)} 2-staff candidates; analyzing...",
        file=sys.stderr,
        flush=True,
    )

    grade_targets = {1: target_grade1, 2: target_grade2}
    grade_counts = {1: 0, 2: 0}
    accepted_comp_counts: dict[str, int] = {}
    seen_contours: set[str] = set()
    manifest_entries: list[dict[str, object]] = []
    accepted_files: list[tuple[str, bytes]] = []

    pool = ProcessPoolExecutor(max_workers=max_workers)
    try:
        for processed, outcome in enumerate(
            pool.map(_analyze_simple_lh_worker, payloads, chunksize=4),
            start=1,
        ):
            if processed % 50 == 0 or processed == len(payloads):
                print(
                    f"[harvest-simple-lh] {processed}/{len(payloads)} | works={len(manifest_entries)} "
                    f"| G1={grade_counts[1]} G2={grade_counts[2]}",
                    file=sys.stderr,
                    flush=True,
                )
            if outcome is None:
                continue
            member_name, hits = outcome
            meta = selected_by_member[member_name]
            comp = str(meta["composer"])
            comp_cap = max_per_composer * 2 if comp.startswith("Traditional") else max_per_composer
            if accepted_comp_counts.get(comp, 0) >= comp_cap:
                continue

            good_grades: list[int] = []
            local_contours: list[str] = []
            for grade_band, contour, _lh_score in hits:
                if contour in seen_contours or contour in local_contours:
                    continue
                if grade_counts[grade_band] >= grade_targets[grade_band]:
                    continue
                good_grades.append(grade_band)
                local_contours.append(contour)

            if not good_grades:
                continue

            for g in good_grades:
                grade_counts[g] += 1
            seen_contours.update(local_contours)
            accepted_comp_counts[comp] = accepted_comp_counts.get(comp, 0) + 1

            work_num = len(manifest_entries) + 1
            work_id = f"pdmx_slh_{work_num:04d}"
            arc_name = f"scores/{work_id}.mxl"
            accepted_files.append((arc_name, mxl_blobs[member_name]))
            manifest_entries.append(
                {
                    "work_id": work_id,
                    "file": arc_name,
                    "title": str(meta["title"]),
                    "composer": comp,
                    "era": str(meta["era"]),
                    "pdmx_path": str(meta["pdmx_path"]),
                    "max_excerpts": 3,
                    "pdmx_license": str(meta.get("pdmx_license", "CC0-1.0")),
                    "license_conflict": False,
                    "us_public_domain_safe": True,
                }
            )

            if grade_counts[1] >= grade_targets[1] and grade_counts[2] >= grade_targets[2]:
                break
    finally:
        pool.shutdown(wait=False, cancel_futures=True)

    out_zip_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "manifest.json",
            json.dumps(
                {
                    "description": (
                        "Curated 100% US Public Domain Grade 1-2 Simple Left-Hand Accompaniment "
                        "two-hand piano pack harvested from PDMX (Zenodo 15571083)."
                    ),
                    "pdmx_scores": manifest_entries,
                },
                indent=2,
                ensure_ascii=False,
            ),
        )
        for arc_name, raw in accepted_files:
            zf.writestr(arc_name, raw)

    return {
        "out_zip_path": str(out_zip_path),
        "zip_size_kb": round(out_zip_path.stat().st_size / 1024, 1),
        "works_packed": len(manifest_entries),
        "grade_excerpt_counts": grade_counts,
        "top_composers": sorted(accepted_comp_counts.items(), key=lambda x: -x[1])[:12],
    }

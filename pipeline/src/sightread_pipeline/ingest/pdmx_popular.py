"""PDMX curated Popular & Fun Grade 1-3 two-hand piano pack harvester.

Harvests recognizable, engaging 100% US Public Domain (pre-1931, no_license_conflict)
two-hand Grade 1-3 solo piano arrangements from Zenodo PDMX (`PDMX.csv` + `mxl.tar.gz`)
into `pipeline/data/pdmx_popular_grade1_3_pack.zip` using the exact same manifest format
as `pdmx_grade1_3_pack.zip` (loaded offline via `collect_pdmx_pack_records`).
"""

from __future__ import annotations

import csv
import json
import re
import sys
import tarfile
import zipfile
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from sightread_pipeline.ingest.pdmx_scores import (
    COPYRIGHT_BLOCKLIST_RE,
    _analyze_candidate_worker,
    _raw_mxl_looks_two_staff,
)


@dataclass(frozen=True)
class PopularPianoTarget:
    key: str
    patterns: tuple[str, ...]
    title: str
    composer: str
    era: str
    excludes: tuple[str, ...] = ()
    require_substring: str | None = None


CURATED_POPULAR_TARGETS: tuple[PopularPianoTarget, ...] = (
    # --- ICONIC CLASSICAL HITS (EASY / GRADE 1-3) ---
    PopularPianoTarget(
        "pop_blue_danube",
        ("blue danube", "blauen donau"),
        "The Blue Danube Waltz (Easy Piano)",
        "Johann Strauss II",
        "Romantic / Waltz",
    ),
    PopularPianoTarget(
        "pop_can_can",
        ("can-can", "can can", "orpheus in the underworld"),
        "Can-Can (Orpheus in the Underworld)",
        "Jacques Offenbach",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_mountain_king",
        ("in the hall of the mountain king", "hall of the mountain king"),
        "In the Hall of the Mountain King (Peer Gynt)",
        "Edvard Grieg",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_morning_mood",
        ("morning mood",),
        "Morning Mood (Peer Gynt)",
        "Edvard Grieg",
        "Romantic",
        require_substring="grieg",
    ),
    PopularPianoTarget(
        "pop_william_tell",
        ("william tell",),
        "William Tell Overture Theme (Easy Piano)",
        "Gioachino Rossini",
        "Classical / Romantic",
    ),
    PopularPianoTarget(
        "pop_beethoven_5th",
        ("symphony no. 5", "symphony no 5", "fifth symphony"),
        "Symphony No. 5 Theme (Easy Piano)",
        "Ludwig van Beethoven",
        "Classical",
        require_substring="beethoven",
    ),
    PopularPianoTarget(
        "pop_moonlight_easy",
        ("moonlight sonata",),
        "Moonlight Sonata Theme (Easy Piano)",
        "Ludwig van Beethoven",
        "Classical",
    ),
    PopularPianoTarget(
        "pop_clair_de_lune",
        ("clair de lune",),
        "Clair de Lune (Easy Piano)",
        "Claude Debussy",
        "Impressionist",
    ),
    PopularPianoTarget(
        "pop_turkish_march",
        ("turkish march", "alla turca"),
        "Turkish March (Rondo Alla Turca, Easy Piano)",
        "Wolfgang Amadeus Mozart",
        "Classical",
        excludes=("good man of cambridge",),
    ),
    PopularPianoTarget(
        "pop_eine_kleine",
        ("eine kleine nachtmusik",),
        "Eine Kleine Nachtmusik (Easy Piano)",
        "Wolfgang Amadeus Mozart",
        "Classical",
    ),
    PopularPianoTarget(
        "pop_la_donna_e_mobile",
        ("la donna è mobile", "la donna e mobile"),
        "La Donna è Mobile (Rigoletto)",
        "Giuseppe Verdi",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_habanera",
        ("habanera",),
        "Habanera (Carmen)",
        "Georges Bizet",
        "Romantic",
        require_substring="bizet",
    ),
    PopularPianoTarget(
        "pop_toreador",
        ("toreador",),
        "Toreador Song (Carmen)",
        "Georges Bizet",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_barcarolle",
        ("barcarolle",),
        "Barcarolle (The Tales of Hoffmann)",
        "Jacques Offenbach",
        "Romantic",
        require_substring="offenbach",
    ),
    PopularPianoTarget(
        "pop_hungarian_dance_5",
        ("hungarian dance",),
        "Hungarian Dance No. 5 (Easy Piano)",
        "Johannes Brahms",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_brahms_lullaby",
        ("lullaby", "wiegenlied"),
        "Lullaby (Wiegenlied, Op. 49 No. 4)",
        "Johannes Brahms",
        "Romantic",
        require_substring="brahms",
    ),
    PopularPianoTarget(
        "pop_pomp_circumstance",
        ("pomp and circumstance",),
        "Pomp and Circumstance March No. 1",
        "Edward Elgar",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_wedding_march",
        ("wedding march",),
        "Wedding March (A Midsummer Night's Dream)",
        "Felix Mendelssohn",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_bridal_chorus",
        ("bridal chorus", "here comes the bride"),
        "Bridal Chorus (Lohengrin)",
        "Richard Wagner",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_nutcracker_spanish",
        ("spanish dance", "chocolate"),
        "Spanish Dance — Chocolate (The Nutcracker)",
        "Pyotr Ilyich Tchaikovsky",
        "Christmas / Romantic",
        require_substring="nutcracker",
    ),
    PopularPianoTarget(
        "pop_nutcracker_march",
        ("nutcracker",),
        "The Nutcracker Theme (Easy Piano)",
        "Pyotr Ilyich Tchaikovsky",
        "Christmas / Romantic",
        excludes=("spanish dance", "sugar plum", "waltz of the flowers"),
    ),
    PopularPianoTarget(
        "pop_swan_lake_valse",
        ("swan lake",),
        "Swan Lake Waltz (Easy Piano)",
        "Pyotr Ilyich Tchaikovsky",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_the_swan",
        ("the swan", "le cygne"),
        "The Swan (Carnival of the Animals)",
        "Camille Saint-Saëns",
        "Romantic",
        require_substring="saint",
    ),
    PopularPianoTarget(
        "pop_new_world_largo",
        ("new world symphony", "going home"),
        "Largo from the New World Symphony (Going Home)",
        "Antonín Dvořák",
        "Romantic",
        excludes=("evans",),
    ),
    PopularPianoTarget(
        "pop_humoresque",
        ("humoresque",),
        "Humoresque, Op. 101 No. 7",
        "Antonín Dvořák",
        "Romantic",
        require_substring="dvor",
    ),
    PopularPianoTarget(
        "pop_water_music",
        ("water music",),
        "Water Music (Easy Piano)",
        "George Frideric Handel",
        "Baroque",
    ),
    PopularPianoTarget(
        "pop_hallelujah_chorus",
        ("hallelujah chorus",),
        "Hallelujah Chorus (Messiah, Easy Piano)",
        "George Frideric Handel",
        "Baroque",
    ),
    PopularPianoTarget(
        "pop_jesu_joy",
        ("jesu, joy", "jesu joy"),
        "Jesu, Joy of Man's Desiring, BWV 147",
        "Johann Sebastian Bach",
        "Baroque",
    ),
    PopularPianoTarget(
        "pop_toccata_fugue_easy",
        ("toccata and fugue",),
        "Toccata and Fugue in D Minor (Easy Piano)",
        "Johann Sebastian Bach",
        "Baroque",
    ),
    PopularPianoTarget(
        "pop_radetzky_march",
        ("radetzky",),
        "Radetzky March (Easy Piano)",
        "Johann Strauss I",
        "Romantic / March",
    ),
    PopularPianoTarget(
        "pop_stars_and_stripes",
        ("stars and stripes forever",),
        "The Stars and Stripes Forever (Easy Piano)",
        "John Philip Sousa",
        "March",
    ),
    PopularPianoTarget(
        "pop_traumerei",
        ("träumerei", "traumerei"),
        "Träumerei (Kinderszenen, Op. 15 No. 7)",
        "Robert Schumann",
        "Romantic",
    ),
    PopularPianoTarget(
        "pop_o_sole_mio",
        ("o sole mio", "'o sole mio"),
        "'O Sole Mio",
        "Eduardo di Capua (1898)",
        "Romantic / Folk",
    ),
    PopularPianoTarget(
        "pop_santa_lucia",
        ("santa lucia",),
        "Santa Lucia",
        "Traditional Neapolitan Song",
        "Folk / Traditional",
    ),
    PopularPianoTarget(
        "pop_funiculi_funicula",
        ("funiculi", "funiculì"),
        "Funiculì, Funiculà",
        "Luigi Denza (1880)",
        "Romantic / Folk",
    ),
    PopularPianoTarget(
        "pop_tarantella",
        ("tarantella",),
        "Tarantella Napoletana",
        "Traditional Italian",
        "Folk / Traditional",
    ),
    # --- FUN POPULAR / FOLK / RAGTIME / VINTAGE BROADWAY (<= 1930 US PD) ---
    PopularPianoTarget(
        "pop_tetris_korobeiniki",
        ("korobeiniki", "tetris"),
        "Korobeiniki (Tetris Theme)",
        "Traditional Russian Folk Song (1861)",
        "Folk / Popular",
        excludes=("hard", "impossible", "insane", "medley"),
    ),
    PopularPianoTarget(
        "pop_kalinka",
        ("kalinka",),
        "Kalinka",
        "Ivan Larionov (1860)",
        "Folk / Popular",
    ),
    PopularPianoTarget(
        "pop_danny_boy",
        ("danny boy", "londonderry air"),
        "Danny Boy (Londonderry Air)",
        "Traditional Irish",
        "Folk / Popular",
    ),
    PopularPianoTarget(
        "pop_house_rising_sun",
        ("house of the rising sun",),
        "The House of the Rising Sun",
        "Traditional American Folk",
        "Folk / Popular",
    ),
    PopularPianoTarget(
        "pop_scarborough_fair",
        ("scarborough fair",),
        "Scarborough Fair (Easy Piano)",
        "Traditional English Ballad",
        "Folk / Traditional",
    ),
    PopularPianoTarget(
        "pop_when_the_saints",
        ("when the saints go marching", "when the saints"),
        "When the Saints Go Marching In (Easy Piano)",
        "Traditional Gospel",
        "Gospel / Popular",
        excludes=("resurrection",),
    ),
    PopularPianoTarget(
        "pop_cielito_lindo",
        ("cielito lindo",),
        "Cielito Lindo",
        "Quirino Mendoza y Cortés (1882)",
        "Folk / Popular",
    ),
    PopularPianoTarget(
        "pop_la_cucaracha",
        ("la cucaracha",),
        "La Cucaracha",
        "Traditional Mexican Folk Song",
        "Folk / Popular",
    ),
    PopularPianoTarget(
        "pop_jasmine_flower",
        ("jasmine flower", "mo li hua", "molihua"),
        "Jasmine Flower (Mo Li Hua)",
        "Traditional Chinese Folk Song",
        "Folk / Traditional",
    ),
    PopularPianoTarget(
        "pop_arirang",
        ("arirang",),
        "Arirang",
        "Traditional Korean Folk Song",
        "Folk / Traditional",
    ),
    PopularPianoTarget(
        "pop_sakura",
        ("sakura",),
        "Sakura, Sakura (Cherry Blossoms)",
        "Traditional Japanese Folk Song",
        "Folk / Traditional",
        excludes=("kaoru", "cardcaptor", "naruto", "anime"),
    ),
    PopularPianoTarget(
        "pop_loch_lomond",
        ("loch lomond",),
        "The Bonnie Banks o' Loch Lomond",
        "Traditional Scottish Folk Song",
        "Folk / Traditional",
    ),
    PopularPianoTarget(
        "pop_camptown_races",
        ("camptown races",),
        "Camptown Races",
        "Stephen Foster (1850)",
        "Folk / Traditional",
    ),
    PopularPianoTarget(
        "pop_beautiful_dreamer",
        ("beautiful dreamer",),
        "Beautiful Dreamer",
        "Stephen Foster (1864)",
        "Romantic / Songbook",
    ),
    PopularPianoTarget(
        "pop_home_on_the_range",
        ("home on the range",),
        "Home on the Range",
        "Daniel E. Kelley (1873)",
        "Folk / Traditional",
    ),
    PopularPianoTarget(
        "pop_red_river_valley",
        ("red river valley",),
        "Red River Valley",
        "Traditional American Folk",
        "Folk / Traditional",
    ),
    PopularPianoTarget(
        "pop_shenandoah",
        ("shenandoah",),
        "Shenandoah",
        "Traditional American Folk",
        "Folk / Traditional",
        excludes=("falls", "spotted pony"),
    ),
    PopularPianoTarget(
        "pop_yankee_doodle",
        ("yankee doodle",),
        "Yankee Doodle (Easy Piano)",
        "Traditional",
        "Folk / Traditional",
    ),
    PopularPianoTarget(
        "pop_entertainer_easy",
        ("the entertainer",),
        "The Entertainer (Easy Piano)",
        "Scott Joplin (1902)",
        "Ragtime",
        excludes=("guitare", "guitar"),
    ),
    PopularPianoTarget(
        "pop_maple_leaf_easy",
        ("maple leaf rag",),
        "Maple Leaf Rag (Easy Piano)",
        "Scott Joplin (1899)",
        "Ragtime",
    ),
    PopularPianoTarget(
        "pop_daisy_bell",
        ("daisy bell", "bicycle built for two"),
        "Daisy Bell (A Bicycle Built for Two)",
        "Harry Dacre (1892)",
        "Broadway / Vintage",
    ),
    PopularPianoTarget(
        "pop_take_me_out",
        ("take me out to the ball game",),
        "Take Me Out to the Ball Game",
        "Albert Von Tilzer (1908)",
        "Popular / Songbook",
    ),
    PopularPianoTarget(
        "pop_puttin_ritz",
        ("puttin' on the ritz", "puttin on the ritz"),
        "Puttin' on the Ritz (Easy Piano)",
        "Irving Berlin (1929)",
        "Broadway / Vintage",
    ),
    PopularPianoTarget(
        "pop_swanee",
        ("swanee",),
        "Swanee (Easy Piano)",
        "George Gershwin (1919)",
        "Broadway / Vintage",
        excludes=("river", "old folks"),
    ),
    PopularPianoTarget(
        "pop_grandfathers_clock",
        ("grandfather's clock", "grandfathers clock"),
        "My Grandfather's Clock",
        "Henry Clay Work (1876)",
        "Folk / Popular",
    ),
    PopularPianoTarget(
        "pop_aura_lee",
        ("aura lee",),
        "Aura Lee",
        "George R. Poulton (1861)",
        "Folk / Traditional",
    ),
    # --- CLASSIC CHRISTMAS EASY 2-HAND PIANO ---
    PopularPianoTarget(
        "pop_xmas_silent_night",
        ("silent night", "stille nacht"),
        "Silent Night (Easy Piano)",
        "Franz Xaver Gruber (1818)",
        "Christmas",
        excludes=("reharm", "jazz", "rock", "medley"),
    ),
    PopularPianoTarget(
        "pop_xmas_jingle_bells",
        ("jingle bells",),
        "Jingle Bells (Fun Piano Arrangement)",
        "James Lord Pierpont (1857)",
        "Christmas",
        excludes=("rock", "batman", "medley"),
    ),
    PopularPianoTarget(
        "pop_xmas_first_noel",
        ("first noel", "first nowell"),
        "The First Noel (Easy Piano)",
        "Traditional English Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_deck_the_halls",
        ("deck the halls",),
        "Deck the Halls (Easy Piano)",
        "Traditional Welsh Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_joy_to_the_world",
        ("joy to the world",),
        "Joy to the World (Easy Piano)",
        "Lowell Mason (after G.F. Handel)",
        "Christmas",
        excludes=("three dog night", "medley"),
    ),
    PopularPianoTarget(
        "pop_xmas_o_christmas_tree",
        ("o christmas tree", "o tannenbaum"),
        "O Christmas Tree (Easy Piano)",
        "Traditional German Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_we_wish_you",
        ("we wish you a merry",),
        "We Wish You a Merry Christmas (Easy Piano)",
        "Traditional English Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_o_holy_night",
        ("o holy night", "cantique de noel"),
        "O Holy Night (Easy Piano)",
        "Adolphe Adam (1847)",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_hark_the_herald",
        ("hark the herald", "hark! the herald"),
        "Hark! The Herald Angels Sing (Easy Piano)",
        "Felix Mendelssohn (1840)",
        "Christmas",
        excludes=("pentatonix", "jazz", "medley"),
    ),
    PopularPianoTarget(
        "pop_xmas_angels_we_have_heard",
        ("angels we have heard",),
        "Angels We Have Heard on High (Easy Piano)",
        "Traditional French Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_o_come_all_ye",
        ("o come all ye faithful", "o come, all ye faithful", "adeste fideles"),
        "O Come, All Ye Faithful (Easy Piano)",
        "John Francis Wade",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_we_three_kings",
        ("we three kings",),
        "We Three Kings of Orient Are (Easy Piano)",
        "John Henry Hopkins Jr. (1863)",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_good_king_wenceslas",
        ("good king wenceslas",),
        "Good King Wenceslas (Easy Piano)",
        "Traditional (Piae Cantiones, 1582)",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_twelve_days",
        ("twelve days of christmas", "12 days of christmas"),
        "The Twelve Days of Christmas (Easy Piano)",
        "Traditional English Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_up_on_the_housetop",
        ("up on the housetop",),
        "Up on the Housetop (Easy Piano)",
        "Benjamin Hanby (1864)",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_jolly_old_st_nick",
        ("jolly old saint nicholas", "jolly old st. nicholas", "jolly old st nicholas"),
        "Jolly Old Saint Nicholas (Easy Piano)",
        "Traditional Christmas Song",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_god_rest_ye_merry",
        ("god rest ye merry",),
        "God Rest Ye Merry, Gentlemen (Easy Piano)",
        "Traditional English Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PopularPianoTarget(
        "pop_xmas_carol_of_the_bells",
        ("carol of the bells", "shchedryk"),
        "Carol of the Bells (Easy Piano)",
        "Mykola Leontovych (1914)",
        "Christmas",
        excludes=("medley", "rock", "metal"),
    ),
)


def _matches_popular_target(target: PopularPianoTarget, hay: str) -> bool:
    if target.require_substring and target.require_substring not in hay:
        return False
    matched_pat = False
    for pat in target.patterns:
        if pat not in hay:
            continue
        if len(pat) <= 8:
            if re.search(rf"\b{re.escape(pat)}\b", hay):
                matched_pat = True
                break
        else:
            matched_pat = True
            break
    if not matched_pat:
        return False
    return not any(ex in hay for ex in target.excludes)


def harvest_pdmx_popular_grade1_3_pack(
    csv_path: Path,
    mxl_tar_path: Path,
    out_zip_path: Path,
    *,
    max_candidates_per_target: int = 24,
    max_workers: int = 4,
) -> dict[str, object]:
    """Stream PDMX once, validate popular 2-hand Grade 1-3 solo piano works, and pack zip."""
    by_target_rows: dict[str, list[tuple[tuple[float, float, float], dict[str, str], str]]] = {}

    with csv_path.open("r", encoding="utf-8", errors="replace", newline="") as fh:
        for row in csv.DictReader(fh):
            if (
                row.get("subset:all_valid") != "True"
                or row.get("is_draft") == "True"
                or row.get("subset:no_license_conflict") != "True"
            ):
                continue
            if row.get("tracks") not in ("0", "0-0"):
                continue
            try:
                bars = float(row.get("song_length.bars") or 0)
                npb = float(row.get("notes_per_bar") or 99)
                rating = float(row.get("rating") or 0)
            except ValueError:
                continue
            if not (8 <= bars <= 140 and 3.0 <= npb <= 21.0):
                continue

            mxl_rel = (row.get("mxl") or "").strip()
            if not mxl_rel.endswith(".mxl"):
                continue
            tar_member = mxl_rel.removeprefix("./")

            title = (row.get("title") or "").strip()
            comp = (row.get("composer_name") or "").strip()
            hay = f"{title} {comp}".lower()
            if COPYRIGHT_BLOCKLIST_RE.search(hay):
                continue

            for target in CURATED_POPULAR_TARGETS:
                if _matches_popular_target(target, hay):
                    # Prefer likely 2-hand piano (npb >= 6.0, tracks == "0-0"), easy density, higher rating
                    two_hand_bias = 0.0 if (row.get("tracks") == "0-0" or npb >= 6.0) else 1.0
                    rank = (two_hand_bias, abs(npb - 9.0), -rating)
                    by_target_rows.setdefault(target.key, []).append((rank, row, tar_member))
                    break

    selected_members: dict[str, list[tuple[PopularPianoTarget, dict[str, str], tuple[float, float, float]]]] = {}
    target_by_key = {t.key: t for t in CURATED_POPULAR_TARGETS}
    for key, rows in by_target_rows.items():
        rows.sort(key=lambda x: x[0])
        target = target_by_key[key]
        seen_m: set[str] = set()
        kept = 0
        for rank, row, tar_member in rows:
            if tar_member in seen_m:
                continue
            seen_m.add(tar_member)
            selected_members.setdefault(tar_member, []).append((target, row, rank))
            kept += 1
            if kept >= max_candidates_per_target:
                break

    print(
        f"[harvest-pdmx-popular] Matched {len(selected_members)} candidates across "
        f"{len(by_target_rows)} targets; streaming tar...",
        file=sys.stderr,
        flush=True,
    )
    blobs: dict[str, bytes] = {}
    with tarfile.open(mxl_tar_path, "r:gz") as tf:
        seen = 0
        for member in tf:
            name = member.name.removeprefix("./")
            if name in selected_members and member.isfile():
                seen += 1
                extracted = tf.extractfile(member)
                if extracted is not None:
                    raw = extracted.read()
                    if _raw_mxl_looks_two_staff(raw):
                        blobs[name] = raw
                if seen >= len(selected_members):
                    break

    payloads = [(name, raw) for name, raw in blobs.items()]
    print(
        f"[harvest-pdmx-popular] Extracted {len(payloads)} 2-staff candidates; analyzing...",
        file=sys.stderr,
        flush=True,
    )
    analyzed: dict[str, list[tuple[int, str]]] = {}
    if max_workers <= 1:
        for idx, payload in enumerate(payloads, start=1):
            outcome = _analyze_candidate_worker(payload)
            if outcome is not None:
                analyzed[outcome[0]] = outcome[1]
            if idx % 20 == 0 or idx == len(payloads):
                print(
                    f"[harvest-pdmx-popular] {idx}/{len(payloads)} analyzed ({len(analyzed)} G1-3 hits)",
                    file=sys.stderr,
                    flush=True,
                )
    else:
        with ProcessPoolExecutor(max_workers=max_workers) as pool:
            for idx, outcome in enumerate(
                pool.map(_analyze_candidate_worker, payloads, chunksize=2),
                start=1,
            ):
                if outcome is not None:
                    member_name, summaries = outcome
                    analyzed[member_name] = summaries
                if idx % 20 == 0 or idx == len(payloads):
                    print(
                        f"[harvest-pdmx-popular] {idx}/{len(payloads)} analyzed ({len(analyzed)} G1-3 hits)",
                        file=sys.stderr,
                        flush=True,
                    )

    manifest_entries: list[dict[str, object]] = []
    accepted_files: list[tuple[str, bytes]] = []
    seen_contours: set[str] = set()
    grade_counts: dict[int, int] = {1: 0, 2: 0, 3: 0}
    missing_keys: list[str] = []

    for target in CURATED_POPULAR_TARGETS:
        rows = by_target_rows.get(target.key, [])
        rows.sort(key=lambda x: x[0])
        chosen: tuple[dict[str, str], str, list[tuple[int, str]]] | None = None
        for _, row, tar_member in rows[:max_candidates_per_target]:
            summaries = analyzed.get(tar_member)
            if not summaries:
                continue
            fresh = [(g, c) for g, c in summaries if c not in seen_contours]
            if not fresh:
                continue
            # Prefer candidates that include Grade 1 or 2 excerpts
            if chosen is None:
                chosen = (row, tar_member, fresh)
                if any(g in (1, 2) for g, _ in fresh):
                    break
            elif any(g in (1, 2) for g, _ in fresh) and not any(
                g in (1, 2) for g, _ in chosen[2]
            ):
                chosen = (row, tar_member, fresh)
                break

        if chosen is None:
            missing_keys.append(target.key)
            continue

        row, tar_member, fresh = chosen
        for g, c in fresh:
            seen_contours.add(c)
            grade_counts[g] = grade_counts.get(g, 0) + 1

        work_id = f"pdmx_{target.key}"
        arc_name = f"scores/{work_id}.mxl"
        raw_lic = (row.get("license") or "").strip().lower()
        lic_label = "CC0-1.0" if raw_lic == "cc-zero" else "Public Domain Mark 1.0"
        accepted_files.append((arc_name, blobs[tar_member]))
        manifest_entries.append(
            {
                "work_id": work_id,
                "file": arc_name,
                "title": target.title,
                "composer": target.composer,
                "era": target.era,
                "pdmx_path": (row.get("mxl") or "").strip(),
                "max_excerpts": 3,
                "pdmx_license": lic_label,
                "license_conflict": False,
                "us_public_domain_safe": True,
            }
        )

    out_zip_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "manifest.json",
            json.dumps(
                {
                    "description": (
                        "Curated 100% US Public Domain Popular & Fun Grade 1-3 two-hand piano pack "
                        "harvested from PDMX (Zenodo 15571083)."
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
        "missing_count": len(missing_keys),
        "missing_keys": missing_keys,
    }

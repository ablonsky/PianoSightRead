"""PDMX curated Public Domain Fake Book lead-sheet pack harvester & ingester.

Harvests 100% US Public Domain (pre-1931, no_license_conflict) single-staff melody + `<harmony>`
chord-symbol lead sheets from Zenodo PDMX (`PDMX.csv` + `mxl.tar.gz`) into a compact, offline,
reproducible zip pack (`pipeline/data/pdmx_leadsheets_pack.zip`):
  - Classic Christmas carols (Silent Night, Jingle Bells, First Noel, Joy to the World, O Holy Night, ...)
  - Vintage Broadway / Tin Pan Alley / Showtunes (Gershwin, Berlin, Weill, Cohan, Waller, Carmichael, ...)
  - Classic Songbook / Folk standards (Danny Boy, Amazing Grace, Scarborough Fair, When the Saints, ...)
"""

from __future__ import annotations

import csv
import json
import re
import tarfile
import tempfile
import zipfile
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

from music21 import converter, exceptions21, stream

from sightread_pipeline.ingest.lead_sheets import _extract_lead_sheet_record
from sightread_pipeline.models import LeadSheetRecord


@dataclass(frozen=True)
class PdmxLeadSheetTarget:
    key: str
    patterns: tuple[str, ...]
    title: str
    composer: str
    era: str
    excludes: tuple[str, ...] = ()
    require_substring: str | None = None


# Curated 100% US Public Domain (pre-1931) lead sheets
CURATED_LEAD_SHEET_TARGETS: tuple[PdmxLeadSheetTarget, ...] = (
    # --- CLASSIC CHRISTMAS CAROLS ---
    PdmxLeadSheetTarget(
        "xmas_silent_night",
        ("silent night", "stille nacht"),
        "Silent Night (Stille Nacht)",
        "Franz Xaver Gruber (1818)",
        "Christmas",
        excludes=("reharm", "jazz", "rock", "metal", "variation", "medley"),
    ),
    PdmxLeadSheetTarget(
        "xmas_jingle_bells",
        ("jingle bells",),
        "Jingle Bells",
        "James Lord Pierpont (1857)",
        "Christmas",
        excludes=("rock", "batman", "jazz", "medley", "swing"),
    ),
    PdmxLeadSheetTarget(
        "xmas_first_noel",
        ("first noel", "first nowell"),
        "The First Noel",
        "Traditional English Carol",
        "Christmas",
        excludes=("jazz", "medley"),
    ),
    PdmxLeadSheetTarget(
        "xmas_joy_to_the_world",
        ("joy to the world",),
        "Joy to the World",
        "Lowell Mason (after G.F. Handel)",
        "Christmas",
        excludes=("three dog night", "jeremiah", "jazz", "medley"),
    ),
    PdmxLeadSheetTarget(
        "xmas_o_holy_night",
        ("o holy night", "cantique de noel"),
        "O Holy Night (Cantique de Noël)",
        "Adolphe Adam (1847)",
        "Christmas",
        excludes=("medley", "natal!"),
    ),
    PdmxLeadSheetTarget(
        "xmas_hark_the_herald",
        ("hark the herald", "hark! the herald"),
        "Hark! The Herald Angels Sing",
        "Felix Mendelssohn (1840)",
        "Christmas",
        excludes=("pentatonix", "jazz", "alto sax", "medley"),
    ),
    PdmxLeadSheetTarget(
        "xmas_deck_the_halls",
        ("deck the halls",),
        "Deck the Halls",
        "Traditional Welsh Carol",
        "Christmas",
        excludes=("jazz", "medley"),
    ),
    PdmxLeadSheetTarget(
        "xmas_we_wish_you",
        ("we wish you a merry",),
        "We Wish You a Merry Christmas",
        "Traditional English Carol",
        "Christmas",
        excludes=("jazz", "medley", "scherzo"),
    ),
    PdmxLeadSheetTarget(
        "xmas_away_in_a_manger",
        ("away in a manger",),
        "Away in a Manger",
        "William J. Kirkpatrick / James R. Murray",
        "Christmas",
        excludes=("3 versions", "medley"),
    ),
    PdmxLeadSheetTarget(
        "xmas_o_come_all_ye",
        ("o come all ye faithful", "o come, all ye faithful", "adeste fideles"),
        "O Come, All Ye Faithful (Adeste Fideles)",
        "John Francis Wade",
        "Christmas",
        excludes=("medley", "jazz"),
    ),
    PdmxLeadSheetTarget(
        "xmas_angels_we_have_heard",
        ("angels we have heard",),
        "Angels We Have Heard on High",
        "Traditional French Carol",
        "Christmas",
        excludes=("medley", "jazz"),
    ),
    PdmxLeadSheetTarget(
        "xmas_o_christmas_tree",
        ("o christmas tree", "o tannenbaum"),
        "O Christmas Tree (O Tannenbaum)",
        "Traditional German Carol",
        "Christmas",
        excludes=("jazz", "medley"),
    ),
    PdmxLeadSheetTarget(
        "xmas_up_on_the_housetop",
        ("up on the housetop",),
        "Up on the Housetop",
        "Benjamin Hanby (1864)",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_jolly_old_st_nick",
        ("jolly old saint nicholas", "jolly old st. nicholas", "jolly old st nicholas"),
        "Jolly Old Saint Nicholas",
        "Traditional Christmas Song",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_twelve_days",
        ("twelve days of christmas", "12 days of christmas"),
        "The Twelve Days of Christmas",
        "Traditional English Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_what_child_is_this",
        ("what child is this",),
        "What Child Is This? (Greensleeves)",
        "Traditional English Carol",
        "Christmas",
        excludes=("medley", "jazz"),
    ),
    PdmxLeadSheetTarget(
        "xmas_we_three_kings",
        ("we three kings",),
        "We Three Kings of Orient Are",
        "John Henry Hopkins Jr. (1863)",
        "Christmas",
        excludes=("medley", "jazz"),
    ),
    PdmxLeadSheetTarget(
        "xmas_god_rest_ye_merry",
        ("god rest ye merry",),
        "God Rest Ye Merry, Gentlemen",
        "Traditional English Carol",
        "Christmas",
        excludes=("medley", "jazz"),
    ),
    PdmxLeadSheetTarget(
        "xmas_good_king_wenceslas",
        ("good king wenceslas", "good king wencaslas"),
        "Good King Wenceslas",
        "Traditional (Piae Cantiones, 1582)",
        "Christmas",
        excludes=("medley", "jazz"),
    ),
    PdmxLeadSheetTarget(
        "xmas_midnight_clear",
        ("it came upon the midnight", "it came upon a midnight"),
        "It Came Upon the Midnight Clear",
        "Richard Storrs Willis (1850)",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_bleak_midwinter",
        ("in the bleak midwinter",),
        "In the Bleak Midwinter",
        "Gustav Holst (1906)",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_o_come_emmanuel",
        ("o come o come emmanuel", "o come, o come, emmanuel", "o come, o come emmanuel"),
        "O Come, O Come, Emmanuel",
        "Traditional 15th-Century Plainchant",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_o_little_town",
        ("o little town of bethlehem", "little town of bethlehem"),
        "O Little Town of Bethlehem",
        "Lewis Henry Redner (1868)",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_carol_of_the_bells",
        ("carol of the bells", "shchedryk"),
        "Carol of the Bells (Shchedryk)",
        "Mykola Leontovych (1914)",
        "Christmas",
        excludes=("medley", "rock", "metal"),
    ),
    PdmxLeadSheetTarget(
        "xmas_i_saw_three_ships",
        ("i saw three ships",),
        "I Saw Three Ships",
        "Traditional English Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_ding_dong_merrily",
        ("ding dong merrily", "ding dong! merrily"),
        "Ding Dong! Merrily on High",
        "Thoinot Arbeau (1589)",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_good_christian_men",
        ("good christian men rejoice", "good christian men, rejoice"),
        "Good Christian Men, Rejoice",
        "Traditional 14th-Century Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_holly_and_ivy",
        ("holly and the ivy",),
        "The Holly and the Ivy",
        "Traditional English Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_coventry_carol",
        ("coventry carol",),
        "Coventry Carol",
        "Traditional 16th-Century English Carol",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_pat_a_pan",
        ("pat-a-pan", "pat a pan"),
        "Pat-a-Pan",
        "Bernard de La Monnoye",
        "Christmas",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "xmas_auld_lang_syne",
        ("auld lang syne",),
        "Auld Lang Syne",
        "Traditional Scottish (Robert Burns)",
        "Christmas",
        excludes=("medley", "jazz"),
    ),
    PdmxLeadSheetTarget(
        "xmas_toyland",
        ("toyland",),
        "Toyland (Babes in Toyland)",
        "Victor Herbert (1903)",
        "Christmas / Broadway",
        require_substring="herbert",
    ),
    # --- VINTAGE BROADWAY / TIN PAN ALLEY / SHOWTUNES (<= 1930 US PD) ---
    PdmxLeadSheetTarget(
        "bway_i_got_rhythm",
        ("i got rhythm", "i got rythm"),
        "I Got Rhythm (Girl Crazy)",
        "George Gershwin (1930)",
        "Broadway / Vintage",
        require_substring="gershwin",
    ),
    PdmxLeadSheetTarget(
        "bway_swanee",
        ("swanee",),
        "Swanee (Sinbad)",
        "George Gershwin (1919)",
        "Broadway / Vintage",
        excludes=("river", "old folks", "piano solo"),
    ),
    PdmxLeadSheetTarget(
        "bway_singin_in_the_rain",
        ("singin' in the rain", "singin in the rain"),
        "Singin' in the Rain",
        "Nacio Herb Brown & Arthur Freed (1929)",
        "Broadway / Vintage",
        require_substring="brown",
    ),
    PdmxLeadSheetTarget(
        "bway_puttin_on_the_ritz",
        ("puttin' on the ritz", "puttin on the ritz"),
        "Puttin' on the Ritz",
        "Irving Berlin (1929)",
        "Broadway / Vintage",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "bway_sunny_side_street",
        ("sunny side of the street",),
        "On the Sunny Side of the Street",
        "Jimmy McHugh & Dorothy Fields (1930)",
        "Broadway / Vintage",
        excludes=("bass clef",),
    ),
    PdmxLeadSheetTarget(
        "bway_aint_misbehavin",
        ("ain't misbehavin", "aint misbehavin"),
        "Ain't Misbehavin' (Hot Chocolates)",
        "Fats Waller (1929)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_mack_the_knife",
        ("mack the knife", "moritat von mackie"),
        "Mack the Knife (The Threepenny Opera)",
        "Kurt Weill (1928)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_stardust",
        ("stardust", "star dust"),
        "Stardust",
        "Hoagy Carmichael (1927)",
        "Broadway / Songbook",
        excludes=("jojo", "crusader", "banjo", "mandolin"),
        require_substring="carmichael",
    ),
    PdmxLeadSheetTarget(
        "bway_georgia_on_my_mind",
        ("georgia on my mind", "georgia"),
        "Georgia on My Mind",
        "Hoagy Carmichael (1930)",
        "Broadway / Songbook",
        excludes=("sweet georgia", "marching through", "georgia camp"),
        require_substring="carmichael",
    ),
    PdmxLeadSheetTarget(
        "bway_yankee_doodle_dandy",
        ("yankee doodle dandy", "yankee doodle boy"),
        "(I'm a) Yankee Doodle Dandy (Little Johnny Jones)",
        "George M. Cohan (1904)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_grand_old_flag",
        ("grand old flag",),
        "You're a Grand Old Flag (George Washington, Jr.)",
        "George M. Cohan (1906)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_always",
        ("always",),
        "Always",
        "Irving Berlin (1925)",
        "Broadway / Vintage",
        excludes=("on my mind", "bright side", "love you", "with me", "forever"),
        require_substring="berlin",
    ),
    PdmxLeadSheetTarget(
        "bway_remember",
        ("remember",),
        "Remember",
        "Irving Berlin (1925)",
        "Broadway / Vintage",
        excludes=("i remember", "remember me", "remember when", "hank mobley"),
        require_substring="berlin",
    ),
    PdmxLeadSheetTarget(
        "bway_midnight_choo_choo",
        ("midnight choo-choo",),
        "When the Midnight Choo-Choo Leaves for Alabam'",
        "Irving Berlin (1912)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_alice_blue_gown",
        ("alice blue gown",),
        "Alice Blue Gown (Irene)",
        "Harry Tierney & Joseph McCarthy (1919)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_pretty_baby",
        ("pretty baby",),
        "Pretty Baby (The Passing Show of 1916)",
        "Egbert Van Alstyne & Gus Kahn (1916)",
        "Broadway / Vintage",
        require_substring="alstyne",
    ),
    PdmxLeadSheetTarget(
        "bway_bye_bye_blackbird",
        ("bye bye blackbird",),
        "Bye Bye Blackbird",
        "Ray Henderson (1926)",
        "Broadway / Songbook",
    ),
    PdmxLeadSheetTarget(
        "bway_after_youve_gone",
        ("after you've gone", "after youve gone"),
        "After You've Gone",
        "Turner Layton (1918)",
        "Broadway / Songbook",
        excludes=("intro",),
    ),
    PdmxLeadSheetTarget(
        "bway_baby_wont_you_please",
        ("baby won't you please come home", "baby wont you please come home"),
        "Baby, Won't You Please Come Home",
        "Clarence Williams & Charles Warfield (1919)",
        "Broadway / Songbook",
    ),
    PdmxLeadSheetTarget(
        "bway_st_louis_blues",
        ("st. louis blues", "st louis blues", "saint louis blues"),
        "St. Louis Blues",
        "W. C. Handy (1914)",
        "Broadway / Songbook",
    ),
    PdmxLeadSheetTarget(
        "bway_royal_garden_blues",
        ("royal garden blues",),
        "Royal Garden Blues",
        "Clarence & Spencer Williams (1919)",
        "Broadway / Songbook",
    ),
    PdmxLeadSheetTarget(
        "bway_bill_bailey",
        ("bill bailey",),
        "Bill Bailey, Won't You Please Come Home",
        "Hughie Cannon (1902)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_silvery_moon",
        ("by the light of the silvery moon",),
        "By the Light of the Silvery Moon (Ziegfeld Follies)",
        "Gus Edwards & Edward Madden (1909)",
        "Broadway / Vintage",
        excludes=("1953",),
    ),
    PdmxLeadSheetTarget(
        "bway_after_the_ball",
        ("after the ball",),
        "After the Ball (A Trip to Chinatown)",
        "Charles K. Harris (1891)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_daisy_bell",
        ("daisy bell",),
        "Daisy Bell (A Bicycle Built for Two)",
        "Harry Dacre (1892)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_way_down_yonder",
        ("way down yonder in new orleans",),
        "Way Down Yonder in New Orleans (Spice of 1922)",
        "Turner Layton & Henry Creamer (1922)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_carolina_morning",
        ("carolina in the morning",),
        "Carolina in the Morning (The Passing Show)",
        "Walter Donaldson (1922)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_toot_toot_tootsie",
        ("toot toot tootsie", "toot, toot, tootsie"),
        "Toot, Toot, Tootsie! (Bombo)",
        "Gus Kahn & Ted Fiorito (1922)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_april_showers",
        ("april showers",),
        "April Showers (Bombo)",
        "Louis Silvers & Bud DeSylva (1921)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_avalon",
        ("avalon",),
        "Avalon (Sinbad)",
        "Al Jolson & Vincent Rose (1920)",
        "Broadway / Vintage",
        excludes=("quickstep", "mist"),
        require_substring="jolson",
    ),
    PdmxLeadSheetTarget(
        "bway_whispering",
        ("whispering",),
        "Whispering",
        "John Schonberger & Vincent Rose (1920)",
        "Broadway / Songbook",
        excludes=("hope", "pines"),
        require_substring="rose",
    ),
    PdmxLeadSheetTarget(
        "bway_margie",
        ("margie",),
        "Margie",
        "Con Conrad & J. Russel Robinson (1920)",
        "Broadway / Songbook",
        excludes=("o'driscoll",),
        require_substring="conrad",
    ),
    PdmxLeadSheetTarget(
        "bway_ma_making_eyes",
        ("making eyes at me",),
        "Ma! (He's Making Eyes at Me)",
        "Con Conrad (1921)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_some_of_these_days",
        ("some of these days",),
        "Some of These Days",
        "Shelton Brooks (1910)",
        "Broadway / Songbook",
    ),
    PdmxLeadSheetTarget(
        "bway_my_wild_irish_rose",
        ("my wild irish rose",),
        "My Wild Irish Rose (A Romance of Athlone)",
        "Chauncey Olcott (1899)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_wait_till_sun_shines",
        ("wait till the sun shines",),
        "Wait Till the Sun Shines, Nellie",
        "Harry Von Tilzer (1905)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_when_you_wore_a_tulip",
        ("when you wore a tulip",),
        "When You Wore a Tulip",
        "Percy Wenrich & Jack Mahoney (1914)",
        "Broadway / Vintage",
    ),
    PdmxLeadSheetTarget(
        "bway_my_honeys_lovin_arms",
        ("my honey's lovin' arms", "my honeys lovin arms"),
        "My Honey's Lovin' Arms",
        "Joseph Meyer & Herman Ruby (1922)",
        "Broadway / Vintage",
    ),
    # --- CLASSIC SONGBOOK / AMERICAN & WORLD FAVORITES ---
    PdmxLeadSheetTarget(
        "sb_danny_boy",
        ("danny boy",),
        "Danny Boy (Londonderry Air)",
        "Traditional Irish / Frederic Weatherly (1910)",
        "Songbook / Classic",
        excludes=("medley",),
    ),
    PdmxLeadSheetTarget(
        "sb_amazing_grace",
        ("amazing grace",),
        "Amazing Grace",
        "Traditional (William Walker, 1835)",
        "Songbook / Classic",
        excludes=("reharm", "medley"),
    ),
    PdmxLeadSheetTarget(
        "sb_greensleeves",
        ("greensleeves",),
        "Greensleeves",
        "Traditional 16th-Century English",
        "Songbook / Classic",
        excludes=("what child", "medley"),
    ),
    PdmxLeadSheetTarget(
        "sb_oh_susanna",
        ("oh! susanna", "oh susanna"),
        "Oh! Susanna",
        "Stephen Foster (1847)",
        "Songbook / Classic",
        excludes=("jazz", "satb"),
    ),
    PdmxLeadSheetTarget(
        "sb_camptown_races",
        ("camptown races",),
        "Camptown Races",
        "Stephen Foster (1850)",
        "Songbook / Classic",
    ),
    PdmxLeadSheetTarget(
        "sb_hard_times",
        ("hard times come again no more",),
        "Hard Times Come Again No More",
        "Stephen Foster (1855)",
        "Songbook / Classic",
    ),
    PdmxLeadSheetTarget(
        "sb_grandfathers_clock",
        ("grandfather's clock", "grandfathers clock"),
        "My Grandfather's Clock",
        "Henry Clay Work (1876)",
        "Songbook / Classic",
    ),
    PdmxLeadSheetTarget(
        "sb_scarborough_fair",
        ("scarborough fair",),
        "Scarborough Fair",
        "Traditional English Ballad",
        "Songbook / Classic",
    ),
    PdmxLeadSheetTarget(
        "sb_when_the_saints",
        ("when the saints go marching",),
        "When the Saints Go Marching In",
        "Traditional Gospel",
        "Songbook / Classic",
        excludes=("resurrection",),
    ),
    PdmxLeadSheetTarget(
        "sb_home_on_the_range",
        ("home on the range",),
        "Home on the Range",
        "Daniel E. Kelley (1873)",
        "Songbook / Classic",
    ),
    PdmxLeadSheetTarget(
        "sb_red_river_valley",
        ("red river valley",),
        "Red River Valley",
        "Traditional American Folk",
        "Songbook / Classic",
    ),
    PdmxLeadSheetTarget(
        "sb_shenandoah",
        ("shenandoah",),
        "Shenandoah",
        "Traditional American Folk",
        "Songbook / Classic",
        excludes=("falls", "spotted pony"),
    ),
    PdmxLeadSheetTarget(
        "sb_loch_lomond",
        ("loch lomond",),
        "The Bonnie Banks o' Loch Lomond",
        "Traditional Scottish",
        "Songbook / Classic",
    ),
    PdmxLeadSheetTarget(
        "sb_cielito_lindo",
        ("cielito lindo",),
        "Cielito Lindo",
        "Quirino Mendoza y Cortés (1882)",
        "Songbook / Classic",
    ),
    PdmxLeadSheetTarget(
        "sb_annie_laurie",
        ("annie laurie",),
        "Annie Laurie",
        "Alicia Scott (1834)",
        "Songbook / Classic",
    ),
    PdmxLeadSheetTarget(
        "sb_clementine",
        ("clementine",),
        "Oh My Darling, Clementine",
        "Traditional American Folk",
        "Songbook / Classic",
    ),
)


@dataclass(frozen=True)
class PdmxLeadSheetPackSpec:
    lead_sheet_id: str
    file: str
    title: str
    composer: str
    era: str
    pdmx_path: str
    pdmx_license: str = "CC0-1.0"
    license_conflict: bool = False
    us_public_domain_safe: bool = True


def _matches_target(target: PdmxLeadSheetTarget, hay: str) -> bool:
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


def _inspect_harmony_bytes(raw_bytes: bytes) -> tuple[int, bool]:
    """Return (harmony_tag_count, looks_two_staff) in <1ms without music21."""
    try:
        with zipfile.ZipFile(BytesIO(raw_bytes), "r") as zf:
            xml_names = [
                n for n in zf.namelist() if n.endswith((".xml", ".musicxml")) and "META-INF" not in n
            ]
            if not xml_names:
                return 0, False
            xml_bytes = zf.read(xml_names[0])
            n_harmony = xml_bytes.count(b"<harmony")
            head = xml_bytes[:65536]
            is_two = b"<staves>2</staves>" in head or head.count(b"<part ") >= 2
            return n_harmony, is_two
    except (zipfile.BadZipFile, OSError, KeyError):
        return 0, False


def harvest_pdmx_leadsheets_pack(
    csv_path: Path,
    mxl_tar_path: Path,
    out_zip_path: Path,
) -> dict[str, object]:
    """Stream PDMX once, validate curated PD Christmas/Broadway/Songbook lead sheets, and pack zip."""
    candidates: dict[str, list[tuple[PdmxLeadSheetTarget, dict[str, str]]]] = {}

    with csv_path.open("r", encoding="utf-8", errors="replace", newline="") as fh:
        for row in csv.DictReader(fh):
            if (
                row.get("subset:all_valid") != "True"
                or row.get("is_draft") == "True"
                or row.get("subset:no_license_conflict") != "True"
            ):
                continue
            try:
                n_tracks = int(float(row.get("n_tracks") or 99))
                bars = float(row.get("song_length.bars") or 0)
            except ValueError:
                continue
            if not (1 <= n_tracks <= 2 and 8 <= bars <= 110):
                continue
            mxl_rel = (row.get("mxl") or "").strip()
            if not mxl_rel.endswith(".mxl"):
                continue
            tar_member = mxl_rel.removeprefix("./")

            title = (row.get("title") or "").strip()
            song = (row.get("song_name") or "").strip()
            comp = (row.get("composer_name") or "").strip()
            hay = f"{title} {song} {comp}".lower()

            for target in CURATED_LEAD_SHEET_TARGETS:
                if _matches_target(target, hay):
                    candidates.setdefault(tar_member, []).append((target, row))
                    break

    blobs: dict[str, tuple[bytes, int, bool]] = {}
    with tarfile.open(mxl_tar_path, "r:gz") as tf:
        seen_members = 0
        for member in tf:
            name = member.name.removeprefix("./")
            if name in candidates and member.isfile():
                seen_members += 1
                extracted = tf.extractfile(member)
                if extracted is not None:
                    raw = extracted.read()
                    n_h, is_two = _inspect_harmony_bytes(raw)
                    if n_h >= 4:
                        blobs[name] = (raw, n_h, is_two)
                if seen_members >= len(candidates):
                    break

    by_key: dict[str, list[tuple[PdmxLeadSheetTarget, dict[str, str], str, bytes, int, bool]]] = {}
    for member_name, (raw, n_h, is_two) in blobs.items():
        for target, row in candidates[member_name]:
            by_key.setdefault(target.key, []).append((target, row, member_name, raw, n_h, is_two))

    manifest_entries: list[dict[str, object]] = []
    packed_files: list[tuple[str, bytes]] = []
    missing_keys: list[str] = []

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for target in CURATED_LEAD_SHEET_TARGETS:
            cands = by_key.get(target.key, [])
            if not cands:
                missing_keys.append(target.key)
                continue

            def _rank(
                item: tuple[PdmxLeadSheetTarget, dict[str, str], str, bytes, int, bool],
            ) -> tuple[int, int, int, float, float, int]:
                _, row, _, _, n_h, is_two = item
                bars = float(row.get("song_length.bars") or 32)
                rating = float(row.get("rating") or 0)
                cpb = n_h / max(bars, 1.0)
                bad_len = 0 if 12 <= bars <= 72 else 1
                bad_cpb = 0 if 0.35 <= cpb <= 2.8 else 1
                return (1 if is_two else 0, bad_len, bad_cpb, -rating, abs(bars - 32.0), -n_h)

            cands.sort(key=_rank)
            chosen: tuple[dict[str, str], str, bytes] | None = None
            for _, row, member_name, raw, _, _ in cands[:6]:
                tmp_mxl = tmp / f"{target.key}.mxl"
                tmp_mxl.write_bytes(raw)
                try:
                    parsed = converter.parse(tmp_mxl)
                    if not isinstance(parsed, stream.Score):
                        continue
                    rec = _extract_lead_sheet_record(
                        parsed,
                        lead_sheet_id=f"ls_pdmx_{target.key}",
                        title=target.title,
                        composer=target.composer,
                        era=target.era,
                        source="PDMX Public Domain MusicXML (Long et al., 2024)",
                        source_license="CC0-1.0 · Dataset CC BY 4.0",
                    )
                    if rec is None or len(rec.melody_events) < 12 or len(rec.chord_events) < 4:
                        continue
                    chosen = (row, member_name, raw)
                    break
                except (
                    OSError,
                    ValueError,
                    zipfile.BadZipFile,
                    exceptions21.Music21Exception,
                ):
                    continue

            if chosen is None:
                missing_keys.append(target.key)
                continue

            row, _, raw = chosen
            ls_id = f"ls_pdmx_{target.key}"
            arc_name = f"scores/{ls_id}.mxl"
            raw_lic = (row.get("license") or "").strip().lower()
            lic_label = "CC0-1.0" if raw_lic == "cc-zero" else "Public Domain Mark 1.0"
            packed_files.append((arc_name, raw))
            manifest_entries.append(
                {
                    "lead_sheet_id": ls_id,
                    "file": arc_name,
                    "title": target.title,
                    "composer": target.composer,
                    "era": target.era,
                    "pdmx_path": (row.get("mxl") or "").strip(),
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
                        "Curated 100% US Public Domain (pre-1931) Christmas, Vintage Broadway, "
                        "and Classic Songbook Fake Book lead sheets harvested from PDMX (Zenodo 15571083)."
                    ),
                    "pdmx_lead_sheets": manifest_entries,
                },
                indent=2,
                ensure_ascii=False,
            ),
        )
        for arc_name, raw in packed_files:
            zf.writestr(arc_name, raw)

    return {
        "out_zip_path": str(out_zip_path),
        "zip_size_kb": round(out_zip_path.stat().st_size / 1024, 1),
        "lead_sheets_packed": len(manifest_entries),
        "missing_count": len(missing_keys),
        "missing_keys": missing_keys,
    }


def load_pdmx_leadsheet_specs(
    pack_zip_path: Path,
    *,
    strict_us_pd: bool = False,
) -> list[PdmxLeadSheetPackSpec]:
    with zipfile.ZipFile(pack_zip_path, "r") as zf:
        data = json.loads(zf.read("manifest.json").decode("utf-8"))
    specs = [
        PdmxLeadSheetPackSpec(
            lead_sheet_id=str(item["lead_sheet_id"]),
            file=str(item["file"]),
            title=str(item["title"]),
            composer=str(item["composer"]),
            era=str(item.get("era", "Songbook / Classic")),
            pdmx_path=str(item.get("pdmx_path", "")),
            pdmx_license=str(item.get("pdmx_license", "CC0-1.0")),
            license_conflict=bool(item.get("license_conflict", False)),
            us_public_domain_safe=bool(item.get("us_public_domain_safe", True)),
        )
        for item in data.get("pdmx_lead_sheets", [])
    ]
    if strict_us_pd:
        specs = [s for s in specs if s.us_public_domain_safe and not s.license_conflict]
    return specs


def _process_leadsheet_worker(
    payload: tuple[PdmxLeadSheetPackSpec, bytes],
) -> LeadSheetRecord | tuple[str, str]:
    spec, raw_bytes = payload
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_mxl = Path(tmpdir) / f"{spec.lead_sheet_id}.mxl"
        tmp_mxl.write_bytes(raw_bytes)
        try:
            parsed = converter.parse(tmp_mxl)
            if not isinstance(parsed, stream.Score):
                return (spec.lead_sheet_id, f"Not a Score ({type(parsed).__name__})")
            rec = _extract_lead_sheet_record(
                parsed,
                lead_sheet_id=spec.lead_sheet_id,
                title=spec.title,
                composer=spec.composer,
                era=spec.era,
                source="PDMX Public Domain MusicXML (Long et al., 2024)",
                source_license=f"{spec.pdmx_license} · Dataset CC BY 4.0",
            )
            if rec is None:
                return (spec.lead_sheet_id, "Lead sheet extraction returned None")
            return rec
        except (
            OSError,
            ValueError,
            zipfile.BadZipFile,
            exceptions21.Music21Exception,
        ) as exc:
            return (spec.lead_sheet_id, str(exc))


def collect_pdmx_leadsheet_pack(
    pack_zip_path: Path,
    *,
    max_workers: int = 4,
    strict_us_pd: bool = False,
) -> tuple[list[LeadSheetRecord], list[tuple[str, str]]]:
    """Load and process all curated Public Domain lead sheets from the offline PDMX pack."""
    if not pack_zip_path.exists():
        return [], []

    specs = load_pdmx_leadsheet_specs(pack_zip_path, strict_us_pd=strict_us_pd)
    payloads: list[tuple[PdmxLeadSheetPackSpec, bytes]] = []
    rejections: list[tuple[str, str]] = []
    with zipfile.ZipFile(pack_zip_path, "r") as zf:
        for spec in specs:
            try:
                payloads.append((spec, zf.read(spec.file)))
            except KeyError as exc:
                rejections.append((spec.lead_sheet_id, str(exc)))

    records: list[LeadSheetRecord] = []
    with ProcessPoolExecutor(max_workers=max_workers) as pool:
        for outcome in pool.map(_process_leadsheet_worker, payloads, chunksize=4):
            if isinstance(outcome, LeadSheetRecord):
                records.append(outcome)
            else:
                rejections.append(outcome)

    return records, rejections

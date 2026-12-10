"""Ingester for 2-hand beginner & early-intermediate piano MusicXML scores from DaCapo (MIT).

Uses `pipeline/config/dacapo_beginner.json` with explicit `MIT` provenance so these pieces
remain available in both GPL-3.0 and permissive App-Store (`--exclude-gpl`) corpus builds.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from music21 import converter, exceptions21, stream

from sightread_pipeline.clean import ScoreValidationError, normalize_to_grand_staff

DACAPO_RAW_BASE = "https://raw.githubusercontent.com/ya-luotao/dacapo/main/src/pieces/library/"


@dataclass(frozen=True)
class DaCapoScoreSpec:
    work_id: str
    file: str
    title: str
    composer: str
    era: str
    max_excerpts: int = 2


@dataclass(frozen=True)
class LoadedDaCapoWork:
    work_id: str
    title: str
    composer: str
    era: str
    source: str
    source_license: str
    max_excerpts: int
    grand_staff: stream.Score


def load_dacapo_specs(config_path: Path) -> list[DaCapoScoreSpec]:
    data = json.loads(config_path.read_text(encoding="utf-8"))
    return [
        DaCapoScoreSpec(
            work_id=str(item["work_id"]),
            file=str(item["file"]),
            title=str(item["title"]),
            composer=str(item["composer"]),
            era=str(item.get("era", "Classical")),
            max_excerpts=int(item.get("max_excerpts", 2)),
        )
        for item in data.get("dacapo_scores", [])
    ]


def collect_dacapo_works(
    config_path: Path,
    cache_dir: Path,
    *,
    allow_download: bool = True,
) -> tuple[list[LoadedDaCapoWork], list[tuple[str, str]]]:
    """Fetch/cache and normalize beginner 2-hand piano scores from ya-luotao/dacapo (MIT)."""
    specs = load_dacapo_specs(config_path)
    loaded: list[LoadedDaCapoWork] = []
    rejections: list[tuple[str, str]] = []

    for spec in specs:
        cache_file = cache_dir / spec.file
        try:
            if not (cache_file.exists() and cache_file.stat().st_size > 100):
                if not allow_download:
                    rejections.append((spec.work_id, "Not cached locally and --offline enabled"))
                    continue
                cache_file.parent.mkdir(parents=True, exist_ok=True)
                req = urllib.request.Request(
                    DACAPO_RAW_BASE + spec.file,
                    headers={
                        "User-Agent": "PianoSightRead-CorpusPipeline/0.7 (+https://github.com/ablonsky/PianoSightRead)"
                    },
                )
                with urllib.request.urlopen(req, timeout=25) as resp:
                    cache_file.write_bytes(resp.read())

            parsed = converter.parse(cache_file)
            if not isinstance(parsed, stream.Score):
                rejections.append(
                    (spec.work_id, f"Parsed object is not a Score ({type(parsed).__name__})")
                )
                continue
            grand = normalize_to_grand_staff(parsed)
            loaded.append(
                LoadedDaCapoWork(
                    work_id=spec.work_id,
                    title=spec.title,
                    composer=spec.composer,
                    era=spec.era,
                    source="DaCapo Open Piano Library",
                    source_license="MIT",
                    max_excerpts=spec.max_excerpts,
                    grand_staff=grand,
                )
            )
        except (
            urllib.error.URLError,
            TimeoutError,
            OSError,
            ScoreValidationError,
            ValueError,
            exceptions21.Music21Exception,
        ) as exc:
            rejections.append((spec.work_id, str(exc)))

    return loaded, rejections

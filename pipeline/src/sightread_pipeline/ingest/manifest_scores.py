"""Manifest-driven fetcher & local-folder ingester for public-domain .mxl/.musicxml/.krn scores."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from music21 import converter, stream

from sightread_pipeline.clean import ScoreValidationError, normalize_to_grand_staff


@dataclass(frozen=True)
class ManifestWorkSpec:
    work_id: str
    title: str
    composer: str
    era: str
    source: str
    source_license: str
    url: str
    max_excerpts: int = 4


@dataclass(frozen=True)
class LoadedScoreWork:
    work_id: str
    title: str
    composer: str
    era: str
    source: str
    source_license: str
    max_excerpts: int
    grand_staff: stream.Score


def load_manifest_specs(manifest_path: Path) -> list[ManifestWorkSpec]:
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    specs: list[ManifestWorkSpec] = []
    for item in data.get("manifest_scores", []):
        specs.append(
            ManifestWorkSpec(
                work_id=str(item["work_id"]),
                title=str(item["title"]),
                composer=str(item["composer"]),
                era=str(item.get("era", "Classical")),
                source=str(item["source"]),
                source_license=str(item.get("source_license", "Public Domain")),
                url=str(item["url"]),
                max_excerpts=int(item.get("max_excerpts", 4)),
            )
        )
    return specs


def _download_with_cache(url: str, cache_file: Path, *, allow_download: bool) -> Path | None:
    if cache_file.exists() and cache_file.stat().st_size > 100:
        return cache_file
    if not allow_download:
        return None
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "PianoSightRead-CorpusPipeline/0.2 (+https://github.com/ablonsky/PianoSightRead)"},
    )
    with urllib.request.urlopen(req, timeout=25) as resp:
        payload = resp.read()
    cache_file.write_bytes(payload)
    return cache_file


def collect_manifest_works(
    manifest_path: Path,
    cache_dir: Path,
    *,
    allow_download: bool = True,
) -> tuple[list[LoadedScoreWork], list[tuple[str, str]]]:
    """Fetch (or load from local cache) and normalize curated public-domain scores."""
    specs = load_manifest_specs(manifest_path)
    loaded: list[LoadedScoreWork] = []
    rejections: list[tuple[str, str]] = []

    for spec in specs:
        ext = Path(spec.url).suffix or ".mxl"
        cache_file = cache_dir / f"{spec.work_id}{ext}"
        try:
            local_path = _download_with_cache(spec.url, cache_file, allow_download=allow_download)
            if local_path is None:
                rejections.append((spec.work_id, "Not cached locally and --offline mode enabled"))
                continue
            parsed = converter.parse(local_path)
            if not isinstance(parsed, stream.Score):
                rejections.append((spec.work_id, f"Parsed object is not a Score ({type(parsed).__name__})"))
                continue
            grand = normalize_to_grand_staff(parsed)
            loaded.append(
                LoadedScoreWork(
                    work_id=spec.work_id,
                    title=spec.title,
                    composer=spec.composer,
                    era=spec.era,
                    source=spec.source,
                    source_license=spec.source_license,
                    max_excerpts=spec.max_excerpts,
                    grand_staff=grand,
                )
            )
        except (urllib.error.URLError, TimeoutError, OSError, ScoreValidationError, ValueError) as exc:
            rejections.append((spec.work_id, str(exc)))

    return loaded, rejections

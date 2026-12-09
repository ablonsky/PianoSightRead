"""Ingester for 100% Public-Domain Open Hymnal Project ABC scores (Christmas carols & hymns)."""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from music21 import abcFormat, clef, converter, exceptions21, stream

from sightread_pipeline.clean import ScoreValidationError, normalize_to_grand_staff

OPENHYMNAL_RAW_BASE = "https://raw.githubusercontent.com/mzealey/openhymnal/master/"
VOICE_TAG_RE = re.compile(r"^\[V:\s*([A-Za-z0-9_]+)\]\s*(.*)$")
DECO_RE = re.compile(r"![^!\s]+!")


@dataclass(frozen=True)
class OpenHymnalSpec:
    work_id: str
    title: str
    composer: str
    era: str
    path: str


@dataclass(frozen=True)
class LoadedHymnalWork:
    work_id: str
    title: str
    composer: str
    era: str
    source: str
    source_license: str
    grand_staff: stream.Score


def load_openhymnal_specs(config_path: Path) -> list[OpenHymnalSpec]:
    data = json.loads(config_path.read_text(encoding="utf-8"))
    return [
        OpenHymnalSpec(
            work_id=str(item["work_id"]),
            title=str(item["title"]),
            composer=str(item["composer"]),
            era=str(item.get("era", "Christmas")),
            path=str(item["path"]),
        )
        for item in data.get("openhymnal_works", [])
    ]


def parse_openhymnal_abc(raw_text: str) -> stream.Score:
    """Parse OpenHymnal 2-staff (S1/S2) or 4-part SATB (S1V1/S1V2/S2V1/S2V2) ABC into a grand staff."""
    lines = raw_text.splitlines()
    start_idx = next((i for i, line in enumerate(lines) if line.strip().startswith("X:")), None)
    if start_idx is None:
        raise ScoreValidationError("Missing X: header in OpenHymnal ABC file")

    header_lines: list[str] = []
    voices: dict[str, list[str]] = {}
    current_voice: str | None = None

    for line in lines[start_idx:]:
        stripped = line.strip()
        if stripped.startswith("%%begintext"):
            break
        if not stripped or stripped.startswith(("%", "w:", "W:")):
            continue
        # Strip abcm2ps custom decorations (!sintro!, !eintro!, etc.) and inline comments
        cleaned = DECO_RE.sub("", stripped)
        if "%" in cleaned:
            cleaned = cleaned.split("%", 1)[0].strip()
        if not cleaned:
            continue

        voice_match = VOICE_TAG_RE.match(cleaned)
        if voice_match:
            current_voice = voice_match.group(1)
            body = voice_match.group(2).strip()
            voices.setdefault(current_voice, [])
            if body:
                voices[current_voice].append(body)
            continue

        if cleaned.startswith(("V:", "%%")):
            continue

        if current_voice is None and re.match(r"^[A-Z]:", cleaned):
            header_lines.append(cleaned)
        elif current_voice is not None:
            voices[current_voice].append(cleaned)

    header_block = "\n".join(header_lines)

    def _parse_voice(voice_name: str, is_bass: bool) -> stream.Part:
        abc_doc = header_block + "\n" + "\n".join(voices[voice_name])
        parsed = converter.parseData(abc_doc, format="abc")
        parts = list(parsed.parts)
        if not parts:
            raise ScoreValidationError(f"Voice {voice_name} produced no parts")
        part = parts[0]
        if is_bass:
            first_measures = list(part.getElementsByClass(stream.Measure))[:1]
            for m in first_measures:
                for old_clef in list(m.getElementsByClass(clef.Clef)):
                    m.remove(old_clef)
                m.insert(0, clef.BassClef())
        return part

    if all(k in voices and voices[k] for k in ("S1V1", "S1V2", "S2V1", "S2V2")):
        satb = stream.Score()
        satb.insert(0, _parse_voice("S1V1", is_bass=False))
        satb.insert(0, _parse_voice("S1V2", is_bass=False))
        satb.insert(0, _parse_voice("S2V1", is_bass=True))
        satb.insert(0, _parse_voice("S2V2", is_bass=True))
        return normalize_to_grand_staff(satb)

    if all(k in voices and voices[k] for k in ("S1", "S2")):
        piano = stream.Score()
        piano.insert(0, _parse_voice("S1", is_bass=False))
        piano.insert(0, _parse_voice("S2", is_bass=True))
        return normalize_to_grand_staff(piano)

    raise ScoreValidationError(f"Unsupported OpenHymnal voice layout: {sorted(voices.keys())}")


def collect_openhymnal_works(
    config_path: Path,
    cache_dir: Path,
    *,
    allow_download: bool = True,
) -> tuple[list[LoadedHymnalWork], list[tuple[str, str]]]:
    """Fetch/cache and normalize curated public-domain Open Hymnal Christmas carols & hymns."""
    specs = load_openhymnal_specs(config_path)
    loaded: list[LoadedHymnalWork] = []
    rejections: list[tuple[str, str]] = []

    for spec in specs:
        cache_file = cache_dir / f"{spec.work_id}.abc"
        try:
            if not (cache_file.exists() and cache_file.stat().st_size > 100):
                if not allow_download:
                    rejections.append((spec.work_id, "Not cached locally and --offline enabled"))
                    continue
                cache_file.parent.mkdir(parents=True, exist_ok=True)
                url = OPENHYMNAL_RAW_BASE + spec.path
                req = urllib.request.Request(
                    url,
                    headers={
                        "User-Agent": "PianoSightRead-CorpusPipeline/0.4 (+https://github.com/ablonsky/PianoSightRead)"
                    },
                )
                with urllib.request.urlopen(req, timeout=25) as resp:
                    cache_file.write_bytes(resp.read())

            raw_text = cache_file.read_text(encoding="utf-8", errors="replace")
            grand = parse_openhymnal_abc(raw_text)
            loaded.append(
                LoadedHymnalWork(
                    work_id=spec.work_id,
                    title=spec.title,
                    composer=spec.composer,
                    era=spec.era,
                    source="Open Hymnal Project (Public Domain)",
                    source_license="Public Domain",
                    grand_staff=grand,
                )
            )
        except (
            urllib.error.URLError,
            TimeoutError,
            OSError,
            ScoreValidationError,
            ValueError,
            abcFormat.ABCHandlerException,
            exceptions21.Music21Exception,
        ) as exc:
            rejections.append((spec.work_id, str(exc)))

    return loaded, rejections

"""CLI entrypoint for the PianoSightRead offline music pipeline."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import music21

from sightread_pipeline import CORPUS_SCHEMA_VERSION, __version__
from sightread_pipeline.ingest.dev_corpus import build_dev_corpus


def pipeline_info() -> dict[str, object]:
    """Return version and schema metadata for health checks."""
    return {
        "name": "sightread-pipeline",
        "version": __version__,
        "corpus_schema_version": CORPUS_SCHEMA_VERSION,
        "music21_version": music21.__version__,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="sightread-pipeline",
        description="Offline music ingestion and corpus.db builder for PianoSightRead",
    )
    subparsers = parser.add_subparsers(dest="command")

    subparsers.add_parser("info", help="Print pipeline version and schema info")

    dev_parser = subparsers.add_parser(
        "build-dev",
        help="Build compact offline corpus_dev.db for local Windows development and CI",
    )
    dev_parser.add_argument(
        "--output",
        type=Path,
        default=Path("../frontend/public/corpus_dev.db"),
        help="Destination path for corpus_dev.db",
    )

    args = parser.parse_args(argv)
    cmd = args.command or "info"

    if cmd == "info":
        print(json.dumps(pipeline_info(), indent=2))
        return 0

    if cmd == "build-dev":
        summary = build_dev_corpus(args.output)
        print(json.dumps(summary, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())

"""CLI entrypoint for the PianoSightRead offline music pipeline."""

from __future__ import annotations

import argparse
import json

import music21

from sightread_pipeline import CORPUS_SCHEMA_VERSION, __version__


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
    parser.add_argument(
        "command",
        choices=["info"],
        nargs="?",
        default="info",
        help="Subcommand to run",
    )
    args = parser.parse_args(argv)

    if args.command == "info":
        print(json.dumps(pipeline_info(), indent=2))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())

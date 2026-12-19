"""CLI entrypoint for the PianoSightRead offline music pipeline."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import music21

from sightread_pipeline import CORPUS_SCHEMA_VERSION, __version__
from sightread_pipeline.ingest.dev_corpus import build_dev_corpus
from sightread_pipeline.ingest.full_corpus import (
    DEFAULT_ANCHORS_PATH,
    DEFAULT_CACHE_DIR,
    DEFAULT_MANIFEST_PATH,
    DEFAULT_PDMX_LEADSHEETS_PACK_PATH,
    DEFAULT_PDMX_PACK_PATH,
    DEFAULT_PDMX_POPULAR_PACK_PATH,
    DEFAULT_PDMX_SIMPLE_LH_PACK_PATH,
    build_full_corpus,
)
from sightread_pipeline.ingest.pdmx_leadsheets import harvest_pdmx_leadsheets_pack
from sightread_pipeline.ingest.pdmx_popular import harvest_pdmx_popular_grade1_3_pack
from sightread_pipeline.ingest.pdmx_scores import harvest_pdmx_grade1_3_pack
from sightread_pipeline.ingest.pdmx_simple_lh import harvest_pdmx_simple_lh_grade1_2_pack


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

    full_parser = subparsers.add_parser(
        "build-full",
        help="Build full lower-grade-focused public-domain corpus.db and QA report",
    )
    full_parser.add_argument(
        "--output",
        type=Path,
        default=Path("../frontend/public/corpus.db"),
        help="Destination path for production corpus.db",
    )
    full_parser.add_argument(
        "--manifest",
        type=Path,
        default=DEFAULT_MANIFEST_PATH,
        help="Path to curated public-domain sources.json manifest",
    )
    full_parser.add_argument(
        "--anchors",
        type=Path,
        default=DEFAULT_ANCHORS_PATH,
        help="Path to calibration_anchors.json",
    )
    full_parser.add_argument(
        "--cache-dir",
        type=Path,
        default=DEFAULT_CACHE_DIR,
        help="Local download cache directory for fetched public-domain scores",
    )
    full_parser.add_argument(
        "--report",
        type=Path,
        default=Path(".cache/corpus_qa.md"),
        help="Destination path for Markdown QA report",
    )
    full_parser.add_argument(
        "--offline",
        action="store_true",
        help="Do not download uncached manifest scores (use bundled music21 + local cache only)",
    )
    full_parser.add_argument(
        "--exclude-gpl",
        action="store_true",
        help="Exclude GPL-3.0 score packs (e.g. Rexiano) for permissive / App-Store-safe builds",
    )
    full_parser.add_argument(
        "--strict-us-pd",
        action="store_true",
        help="Exclude PDMX entries with license_conflict metadata or post-1930 US copyright (e.g. Bartók)",
    )

    pdmx_parser = subparsers.add_parser(
        "harvest-pdmx",
        help="Harvest a curated Public Domain Grade 1-3 two-hand piano zip pack from local PDMX files",
    )
    pdmx_parser.add_argument("--csv", type=Path, required=True, help="Path to PDMX.csv")
    pdmx_parser.add_argument("--tar", type=Path, required=True, help="Path to PDMX mxl.tar.gz")
    pdmx_parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_PDMX_PACK_PATH,
        help="Destination zip path for curated PDMX pack",
    )
    pdmx_parser.add_argument(
        "--max-candidates",
        type=int,
        default=1800,
        help="Maximum candidate .mxl files to inspect from mxl.tar.gz",
    )

    pdmx_ls_parser = subparsers.add_parser(
        "harvest-pdmx-leadsheets",
        help="Harvest curated Public Domain Christmas/Broadway/Songbook lead sheets zip pack from PDMX",
    )
    pdmx_ls_parser.add_argument("--csv", type=Path, required=True, help="Path to PDMX.csv")
    pdmx_ls_parser.add_argument("--tar", type=Path, required=True, help="Path to PDMX mxl.tar.gz")
    pdmx_ls_parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_PDMX_LEADSHEETS_PACK_PATH,
        help="Destination zip path for curated PDMX lead sheets pack",
    )

    pdmx_pop_parser = subparsers.add_parser(
        "harvest-pdmx-popular",
        help="Harvest curated Public Domain Popular Grade 1-3 two-hand piano zip pack from PDMX",
    )
    pdmx_pop_parser.add_argument("--csv", type=Path, required=True, help="Path to PDMX.csv")
    pdmx_pop_parser.add_argument("--tar", type=Path, required=True, help="Path to PDMX mxl.tar.gz")
    pdmx_pop_parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_PDMX_POPULAR_PACK_PATH,
        help="Destination zip path for curated PDMX popular Grade 1-3 pack",
    )

    pdmx_slh_parser = subparsers.add_parser(
        "harvest-pdmx-simple-lh",
        help="Harvest curated Public Domain Grade 1-2 Simple Left-Hand Accompaniment two-hand piano pack from PDMX",
    )
    pdmx_slh_parser.add_argument("--csv", type=Path, required=True, help="Path to PDMX.csv")
    pdmx_slh_parser.add_argument("--tar", type=Path, required=True, help="Path to PDMX mxl.tar.gz")
    pdmx_slh_parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_PDMX_SIMPLE_LH_PACK_PATH,
        help="Destination zip path for curated PDMX Grade 1-2 simple-LH pack",
    )
    pdmx_slh_parser.add_argument(
        "--max-candidates",
        type=int,
        default=1600,
        help="Maximum candidate .mxl files to inspect from mxl.tar.gz",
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

    if cmd == "build-full":
        summary = build_full_corpus(
            args.output,
            manifest_path=args.manifest,
            anchors_path=args.anchors,
            cache_dir=args.cache_dir,
            report_path=args.report,
            allow_download=not args.offline,
            include_gpl=not args.exclude_gpl,
            strict_us_pd=args.strict_us_pd,
        )
        print(json.dumps(summary, indent=2))
        return 0

    if cmd == "harvest-pdmx":
        summary = harvest_pdmx_grade1_3_pack(
            args.csv,
            args.tar,
            args.output,
            max_candidates=args.max_candidates,
        )
        print(json.dumps(summary, indent=2))
        return 0

    if cmd == "harvest-pdmx-leadsheets":
        summary = harvest_pdmx_leadsheets_pack(
            args.csv,
            args.tar,
            args.output,
        )
        print(json.dumps(summary, indent=2))
        return 0

    if cmd == "harvest-pdmx-popular":
        summary = harvest_pdmx_popular_grade1_3_pack(
            args.csv,
            args.tar,
            args.output,
        )
        print(json.dumps(summary, indent=2))
        return 0

    if cmd == "harvest-pdmx-simple-lh":
        summary = harvest_pdmx_simple_lh_grade1_2_pack(
            args.csv,
            args.tar,
            args.output,
            existing_packs=[DEFAULT_PDMX_PACK_PATH, DEFAULT_PDMX_POPULAR_PACK_PATH],
            max_candidates=args.max_candidates,
        )
        print(json.dumps(summary, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())

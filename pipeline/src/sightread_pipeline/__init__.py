"""Offline music corpus ingestion & difficulty grading pipeline for PianoSightRead."""

from importlib.metadata import PackageNotFoundError, version

try:
    __version__ = version("sightread-pipeline")
except PackageNotFoundError:  # pragma: no cover - editable/uninstalled fallback
    __version__ = "0.0.0-dev"

CORPUS_SCHEMA_VERSION = 1

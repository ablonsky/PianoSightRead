"""Milestone 0 smoke tests for the Python offline pipeline."""

from music21 import note, stream

from sightread_pipeline import CORPUS_SCHEMA_VERSION
from sightread_pipeline.cli import pipeline_info


def test_pipeline_info_reports_matching_schema_version() -> None:
    info = pipeline_info()
    assert info["name"] == "sightread-pipeline"
    assert info["corpus_schema_version"] == CORPUS_SCHEMA_VERSION == 1
    assert isinstance(info["music21_version"], str)


def test_music21_can_build_basic_measure() -> None:
    measure = stream.Measure(number=1)
    for pitch_name in ("C4", "E4", "G4", "C5"):
        measure.append(note.Note(pitch_name, quarterLength=1.0))

    midi_pitches = [n.pitch.midi for n in measure.notes]
    assert midi_pitches == [60, 64, 67, 72]
    assert measure.duration.quarterLength == 4.0

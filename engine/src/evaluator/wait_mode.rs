use std::collections::HashSet;

use crate::evaluator::tempo_guided::EvaluationSummary;
use crate::score::NormalizedScore;
use crate::types::{LiveFeedbackDelta, MidiInputEvent, MidiKind, NoteGrade, NoteOutcome};

/// Strictly unrated Wait Mode evaluator: advances chord-by-chord only when all
/// required pitches in the active chord step are pressed.
pub struct WaitModeEvaluator {
    score: NormalizedScore,
    active_step: usize,
    satisfied_in_step: HashSet<u8>,
    completed_notes: Vec<NoteOutcome>,
    wrong_strikes: u32,
}

impl WaitModeEvaluator {
    pub fn new(score: NormalizedScore) -> Self {
        Self {
            score,
            active_step: 0,
            satisfied_in_step: HashSet::new(),
            completed_notes: Vec::new(),
            wrong_strikes: 0,
        }
    }

    pub fn push_midi(&mut self, event: MidiInputEvent) -> LiveFeedbackDelta {
        if event.kind != MidiKind::NoteOn || event.velocity == 0 {
            return self.delta(Vec::new(), None);
        }

        if self.active_step >= self.score.chords.len() {
            return self.delta(Vec::new(), None);
        }

        let step = &self.score.chords[self.active_step];
        let mut newly_graded = Vec::new();
        let mut matched = false;

        for &note_idx in &step.note_indices {
            let expected = &self.score.strike_notes[note_idx];
            if expected.midi_pitch == event.midi_pitch {
                matched = true;
                if self.satisfied_in_step.insert(event.midi_pitch) {
                    let outcome = NoteOutcome {
                        note_id: expected.note_id.clone(),
                        grade: NoteGrade::Correct,
                        timing_error_ms: Some(0.0),
                        played_pitch: Some(event.midi_pitch),
                    };
                    self.completed_notes.push(outcome.clone());
                    newly_graded.push(outcome);
                }
            }
        }

        if !matched {
            self.wrong_strikes += 1;
            return self.delta(newly_graded, Some(event.midi_pitch));
        }

        // Check if every distinct required pitch in the active chord step is now satisfied
        let all_satisfied = step.note_indices.iter().all(|&idx| {
            let p = self.score.strike_notes[idx].midi_pitch;
            self.satisfied_in_step.contains(&p)
        });

        if all_satisfied {
            self.active_step += 1;
            self.satisfied_in_step.clear();
        }

        self.delta(newly_graded, None)
    }

    pub fn finish(&self) -> EvaluationSummary {
        let total = self.score.strike_notes.len();
        let completed_ids: HashSet<&str> = self
            .completed_notes
            .iter()
            .map(|o| o.note_id.as_str())
            .collect();
        let mut outcomes = self.completed_notes.clone();

        let mut missed = 0_u32;
        for expected in &self.score.strike_notes {
            if !completed_ids.contains(expected.note_id.as_str()) {
                missed += 1;
                outcomes.push(NoteOutcome {
                    note_id: expected.note_id.clone(),
                    grade: NoteGrade::Missed,
                    timing_error_ms: None,
                    played_pitch: None,
                });
            }
        }

        let correct = self.completed_notes.len() as u32;
        let denom = (total as f64 + 0.5 * self.wrong_strikes as f64).max(1.0);
        let pitch_accuracy = ((correct as f64) / denom).clamp(0.0, 1.0);

        EvaluationSummary {
            note_outcomes: outcomes,
            pitch_accuracy,
            rhythm_accuracy: 1.0, // Wait Mode ignores rhythm
            composite_score: pitch_accuracy,
            correct_notes: correct,
            timing_off_notes: 0,
            missed_notes: missed,
            extra_notes: self.wrong_strikes,
            extra_note_events: Vec::new(),
        }
    }

    fn delta(
        &self,
        newly_graded: Vec<NoteOutcome>,
        wrong_pitch_flash: Option<u8>,
    ) -> LiveFeedbackDelta {
        LiveFeedbackDelta {
            newly_graded,
            cursor_step_index: self.active_step,
            total_steps: self.score.chords.len(),
            wrong_pitch_flash,
            completed: self.active_step >= self.score.chords.len(),
        }
    }
}

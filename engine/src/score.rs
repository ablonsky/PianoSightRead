use crate::types::{ExcerptScore, ExpectedNote};

const CHORD_ONSET_EPSILON_BEATS: f64 = 0.02;

/// A group of expected notes that begin simultaneously (e.g. a chord or RH+LH downbeat).
#[derive(Debug, Clone)]
pub struct ExpectedChord {
    pub step_index: usize,
    pub onset_beats: f64,
    pub note_indices: Vec<usize>,
}

/// Canonical internal timeline for an excerpt, excluding tied continuations from strike checks.
#[derive(Debug, Clone)]
pub struct NormalizedScore {
    pub excerpt_id: String,
    pub difficulty_rating: f64,
    pub skill_tags: Vec<String>,
    /// Notes requiring an actual key strike (is_tied_continuation == false), sorted by onset.
    pub strike_notes: Vec<ExpectedNote>,
    /// Tied continuation notes (never penalized; marked Correct automatically if preceding note played).
    pub tied_notes: Vec<ExpectedNote>,
    pub chords: Vec<ExpectedChord>,
    pub total_duration_beats: f64,
}

impl NormalizedScore {
    pub fn from_excerpt(excerpt: ExcerptScore) -> Self {
        let mut strike_notes = Vec::new();
        let mut tied_notes = Vec::new();
        let mut max_end_beat = 0.0_f64;

        for note in excerpt.notes {
            let end_beat = note.onset_beats + note.duration_beats;
            if end_beat > max_end_beat {
                max_end_beat = end_beat;
            }
            if note.is_tied_continuation {
                tied_notes.push(note);
            } else {
                strike_notes.push(note);
            }
        }

        strike_notes.sort_by(|a, b| {
            a.onset_beats
                .total_cmp(&b.onset_beats)
                .then_with(|| a.staff.cmp(&b.staff))
                .then_with(|| a.midi_pitch.cmp(&b.midi_pitch))
        });

        let mut chords: Vec<ExpectedChord> = Vec::new();
        for (idx, note) in strike_notes.iter().enumerate() {
            if let Some(last) = chords.last_mut() {
                if (note.onset_beats - last.onset_beats).abs() <= CHORD_ONSET_EPSILON_BEATS {
                    last.note_indices.push(idx);
                    continue;
                }
            }
            let step_index = chords.len();
            chords.push(ExpectedChord {
                step_index,
                onset_beats: note.onset_beats,
                note_indices: vec![idx],
            });
        }

        Self {
            excerpt_id: excerpt.excerpt_id,
            difficulty_rating: excerpt.difficulty_rating,
            skill_tags: excerpt.skill_tags,
            strike_notes,
            tied_notes,
            chords,
            total_duration_beats: max_end_beat,
        }
    }
}

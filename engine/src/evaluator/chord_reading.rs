use std::collections::{BTreeSet, HashMap};

use crate::types::{
    ChordGrade, ChordOutcome, ChordReadingConfig, ChordReadingResult, ExpectedChordSpan,
    ExpectedNote, LeadSheetScore, LiveFeedbackDelta, MidiInputEvent, MidiKind, NoteGrade,
    NoteOutcome,
};

#[derive(Debug, Clone)]
struct PlayedStrike {
    midi_pitch: u8,
    timestamp_ms: f64,
}

/// Flexible-voicing Fake Book / Chord Reading evaluator (completely separate from Sight-Reading ELO).
///
/// - Right hand is graded note-for-note against the written melody (with forgiving rubato alignment).
/// - Left hand is graded by accumulated pitch-class set across each chord symbol's beat span,
///   naturally supporting block chords, inversions, broken chords, arpeggios, waltz oom-pah-pah,
///   and shell voicings.
pub struct ChordReadingEvaluator {
    lead_sheet_id: String,
    melody_notes: Vec<ExpectedNote>,
    chords: Vec<ExpectedChordSpan>,
    total_duration_beats: f64,
    ms_per_beat: f64,
    live_coloring: bool,
    continuous_metronome: bool,
    played: Vec<PlayedStrike>,
    online_melody_matched: Vec<bool>,
    online_melody_missed: Vec<bool>,
    rolling_drift_ms: f64,
    current_chord_index: usize,
}

impl ChordReadingEvaluator {
    pub fn new(score: LeadSheetScore, config: ChordReadingConfig) -> Self {
        let safe_bpm = config.bpm.clamp(30.0, 240.0);
        let shift = score.transpose_semitones as i16;

        let mut melody_notes: Vec<ExpectedNote> = score
            .melody_notes
            .into_iter()
            .filter(|n| !n.is_tied_continuation)
            .map(|mut n| {
                let shifted = (n.midi_pitch as i16 + shift).clamp(21, 108) as u8;
                n.midi_pitch = shifted;
                n
            })
            .collect();
        melody_notes.sort_by(|a, b| {
            a.onset_beats
                .total_cmp(&b.onset_beats)
                .then_with(|| a.midi_pitch.cmp(&b.midi_pitch))
        });

        let mut chords: Vec<ExpectedChordSpan> = score
            .chords
            .into_iter()
            .map(|mut c| {
                c.root_pc = transpose_pc(c.root_pc, shift);
                c.bass_pc = transpose_pc(c.bass_pc, shift);
                c.chord_pcs = c
                    .chord_pcs
                    .into_iter()
                    .map(|pc| transpose_pc(pc, shift))
                    .collect();
                c
            })
            .collect();
        chords.sort_by(|a, b| a.onset_beats.total_cmp(&b.onset_beats));

        let max_melody_end = melody_notes
            .iter()
            .map(|n| n.onset_beats + n.duration_beats)
            .fold(0.0_f64, f64::max);
        let max_chord_end = chords
            .iter()
            .map(|c| c.onset_beats + c.duration_beats)
            .fold(0.0_f64, f64::max);

        let n_melody = melody_notes.len();
        Self {
            lead_sheet_id: score.lead_sheet_id,
            melody_notes,
            chords,
            total_duration_beats: max_melody_end.max(max_chord_end),
            ms_per_beat: 60_000.0 / safe_bpm,
            live_coloring: config.live_coloring,
            continuous_metronome: config.continuous_metronome,
            played: Vec::new(),
            online_melody_matched: vec![false; n_melody],
            online_melody_missed: vec![false; n_melody],
            rolling_drift_ms: 0.0,
            current_chord_index: 0,
        }
    }

    fn good_window_ms(&self) -> f64 {
        (0.24 * self.ms_per_beat).clamp(90.0, 230.0)
    }

    fn max_window_ms(&self) -> f64 {
        (0.50 * self.ms_per_beat).clamp(180.0, 440.0)
    }

    fn expected_ms(&self, onset_beats: f64) -> f64 {
        onset_beats * self.ms_per_beat
    }

    fn live_miss_window_ms(&self, idx: usize) -> f64 {
        let max_win = self.max_window_ms();
        let good_win = self.good_window_ms();
        let onset = self.melody_notes[idx].onset_beats;
        let next_onset = self.melody_notes[idx + 1..]
            .iter()
            .find(|n| n.onset_beats > onset + 0.02)
            .map(|n| n.onset_beats);
        match next_onset {
            Some(next) => {
                let gap_ms = (next - onset) * self.ms_per_beat;
                max_win.min((gap_ms * 0.72).max(good_win * 0.75))
            }
            None => max_win,
        }
    }

    pub fn push_midi(&mut self, event: MidiInputEvent) -> LiveFeedbackDelta {
        if event.kind != MidiKind::NoteOn || event.velocity == 0 {
            return self.empty_delta();
        }

        self.played.push(PlayedStrike {
            midi_pitch: event.midi_pitch,
            timestamp_ms: event.timestamp_ms,
        });

        let max_win = self.max_window_ms();
        let good_win = self.good_window_ms();
        let mut best_match: Option<(usize, f64)> = None;

        for (idx, expected) in self.melody_notes.iter().enumerate() {
            if self.online_melody_matched[idx] || expected.midi_pitch != event.midi_pitch {
                continue;
            }
            let target_ms = self.expected_ms(expected.onset_beats) + self.rolling_drift_ms;
            let err_ms = event.timestamp_ms - target_ms;
            if err_ms.abs() <= max_win
                && best_match
                    .map(|(_, best_err)| err_ms.abs() < best_err.abs())
                    .unwrap_or(true)
            {
                best_match = Some((idx, err_ms));
            }
        }

        let mut newly_graded = Vec::new();
        if let Some((idx, err_ms)) = best_match {
            self.online_melody_matched[idx] = true;
            let drift_alpha = if self.continuous_metronome {
                0.12
            } else {
                0.28
            };
            self.rolling_drift_ms =
                (self.rolling_drift_ms + drift_alpha * err_ms).clamp(-1500.0, 1500.0);
            let matched_onset = self.melody_notes[idx].onset_beats;
            self.advance_chord_to_beat(matched_onset);

            if self.live_coloring {
                for (prev_idx, prev_note) in self.melody_notes.iter().enumerate() {
                    if prev_note.onset_beats >= matched_onset - 0.05 {
                        break;
                    }
                    if !self.online_melody_matched[prev_idx] && !self.online_melody_missed[prev_idx]
                    {
                        self.online_melody_missed[prev_idx] = true;
                        newly_graded.push(NoteOutcome {
                            note_id: prev_note.note_id.clone(),
                            grade: NoteGrade::Missed,
                            timing_error_ms: None,
                            played_pitch: None,
                        });
                    }
                }

                let grade = if err_ms.abs() <= good_win {
                    NoteGrade::Correct
                } else {
                    NoteGrade::TimingOff
                };
                newly_graded.push(NoteOutcome {
                    note_id: self.melody_notes[idx].note_id.clone(),
                    grade,
                    timing_error_ms: Some(round1(err_ms)),
                    played_pitch: Some(event.midi_pitch),
                });
            }
        }

        LiveFeedbackDelta {
            newly_graded,
            cursor_step_index: self.current_chord_index,
            total_steps: self.chords.len(),
            wrong_pitch_flash: None,
            completed: false,
        }
    }

    pub fn tick(&mut self, current_ms: f64) -> LiveFeedbackDelta {
        let mut newly_graded = Vec::new();
        let mut latest_beat: Option<f64> = None;

        for (idx, expected) in self.melody_notes.iter().enumerate() {
            if self.online_melody_matched[idx] || self.online_melody_missed[idx] {
                continue;
            }
            let deadline_ms = self.expected_ms(expected.onset_beats)
                + self.rolling_drift_ms
                + self.live_miss_window_ms(idx);
            if current_ms > deadline_ms {
                self.online_melody_missed[idx] = true;
                latest_beat = Some(expected.onset_beats);
                if self.live_coloring {
                    newly_graded.push(NoteOutcome {
                        note_id: expected.note_id.clone(),
                        grade: NoteGrade::Missed,
                        timing_error_ms: None,
                        played_pitch: None,
                    });
                }
            }
        }

        if let Some(beat) = latest_beat {
            self.advance_chord_to_beat(beat);
        }

        let end_ms = self.expected_ms(self.total_duration_beats)
            + self.rolling_drift_ms.max(0.0)
            + (0.25 * self.ms_per_beat).clamp(120.0, 260.0);

        LiveFeedbackDelta {
            newly_graded,
            cursor_step_index: self.current_chord_index,
            total_steps: self.chords.len(),
            wrong_pitch_flash: None,
            completed: current_ms >= end_ms,
        }
    }

    pub fn finish(&self) -> ChordReadingResult {
        let (scale, offset_ms) = self.estimate_alignment_curve();
        let good_win = self.good_window_ms();
        let max_win = self.max_window_ms();

        // Pass 1: Match RH melody notes (greedy smallest-error matching)
        let mut candidates: Vec<(f64, usize, usize, f64)> = Vec::new();
        for (e_idx, expected) in self.melody_notes.iter().enumerate() {
            let aligned_ms = self.expected_ms(expected.onset_beats) * scale + offset_ms;
            for (p_idx, strike) in self.played.iter().enumerate() {
                if strike.midi_pitch != expected.midi_pitch {
                    continue;
                }
                let err_ms = strike.timestamp_ms - aligned_ms;
                if err_ms.abs() <= max_win {
                    candidates.push((err_ms.abs(), e_idx, p_idx, err_ms));
                }
            }
        }
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0));

        let mut matched_melody: HashMap<usize, (usize, f64)> = HashMap::new();
        let mut used_for_melody = vec![false; self.played.len()];
        for (_, e_idx, p_idx, err_ms) in candidates {
            if matched_melody.contains_key(&e_idx) || used_for_melody[p_idx] {
                continue;
            }
            matched_melody.insert(e_idx, (p_idx, err_ms));
            used_for_melody[p_idx] = true;
        }

        let mut melody_outcomes = Vec::with_capacity(self.melody_notes.len());
        let mut correct_melody_notes = 0_u32;
        let mut timing_off_melody_notes = 0_u32;
        let mut missed_melody_notes = 0_u32;
        let mut melody_score_sum = 0.0_f64;

        for (e_idx, expected) in self.melody_notes.iter().enumerate() {
            if let Some((p_idx, err_ms)) = matched_melody.get(&e_idx) {
                if err_ms.abs() <= good_win {
                    correct_melody_notes += 1;
                    melody_score_sum += 1.0;
                    melody_outcomes.push(NoteOutcome {
                        note_id: expected.note_id.clone(),
                        grade: NoteGrade::Correct,
                        timing_error_ms: Some(round1(*err_ms)),
                        played_pitch: Some(self.played[*p_idx].midi_pitch),
                    });
                } else {
                    timing_off_melody_notes += 1;
                    melody_score_sum += 0.75;
                    melody_outcomes.push(NoteOutcome {
                        note_id: expected.note_id.clone(),
                        grade: NoteGrade::TimingOff,
                        timing_error_ms: Some(round1(*err_ms)),
                        played_pitch: Some(self.played[*p_idx].midi_pitch),
                    });
                }
            } else {
                missed_melody_notes += 1;
                melody_outcomes.push(NoteOutcome {
                    note_id: expected.note_id.clone(),
                    grade: NoteGrade::Missed,
                    timing_error_ms: None,
                    played_pitch: None,
                });
            }
        }

        let melody_accuracy = if self.melody_notes.is_empty() {
            1.0
        } else {
            (melody_score_sum / self.melody_notes.len() as f64).clamp(0.0, 1.0)
        };

        // Pass 2: Flexible LH Chord Voicing evaluation across each chord span
        // Supports block chords, inversions, broken chords, arpeggios, waltz oom-pah-pah, and shell voicings!
        let lead_grace_ms = (0.28 * self.ms_per_beat).clamp(90.0, 220.0);
        let trail_grace_ms = (0.12 * self.ms_per_beat).clamp(40.0, 100.0);

        let mut chord_outcomes = Vec::with_capacity(self.chords.len());
        let mut correct_chords = 0_u32;
        let mut partial_chords = 0_u32;
        let mut missed_chords = 0_u32;
        let mut chord_score_sum = 0.0_f64;

        for (c_idx, chord) in self.chords.iter().enumerate() {
            let is_last = c_idx + 1 == self.chords.len();
            let raw_start_ms = self.expected_ms(chord.onset_beats) * scale + offset_ms;
            let raw_end_ms =
                self.expected_ms(chord.onset_beats + chord.duration_beats) * scale + offset_ms;
            let start_ms = raw_start_ms - lead_grace_ms;
            let end_ms = if is_last {
                raw_end_ms + trail_grace_ms
            } else {
                // Stop just before the next chord's lead grace so downbeat chord changes never bleed backwards
                (raw_end_ms - lead_grace_ms * 0.5).max(raw_start_ms + 40.0)
            };

            let mut matched_pc_set: BTreeSet<u8> = BTreeSet::new();
            let mut in_chord_strikes = 0_u32;
            let mut clash_count = 0_u32;

            for (p_idx, strike) in self.played.iter().enumerate() {
                if used_for_melody[p_idx] {
                    continue;
                }
                if strike.timestamp_ms < start_ms || strike.timestamp_ms > end_ms {
                    continue;
                }
                let pc = strike.midi_pitch % 12;
                if chord.chord_pcs.contains(&pc) {
                    matched_pc_set.insert(pc);
                    in_chord_strikes += 1;
                } else {
                    clash_count += 1;
                }
            }

            let total_lh = in_chord_strikes + clash_count;
            let in_chord_ratio = if total_lh == 0 {
                0.0
            } else {
                in_chord_strikes as f64 / total_lh as f64
            };
            let distinct_matched = matched_pc_set.len();

            let grade = if distinct_matched >= 2 && in_chord_ratio >= 0.72 {
                correct_chords += 1;
                chord_score_sum += 1.0;
                ChordGrade::Correct
            } else if distinct_matched >= 1 && in_chord_ratio >= 0.5 {
                partial_chords += 1;
                chord_score_sum += 0.6;
                ChordGrade::Partial
            } else {
                missed_chords += 1;
                ChordGrade::Missed
            };

            chord_outcomes.push(ChordOutcome {
                chord_id: chord.chord_id.clone(),
                symbol: chord.symbol.clone(),
                grade,
                matched_pcs: matched_pc_set.into_iter().collect(),
                clash_count,
                chord_pcs: chord.chord_pcs.clone(),
            });
        }

        let chord_accuracy = if self.chords.is_empty() {
            1.0
        } else {
            (chord_score_sum / self.chords.len() as f64).clamp(0.0, 1.0)
        };

        let composite_score = (0.50 * melody_accuracy + 0.50 * chord_accuracy).clamp(0.0, 1.0);

        ChordReadingResult {
            lead_sheet_id: self.lead_sheet_id.clone(),
            melody_accuracy: round4(melody_accuracy),
            chord_accuracy: round4(chord_accuracy),
            composite_score: round4(composite_score),
            correct_chords,
            partial_chords,
            missed_chords,
            correct_melody_notes,
            timing_off_melody_notes,
            missed_melody_notes,
            melody_outcomes,
            chord_outcomes,
        }
    }

    fn estimate_alignment_curve(&self) -> (f64, f64) {
        if self.played.len() < 3 || self.melody_notes.len() < 3 {
            return (1.0, 0.0);
        }

        let wide_win = (self.ms_per_beat * 1.4).max(800.0);
        let scale_grid: &[f64] = if self.continuous_metronome {
            &[0.96, 1.0, 1.04]
        } else {
            &[0.88, 0.92, 0.96, 1.0, 1.04, 1.08, 1.12]
        };

        let mut best_scale = 1.0;
        let mut best_offset = 0.0;
        let mut best_inliers = 0_usize;
        let mut best_err_sum = f64::INFINITY;
        let good_win = self.good_window_ms();

        for &scale in scale_grid {
            let mut offsets = Vec::new();
            for expected in &self.melody_notes {
                let t_exp = self.expected_ms(expected.onset_beats) * scale;
                let mut closest_diff: Option<f64> = None;
                for strike in &self.played {
                    if strike.midi_pitch != expected.midi_pitch {
                        continue;
                    }
                    let diff = strike.timestamp_ms - t_exp;
                    if diff.abs() <= wide_win
                        && closest_diff
                            .map(|prev| diff.abs() < prev.abs())
                            .unwrap_or(true)
                    {
                        closest_diff = Some(diff);
                    }
                }
                if let Some(d) = closest_diff {
                    offsets.push(d);
                }
            }

            if offsets.is_empty() {
                continue;
            }
            offsets.sort_by(f64::total_cmp);
            let median_offset = offsets[offsets.len() / 2].clamp(-350.0, 350.0);

            let mut inliers = 0_usize;
            let mut err_sum = 0.0_f64;
            for d in &offsets {
                let residual = (d - median_offset).abs();
                if residual <= good_win * 1.15 {
                    inliers += 1;
                    err_sum += residual;
                }
            }

            let adjusted_err = err_sum + (scale - 1.0).abs() * 15.0;
            if inliers > best_inliers || (inliers == best_inliers && adjusted_err < best_err_sum) {
                best_inliers = inliers;
                best_err_sum = adjusted_err;
                best_scale = scale;
                best_offset = median_offset;
            }
        }

        if best_inliers >= 3 {
            (best_scale, best_offset)
        } else {
            (1.0, 0.0)
        }
    }

    fn advance_chord_to_beat(&mut self, beat: f64) {
        while self.current_chord_index + 1 < self.chords.len()
            && self.chords[self.current_chord_index + 1].onset_beats <= beat + 0.05
        {
            self.current_chord_index += 1;
        }
    }

    fn empty_delta(&self) -> LiveFeedbackDelta {
        LiveFeedbackDelta {
            newly_graded: Vec::new(),
            cursor_step_index: self.current_chord_index,
            total_steps: self.chords.len(),
            wrong_pitch_flash: None,
            completed: false,
        }
    }
}

fn transpose_pc(pc: u8, semitones: i16) -> u8 {
    (((pc as i16) + semitones).rem_euclid(12)) as u8
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

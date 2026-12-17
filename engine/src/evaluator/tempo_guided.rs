use std::collections::HashMap;

use crate::score::NormalizedScore;
use crate::types::{
    ExtraNoteEvent, LiveFeedbackDelta, MidiInputEvent, MidiKind, NoteGrade, NoteOutcome,
};

#[derive(Debug, Clone)]
struct PlayedStrike {
    midi_pitch: u8,
    timestamp_ms: f64,
}

#[derive(Debug, Clone)]
pub struct EvaluationSummary {
    pub note_outcomes: Vec<NoteOutcome>,
    pub pitch_accuracy: f64,
    pub rhythm_accuracy: f64,
    pub composite_score: f64,
    pub correct_notes: u32,
    pub timing_off_notes: u32,
    pub missed_notes: u32,
    pub extra_notes: u32,
    pub extra_note_events: Vec<ExtraNoteEvent>,
}

/// Two-stage tempo-guided evaluator:
/// - Online pass (`push_midi`, `tick`): lightweight drift-tracking for optional live note coloring.
/// - Final pass (`finish`): authoritative drift/rubato-aware matching across the full performance.
pub struct TempoGuidedEvaluator {
    score: NormalizedScore,
    ms_per_beat: f64,
    live_coloring: bool,
    continuous_metronome: bool,
    played: Vec<PlayedStrike>,
    // Online tracking state
    online_matched: Vec<bool>,
    online_missed_emitted: Vec<bool>,
    rolling_drift_ms: f64,
    current_step_index: usize,
}

impl TempoGuidedEvaluator {
    pub fn new(
        score: NormalizedScore,
        bpm: f64,
        live_coloring: bool,
        continuous_metronome: bool,
    ) -> Self {
        let safe_bpm = bpm.clamp(30.0, 240.0);
        let n = score.strike_notes.len();
        Self {
            score,
            ms_per_beat: 60_000.0 / safe_bpm,
            live_coloring,
            continuous_metronome,
            played: Vec::new(),
            online_matched: vec![false; n],
            online_missed_emitted: vec![false; n],
            rolling_drift_ms: 0.0,
            current_step_index: 0,
        }
    }

    fn good_window_ms(&self) -> f64 {
        (0.22 * self.ms_per_beat).clamp(85.0, 220.0)
    }

    fn max_window_ms(&self) -> f64 {
        (0.48 * self.ms_per_beat).clamp(170.0, 420.0)
    }

    fn expected_ms(&self, onset_beats: f64) -> f64 {
        onset_beats * self.ms_per_beat
    }

    /// Live-coloring missed-note deadline: bounded by the gap to the next distinct note onset
    /// so missed notes turn red on/before the next note instead of a full note later.
    /// (Because `online_matched` remains false, a late strike inside `max_window_ms` still upgrades to TimingOff.)
    fn live_miss_window_ms(&self, idx: usize) -> f64 {
        let max_win = self.max_window_ms();
        let good_win = self.good_window_ms();
        let onset = self.score.strike_notes[idx].onset_beats;
        let next_onset = self.score.strike_notes[idx + 1..]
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
            return self.empty_delta(None);
        }

        self.played.push(PlayedStrike {
            midi_pitch: event.midi_pitch,
            timestamp_ms: event.timestamp_ms,
        });

        let max_win = self.max_window_ms();
        let good_win = self.good_window_ms();
        let mut best_match: Option<(usize, f64)> = None;

        for (idx, expected) in self.score.strike_notes.iter().enumerate() {
            if self.online_matched[idx] || expected.midi_pitch != event.midi_pitch {
                continue;
            }
            let target_ms = self.expected_ms(expected.onset_beats) + self.rolling_drift_ms;
            let err_ms = event.timestamp_ms - target_ms;
            if err_ms.abs() <= max_win {
                let is_better = match best_match {
                    None => true,
                    Some((_, best_err)) => err_ms.abs() < best_err.abs(),
                };
                if is_better {
                    best_match = Some((idx, err_ms));
                }
            }
        }

        let mut newly_graded = Vec::new();
        let mut wrong_pitch_flash = None;

        if let Some((idx, err_ms)) = best_match {
            self.online_matched[idx] = true;
            // Smoothly track natural tempo drift when continuous metronome is off
            let drift_alpha = if self.continuous_metronome { 0.12 } else { 0.3 };
            self.rolling_drift_ms =
                (self.rolling_drift_ms + drift_alpha * err_ms).clamp(-1500.0, 1500.0);

            let matched_onset = self.score.strike_notes[idx].onset_beats;
            self.advance_step_to_beat(matched_onset);

            if self.live_coloring {
                // Immediately mark any strictly earlier skipped notes as missed instead of waiting for tick()
                for (prev_idx, prev_note) in self.score.strike_notes.iter().enumerate() {
                    if prev_note.onset_beats >= matched_onset - 0.05 {
                        break;
                    }
                    if !self.online_matched[prev_idx] && !self.online_missed_emitted[prev_idx] {
                        self.online_missed_emitted[prev_idx] = true;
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
                    note_id: self.score.strike_notes[idx].note_id.clone(),
                    grade,
                    timing_error_ms: Some(round1(err_ms)),
                    played_pitch: Some(event.midi_pitch),
                });
            }
        } else if self.live_coloring {
            wrong_pitch_flash = Some(event.midi_pitch);
            // If the user struck a wrong pitch right on an unmatched expected beat, color that note
            // immediately on the exact beat (leaving online_matched=false so a quick correction still upgrades it).
            let mut closest_at_beat: Option<(usize, u8, f64)> = None;
            for (idx, expected) in self.score.strike_notes.iter().enumerate() {
                if self.online_matched[idx] || self.online_missed_emitted[idx] {
                    continue;
                }
                let target_ms = self.expected_ms(expected.onset_beats) + self.rolling_drift_ms;
                let abs_err = (event.timestamp_ms - target_ms).abs();
                if abs_err <= good_win {
                    let pitch_dist = expected.midi_pitch.abs_diff(event.midi_pitch);
                    let is_better = match closest_at_beat {
                        None => true,
                        Some((_, best_dist, best_err)) => {
                            pitch_dist < best_dist
                                || (pitch_dist == best_dist && abs_err < best_err)
                        }
                    };
                    if is_better {
                        closest_at_beat = Some((idx, pitch_dist, abs_err));
                    }
                }
            }
            if let Some((idx, _, _)) = closest_at_beat {
                self.online_missed_emitted[idx] = true;
                newly_graded.push(NoteOutcome {
                    note_id: self.score.strike_notes[idx].note_id.clone(),
                    grade: NoteGrade::WrongPitch,
                    timing_error_ms: None,
                    played_pitch: Some(event.midi_pitch),
                });
            }
        }

        LiveFeedbackDelta {
            newly_graded,
            cursor_step_index: self.current_step_index,
            total_steps: self.score.chords.len(),
            wrong_pitch_flash,
            completed: false,
        }
    }

    pub fn tick(&mut self, current_ms: f64) -> LiveFeedbackDelta {
        let max_win = self.max_window_ms();
        let mut newly_graded = Vec::new();
        let mut latest_beat: Option<f64> = None;

        for (idx, expected) in self.score.strike_notes.iter().enumerate() {
            if self.online_matched[idx] || self.online_missed_emitted[idx] {
                continue;
            }
            let deadline_ms = self.expected_ms(expected.onset_beats)
                + self.rolling_drift_ms
                + self.live_miss_window_ms(idx);
            if current_ms > deadline_ms {
                self.online_missed_emitted[idx] = true;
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
            self.advance_step_to_beat(beat);
        }

        let final_chord_matched = self
            .score
            .chords
            .last()
            .map(|c| c.note_indices.iter().all(|&i| self.online_matched[i]))
            .unwrap_or(false);

        // Always allow the full final measure (e.g., final whole note) to play out musically
        let end_ms = if final_chord_matched {
            self.expected_ms(self.score.total_duration_beats)
                + self.rolling_drift_ms
                + (0.20 * self.ms_per_beat).clamp(100.0, 220.0)
        } else {
            self.expected_ms(self.score.total_duration_beats)
                + self.rolling_drift_ms.max(0.0)
                + max_win
        };

        LiveFeedbackDelta {
            newly_graded,
            cursor_step_index: self.current_step_index,
            total_steps: self.score.chords.len(),
            wrong_pitch_flash: None,
            completed: current_ms >= end_ms,
        }
    }

    /// Authoritative post-play alignment & grading across all expected and played notes.
    pub fn finish(&self) -> EvaluationSummary {
        let total_expected = self.score.strike_notes.len();
        if total_expected == 0 {
            return EvaluationSummary {
                note_outcomes: Vec::new(),
                pitch_accuracy: 1.0,
                rhythm_accuracy: 1.0,
                composite_score: 1.0,
                correct_notes: 0,
                timing_off_notes: 0,
                missed_notes: 0,
                extra_notes: self.played.len() as u32,
                extra_note_events: Vec::new(),
            };
        }

        // Step 1: Estimate global tempo ratio & initial offset so gentle rubato (when metronome
        // is off) is forgiven without masking real hesitations or missed beats.
        let (tempo_scale, offset_ms) = self.estimate_alignment_curve();

        let good_win = self.good_window_ms();
        let max_win = self.max_window_ms();

        // Step 2: Build candidate (expected_idx, played_idx, abs_err, signed_err) pairs for same-pitch notes.
        let mut candidates: Vec<(usize, usize, f64, f64)> = Vec::new();
        for (e_idx, expected) in self.score.strike_notes.iter().enumerate() {
            let aligned_expected_ms =
                self.expected_ms(expected.onset_beats) * tempo_scale + offset_ms;
            for (p_idx, strike) in self.played.iter().enumerate() {
                if strike.midi_pitch != expected.midi_pitch {
                    continue;
                }
                let err_ms = strike.timestamp_ms - aligned_expected_ms;
                if err_ms.abs() <= max_win {
                    candidates.push((e_idx, p_idx, err_ms.abs(), err_ms));
                }
            }
        }

        // Sort globally by smallest timing error so closest note pairs claim each other first
        candidates.sort_by(|a, b| a.2.total_cmp(&b.2));

        let mut matched_expected: HashMap<usize, (usize, f64)> = HashMap::new();
        let mut used_played = vec![false; self.played.len()];

        for (e_idx, p_idx, _abs_err, signed_err) in candidates {
            if matched_expected.contains_key(&e_idx) || used_played[p_idx] {
                continue;
            }
            matched_expected.insert(e_idx, (p_idx, signed_err));
            used_played[p_idx] = true;
        }

        // Step 3: Collect unwanted/extra strikes with aligned beat & measure positions
        let safe_ms_per_beat = (self.ms_per_beat * tempo_scale).max(1.0);
        let mut extra_note_events: Vec<ExtraNoteEvent> = Vec::new();
        for (p_idx, strike) in self.played.iter().enumerate() {
            if used_played[p_idx] {
                continue;
            }
            let beat_pos = ((strike.timestamp_ms - offset_ms) / safe_ms_per_beat).max(0.0);
            let measure_index = self.estimate_measure_for_beat(beat_pos);
            extra_note_events.push(ExtraNoteEvent {
                midi_pitch: strike.midi_pitch,
                timestamp_ms: round1(strike.timestamp_ms),
                beat_position: round1(beat_pos),
                measure_index,
            });
        }

        // Step 4: Classify each expected note and flag held notes disrupted by unwanted re-strikes
        let mut note_outcomes = Vec::with_capacity(total_expected);
        let mut correct_notes = 0_u32;
        let mut timing_off_notes = 0_u32;
        let mut missed_notes = 0_u32;
        let mut rhythm_sum = 0.0_f64;
        // Track which extra_note_events already downgraded a held note so we don't double-penalize them
        let mut extra_counted_as_restrike = vec![false; extra_note_events.len()];

        for (e_idx, expected) in self.score.strike_notes.iter().enumerate() {
            if let Some((p_idx, err_ms)) = matched_expected.get(&e_idx) {
                let abs_err = err_ms.abs();
                // Check if user hammered extra strikes of this same pitch while it should have stayed held
                let mut held_restrikes = 0_usize;
                if expected.duration_beats >= 1.5 {
                    let span_start = expected.onset_beats + 0.30;
                    let span_end = expected.onset_beats + expected.duration_beats - 0.12;
                    for (ev_idx, ev) in extra_note_events.iter().enumerate() {
                        if ev.midi_pitch == expected.midi_pitch
                            && ev.beat_position >= span_start
                            && ev.beat_position <= span_end
                        {
                            held_restrikes += 1;
                            extra_counted_as_restrike[ev_idx] = true;
                        }
                    }
                }

                let grade = if held_restrikes >= 2 {
                    // Repeated unwanted strikes during a held note (e.g., playing 4 C's in a C whole note)
                    missed_notes += 1;
                    NoteGrade::Missed
                } else if held_restrikes == 1 {
                    timing_off_notes += 1;
                    rhythm_sum += 0.5;
                    NoteGrade::TimingOff
                } else if abs_err <= good_win {
                    correct_notes += 1;
                    rhythm_sum += 1.0;
                    NoteGrade::Correct
                } else {
                    timing_off_notes += 1;
                    // Smooth linear decay from 1.0 -> 0.4 across the TimingOff band
                    let span = (max_win - good_win).max(1.0);
                    let ratio = ((abs_err - good_win) / span).clamp(0.0, 1.0);
                    rhythm_sum += 1.0 - 0.6 * ratio;
                    NoteGrade::TimingOff
                };
                note_outcomes.push(NoteOutcome {
                    note_id: expected.note_id.clone(),
                    grade,
                    timing_error_ms: Some(round1(*err_ms)),
                    played_pitch: Some(self.played[*p_idx].midi_pitch),
                });
            } else {
                missed_notes += 1;
                note_outcomes.push(NoteOutcome {
                    note_id: expected.note_id.clone(),
                    grade: NoteGrade::Missed,
                    timing_error_ms: None,
                    played_pitch: None,
                });
            }
        }

        let extra_notes = extra_note_events.len() as u32;
        let stray_extra = extra_counted_as_restrike.iter().filter(|&&c| !c).count() as f64;
        let matched_pitches = (correct_notes + timing_off_notes) as f64;
        // Moderate extra-note penalty so 1-2 brushed keys don't tank ELO, while held-note re-strikes
        // (already penalized above via TimingOff/Missed) aren't double-counted and key-mashing still drops score.
        let pitch_accuracy =
            (matched_pitches / (total_expected as f64 + 0.35 * stray_extra)).clamp(0.0, 1.0);
        let rhythm_accuracy =
            (rhythm_sum / (total_expected as f64 + 0.20 * stray_extra)).clamp(0.0, 1.0);
        let composite_score = (0.65 * pitch_accuracy + 0.35 * rhythm_accuracy).clamp(0.0, 1.0);

        EvaluationSummary {
            note_outcomes,
            pitch_accuracy: round4(pitch_accuracy),
            rhythm_accuracy: round4(rhythm_accuracy),
            composite_score: round4(composite_score),
            correct_notes,
            timing_off_notes,
            missed_notes,
            extra_notes,
            extra_note_events,
        }
    }

    fn estimate_measure_for_beat(&self, beat_pos: f64) -> u16 {
        let mut best_measure = 0_u16;
        for note in &self.score.strike_notes {
            if note.onset_beats <= beat_pos + 0.15 {
                best_measure = note.measure_index;
            } else {
                break;
            }
        }
        best_measure
    }

    /// Estimate (tempo_scale, offset_ms) using robust anchor matching across the excerpt.
    fn estimate_alignment_curve(&self) -> (f64, f64) {
        if self.played.len() < 3 || self.score.strike_notes.len() < 3 {
            return (1.0, 0.0);
        }

        // First collect rough initial pairs within a wider search window to detect uniform drift
        let wide_win = (self.ms_per_beat * 1.4).max(800.0);
        let mut pairs: Vec<(f64, f64)> = Vec::new();
        let mut used_p = vec![false; self.played.len()];

        // Allow moderate scale search only when continuous metronome is OFF
        let scale_grid: &[f64] = if self.continuous_metronome {
            &[0.96, 1.0, 1.04]
        } else {
            &[0.86, 0.90, 0.94, 0.98, 1.0, 1.02, 1.06, 1.10, 1.14]
        };

        let mut best_scale = 1.0;
        let mut best_offset = 0.0;
        let mut best_inliers = 0_usize;
        let mut best_err_sum = f64::INFINITY;
        let good_win = self.good_window_ms();

        for &scale in scale_grid {
            let mut offsets = Vec::new();
            for expected in &self.score.strike_notes {
                let t_exp = self.expected_ms(expected.onset_beats) * scale;
                let mut closest_diff: Option<f64> = None;
                for strike in &self.played {
                    if strike.midi_pitch != expected.midi_pitch {
                        continue;
                    }
                    let diff = strike.timestamp_ms - t_exp;
                    if diff.abs() <= wide_win {
                        let better = match closest_diff {
                            None => true,
                            Some(prev) => diff.abs() < prev.abs(),
                        };
                        if better {
                            closest_diff = Some(diff);
                        }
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

            // Slight preference for scale=1.0 on ties
            let tie_penalty = (scale - 1.0).abs() * 15.0;
            let adjusted_err = err_sum + tie_penalty;
            if inliers > best_inliers || (inliers == best_inliers && adjusted_err < best_err_sum) {
                best_inliers = inliers;
                best_err_sum = adjusted_err;
                best_scale = scale;
                best_offset = median_offset;
            }
        }

        // Refine offset with matched pairs at best_scale
        for expected in &self.score.strike_notes {
            let t_exp = self.expected_ms(expected.onset_beats) * best_scale + best_offset;
            let mut best_p: Option<(usize, f64)> = None;
            for (p_idx, strike) in self.played.iter().enumerate() {
                if used_p[p_idx] || strike.midi_pitch != expected.midi_pitch {
                    continue;
                }
                let diff = (strike.timestamp_ms - t_exp).abs();
                if diff <= good_win * 1.5 && best_p.map(|(_, d)| diff < d).unwrap_or(true) {
                    best_p = Some((p_idx, diff));
                }
            }
            if let Some((p_idx, _)) = best_p {
                used_p[p_idx] = true;
                pairs.push((
                    self.expected_ms(expected.onset_beats) * best_scale,
                    self.played[p_idx].timestamp_ms,
                ));
            }
        }

        if pairs.len() >= 3 {
            let mut diffs: Vec<f64> = pairs.iter().map(|(e, p)| p - e).collect();
            diffs.sort_by(f64::total_cmp);
            let refined_offset = diffs[diffs.len() / 2].clamp(-350.0, 350.0);
            (best_scale, refined_offset)
        } else {
            (1.0, 0.0)
        }
    }

    fn advance_step_to_beat(&mut self, beat: f64) {
        while self.current_step_index + 1 < self.score.chords.len()
            && self.score.chords[self.current_step_index].onset_beats <= beat
        {
            self.current_step_index += 1;
        }
    }

    fn empty_delta(&self, wrong_pitch_flash: Option<u8>) -> LiveFeedbackDelta {
        LiveFeedbackDelta {
            newly_graded: Vec::new(),
            cursor_step_index: self.current_step_index,
            total_steps: self.score.chords.len(),
            wrong_pitch_flash,
            completed: false,
        }
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

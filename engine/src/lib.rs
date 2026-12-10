pub mod evaluator;
pub mod midi;
pub mod rating;
pub mod score;
pub mod selector;
pub mod types;

use evaluator::chord_reading::ChordReadingEvaluator;
use evaluator::tempo_guided::TempoGuidedEvaluator;
use evaluator::wait_mode::WaitModeEvaluator;
use rating::glicko2::{map_rating_to_grade_band, update_glicko2};
use rating::skills::update_skill_stats;
use score::NormalizedScore;
use tsify::{Ts, Tsify};
use types::{
    ChordReadingConfig, ChordReadingResult, DecodeMidiResult, EngineInfo, ExcerptScore,
    FinishRequest, GradeDisplay, LeadSheetScore, LiveFeedbackDelta, MidiInputEvent,
    SelectionDecision, SelectionRequest, SessionConfig, SessionMode, SessionResult, SkillStat,
    UserProfile,
};
use wasm_bindgen::prelude::*;

pub const CORPUS_SCHEMA_VERSION: u32 = 1;

/// Pure Rust implementation of engine metadata lookup.
pub fn get_engine_info() -> EngineInfo {
    EngineInfo {
        name: "sightread-engine".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        corpus_schema_version: CORPUS_SCHEMA_VERSION,
    }
}

/// WASM entrypoint returning core engine metadata.
#[wasm_bindgen]
pub fn engine_info() -> Result<Ts<EngineInfo>, JsError> {
    Ok(get_engine_info().into_ts()?)
}

/// WASM entrypoint mapping a continuous Glicko-2 rating to Grade 1-8.
#[wasm_bindgen]
pub fn rating_to_grade_band(rating: f64) -> Result<Ts<GradeDisplay>, JsError> {
    Ok(map_rating_to_grade_band(rating).into_ts()?)
}

/// WASM entrypoint decoding raw MIDI 1.0 bytes into normalized events.
#[wasm_bindgen]
pub fn decode_midi_bytes(bytes: &[u8], timestamp_ms: f64) -> Result<Ts<DecodeMidiResult>, JsError> {
    let events = midi::decode_midi_bytes(bytes, timestamp_ms);
    Ok(DecodeMidiResult { events }.into_ts()?)
}

/// WASM entrypoint decoding standard BLE-MIDI 1.0 GATT notification payloads.
#[wasm_bindgen]
pub fn decode_ble_midi_packet(
    bytes: &[u8],
    timestamp_ms: f64,
) -> Result<Ts<DecodeMidiResult>, JsError> {
    let events = midi::decode_ble_midi_packet(bytes, timestamp_ms);
    Ok(DecodeMidiResult { events }.into_ts()?)
}

/// WASM entrypoint choosing the next unseen sight-reading excerpt.
#[wasm_bindgen]
pub fn select_next_excerpt(req: Ts<SelectionRequest>) -> Result<Ts<SelectionDecision>, JsError> {
    let req = req.to_rust()?;
    let decision =
        selector::select_next_excerpt(&req.profile, &req.skills, &req.candidates, &req.config)
            .map_err(|e| JsError::new(&e))?;
    Ok(decision.into_ts()?)
}

enum ActiveEvaluator {
    Tempo(TempoGuidedEvaluator),
    Wait(WaitModeEvaluator),
}

/// Stateful practice session engine exposed cleanly across the WASM boundary.
#[wasm_bindgen]
pub struct PracticeSession {
    score: NormalizedScore,
    mode: SessionMode,
    evaluator: ActiveEvaluator,
}

impl PracticeSession {
    /// Pure Rust constructor for unit & integration tests.
    pub fn from_rust(excerpt: ExcerptScore, config: SessionConfig) -> Self {
        let score = NormalizedScore::from_excerpt(excerpt);
        let evaluator = match config.mode {
            SessionMode::UnratedWait => {
                ActiveEvaluator::Wait(WaitModeEvaluator::new(score.clone()))
            }
            SessionMode::RatedTempo | SessionMode::UnratedTempo => {
                ActiveEvaluator::Tempo(TempoGuidedEvaluator::new(
                    score.clone(),
                    config.bpm,
                    config.live_coloring,
                    config.continuous_metronome,
                ))
            }
        };
        Self {
            score,
            mode: config.mode,
            evaluator,
        }
    }

    pub fn push_midi_rust(&mut self, event: MidiInputEvent) -> LiveFeedbackDelta {
        match &mut self.evaluator {
            ActiveEvaluator::Tempo(ev) => ev.push_midi(event),
            ActiveEvaluator::Wait(ev) => ev.push_midi(event),
        }
    }

    pub fn tick_rust(&mut self, current_ms: f64) -> LiveFeedbackDelta {
        match &mut self.evaluator {
            ActiveEvaluator::Tempo(ev) => ev.tick(current_ms),
            ActiveEvaluator::Wait(_) => LiveFeedbackDelta {
                newly_graded: Vec::new(),
                cursor_step_index: 0,
                total_steps: self.score.chords.len(),
                wrong_pitch_flash: None,
                completed: false,
            },
        }
    }

    pub fn finish_rust(&self, profile: &UserProfile, skills: &[SkillStat]) -> SessionResult {
        let summary = match &self.evaluator {
            ActiveEvaluator::Tempo(ev) => ev.finish(),
            ActiveEvaluator::Wait(ev) => ev.finish(),
        };

        let (updated_profile, updated_skills) = if self.mode == SessionMode::RatedTempo {
            let next_profile = update_glicko2(
                profile,
                self.score.difficulty_rating,
                summary.composite_score,
            );
            let next_skills = update_skill_stats(
                skills,
                &self.score,
                &summary.note_outcomes,
                summary.composite_score,
            );
            (next_profile, next_skills)
        } else {
            (profile.clone(), skills.to_vec())
        };

        let grade_display = map_rating_to_grade_band(updated_profile.rating);

        SessionResult {
            excerpt_id: self.score.excerpt_id.clone(),
            mode: self.mode,
            note_outcomes: summary.note_outcomes,
            pitch_accuracy: summary.pitch_accuracy,
            rhythm_accuracy: summary.rhythm_accuracy,
            composite_score: summary.composite_score,
            correct_notes: summary.correct_notes,
            timing_off_notes: summary.timing_off_notes,
            missed_notes: summary.missed_notes,
            extra_notes: summary.extra_notes,
            extra_note_events: summary.extra_note_events,
            rating_before: profile.rating,
            rating_after: updated_profile.rating,
            updated_profile,
            updated_skills,
            grade_display,
        }
    }
}

#[wasm_bindgen]
impl PracticeSession {
    #[wasm_bindgen(constructor)]
    pub fn new(
        excerpt: Ts<ExcerptScore>,
        config: Ts<SessionConfig>,
    ) -> Result<PracticeSession, JsError> {
        Ok(Self::from_rust(excerpt.to_rust()?, config.to_rust()?))
    }

    pub fn push_midi(
        &mut self,
        event: Ts<MidiInputEvent>,
    ) -> Result<Ts<LiveFeedbackDelta>, JsError> {
        Ok(self.push_midi_rust(event.to_rust()?).into_ts()?)
    }

    pub fn tick(&mut self, current_ms: f64) -> Result<Ts<LiveFeedbackDelta>, JsError> {
        Ok(self.tick_rust(current_ms).into_ts()?)
    }

    pub fn finish(&self, req: Ts<FinishRequest>) -> Result<Ts<SessionResult>, JsError> {
        let req = req.to_rust()?;
        Ok(self.finish_rust(&req.profile, &req.skills).into_ts()?)
    }
}

/// Stateful Fake Book / Chord Reading session (completely independent of Sight-Reading Glicko-2).
#[wasm_bindgen]
pub struct ChordReadingSession {
    evaluator: ChordReadingEvaluator,
}

impl ChordReadingSession {
    pub fn from_rust(score: LeadSheetScore, config: ChordReadingConfig) -> Self {
        Self {
            evaluator: ChordReadingEvaluator::new(score, config),
        }
    }

    pub fn push_midi_rust(&mut self, event: MidiInputEvent) -> LiveFeedbackDelta {
        self.evaluator.push_midi(event)
    }

    pub fn tick_rust(&mut self, current_ms: f64) -> LiveFeedbackDelta {
        self.evaluator.tick(current_ms)
    }

    pub fn finish_rust(&self) -> ChordReadingResult {
        self.evaluator.finish()
    }
}

#[wasm_bindgen]
impl ChordReadingSession {
    #[wasm_bindgen(constructor)]
    pub fn new(
        score: Ts<LeadSheetScore>,
        config: Ts<ChordReadingConfig>,
    ) -> Result<ChordReadingSession, JsError> {
        Ok(Self::from_rust(score.to_rust()?, config.to_rust()?))
    }

    pub fn push_midi(
        &mut self,
        event: Ts<MidiInputEvent>,
    ) -> Result<Ts<LiveFeedbackDelta>, JsError> {
        Ok(self.push_midi_rust(event.to_rust()?).into_ts()?)
    }

    pub fn tick(&mut self, current_ms: f64) -> Result<Ts<LiveFeedbackDelta>, JsError> {
        Ok(self.tick_rust(current_ms).into_ts()?)
    }

    pub fn finish(&self) -> Result<Ts<ChordReadingResult>, JsError> {
        Ok(self.finish_rust().into_ts()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_engine_info() {
        let info = get_engine_info();
        assert_eq!(info.name, "sightread-engine");
        assert_eq!(info.corpus_schema_version, CORPUS_SCHEMA_VERSION);
        assert!(!info.version.is_empty());
    }

    #[test]
    fn maps_rating_to_expected_grade_bands() {
        assert_eq!(map_rating_to_grade_band(550.0).band, 1);
        assert_eq!(map_rating_to_grade_band(699.9).band, 1);
        assert_eq!(map_rating_to_grade_band(700.0).band, 2);
        assert_eq!(map_rating_to_grade_band(1000.0).band, 3);
        assert_eq!(map_rating_to_grade_band(1250.0).band, 4);
        assert_eq!(map_rating_to_grade_band(1499.0).band, 5);
        assert_eq!(map_rating_to_grade_band(1600.0).band, 6);
        assert_eq!(map_rating_to_grade_band(1950.0).band, 7);
        assert_eq!(map_rating_to_grade_band(2000.0).band, 8);
        assert_eq!(map_rating_to_grade_band(2300.0).label, "Grade 8+");
    }
}

use serde::{Deserialize, Serialize};
use tsify::Tsify;

/// Metadata reported by the Rust WASM engine for health checks and schema compatibility.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Tsify)]
pub struct EngineInfo {
    pub name: String,
    pub version: String,
    pub corpus_schema_version: u32,
}

/// Human-readable Grade 1-8 band mapped from a continuous Glicko-2 sight-reading rating.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct GradeDisplay {
    pub band: u8,
    pub label: String,
    pub rating: f64,
}

/// Canonical expected note event generated offline by pipeline/ and stored in corpus.db.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct ExpectedNote {
    pub note_id: String,
    pub measure_index: u16,
    pub staff: u8,
    pub midi_pitch: u8,
    pub onset_beats: f64,
    pub duration_beats: f64,
    pub is_tied_continuation: bool,
    pub skill_tags: Vec<String>,
}

/// Complete excerpt payload passed into PracticeSession::new.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct ExcerptScore {
    pub excerpt_id: String,
    pub difficulty_rating: f64,
    pub suggested_bpm: u16,
    pub skill_tags: Vec<String>,
    pub notes: Vec<ExpectedNote>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "snake_case")]
pub enum MidiKind {
    NoteOn,
    NoteOff,
    SustainPedal,
}

/// Normalized MIDI event delivered from CoreMIDI, Web MIDI, or the Windows Mock Simulator.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct MidiInputEvent {
    pub kind: MidiKind,
    pub midi_pitch: u8,
    pub velocity: u8,
    /// Milliseconds relative to beat 0 (the downbeat immediately after count-in).
    pub timestamp_ms: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "snake_case")]
pub enum SessionMode {
    RatedTempo,
    UnratedTempo,
    UnratedWait,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct SessionConfig {
    pub mode: SessionMode,
    pub bpm: f64,
    pub live_coloring: bool,
    pub continuous_metronome: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "snake_case")]
pub enum NoteGrade {
    Correct,
    TimingOff,
    Missed,
    WrongPitch,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct NoteOutcome {
    pub note_id: String,
    pub grade: NoteGrade,
    pub timing_error_ms: Option<f64>,
    pub played_pitch: Option<u8>,
}

/// Incremental feedback emitted during play (for live coloring or Wait Mode).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct LiveFeedbackDelta {
    pub newly_graded: Vec<NoteOutcome>,
    pub cursor_step_index: usize,
    pub total_steps: usize,
    pub wrong_pitch_flash: Option<u8>,
    pub completed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct UserProfile {
    pub rating: f64,
    pub rating_rd: f64,
    pub rating_vol: f64,
    pub attempts_count: u32,
}

impl Default for UserProfile {
    fn default() -> Self {
        Self {
            rating: 1000.0,
            rating_rd: 350.0,
            rating_vol: 0.06,
            attempts_count: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct SkillStat {
    pub skill_tag: String,
    pub ema_accuracy: f64,
    pub sample_count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct ExtraNoteEvent {
    pub midi_pitch: u8,
    pub timestamp_ms: f64,
    pub beat_position: f64,
    pub measure_index: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct SessionResult {
    pub excerpt_id: String,
    pub mode: SessionMode,
    pub note_outcomes: Vec<NoteOutcome>,
    pub pitch_accuracy: f64,
    pub rhythm_accuracy: f64,
    pub composite_score: f64,
    pub correct_notes: u32,
    pub timing_off_notes: u32,
    pub missed_notes: u32,
    pub extra_notes: u32,
    #[serde(default)]
    pub extra_note_events: Vec<ExtraNoteEvent>,
    pub rating_before: f64,
    pub rating_after: f64,
    pub updated_profile: UserProfile,
    pub updated_skills: Vec<SkillStat>,
    pub grade_display: GradeDisplay,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct ExcerptCandidate {
    pub excerpt_id: String,
    pub work_id: String,
    pub composer: String,
    pub key_fifths: i8,
    pub difficulty_rating: f64,
    pub skill_tags: Vec<String>,
    /// Epoch ms when last played, or None if strictly unseen.
    pub last_played_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct SelectionConfig {
    pub target_weaknesses: bool,
    pub recent_work_ids: Vec<String>,
    pub recent_composers: Vec<String>,
    pub recent_key_fifths: Vec<i8>,
    /// Recent hand modes (most recent first): "rh_only", "lh_only", or "two_hands".
    #[serde(default)]
    pub recent_hand_modes: Vec<String>,
    /// Deterministic PRNG seed supplied by caller (keeps engine 100% pure).
    pub random_seed: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct SelectionDecision {
    pub selected_excerpt_id: String,
    pub used_fallback_seen: bool,
    pub score: f64,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct DecodeMidiResult {
    pub events: Vec<MidiInputEvent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct SelectionRequest {
    pub profile: UserProfile,
    pub skills: Vec<SkillStat>,
    pub candidates: Vec<ExcerptCandidate>,
    pub config: SelectionConfig,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct FinishRequest {
    pub profile: UserProfile,
    pub skills: Vec<SkillStat>,
}

/// Expected chord symbol span for Fake Book / Chord Reading mode.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct ExpectedChordSpan {
    pub chord_id: String,
    pub symbol: String,
    pub measure_index: u16,
    pub onset_beats: f64,
    pub duration_beats: f64,
    pub root_pc: u8,
    pub bass_pc: u8,
    pub chord_pcs: Vec<u8>,
}

/// Complete Lead Sheet payload passed into ChordReadingSession::new.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct LeadSheetScore {
    pub lead_sheet_id: String,
    pub suggested_bpm: u16,
    #[serde(default)]
    pub transpose_semitones: i8,
    pub melody_notes: Vec<ExpectedNote>,
    pub chords: Vec<ExpectedChordSpan>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct ChordReadingConfig {
    pub bpm: f64,
    pub live_coloring: bool,
    pub continuous_metronome: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "snake_case")]
pub enum ChordGrade {
    Correct,
    Partial,
    Missed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct ChordOutcome {
    pub chord_id: String,
    pub symbol: String,
    pub grade: ChordGrade,
    pub matched_pcs: Vec<u8>,
    pub clash_count: u32,
    pub chord_pcs: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Tsify)]
pub struct ChordReadingResult {
    pub lead_sheet_id: String,
    pub melody_accuracy: f64,
    pub chord_accuracy: f64,
    pub composite_score: f64,
    pub correct_chords: u32,
    pub partial_chords: u32,
    pub missed_chords: u32,
    pub correct_melody_notes: u32,
    pub timing_off_melody_notes: u32,
    pub missed_melody_notes: u32,
    pub melody_outcomes: Vec<NoteOutcome>,
    pub chord_outcomes: Vec<ChordOutcome>,
}

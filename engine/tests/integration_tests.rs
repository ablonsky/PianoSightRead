use sightread_engine::selector::select_next_excerpt;
use sightread_engine::types::{
    ExcerptCandidate, ExcerptScore, ExpectedNote, MidiInputEvent, MidiKind, NoteGrade,
    SelectionConfig, SessionConfig, SessionMode, SkillStat, UserProfile,
};
use sightread_engine::PracticeSession;

fn sample_score() -> ExcerptScore {
    // 2-bar C-major RH+LH excerpt at 120 BPM (500ms per beat)
    let notes = vec![
        ExpectedNote {
            note_id: "m0_s1_b0_p60".into(),
            measure_index: 0,
            staff: 1,
            midi_pitch: 60,
            onset_beats: 0.0,
            duration_beats: 1.0,
            is_tied_continuation: false,
            skill_tags: vec![],
        },
        ExpectedNote {
            note_id: "m0_s2_b0_p48".into(),
            measure_index: 0,
            staff: 2,
            midi_pitch: 48,
            onset_beats: 0.0,
            duration_beats: 2.0,
            is_tied_continuation: false,
            skill_tags: vec!["lh_density".into()],
        },
        ExpectedNote {
            note_id: "m0_s1_b480_p64".into(),
            measure_index: 0,
            staff: 1,
            midi_pitch: 64,
            onset_beats: 1.0,
            duration_beats: 1.0,
            is_tied_continuation: false,
            skill_tags: vec![],
        },
        ExpectedNote {
            note_id: "m0_s1_b960_p67".into(),
            measure_index: 0,
            staff: 1,
            midi_pitch: 67,
            onset_beats: 2.0,
            duration_beats: 1.0,
            is_tied_continuation: false,
            skill_tags: vec![],
        },
        ExpectedNote {
            note_id: "m0_s1_b1440_p72".into(),
            measure_index: 0,
            staff: 1,
            midi_pitch: 72,
            onset_beats: 3.0,
            duration_beats: 1.0,
            is_tied_continuation: false,
            skill_tags: vec![],
        },
        // Tied continuation note should never be penalized
        ExpectedNote {
            note_id: "m1_s1_b0_p72".into(),
            measure_index: 1,
            staff: 1,
            midi_pitch: 72,
            onset_beats: 4.0,
            duration_beats: 1.0,
            is_tied_continuation: true,
            skill_tags: vec![],
        },
        ExpectedNote {
            note_id: "m1_s1_b480_p67".into(),
            measure_index: 1,
            staff: 1,
            midi_pitch: 67,
            onset_beats: 5.0,
            duration_beats: 1.0,
            is_tied_continuation: false,
            skill_tags: vec![],
        },
        ExpectedNote {
            note_id: "m1_s2_b480_p55".into(),
            measure_index: 1,
            staff: 2,
            midi_pitch: 55,
            onset_beats: 5.0,
            duration_beats: 1.0,
            is_tied_continuation: false,
            skill_tags: vec!["lh_density".into()],
        },
    ];

    ExcerptScore {
        excerpt_id: "test_c_major".into(),
        difficulty_rating: 1000.0,
        suggested_bpm: 120,
        skill_tags: vec!["fundamentals".into(), "lh_density".into()],
        notes,
    }
}

fn note_on(pitch: u8, ms: f64) -> MidiInputEvent {
    MidiInputEvent {
        kind: MidiKind::NoteOn,
        midi_pitch: pitch,
        velocity: 80,
        timestamp_ms: ms,
    }
}

#[test]
fn perfect_play_with_slight_chord_roll_scores_100_and_raises_rating() {
    let mut session = PracticeSession::from_rust(
        sample_score(),
        SessionConfig {
            mode: SessionMode::RatedTempo,
            bpm: 120.0,
            live_coloring: false,
            continuous_metronome: false,
        },
    );

    // 120 BPM = 500ms/beat; slight natural 25ms chord roll on bar 1 & bar 2
    for ev in [
        note_on(48, 0.0),
        note_on(60, 25.0),
        note_on(64, 505.0),
        note_on(67, 1010.0),
        note_on(72, 1495.0),
        note_on(55, 2500.0),
        note_on(67, 2520.0),
    ] {
        session.push_midi_rust(ev);
    }

    let profile = UserProfile::default();
    let result = session.finish_rust(&profile, &[]);

    assert_eq!(result.correct_notes, 7);
    assert_eq!(result.missed_notes, 0);
    assert_eq!(result.extra_notes, 0);
    assert!((result.composite_score - 1.0).abs() < 1e-6);
    assert!(result.rating_after > result.rating_before);
    assert_eq!(result.updated_profile.attempts_count, 1);
    assert!(!result.updated_skills.is_empty());
}

#[test]
fn gentle_rubato_drift_without_metronome_is_forgiven() {
    let mut session = PracticeSession::from_rust(
        sample_score(),
        SessionConfig {
            mode: SessionMode::RatedTempo,
            bpm: 120.0,
            live_coloring: false,
            continuous_metronome: false,
        },
    );

    // Player plays ~10% slower than count-in (550ms/beat instead of 500ms/beat)
    for ev in [
        note_on(48, 20.0),
        note_on(60, 30.0),
        note_on(64, 570.0),
        note_on(67, 1120.0),
        note_on(72, 1670.0),
        note_on(55, 2770.0),
        note_on(67, 2780.0),
    ] {
        session.push_midi_rust(ev);
    }

    let result = session.finish_rust(&UserProfile::default(), &[]);
    assert_eq!(result.missed_notes, 0);
    assert!(
        result.composite_score >= 0.92,
        "expected gentle 10% rubato to be forgiven, got {}",
        result.composite_score
    );
}

#[test]
fn missed_note_and_extra_wrong_note_do_not_cascade_fail_later_notes() {
    let mut session = PracticeSession::from_rust(
        sample_score(),
        SessionConfig {
            mode: SessionMode::RatedTempo,
            bpm: 120.0,
            live_coloring: true,
            continuous_metronome: true,
        },
    );

    // Miss E4 (64) at beat 1 and hit wrong F#4 (66) instead, then recover cleanly
    for ev in [
        note_on(48, 0.0),
        note_on(60, 10.0),
        note_on(66, 510.0), // wrong pitch
        note_on(67, 1005.0),
        note_on(72, 1500.0),
        note_on(55, 2500.0),
        note_on(67, 2510.0),
    ] {
        session.push_midi_rust(ev);
    }

    let result = session.finish_rust(&UserProfile::default(), &[]);
    assert_eq!(result.correct_notes, 6);
    assert_eq!(result.missed_notes, 1);
    assert_eq!(result.extra_notes, 1);

    let missed = result
        .note_outcomes
        .iter()
        .find(|o| o.note_id == "m0_s1_b480_p64")
        .unwrap();
    assert_eq!(missed.grade, NoteGrade::Missed);
}

#[test]
fn wait_mode_advances_only_on_correct_chord_and_never_changes_rating() {
    let mut session = PracticeSession::from_rust(
        sample_score(),
        SessionConfig {
            mode: SessionMode::UnratedWait,
            bpm: 120.0,
            live_coloring: true,
            continuous_metronome: false,
        },
    );

    // Step 0 requires both 48 and 60
    let d1 = session.push_midi_rust(note_on(61, 100.0)); // wrong note
    assert_eq!(d1.cursor_step_index, 0);
    assert_eq!(d1.wrong_pitch_flash, Some(61));

    let d2 = session.push_midi_rust(note_on(48, 200.0));
    assert_eq!(d2.cursor_step_index, 0); // still waiting for 60

    let d3 = session.push_midi_rust(note_on(60, 300.0));
    assert_eq!(d3.cursor_step_index, 1); // advanced!

    // Finish remaining steps
    session.push_midi_rust(note_on(64, 400.0));
    session.push_midi_rust(note_on(67, 500.0));
    session.push_midi_rust(note_on(72, 600.0));
    session.push_midi_rust(note_on(55, 700.0));
    let done = session.push_midi_rust(note_on(67, 800.0));
    assert!(done.completed);

    let profile = UserProfile {
        rating: 1150.0,
        rating_rd: 90.0,
        rating_vol: 0.06,
        attempts_count: 10,
    };
    let result = session.finish_rust(&profile, &[]);
    assert_eq!(result.rating_before, 1150.0);
    assert_eq!(result.rating_after, 1150.0);
    assert_eq!(result.updated_profile.attempts_count, 10);
}

#[test]
fn selector_prefers_unseen_and_biases_toward_weak_skills() {
    let profile = UserProfile {
        rating: 1000.0,
        rating_rd: 80.0,
        rating_vol: 0.06,
        attempts_count: 10,
    };
    let skills = vec![SkillStat {
        skill_tag: "flat_keys".into(),
        ema_accuracy: 0.55,
        sample_count: 5,
    }];
    let candidates = vec![
        ExcerptCandidate {
            excerpt_id: "seen_exact".into(),
            work_id: "w1".into(),
            composer: "Bach".into(),
            key_fifths: 0,
            difficulty_rating: 1000.0,
            skill_tags: vec!["fundamentals".into()],
            last_played_ms: Some(1_000.0),
        },
        ExcerptCandidate {
            excerpt_id: "unseen_flat_weakness".into(),
            work_id: "w2".into(),
            composer: "Mozart".into(),
            key_fifths: -3,
            difficulty_rating: 1015.0,
            skill_tags: vec!["flat_keys".into()],
            last_played_ms: None,
        },
        ExcerptCandidate {
            excerpt_id: "unseen_far_away".into(),
            work_id: "w3".into(),
            composer: "Chopin".into(),
            key_fifths: 4,
            difficulty_rating: 1950.0,
            skill_tags: vec!["sharp_keys".into()],
            last_played_ms: None,
        },
    ];

    let decision = select_next_excerpt(
        &profile,
        &skills,
        &candidates,
        &SelectionConfig {
            target_weaknesses: true,
            recent_work_ids: vec![],
            recent_composers: vec![],
            recent_key_fifths: vec![],
            recent_hand_modes: vec![],
            random_seed: 42,
        },
    )
    .unwrap();

    assert_eq!(decision.selected_excerpt_id, "unseen_flat_weakness");
    assert!(!decision.used_fallback_seen);

    // Exhaust unseen pool -> falls back cleanly to seen excerpt
    let all_seen = vec![candidates[0].clone()];
    let fallback = select_next_excerpt(
        &profile,
        &skills,
        &all_seen,
        &SelectionConfig {
            target_weaknesses: false,
            recent_work_ids: vec![],
            recent_composers: vec![],
            recent_key_fifths: vec![],
            recent_hand_modes: vec![],
            random_seed: 42,
        },
    )
    .unwrap();
    assert_eq!(fallback.selected_excerpt_id, "seen_exact");
    assert!(fallback.used_fallback_seen);
}

#[test]
fn tempo_session_lets_final_whole_note_measure_play_out_completely() {
    // 2-bar excerpt at 120 BPM (500ms/beat), ending with a 4-beat whole note (beats 4.0..8.0)
    let score = ExcerptScore {
        excerpt_id: "whole_note_ending".into(),
        difficulty_rating: 600.0,
        suggested_bpm: 120,
        skill_tags: vec!["fundamentals".into()],
        notes: vec![
            ExpectedNote {
                note_id: "m0_s1_b0_p60".into(),
                measure_index: 0,
                staff: 1,
                midi_pitch: 60,
                onset_beats: 0.0,
                duration_beats: 4.0,
                is_tied_continuation: false,
                skill_tags: vec![],
            },
            ExpectedNote {
                note_id: "m1_s1_b0_p64".into(),
                measure_index: 1,
                staff: 1,
                midi_pitch: 64,
                onset_beats: 4.0,
                duration_beats: 4.0,
                is_tied_continuation: false,
                skill_tags: vec![],
            },
        ],
    };

    let mut session = PracticeSession::from_rust(
        score,
        SessionConfig {
            mode: SessionMode::RatedTempo,
            bpm: 120.0,
            live_coloring: false,
            continuous_metronome: false,
        },
    );

    session.push_midi_rust(note_on(60, 0.0));
    session.push_midi_rust(note_on(64, 2000.0)); // Beat 4 downbeat

    // 700ms after hitting the final whole note (beat 5.4): must NOT short-circuit yet!
    assert!(!session.tick_rust(2700.0).completed);
    // Beat 7.5 (3750ms): still holding the final whole note!
    assert!(!session.tick_rust(3750.0).completed);
    // Right after beat 8.0 + small release grace (~4150ms): completes cleanly!
    assert!(session.tick_rust(4250.0).completed);
}

#[test]
fn selector_avoids_chaining_single_hand_pieces_and_alternates_hands() {
    let profile = UserProfile {
        rating: 620.0,
        rating_rd: 95.0,
        rating_vol: 0.06,
        attempts_count: 6,
    };

    let candidates = vec![
        ExcerptCandidate {
            excerpt_id: "rh_study".into(),
            work_id: "w_rh".into(),
            composer: "Folk A".into(),
            key_fifths: 0,
            difficulty_rating: 620.0,
            skill_tags: vec!["rh_only".into(), "fundamentals".into()],
            last_played_ms: None,
        },
        ExcerptCandidate {
            excerpt_id: "lh_study".into(),
            work_id: "w_lh".into(),
            composer: "Folk B".into(),
            key_fifths: 1,
            difficulty_rating: 625.0,
            skill_tags: vec!["lh_only".into(), "fundamentals".into()],
            last_played_ms: None,
        },
        ExcerptCandidate {
            excerpt_id: "two_hand_piece".into(),
            work_id: "w_both".into(),
            composer: "Petzold".into(),
            key_fifths: 1,
            difficulty_rating: 640.0,
            skill_tags: vec!["fundamentals".into()],
            last_played_ms: None,
        },
    ];

    // After two single-hand studies in a row, selector strongly favors a two-hand piece across seeds
    let mut two_hand_picks = 0;
    for seed in 1..=20 {
        let decision = select_next_excerpt(
            &profile,
            &[],
            &candidates,
            &SelectionConfig {
                target_weaknesses: false,
                recent_work_ids: vec![],
                recent_composers: vec![],
                recent_key_fifths: vec![],
                recent_hand_modes: vec!["rh_only".into(), "lh_only".into()],
                random_seed: seed,
            },
        )
        .unwrap();
        if decision.selected_excerpt_id == "two_hand_piece" {
            two_hand_picks += 1;
        }
    }
    assert!(
        two_hand_picks >= 14,
        "expected strong preference for two-hand piece after two 1-hand pieces, got {two_hand_picks}/20"
    );
}

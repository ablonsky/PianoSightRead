use std::collections::HashMap;

use crate::score::NormalizedScore;
use crate::types::{NoteGrade, NoteOutcome, SkillStat};

const EMA_ALPHA: f64 = 0.2;

/// Update per-skill EMA accuracy statistics based on excerpt-level and note-level performance.
pub fn update_skill_stats(
    current: &[SkillStat],
    score: &NormalizedScore,
    outcomes: &[NoteOutcome],
    composite_score: f64,
) -> Vec<SkillStat> {
    let mut map: HashMap<String, SkillStat> = current
        .iter()
        .cloned()
        .map(|s| (s.skill_tag.clone(), s))
        .collect();

    // Index outcome quality per note_id
    let outcome_scores: HashMap<&str, f64> = outcomes
        .iter()
        .map(|o| {
            let val = match o.grade {
                NoteGrade::Correct => 1.0,
                NoteGrade::TimingOff => 0.7,
                NoteGrade::Missed | NoteGrade::WrongPitch => 0.0,
            };
            (o.note_id.as_str(), val)
        })
        .collect();

    // Aggregate per-tag accuracy from notes carrying local tags
    let mut tag_sums: HashMap<String, (f64, u32)> = HashMap::new();
    for note in &score.strike_notes {
        let note_score = outcome_scores
            .get(note.note_id.as_str())
            .copied()
            .unwrap_or(0.0);
        for tag in &note.skill_tags {
            let entry = tag_sums.entry(tag.clone()).or_insert((0.0, 0));
            entry.0 += note_score;
            entry.1 += 1;
        }
    }

    // Ensure all excerpt-level skill tags also get updated using composite score if no note-level sample
    for tag in &score.skill_tags {
        tag_sums.entry(tag.clone()).or_insert((composite_score, 1));
    }

    for (tag, (sum, count)) in tag_sums {
        let observed = (sum / count as f64).clamp(0.0, 1.0);
        map.entry(tag.clone())
            .and_modify(|stat| {
                let updated = if stat.sample_count == 0 {
                    observed
                } else {
                    (1.0 - EMA_ALPHA) * stat.ema_accuracy + EMA_ALPHA * observed
                };
                stat.ema_accuracy = (updated * 1000.0).round() / 1000.0;
                stat.sample_count += 1;
            })
            .or_insert(SkillStat {
                skill_tag: tag,
                ema_accuracy: (observed * 1000.0).round() / 1000.0,
                sample_count: 1,
            });
    }

    let mut out: Vec<SkillStat> = map.into_values().collect();
    out.sort_by(|a, b| a.skill_tag.cmp(&b.skill_tag));
    out
}

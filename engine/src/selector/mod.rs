use std::collections::HashMap;

use crate::types::{ExcerptCandidate, SelectionConfig, SelectionDecision, SkillStat, UserProfile};

const DIFFICULTY_SIGMA: f64 = 125.0;
const WEAKNESS_THRESHOLD: f64 = 0.78;
const MIN_WEAKNESS_SAMPLES: u32 = 3;

/// Select the best next excerpt around the user's sight-reading threshold.
/// Prioritizes strictly unseen excerpts; falls back to least-recently-played if exhausted.
pub fn select_next_excerpt(
    profile: &UserProfile,
    skills: &[SkillStat],
    candidates: &[ExcerptCandidate],
    config: &SelectionConfig,
) -> Result<SelectionDecision, String> {
    if candidates.is_empty() {
        return Err("No excerpt candidates available in corpus".to_string());
    }

    let unseen: Vec<&ExcerptCandidate> = candidates
        .iter()
        .filter(|c| c.last_played_ms.is_none())
        .collect();

    let (pool, used_fallback_seen): (Vec<&ExcerptCandidate>, bool) = if !unseen.is_empty() {
        (unseen, false)
    } else {
        // Fallback when unseen pool is exhausted: prioritize least-recently-played excerpts
        let mut seen: Vec<&ExcerptCandidate> = candidates.iter().collect();
        seen.sort_by(|a, b| {
            a.last_played_ms
                .unwrap_or(0.0)
                .total_cmp(&b.last_played_ms.unwrap_or(0.0))
        });
        let keep = seen.len().clamp(1, 10);
        (seen.into_iter().take(keep).collect(), true)
    };

    let weak_skills: HashMap<&str, f64> = skills
        .iter()
        .filter(|s| s.sample_count >= MIN_WEAKNESS_SAMPLES && s.ema_accuracy < WEAKNESS_THRESHOLD)
        .map(|s| (s.skill_tag.as_str(), WEAKNESS_THRESHOLD - s.ema_accuracy))
        .collect();

    let target_rating = profile.rating + if profile.rating_rd < 120.0 { 20.0 } else { 0.0 };

    let mut scored: Vec<(&ExcerptCandidate, f64, bool)> = pool
        .into_iter()
        .map(|cand| {
            let diff = cand.difficulty_rating - target_rating;
            let proximity = (-0.5 * (diff / DIFFICULTY_SIGMA).powi(2)).exp();

            let mut variety_mult = 1.0_f64;
            if config.recent_work_ids.contains(&cand.work_id) {
                variety_mult *= 0.45;
            }
            if config.recent_composers.contains(&cand.composer) {
                variety_mult *= 0.78;
            }
            if config.recent_key_fifths.contains(&cand.key_fifths) {
                variety_mult *= 0.88;
            }

            // Avoid chaining single-hand exercises back-to-back; encourage alternating RH/LH and mixing in two-hand pieces
            let cand_hand = candidate_hand_mode(&cand.skill_tags);
            if cand_hand != "two_hands" {
                let last_hand = config.recent_hand_modes.first().map(String::as_str);
                let recent_two_single = config.recent_hand_modes.len() >= 2
                    && config.recent_hand_modes[..2]
                        .iter()
                        .all(|m| m == "rh_only" || m == "lh_only");

                if recent_two_single {
                    variety_mult *= 0.15;
                } else if last_hand == Some(cand_hand) {
                    variety_mult *= 0.22;
                } else if matches!(last_hand, Some("rh_only") | Some("lh_only")) {
                    // Alternate hands cleanly (e.g. LH right after RH)
                    variety_mult *= 1.15;
                }
            }

            let mut weakness_boost = 1.0_f64;
            let mut targets_weakness = false;
            if config.target_weaknesses && !weak_skills.is_empty() {
                let deficit_sum: f64 = cand
                    .skill_tags
                    .iter()
                    .filter_map(|tag| weak_skills.get(tag.as_str()))
                    .sum();
                if deficit_sum > 0.0 {
                    weakness_boost += (deficit_sum * 3.0).min(1.5);
                    targets_weakness = true;
                }
            }

            let total_score = (proximity * variety_mult * weakness_boost).max(1e-4);
            (cand, total_score, targets_weakness)
        })
        .collect();

    scored.sort_by(|a, b| b.1.total_cmp(&a.1));

    // Weighted deterministic sample from top 5 candidates so practice stays varied yet calibrated
    let top_k = scored.len().min(5);
    let top_slice = &scored[..top_k];
    let weight_sum: f64 = top_slice.iter().map(|(_, s, _)| *s).sum();

    let unit_rand = splitmix64_unit(config.random_seed);
    let mut threshold = unit_rand * weight_sum;
    let mut chosen = top_slice[0];

    for &entry in top_slice {
        threshold -= entry.1;
        if threshold <= 0.0 {
            chosen = entry;
            break;
        }
    }

    let reason = if used_fallback_seen {
        "Unseen pool exhausted; selected least-recently-played excerpt near rating".to_string()
    } else if chosen.2 {
        "Selected unseen excerpt targeting a weak skill near rating".to_string()
    } else {
        "Selected unseen excerpt calibrated to current sight-reading threshold".to_string()
    };

    Ok(SelectionDecision {
        selected_excerpt_id: chosen.0.excerpt_id.clone(),
        used_fallback_seen,
        score: (chosen.1 * 1000.0).round() / 1000.0,
        reason,
    })
}

fn candidate_hand_mode(skill_tags: &[String]) -> &'static str {
    if skill_tags.iter().any(|t| t == "rh_only") {
        "rh_only"
    } else if skill_tags.iter().any(|t| t == "lh_only") {
        "lh_only"
    } else {
        "two_hands"
    }
}

fn splitmix64_unit(seed: u64) -> f64 {
    let mut z = seed.wrapping_add(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^= z >> 31;
    // Map upper 53 bits into [0.0, 1.0)
    ((z >> 11) as f64) / ((1_u64 << 53) as f64)
}

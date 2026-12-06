use std::f64::consts::PI;

use crate::types::{GradeDisplay, UserProfile};

const GLICKO2_SCALE: f64 = 173.7178;
const SYSTEM_TAU: f64 = 0.5;
const EXCERPT_OPPONENT_RD: f64 = 60.0;
const MIN_RD: f64 = 35.0;
const MAX_RD: f64 = 350.0;
const MIN_RATING: f64 = 400.0;
const MAX_RATING: f64 = 2400.0;

/// Maps a continuous Glicko-2 sight-reading rating onto the Grade 1-8 display scale.
pub fn map_rating_to_grade_band(rating: f64) -> GradeDisplay {
    let (band, label) = if rating < 700.0 {
        (1, "Prep / Grade 1")
    } else if rating < 900.0 {
        (2, "Grade 2")
    } else if rating < 1100.0 {
        (3, "Grade 3")
    } else if rating < 1300.0 {
        (4, "Grade 4")
    } else if rating < 1500.0 {
        (5, "Grade 5")
    } else if rating < 1750.0 {
        (6, "Grade 6")
    } else if rating < 2000.0 {
        (7, "Grade 7")
    } else {
        (8, "Grade 8+")
    };

    GradeDisplay {
        band,
        label: label.to_string(),
        rating,
    }
}

/// Maps continuous sight-reading composite accuracy [0..1] onto a Glicko-2 match outcome s in [0..1],
/// centered at 85% fluency = 0.50 (exact sight-reading threshold).
pub fn composite_score_to_outcome(composite: f64) -> f64 {
    let c = composite.clamp(0.0, 1.0);
    if c >= 0.96 {
        1.0
    } else if c >= 0.85 {
        0.5 + 0.5 * ((c - 0.85) / (0.96 - 0.85))
    } else if c >= 0.55 {
        0.5 * ((c - 0.55) / (0.85 - 0.55))
    } else {
        0.0
    }
}

fn g(phi: f64) -> f64 {
    1.0 / (1.0 + (3.0 * phi * phi) / (PI * PI)).sqrt()
}

fn expected_score(mu: f64, mu_j: f64, phi_j: f64) -> f64 {
    1.0 / (1.0 + (-g(phi_j) * (mu - mu_j)).exp())
}

/// Run one single-match Glicko-2 rating update against an excerpt of difficulty `excerpt_difficulty`.
pub fn update_glicko2(
    profile: &UserProfile,
    excerpt_difficulty: f64,
    composite_score: f64,
) -> UserProfile {
    let mu = (profile.rating - 1500.0) / GLICKO2_SCALE;
    let phi = (profile.rating_rd.clamp(MIN_RD, MAX_RD)) / GLICKO2_SCALE;
    let sigma = profile.rating_vol.clamp(0.01, 0.25);

    let mu_j = (excerpt_difficulty - 1500.0) / GLICKO2_SCALE;
    let phi_j = EXCERPT_OPPONENT_RD / GLICKO2_SCALE;

    let g_j = g(phi_j);
    let e_val = expected_score(mu, mu_j, phi_j);
    let s = composite_score_to_outcome(composite_score);

    // Step 3: Estimated variance v
    let v = 1.0 / (g_j * g_j * e_val * (1.0 - e_val)).max(1e-9);
    // Step 4: Estimated improvement delta
    let delta = v * g_j * (s - e_val);

    // Step 5: New volatility sigma' via Illinois algorithm
    let a = (sigma * sigma).ln();
    let f = |x: f64| -> f64 {
        let ex = x.exp();
        let num1 = ex * (delta * delta - phi * phi - v - ex);
        let den1 = 2.0 * (phi * phi + v + ex).powi(2);
        (num1 / den1) - ((x - a) / (SYSTEM_TAU * SYSTEM_TAU))
    };

    let mut big_a = a;
    let mut big_b = if delta * delta > phi * phi + v {
        (delta * delta - phi * phi - v).ln()
    } else {
        let mut k = 1.0;
        while f(a - k * SYSTEM_TAU) < 0.0 && k < 50.0 {
            k += 1.0;
        }
        a - k * SYSTEM_TAU
    };

    let mut f_a = f(big_a);
    let mut f_b = f(big_b);

    for _ in 0..40 {
        if (big_b - big_a).abs() <= 1e-6 {
            break;
        }
        let big_c = big_a + (big_a - big_b) * f_a / (f_b - f_a);
        let f_c = f(big_c);
        if f_c * f_b <= 0.0 {
            big_a = big_b;
            f_a = f_b;
        } else {
            f_a /= 2.0;
        }
        big_b = big_c;
        f_b = f_c;
    }

    let sigma_prime = (big_a / 2.0).exp().clamp(0.02, 0.2);

    // Step 6 & 7: Updated phi' and mu'
    let phi_star = (phi * phi + sigma_prime * sigma_prime).sqrt();
    let phi_prime = 1.0 / ((1.0 / (phi_star * phi_star)) + (1.0 / v)).sqrt();
    let mu_prime = mu + phi_prime * phi_prime * g_j * (s - e_val);

    let new_rating = (1500.0 + GLICKO2_SCALE * mu_prime).clamp(MIN_RATING, MAX_RATING);
    let new_rd = (GLICKO2_SCALE * phi_prime).clamp(MIN_RD, MAX_RD);

    UserProfile {
        rating: (new_rating * 10.0).round() / 10.0,
        rating_rd: (new_rd * 10.0).round() / 10.0,
        rating_vol: (sigma_prime * 10_000.0).round() / 10_000.0,
        attempts_count: profile.attempts_count + 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outcome_mapping_centers_at_85_percent() {
        assert!((composite_score_to_outcome(0.85) - 0.5).abs() < 1e-6);
        assert_eq!(composite_score_to_outcome(0.98), 1.0);
        assert_eq!(composite_score_to_outcome(0.40), 0.0);
    }

    #[test]
    fn strong_runs_raise_rating_and_shrink_rd() {
        let mut p = UserProfile::default();
        for _ in 0..6 {
            p = update_glicko2(&p, p.rating, 0.97);
        }
        assert!(
            p.rating > 1400.0,
            "expected rapid upward calibration, got {}",
            p.rating
        );
        assert!(
            p.rating_rd < 170.0,
            "expected RD to shrink, got {}",
            p.rating_rd
        );
        assert_eq!(p.attempts_count, 6);
    }

    #[test]
    fn threshold_85_percent_keeps_rating_steady_at_matched_difficulty() {
        let p = UserProfile {
            rating: 1200.0,
            rating_rd: 80.0,
            rating_vol: 0.06,
            attempts_count: 15,
        };
        let next = update_glicko2(&p, 1200.0, 0.85);
        assert!((next.rating - 1200.0).abs() < 1.0);
    }
}

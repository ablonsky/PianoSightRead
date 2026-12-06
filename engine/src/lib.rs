pub mod types;

use tsify::{Ts, Tsify};
use types::{EngineInfo, GradeDisplay};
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

/// Pure Rust mapping from a continuous Glicko-2 sight-reading rating to the Grade 1-8 display scale.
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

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

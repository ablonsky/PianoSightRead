import { useEffect, useState } from 'react';
import {
  getEngineInfo,
  getGradeBand,
  initEngine,
  type EngineInfo,
  type GradeDisplay,
} from './adapters/engine';

const DEFAULT_RATING = 1000;

export function App() {
  const [info, setInfo] = useState<EngineInfo | null>(null);
  const [rating, setRating] = useState<number>(DEFAULT_RATING);
  const [grade, setGrade] = useState<GradeDisplay | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    initEngine()
      .then(() => {
        if (!active) return;
        setInfo(getEngineInfo());
        setGrade(getGradeBand(DEFAULT_RATING));
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, []);

  function handleRatingChange(nextRating: number) {
    setRating(nextRating);
    if (info) {
      setGrade(getGradeBand(nextRating));
    }
  }

  return (
    <main className="shell">
      <header className="header">
        <h1>PianoSightRead</h1>
        <span className="pill" data-testid="engine-status">
          {error
            ? `Engine Error: ${error}`
            : info
              ? `${info.name} v${info.version} · Schema v${info.corpus_schema_version}`
              : 'Loading Rust WASM Engine...'}
        </span>
      </header>

      <section className="card">
        <h2>Milestone 0 · Rust WASM ↔ React Bridge</h2>
        <p className="subtitle">
          Adjust the sight-reading rating below to invoke <code>rating_to_grade_band()</code> live
          in WebAssembly.
        </p>

        <div className="control-row">
          <label htmlFor="rating-slider">
            Glicko-2 Rating: <strong data-testid="rating-value">{rating}</strong>
          </label>
          <input
            id="rating-slider"
            data-testid="rating-slider"
            type="range"
            min={500}
            max={2300}
            step={25}
            value={rating}
            onChange={(e) => handleRatingChange(Number(e.target.value))}
          />
        </div>

        {grade && (
          <div className="grade-output" data-testid="grade-output">
            <span className="grade-band">{grade.label}</span>
            <span className="grade-meta">Band {grade.band} of 8</span>
          </div>
        )}
      </section>
    </main>
  );
}

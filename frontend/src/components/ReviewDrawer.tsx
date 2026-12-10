import type { ExtraNoteEvent, SessionResult } from '../adapters/engine';
import { midiPitchToName, type PreloadedExcerpt } from '../state/usePracticeSession';

export interface ReviewDrawerProps {
  result: SessionResult;
  preloadedNext: PreloadedExcerpt | null;
  onNextExcerpt: () => void;
  onRetryTempoMode: () => void;
  onRetryWaitMode: () => void;
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function summarizeExtraNotesByMeasure(
  events: ExtraNoteEvent[],
): Array<{ measureNumber: number; label: string }> {
  const byMeasure = new Map<number, Map<string, number>>();
  for (const ev of events) {
    const barNum = ev.measure_index + 1;
    let pitchMap = byMeasure.get(barNum);
    if (!pitchMap) {
      pitchMap = new Map<string, number>();
      byMeasure.set(barNum, pitchMap);
    }
    const name = midiPitchToName(ev.midi_pitch);
    pitchMap.set(name, (pitchMap.get(name) ?? 0) + 1);
  }
  return Array.from(byMeasure.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([measureNumber, pitchMap]) => {
      const notes = Array.from(pitchMap.entries())
        .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
        .join(', ');
      return { measureNumber, label: `Bar ${measureNumber}: ${notes}` };
    });
}

export function ReviewDrawer({
  result,
  preloadedNext,
  onNextExcerpt,
  onRetryTempoMode,
  onRetryWaitMode,
}: ReviewDrawerProps) {
  const delta = Math.round((result.rating_after - result.rating_before) * 10) / 10;
  const deltaPrefix = delta > 0 ? '+' : '';
  const isRated = result.mode === 'rated_tempo';
  const extraGroups = summarizeExtraNotesByMeasure(result.extra_note_events ?? []);

  return (
    <section className="review-drawer" data-testid="review-drawer">
      <div className="review-metrics">
        <div className="metric-box">
          <span className="metric-label">Overall</span>
          <strong className="metric-value" data-testid="review-composite">
            {pct(result.composite_score)}
          </strong>
        </div>
        <div className="metric-box">
          <span className="metric-label">Pitch</span>
          <strong className="metric-value" data-testid="review-pitch">
            {pct(result.pitch_accuracy)}
          </strong>
        </div>
        <div className="metric-box">
          <span className="metric-label">Rhythm</span>
          <strong className="metric-value" data-testid="review-rhythm">
            {pct(result.rhythm_accuracy)}
          </strong>
        </div>
        <div className="metric-box">
          <span className="metric-label">{isRated ? 'Rating' : 'Mode'}</span>
          <strong
            className={`metric-value ${delta > 0 ? 'delta-up' : delta < 0 ? 'delta-down' : ''}`}
            data-testid="review-rating-delta"
          >
            {isRated
              ? `${Math.round(result.rating_after)} (${deltaPrefix}${delta})`
              : 'Unrated'}
          </strong>
        </div>
        <div className="review-counts">
          <span className="legend-correct">● {result.correct_notes} ok</span>
          <span className="legend-timing">● {result.timing_off_notes} timing</span>
          <span className="legend-missed">● {result.missed_notes} missed</span>
          {result.extra_notes > 0 && (
            <span className="legend-extra-alert" data-testid="review-extra-count">
              ✕ {result.extra_notes} unwanted
            </span>
          )}
        </div>
      </div>

      {extraGroups.length > 0 && (
        <div className="extra-notes-strip" data-testid="review-extra-details">
          <span className="extra-notes-label">Unwanted extra notes:</span>
          {extraGroups.slice(0, 8).map((g) => (
            <span key={g.measureNumber} className="extra-note-pill">
              {g.label}
            </span>
          ))}
        </div>
      )}

      <div className="review-actions">
        {preloadedNext && (
          <span className="preload-chip" data-testid="preload-ready">
            Next: Grade {preloadedNext.detail.gradeBand}
          </span>
        )}
        <button
          type="button"
          className="btn btn-secondary"
          data-testid="review-retry-tempo-btn"
          onClick={onRetryTempoMode}
        >
          Try Again (Unrated)
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          data-testid="review-wait-btn"
          onClick={onRetryWaitMode}
        >
          Wait Mode
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="review-next-btn"
          onClick={onNextExcerpt}
        >
          Next Excerpt →
        </button>
      </div>
    </section>
  );
}

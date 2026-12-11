import type { SessionResult } from '../adapters/engine';
import type { PreloadedExcerpt } from '../state/usePracticeSession';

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
              ● {result.extra_notes} extra (red dots)
            </span>
          )}
        </div>
      </div>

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

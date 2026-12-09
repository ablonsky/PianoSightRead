import type { AttemptRecord } from '../adapters/db/userDb';
import type { GradeDisplay, SkillStat, UserProfile } from '../adapters/engine';

export interface StatsModalProps {
  profile: UserProfile;
  grade: GradeDisplay | null;
  skills: SkillStat[];
  recentAttempts: AttemptRecord[];
  corpusLabel: string;
  totalExcerpts: number;
  unseenInBandCount: number;
  targetWeaknesses: boolean;
  onToggleTargetWeaknesses: (enabled: boolean) => void;
  onClose: () => void;
}

export const SKILL_LABELS: Record<string, string> = {
  fundamentals: 'Fundamentals',
  rh_only: 'Right Hand Solo',
  lh_only: 'Left Hand Solo',
  four_voice: '4-Voice Chorale',
  sharp_keys: 'Sharp Keys',
  flat_keys: 'Flat Keys',
  accidentals: 'Accidentals',
  sixteenths: '16th Notes',
  compound_meter: 'Compound Meter',
  chords_3plus: 'Chords (3+ Notes)',
  lh_density: 'Left-Hand Density',
  wide_leaps: 'Wide Leaps',
  hand_independence: 'Hand Independence',
};

const GRADE_THRESHOLDS = [
  { rating: 700, label: 'G2' },
  { rating: 900, label: 'G3' },
  { rating: 1100, label: 'G4' },
  { rating: 1300, label: 'G5' },
  { rating: 1500, label: 'G6' },
  { rating: 1750, label: 'G7' },
  { rating: 2000, label: 'G8' },
];

function RatingTrendChart({
  recentAttempts,
  currentRating,
}: {
  recentAttempts: AttemptRecord[];
  currentRating: number;
}) {
  const rated = [...recentAttempts]
    .filter((a) => a.mode === 'rated_tempo')
    .slice(0, 24)
    .reverse();

  const points: Array<{ label: string; rating: number }> =
    rated.length > 0
      ? [
          { label: 'Start', rating: rated[0].ratingBefore },
          ...rated.map((a, idx) => ({
            label: `#${idx + 1} ${a.title}`,
            rating: a.ratingAfter,
          })),
        ]
      : [{ label: 'Current', rating: currentRating }];

  const ratings = points.map((p) => p.rating);
  const minVal = Math.max(400, Math.floor((Math.min(...ratings) - 80) / 50) * 50);
  const maxVal = Math.min(2300, Math.ceil((Math.max(...ratings) + 80) / 50) * 50);
  const span = Math.max(100, maxVal - minVal);

  const width = 460;
  const height = 150;
  const padL = 42;
  const padR = 16;
  const padT = 14;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xFor = (idx: number) =>
    points.length <= 1 ? padL + plotW / 2 : padL + (idx / (points.length - 1)) * plotW;
  const yFor = (val: number) => padT + ((maxVal - val) / span) * plotH;

  const polylinePoints = points.map((p, i) => `${xFor(i).toFixed(1)},${yFor(p.rating).toFixed(1)}`).join(' ');
  const visibleGuides = GRADE_THRESHOLDS.filter((g) => g.rating > minVal && g.rating < maxVal);
  const delta = points.length > 1 ? Math.round(points[points.length - 1].rating - points[0].rating) : 0;

  return (
    <div className="trend-chart-wrap" data-testid="rating-trend-chart">
      <div className="trend-chart-meta">
        <span>
          {rated.length === 0
            ? 'Complete rated sight-reads to chart your progression'
            : `Last ${rated.length} rated read${rated.length === 1 ? '' : 's'}`}
        </span>
        {rated.length > 0 && (
          <strong className={delta >= 0 ? 'trend-up' : 'trend-down'}>
            {delta >= 0 ? `+${delta}` : delta} pts
          </strong>
        )}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="trend-svg"
        role="img"
        aria-label="Sight-reading rating progression chart"
      >
        {visibleGuides.map((g) => {
          const y = yFor(g.rating);
          return (
            <g key={g.label}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} className="trend-guide-line" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="trend-axis-label">
                {g.label}
              </text>
            </g>
          );
        })}

        <line x1={padL} y1={padT} x2={padL} y2={height - padB} className="trend-axis-line" />
        <line
          x1={padL}
          y1={height - padB}
          x2={width - padR}
          y2={height - padB}
          className="trend-axis-line"
        />

        <text x={padL - 6} y={padT + 4} textAnchor="end" className="trend-axis-label">
          {maxVal}
        </text>
        <text x={padL - 6} y={height - padB} textAnchor="end" className="trend-axis-label">
          {minVal}
        </text>

        {points.length > 1 && <polyline points={polylinePoints} className="trend-line" />}

        {points.map((p, idx) => (
          <circle
            key={`${idx}-${p.rating}`}
            cx={xFor(idx)}
            cy={yFor(p.rating)}
            r={idx === points.length - 1 ? 4.5 : 3}
            className={idx === points.length - 1 ? 'trend-dot-latest' : 'trend-dot'}
          >
            <title>{`${p.label}: ${Math.round(p.rating)}`}</title>
          </circle>
        ))}
      </svg>
    </div>
  );
}

export function StatsModal({
  profile,
  grade,
  skills,
  recentAttempts,
  corpusLabel,
  totalExcerpts,
  unseenInBandCount,
  targetWeaknesses,
  onToggleTargetWeaknesses,
  onClose,
}: StatsModalProps) {
  const isCalibrating = profile.rating_rd > 120;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="stats-modal">
      <div className="modal-card">
        <div className="modal-header">
          <h2>Sight-Reading Progress</h2>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="stats-hero">
          <div>
            <div className="stats-rating" data-testid="stats-rating">
              {Math.round(profile.rating)}
            </div>
            <div className="stats-subtitle">
              {grade?.label ?? 'Grade 3'} · Uncertainty RD ±{Math.round(profile.rating_rd)}
              {isCalibrating ? ' (Calibrating)' : ''}
            </div>
            <div className="stats-subtitle" data-testid="stats-corpus-summary">
              {corpusLabel}: {totalExcerpts} excerpts ({unseenInBandCount} unseen in your grade band)
            </div>
          </div>
          <div className="stats-attempts">
            <strong>{profile.attempts_count}</strong>
            <span>Rated Reads</span>
          </div>
        </div>

        <section className="modal-section">
          <h3>Rating Trend</h3>
          <RatingTrendChart recentAttempts={recentAttempts} currentRating={profile.rating} />
        </section>

        <section className="modal-section">
          <div className="section-header-row">
            <h3>Skill Breakdown</h3>
            <label className="inline-toggle">
              <input
                type="checkbox"
                data-testid="stats-target-weaknesses-toggle"
                checked={targetWeaknesses}
                onChange={(e) => onToggleTargetWeaknesses(e.target.checked)}
              />
              <span>Target Weaknesses</span>
            </label>
          </div>
          {skills.length === 0 ? (
            <p className="muted-copy">Complete a rated sight-reading attempt to populate skill stats.</p>
          ) : (
            <div className="skill-list">
              {skills.map((s) => {
                const pct = Math.round(s.ema_accuracy * 100);
                return (
                  <div key={s.skill_tag} className="skill-row">
                    <span className="skill-name">
                      {SKILL_LABELS[s.skill_tag] ?? s.skill_tag} ({s.sample_count})
                    </span>
                    <div className="skill-bar-track">
                      <div
                        className={`skill-bar-fill ${pct < 78 ? 'bar-weak' : 'bar-strong'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="skill-pct">{pct}%</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="modal-section">
          <h3>Recent Attempts</h3>
          {recentAttempts.length === 0 ? (
            <p className="muted-copy">No attempts recorded yet.</p>
          ) : (
            <ul className="attempt-list">
              {recentAttempts.slice(0, 8).map((a) => (
                <li key={a.attemptId} className="attempt-item">
                  <div>
                    <strong>{a.title}</strong>
                    <span className="attempt-meta">
                      {a.composer} ·{' '}
                      {a.mode === 'rated_tempo'
                        ? 'Rated'
                        : a.mode === 'unrated_tempo'
                          ? 'Retry (Tempo)'
                          : 'Wait Mode'}
                    </span>
                  </div>
                  <div className="attempt-score">
                    <span>{Math.round(a.compositeScore * 100)}%</span>
                    {a.mode === 'rated_tempo' && (
                      <span className="attempt-delta">
                        {Math.round(a.ratingBefore)} → {Math.round(a.ratingAfter)}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

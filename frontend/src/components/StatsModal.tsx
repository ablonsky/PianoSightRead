import type { AttemptRecord } from '../adapters/db/userDb';
import type { GradeDisplay, SkillStat, UserProfile } from '../adapters/engine';

export interface StatsModalProps {
  profile: UserProfile;
  grade: GradeDisplay | null;
  skills: SkillStat[];
  recentAttempts: AttemptRecord[];
  onClose: () => void;
}

const SKILL_LABELS: Record<string, string> = {
  fundamentals: 'Fundamentals',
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

export function StatsModal({
  profile,
  grade,
  skills,
  recentAttempts,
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
          </div>
          <div className="stats-attempts">
            <strong>{profile.attempts_count}</strong>
            <span>Rated Reads</span>
          </div>
        </div>

        <section className="modal-section">
          <h3>Skill Breakdown</h3>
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
                      {a.composer} · {a.mode === 'rated_tempo' ? 'Rated' : 'Wait Mode'}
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

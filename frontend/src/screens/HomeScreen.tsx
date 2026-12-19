import type { AttemptRecord, UserProfileSummary } from '../adapters/db/userDb';
import type { EngineInfo, GradeDisplay, SkillStat, UserProfile } from '../adapters/engine';
import type { MidiDeviceInfo } from '../adapters/midi/types';
import { SKILL_LABELS } from '../components/StatsModal';

export interface HomeScreenProps {
  engineInfo: EngineInfo | null;
  error: string | null;
  profiles: UserProfileSummary[];
  activeProfileId: number;
  activeProfileName: string;
  profile: UserProfile;
  userGrade: GradeDisplay | null;
  skills: SkillStat[];
  recentAttempts: AttemptRecord[];
  connectedPiano: MidiDeviceInfo | null;
  corpusLabel: string;
  excerptCount: number;
  leadSheetCount: number;
  unseenInBandCount: number;
  targetWeaknesses: boolean;
  ready: boolean;
  onSwitchProfile: (profileId: number) => void;
  onStartPractice: () => void;
  onOpenLibrary: () => void;
  onOpenChordReading: () => void;
  onOpenStats: () => void;
  onOpenSettings: () => void;
}

export function HomeScreen({
  engineInfo,
  error,
  profiles,
  activeProfileId,
  activeProfileName,
  profile,
  userGrade,
  skills,
  recentAttempts,
  connectedPiano,
  corpusLabel,
  excerptCount,
  leadSheetCount,
  unseenInBandCount,
  targetWeaknesses,
  ready,
  onSwitchProfile,
  onStartPractice,
  onOpenLibrary,
  onOpenChordReading,
  onOpenStats,
  onOpenSettings,
}: HomeScreenProps) {
  const isCalibrating = profile.rating_rd > 120;
  const weakestSkill = [...skills]
    .filter((s) => s.sample_count >= 2)
    .sort((a, b) => a.ema_accuracy - b.ema_accuracy)[0];

  const recentAvg =
    recentAttempts.length > 0
      ? Math.round(
          (recentAttempts.slice(0, 5).reduce((sum, a) => sum + a.compositeScore, 0) /
            Math.min(5, recentAttempts.length)) *
            100,
        )
      : null;

  return (
    <div className="home-layout" data-testid="home-screen">
      <header className="home-header">
        <div className="home-brand">
          <h1>PianoSightRead</h1>
          <span className="pill" data-testid="engine-status">
            {error
              ? `Error: ${error}`
              : engineInfo
                ? `${engineInfo.name} v${engineInfo.version} · ${corpusLabel} (${excerptCount})`
                : 'Loading Engine & Corpus...'}
          </span>
        </div>

        <div className="top-bar-right">
          {profiles.length > 1 ? (
            <label className="transpose-picker" data-testid="home-profile-switcher">
              <span>Player:</span>
              <select
                aria-label="Active player profile"
                data-testid="home-profile-select"
                value={activeProfileId}
                onChange={(e) => onSwitchProfile(Number(e.target.value))}
              >
                {profiles.map((p) => (
                  <option key={p.profileId} value={p.profileId}>
                    {p.name} ({Math.round(p.rating)})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <button
              type="button"
              className="pill pill-button pill-disconnected"
              data-testid="home-profile-pill"
              title="Switch or add local player profiles"
              onClick={onOpenSettings}
            >
              Player: {activeProfileName}
            </button>
          )}
          <button
            type="button"
            className={`pill pill-button ${connectedPiano ? 'pill-connected' : 'pill-disconnected'}`}
            data-testid="piano-status-pill"
            onClick={onOpenSettings}
          >
            {connectedPiano ? `● ${connectedPiano.name}` : '○ Connect Piano'}
          </button>
        </div>
      </header>

      <main className="home-main">
        <section className="home-hero-card">
          <div className="home-hero-copy">
            <span className="home-eyebrow">Offline Adaptive Piano Sight-Reading</span>
            <h2>
              {userGrade ? `${userGrade.label}` : 'Ready to Sight-Read'}
              <span className="home-rating-chip" data-testid="user-rating-pill">
                {userGrade
                  ? `${userGrade.label} (${Math.round(profile.rating)})${isCalibrating ? ' · Calibrating' : ''}`
                  : Math.round(profile.rating)}
              </span>
            </h2>
            <p className="home-subtitle">
              {isCalibrating
                ? 'Play a few short sight-reading excerpts to lock onto your comfortable reading threshold.'
                : 'Your next unseen excerpt is calibrated right around your current sight-reading threshold.'}
            </p>
          </div>

          <div className="home-cta-row">
            <button
              type="button"
              className="btn btn-primary btn-lg"
              data-testid="home-start-practice-btn"
              disabled={!ready}
              onClick={onStartPractice}
            >
              {ready ? 'Start Sight-Reading →' : 'Loading Library...'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              data-testid="home-library-btn"
              disabled={!ready}
              onClick={onOpenLibrary}
            >
              Browse Library ({excerptCount})
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              data-testid="home-chord-reading-btn"
              disabled={!ready || leadSheetCount === 0}
              onClick={onOpenChordReading}
            >
              Chord Reading ({leadSheetCount})
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              data-testid="open-stats-btn"
              onClick={onOpenStats}
            >
              Progress &amp; Skills
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              data-testid="open-settings-btn"
              onClick={onOpenSettings}
            >
              Settings &amp; MIDI
            </button>
          </div>
        </section>

        <section className="home-grid">
          <div className="home-stat-card">
            <span className="metric-label">Rated Sight-Reads</span>
            <strong className="home-stat-value">{profile.attempts_count}</strong>
            <span className="muted-copy">
              {recentAvg !== null ? `Last 5 avg: ${recentAvg}%` : 'No rated reads yet'}
            </span>
          </div>

          <div className="home-stat-card">
            <span className="metric-label">Piano MIDI</span>
            <strong className="home-stat-value">
              {connectedPiano ? connectedPiano.name : 'Not Connected'}
            </strong>
            <span className="muted-copy">
              {connectedPiano
                ? 'Ready to play live notes'
                : 'Tap Connect Piano to pair Bluetooth MIDI'}
            </span>
          </div>

          <div className="home-stat-card">
            <span className="metric-label">Repertoire ({corpusLabel})</span>
            <strong className="home-stat-value">{excerptCount} Excerpts</strong>
            <span className="muted-copy">
              {userGrade
                ? `${unseenInBandCount} unseen in ${userGrade.label}`
                : '100% public-domain human music'}
            </span>
          </div>

          <div className="home-stat-card">
            <span className="metric-label">Focus Area</span>
            <strong className="home-stat-value">
              {weakestSkill ? (SKILL_LABELS[weakestSkill.skill_tag] ?? weakestSkill.skill_tag) : 'Balanced'}
            </strong>
            <span className="muted-copy">
              {weakestSkill
                ? `${Math.round(weakestSkill.ema_accuracy * 100)}% accuracy${targetWeaknesses ? ' · Targeting' : ''}`
                : targetWeaknesses
                  ? 'Target Weaknesses enabled'
                  : 'Complete a few reads to track skill strengths'}
            </span>
          </div>
        </section>
      </main>
    </div>
  );
}

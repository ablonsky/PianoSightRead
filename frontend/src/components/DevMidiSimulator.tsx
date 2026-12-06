import type { SimulationProfile } from '../adapters/midi/mockMidi';
import type { SessionPhase } from '../state/usePracticeSession';

export interface DevMidiSimulatorProps {
  phase: SessionPhase;
  qwertyEnabled: boolean;
  onToggleQwerty: (enabled: boolean) => void;
  onSimulateRated: (profile: SimulationProfile) => void;
  onPlayNextWaitChord: () => void;
}

export function DevMidiSimulator({
  phase,
  qwertyEnabled,
  onToggleQwerty,
  onSimulateRated,
  onPlayNextWaitChord,
}: DevMidiSimulatorProps) {
  const canSimulate = phase === 'PREVIEW' || phase === 'REVIEW';

  return (
    <aside className="dev-sim-bar" data-testid="dev-simulator-bar">
      <span className="dev-sim-label">Windows Dev MIDI Simulator</span>
      <div className="dev-sim-actions">
        <button
          type="button"
          className="btn btn-sim"
          data-testid="sim-perfect-btn"
          disabled={!canSimulate}
          onClick={() => onSimulateRated('perfect')}
        >
          Sim Perfect (100%)
        </button>
        <button
          type="button"
          className="btn btn-sim"
          data-testid="sim-good-btn"
          disabled={!canSimulate}
          onClick={() => onSimulateRated('good')}
        >
          Sim Good (~88%)
        </button>
        <button
          type="button"
          className="btn btn-sim"
          data-testid="sim-struggling-btn"
          disabled={!canSimulate}
          onClick={() => onSimulateRated('struggling')}
        >
          Sim Struggling (~60%)
        </button>
        {phase === 'WAIT_MODE' && (
          <button
            type="button"
            className="btn btn-primary"
            data-testid="sim-wait-chord-btn"
            onClick={onPlayNextWaitChord}
          >
            Sim Next Chord
          </button>
        )}
        <label className="qwerty-toggle">
          <input
            type="checkbox"
            checked={qwertyEnabled}
            onChange={(e) => onToggleQwerty(e.target.checked)}
          />
          QWERTY Piano (A–K)
        </label>
      </div>
    </aside>
  );
}

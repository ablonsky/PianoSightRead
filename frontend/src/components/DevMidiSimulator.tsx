import { QWERTY_KEY_SPECS, type SimulationProfile } from '../adapters/midi/mockMidi';
import { midiPitchToName, type SessionPhase } from '../state/usePracticeSession';

export interface DevMidiSimulatorProps {
  phase: SessionPhase;
  qwertyEnabled: boolean;
  qwertyOctave: number;
  activeMockPitch: number | null;
  lastPlayedNote: string | null;
  onToggleQwerty: (enabled: boolean) => void;
  onChangeOctave: (octave: number) => void;
  onPlayPitch: (midiPitch: number) => void;
  onSimulateRated: (profile: SimulationProfile) => void;
  onPlayNextWaitChord: () => void;
}

export function DevMidiSimulator({
  phase,
  qwertyEnabled,
  qwertyOctave,
  activeMockPitch,
  lastPlayedNote,
  onToggleQwerty,
  onChangeOctave,
  onPlayPitch,
  onSimulateRated,
  onPlayNextWaitChord,
}: DevMidiSimulatorProps) {
  const canSimulate = phase === 'PREVIEW' || phase === 'REVIEW';

  return (
    <aside className="dev-sim-bar" data-testid="dev-simulator-bar">
      <div className="dev-sim-top">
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
              className="btn btn-primary btn-compact"
              data-testid="sim-wait-chord-btn"
              onClick={onPlayNextWaitChord}
            >
              Sim Next Chord
            </button>
          )}
          <label className="qwerty-toggle">
            <input
              type="checkbox"
              data-testid="qwerty-toggle"
              checked={qwertyEnabled}
              onChange={(e) => {
                onToggleQwerty(e.target.checked);
                e.currentTarget.blur();
              }}
            />
            QWERTY Piano (A–K, Z/X oct)
          </label>
          {lastPlayedNote && (
            <span className="sim-last-note" data-testid="sim-last-note">
              {lastPlayedNote}
            </span>
          )}
        </div>
      </div>

      {qwertyEnabled && (
        <div className="qwerty-strip" data-testid="qwerty-strip">
          <button
            type="button"
            className="btn btn-sim"
            disabled={qwertyOctave <= 2}
            onClick={() => onChangeOctave(Math.max(2, qwertyOctave - 1))}
          >
            Z (−Oct)
          </button>
          <span className="octave-pill">C{qwertyOctave}–C{qwertyOctave + 1}</span>
          <div className="mini-keys">
            {QWERTY_KEY_SPECS.map((spec) => {
              const midi = (qwertyOctave + 1) * 12 + spec.semitoneOffset;
              const isActive = activeMockPitch === midi;
              return (
                <button
                  key={spec.code}
                  type="button"
                  data-testid={`mini-key-${spec.keyLabel}`}
                  className={`mini-key ${spec.isBlack ? 'mini-key-black' : 'mini-key-white'} ${
                    isActive ? 'mini-key-active' : ''
                  }`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onPlayPitch(midi);
                  }}
                >
                  <span className="mini-key-char">{spec.keyLabel}</span>
                  <span className="mini-key-note">{midiPitchToName(midi)}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="btn btn-sim"
            disabled={qwertyOctave >= 6}
            onClick={() => onChangeOctave(Math.min(6, qwertyOctave + 1))}
          >
            X (+Oct)
          </button>
        </div>
      )}
    </aside>
  );
}

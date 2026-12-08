import { useState } from 'react';
import type { UserSettings } from '../adapters/db/userDb';
import type { BleMidiPeripheralInfo, CoreMidiDiagnostics } from '../adapters/midi/nativeMidi';
import type { MidiDeviceInfo } from '../adapters/midi/types';
import { isNativeIos } from '../adapters/platform';

export interface SettingsModalProps {
  settings: UserSettings;
  midiDevices: MidiDeviceInfo[];
  blePeripherals: BleMidiPeripheralInfo[];
  midiDiagnostics: CoreMidiDiagnostics | null;
  midiLogs: string[];
  lastPlayedNote: string | null;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  onConnectMidi: () => Promise<string>;
  onRefreshDiagnostics: () => Promise<string>;
  onScanBleMidi: () => Promise<string>;
  onConnectBlePeripheral: (id: string) => Promise<string>;
  onResetCalibration: (startingRating: number) => void;
  onClose: () => void;
}

export function SettingsModal({
  settings,
  midiDevices,
  blePeripherals,
  midiDiagnostics,
  midiLogs,
  lastPlayedNote,
  onUpdateSettings,
  onConnectMidi,
  onRefreshDiagnostics,
  onScanBleMidi,
  onConnectBlePeripheral,
  onResetCalibration,
  onClose,
}: SettingsModalProps) {
  const [midiMessage, setMidiMessage] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [startRating, setStartRating] = useState<number>(1000);
  const nativeIos = isNativeIos();

  async function handleConnectMidi() {
    const msg = await onConnectMidi();
    setMidiMessage(msg);
  }

  async function handleRefreshDiagnostics() {
    const msg = await onRefreshDiagnostics();
    setMidiMessage(msg);
  }

  async function handleScanBle() {
    const msg = await onScanBleMidi();
    setMidiMessage(msg);
  }

  async function handleConnectBle(id: string) {
    const msg = await onConnectBlePeripheral(id);
    setMidiMessage(msg);
  }

  async function handleCopyLogs() {
    const summaryLines = [
      '=== PianoSightRead MIDI Diagnostics ===',
      midiDiagnostics
        ? `BT=${midiDiagnostics.bluetoothState} activateBT=${midiDiagnostics.activateDriverStatus} sources=${midiDiagnostics.sourceCount} devices=${midiDiagnostics.deviceCount}`
        : 'Diagnostics not refreshed yet',
      ...(midiDiagnostics?.allCoreMidiDevices.map(
        (d) =>
          `CoreMIDI Device: "${d.name}" mfg="${d.manufacturer}" model="${d.model}" driver="${d.driverOwner}" offline=${d.offline}`,
      ) ?? []),
      ...(blePeripherals.map(
        (p) =>
          `BLE Peripheral: "${p.name}" state=${p.state} alreadyConnected=${p.alreadyConnected} rssi=${p.rssi}`,
      ) ?? []),
      '--- Logs ---',
      ...midiLogs,
    ];
    try {
      await navigator.clipboard.writeText(summaryLines.join('\n'));
      setCopyStatus('Copied!');
      window.setTimeout(() => setCopyStatus(null), 2000);
    } catch {
      setCopyStatus('Copy failed');
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="settings-modal">
      <div className="modal-card">
        <div className="modal-header">
          <h2>Settings & MIDI</h2>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <section className="modal-section">
          <h3>Practice Preferences</h3>

          <label className="toggle-row">
            <input
              type="checkbox"
              data-testid="toggle-live-coloring"
              checked={settings.liveColoring}
              onChange={(e) => onUpdateSettings({ liveColoring: e.target.checked })}
            />
            <span>
              <strong>Live Note Coloring</strong> — Color notes while playing (default off: reveal
              on Review so colors don&apos;t distract mid-read)
            </span>
          </label>

          <label className="toggle-row">
            <input
              type="checkbox"
              data-testid="toggle-continuous-metronome"
              checked={settings.continuousMetronome}
              onChange={(e) => onUpdateSettings({ continuousMetronome: e.target.checked })}
            />
            <span>
              <strong>Continuous Metronome</strong> — Keep clicking after the 1-bar count-in
              (default off: count-in only)
            </span>
          </label>

          <label className="toggle-row">
            <input
              type="checkbox"
              data-testid="toggle-target-weaknesses"
              checked={settings.targetWeaknesses}
              onChange={(e) => onUpdateSettings({ targetWeaknesses: e.target.checked })}
            />
            <span>
              <strong>Target Weaknesses</strong> — Bias excerpt selection toward lower-accuracy
              skill tags
            </span>
          </label>

          <div className="slider-row">
            <label htmlFor="metronome-vol">
              Metronome Volume ({Math.round(settings.metronomeVolume * 100)}%)
            </label>
            <input
              id="metronome-vol"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.metronomeVolume}
              onChange={(e) => onUpdateSettings({ metronomeVolume: Number(e.target.value) })}
            />
          </div>
        </section>

        <section className="modal-section">
          <h3>MIDI Piano Connection</h3>
          <div className="midi-row">
            <button type="button" className="btn btn-primary" onClick={handleConnectMidi}>
              {nativeIos ? 'Connect Bluetooth MIDI Piano' : 'Scan / Connect Web MIDI Piano'}
            </button>
            {nativeIos && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleRefreshDiagnostics}
              >
                Refresh CoreMIDI
              </button>
            )}
            {lastPlayedNote && <span className="badge">Last Key: {lastPlayedNote}</span>}
          </div>
          {midiMessage && <p className="muted-copy">{midiMessage}</p>}
          <p className="muted-copy">
            Connected MIDI devices: {midiDevices.map((d) => d.name).join(', ') || 'None'}
          </p>

          {nativeIos && (
            <div className="diag-panel" data-testid="midi-diagnostics-panel">
              <div className="diag-header">
                <strong>BLE / CoreMIDI Diagnostics</strong>
                <div className="diag-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={handleScanBle}
                  >
                    Scan BLE MIDI
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={handleCopyLogs}
                  >
                    {copyStatus ?? 'Copy Log'}
                  </button>
                </div>
              </div>

              {midiDiagnostics && (
                <div className="diag-summary">
                  BT: <code>{midiDiagnostics.bluetoothState}</code> · CoreMIDI Sources:{' '}
                  <code>{midiDiagnostics.sourceCount}</code> · Devices:{' '}
                  <code>{midiDiagnostics.deviceCount}</code> · ActivateBT:{' '}
                  <code>{midiDiagnostics.activateDriverStatus}</code>
                  {midiDiagnostics.allCoreMidiDevices.length > 0 && (
                    <ul className="diag-device-list">
                      {midiDiagnostics.allCoreMidiDevices.map((d, idx) => (
                        <li key={`${d.name}-${idx}`}>
                          <strong>{d.name}</strong> ({d.driverOwner || 'unknown'}) —{' '}
                          {d.offline ? 'OFFLINE' : 'ONLINE'}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {blePeripherals.length > 0 && (
                <ul className="diag-ble-list">
                  {blePeripherals.map((p) => (
                    <li key={p.id} className="diag-ble-item">
                      <span>
                        <strong>{p.name}</strong> ({p.state}
                        {p.alreadyConnected ? ', OS-connected' : ''}
                        {p.rssi !== 0 ? `, RSSI ${p.rssi}` : ''})
                      </span>
                      <button
                        type="button"
                        className="btn btn-primary btn-compact"
                        onClick={() => void handleConnectBle(p.id)}
                      >
                        Direct Connect
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <pre className="diag-log">
                {midiLogs.length > 0
                  ? midiLogs.join('\n')
                  : 'Tap "Refresh CoreMIDI" or "Scan BLE MIDI" to inspect device handshake details.'}
              </pre>
            </div>
          )}
        </section>

        <section className="modal-section">
          <h3>Rating Calibration</h3>
          <div className="midi-row">
            <select
              className="excerpt-select"
              value={startRating}
              onChange={(e) => setStartRating(Number(e.target.value))}
            >
              <option value={650}>Grade 1 (~650)</option>
              <option value={800}>Grade 2 (~800)</option>
              <option value={1000}>Grade 3 (~1000)</option>
              <option value={1200}>Grade 4 (~1200)</option>
              <option value={1400}>Grade 5 (~1400)</option>
              <option value={1625}>Grade 6 (~1625)</option>
              <option value={1850}>Grade 7 (~1850)</option>
              <option value={2050}>Grade 8 (~2050)</option>
            </select>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onResetCalibration(startRating)}
            >
              Reset Calibration
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

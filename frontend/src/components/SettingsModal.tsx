import { useState } from 'react';
import type { UserProfileSummary, UserSettings } from '../adapters/db/userDb';
import type {
  BleMidiPeripheralInfo,
  BleStatusEvent,
  CoreMidiDiagnostics,
} from '../adapters/midi/nativeMidi';
import type { MidiDeviceInfo } from '../adapters/midi/types';
import { isNativeIos } from '../adapters/platform';

export interface SettingsModalProps {
  profiles: UserProfileSummary[];
  activeProfileId: number;
  settings: UserSettings;
  midiDevices: MidiDeviceInfo[];
  blePeripherals: BleMidiPeripheralInfo[];
  bleStatus: BleStatusEvent | null;
  midiDiagnostics: CoreMidiDiagnostics | null;
  midiLogs: string[];
  lastPlayedNote: string | null;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  onSwitchProfile: (profileId: number) => Promise<void>;
  onCreateProfile: (name: string, startingRating?: number) => Promise<void>;
  onRenameProfile: (profileId: number, name: string) => Promise<void>;
  onDeleteProfile: (profileId: number) => Promise<void>;
  onConnectMidi: () => Promise<string>;
  onPairNewPiano: () => Promise<string>;
  onOpenApplePicker: () => Promise<string>;
  onRefreshDiagnostics: () => Promise<string>;
  onScanBleMidi: () => Promise<string>;
  onConnectBlePeripheral: (id: string) => Promise<string>;
  onDisconnectBlePeripheral: (id?: string) => Promise<string>;
  onForgetBlePeripheral: (id: string, name?: string) => Promise<string>;
  onResetBluetoothMidi: () => Promise<string>;
  onClearLogs: () => Promise<void>;
  onResetCalibration: (startingRating: number) => void;
  onClose: () => void;
}

export function SettingsModal({
  profiles,
  activeProfileId,
  settings,
  midiDevices,
  blePeripherals,
  bleStatus,
  midiDiagnostics,
  midiLogs,
  lastPlayedNote,
  onUpdateSettings,
  onSwitchProfile,
  onCreateProfile,
  onRenameProfile,
  onDeleteProfile,
  onConnectMidi,
  onPairNewPiano,
  onOpenApplePicker,
  onRefreshDiagnostics,
  onScanBleMidi,
  onConnectBlePeripheral,
  onDisconnectBlePeripheral,
  onForgetBlePeripheral,
  onResetBluetoothMidi,
  onClearLogs,
  onResetCalibration,
  onClose,
}: SettingsModalProps) {
  const [midiMessage, setMidiMessage] = useState<string | null>(null);
  const [isScanningNew, setIsScanningNew] = useState(false);
  const [isResettingBt, setIsResettingBt] = useState(false);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [startRating, setStartRating] = useState<number>(1000);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileStartRating, setNewProfileStartRating] = useState<number>(800);
  const [renameDraft, setRenameDraft] = useState<string>('');
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const nativeIos = isNativeIos();
  const activeProfileObj = profiles.find((p) => p.profileId === activeProfileId);

  async function handleConnectMidi() {
    const msg = await onConnectMidi();
    setMidiMessage(msg);
  }

  async function handlePairNewPiano() {
    setIsScanningNew(true);
    const msg = await onPairNewPiano();
    setMidiMessage(msg);
    window.setTimeout(() => setIsScanningNew(false), 12_000);
  }

  async function handleOpenApplePicker() {
    const msg = await onOpenApplePicker();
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
    setIsScanningNew(false);
    const msg = await onConnectBlePeripheral(id);
    setMidiMessage(msg);
  }

  async function handleDisconnectBle(id: string) {
    const msg = await onDisconnectBlePeripheral(id);
    setMidiMessage(msg);
  }

  async function handleForgetBle(id: string, name: string) {
    const msg = await onForgetBlePeripheral(id, name);
    setMidiMessage(msg);
  }

  async function handleResetBluetoothMidi() {
    setIsResettingBt(true);
    setIsScanningNew(false);
    try {
      const msg = await onResetBluetoothMidi();
      setMidiMessage(msg);
    } finally {
      setIsResettingBt(false);
    }
  }

  async function handleAddProfile() {
    const trimmed = newProfileName.trim();
    if (!trimmed) return;
    try {
      await onCreateProfile(trimmed, newProfileStartRating);
      setNewProfileName('');
      setProfileNotice(`Switched to new profile "${trimmed}".`);
    } catch (err) {
      setProfileNotice(err instanceof Error ? err.message : 'Could not create profile.');
    }
  }

  async function handleRenameActiveProfile() {
    const trimmed = renameDraft.trim();
    if (!trimmed || !activeProfileObj) return;
    try {
      await onRenameProfile(activeProfileObj.profileId, trimmed);
      setRenameDraft('');
      setProfileNotice(`Renamed profile to "${trimmed}".`);
    } catch (err) {
      setProfileNotice(err instanceof Error ? err.message : 'Could not rename profile.');
    }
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

  const hardwareDevices = midiDevices.filter((d) => d.source !== 'mock');
  const pianoPeripherals = blePeripherals.filter(
    (p) =>
      p.state === 'connected' ||
      p.state === 'connecting' ||
      p.isSaved ||
      p.isMidiAdvertised ||
      p.looksLikePiano ||
      p.alreadyConnected,
  );
  const otherBlePeripherals = blePeripherals.filter((p) => !pianoPeripherals.includes(p));

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="settings-modal">
      <div className="modal-card">
        <div className="modal-header">
          <h2>Settings & MIDI</h2>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <section className="modal-section" data-testid="profiles-section">
          <h3>Player Profiles (Local Only)</h3>
          <p className="muted-copy">
            Each player keeps their own sight-reading rating, skill stats, and played history on
            this device (name only — no accounts or cloud sync). Uploaded sheet music is shared
            across profiles on this iPad.
          </p>

          <ul className="diag-ble-list" style={{ marginBottom: '0.65rem' }}>
            {profiles.map((p) => {
              const isActive = p.profileId === activeProfileId;
              return (
                <li key={p.profileId} className="diag-ble-item" data-testid="profile-row">
                  <span className="ble-device-meta">
                    <strong>{p.name}</strong>
                    <span className="ble-device-tags">
                      Rating {Math.round(p.rating)} · {p.attemptsCount} rated
                      {isActive ? ' · Active' : ''}
                    </span>
                  </span>
                  <div className="ble-item-actions">
                    {!isActive && (
                      <button
                        type="button"
                        className="btn btn-compact btn-primary"
                        data-testid="switch-profile-btn"
                        onClick={() => {
                          setProfileNotice(`Switched to ${p.name}.`);
                          void onSwitchProfile(p.profileId);
                        }}
                      >
                        Switch
                      </button>
                    )}
                    {profiles.length > 1 && (
                      <button
                        type="button"
                        className="btn btn-compact btn-danger-ghost"
                        data-testid="delete-profile-btn"
                        onClick={() => {
                          setProfileNotice(`Deleted profile ${p.name}.`);
                          void onDeleteProfile(p.profileId);
                        }}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="midi-row" style={{ marginBottom: '0.5rem' }}>
            <input
              type="text"
              className="library-search-input"
              data-testid="new-profile-name-input"
              placeholder="New player name (e.g. Alex)"
              maxLength={32}
              value={newProfileName}
              onChange={(e) => setNewProfileName(e.target.value)}
            />
            <select
              className="excerpt-select"
              style={{ width: 'auto' }}
              aria-label="New profile starting level"
              value={newProfileStartRating}
              onChange={(e) => setNewProfileStartRating(Number(e.target.value))}
            >
              <option value={650}>Start Grade 1</option>
              <option value={800}>Start Grade 2</option>
              <option value={1000}>Start Grade 3</option>
              <option value={1200}>Start Grade 4</option>
              <option value={1400}>Start Grade 5</option>
            </select>
            <button
              type="button"
              className="btn btn-primary btn-compact"
              data-testid="create-profile-btn"
              disabled={!newProfileName.trim()}
              onClick={() => void handleAddProfile()}
            >
              + Add Player
            </button>
          </div>

          {activeProfileObj && (
            <div className="midi-row">
              <input
                type="text"
                className="library-search-input"
                data-testid="rename-profile-input"
                placeholder={`Rename "${activeProfileObj.name}"…`}
                maxLength={32}
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                data-testid="rename-profile-btn"
                disabled={!renameDraft.trim()}
                onClick={() => void handleRenameActiveProfile()}
              >
                Rename
              </button>
            </div>
          )}

          {profileNotice && <p className="muted-copy">{profileNotice}</p>}
        </section>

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
              {nativeIos ? 'Reconnect Piano' : 'Scan / Connect Web MIDI Piano'}
            </button>
            {nativeIos && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  data-testid="pair-new-piano-btn"
                  onClick={handlePairNewPiano}
                >
                  {isScanningNew ? 'Sweeping Nearby...' : '+ Pair New Piano'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  onClick={handleOpenApplePicker}
                >
                  Apple MIDI Picker
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  data-testid="reset-bluetooth-midi-btn"
                  disabled={isResettingBt}
                  onClick={() => void handleResetBluetoothMidi()}
                >
                  {isResettingBt ? 'Resetting…' : 'Reset Bluetooth MIDI'}
                </button>
              </>
            )}
            {lastPlayedNote && <span className="badge">Last Key: {lastPlayedNote}</span>}
          </div>
          {bleStatus && (
            <p
              className={`ble-status-banner ble-status-${bleStatus.level}`}
              data-testid="ble-status-banner"
            >
              {bleStatus.level === 'error'
                ? '⚠ '
                : bleStatus.level === 'warning'
                  ? '⚠ '
                  : bleStatus.level === 'success'
                    ? '✓ '
                    : '● '}
              {bleStatus.message}
            </p>
          )}
          {midiMessage && (!bleStatus || bleStatus.message !== midiMessage) && (
            <p className="muted-copy">{midiMessage}</p>
          )}
          <p className="muted-copy">
            Connected piano:{' '}
            <strong>
              {hardwareDevices.length > 0
                ? hardwareDevices.map((d) => d.name).join(', ')
                : nativeIos
                  ? 'Not connected'
                  : midiDevices.map((d) => d.name).join(', ') || 'None'}
            </strong>
          </p>

          {nativeIos && pianoPeripherals.length > 0 && (
            <div className="piano-list-block">
              <div className="piano-list-label">Saved &amp; Nearby Bluetooth Pianos</div>
              <ul className="diag-ble-list">
                {pianoPeripherals.map((p) => {
                  const isConnected = p.state === 'connected';
                  const isConnecting = p.state === 'connecting';
                  return (
                    <li key={p.id} className="diag-ble-item">
                      <span className="ble-device-meta">
                        <strong>{p.name}</strong>
                        <span className="ble-device-tags">
                          {isConnected
                            ? 'Connected'
                            : isConnecting
                              ? 'Connecting...'
                              : p.isSaved
                                ? 'Saved'
                                : p.isMidiAdvertised
                                  ? 'BLE-MIDI'
                                  : 'Nearby'}
                        </span>
                      </span>
                      <div className="ble-item-actions">
                        {isConnected ? (
                          <button
                            type="button"
                            className="btn btn-compact btn-secondary"
                            onClick={() => void handleDisconnectBle(p.id)}
                          >
                            Disconnect
                          </button>
                        ) : isConnecting ? (
                          <button
                            type="button"
                            className="btn btn-compact btn-danger-ghost"
                            onClick={() => void handleDisconnectBle(p.id)}
                          >
                            Cancel
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-compact btn-primary"
                            onClick={() => void handleConnectBle(p.id)}
                          >
                            Connect
                          </button>
                        )}
                        {(p.isSaved || isConnected || p.alreadyConnected) && (
                          <button
                            type="button"
                            className="btn btn-compact btn-danger-ghost"
                            onClick={() => void handleForgetBle(p.id, p.name)}
                          >
                            Forget
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {nativeIos && otherBlePeripherals.length > 0 && (
            <details className="other-ble-details">
              <summary>
                Other nearby Bluetooth devices ({otherBlePeripherals.length}) — tap if your piano
                uses a custom name
              </summary>
              <ul className="diag-ble-list">
                {otherBlePeripherals.map((p) => (
                  <li key={p.id} className="diag-ble-item">
                    <span className="ble-device-meta">
                      <strong>{p.name}</strong>
                      <span className="ble-device-tags">Bluetooth</span>
                    </span>
                    <button
                      type="button"
                      className="btn btn-compact btn-secondary"
                      onClick={() => void handleConnectBle(p.id)}
                    >
                      Try Connect
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {nativeIos && (
            <label className="toggle-row debug-toggle-row">
              <input
                type="checkbox"
                data-testid="toggle-midi-debug"
                checked={settings.showMidiDebug}
                onChange={(e) => onUpdateSettings({ showMidiDebug: e.target.checked })}
              />
              <span>
                <strong>Show MIDI Debug Tools</strong> — Diagnostics log &amp; CoreMIDI driver info
              </span>
            </label>
          )}

          {nativeIos && settings.showMidiDebug && (
            <div className="diag-panel" data-testid="midi-diagnostics-panel">
              <div className="diag-header">
                <strong>MIDI Debug &amp; Diagnostics</strong>
                <div className="diag-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={handleOpenApplePicker}
                  >
                    Apple Picker
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={handleRefreshDiagnostics}
                  >
                    Refresh
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={handleScanBle}
                  >
                    Rescan BLE
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={handleCopyLogs}
                  >
                    {copyStatus ?? 'Copy Log'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={() => void onClearLogs()}
                  >
                    Clear Log
                  </button>
                </div>
              </div>

              {midiDiagnostics && (
                <div className="diag-summary">
                  BT: <code>{midiDiagnostics.bluetoothState}</code> · Sources:{' '}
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

              <pre className="diag-log">
                {midiLogs.length > 0
                  ? midiLogs.join('\n')
                  : 'Tap Refresh or Rescan BLE to inspect handshake logs.'}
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

        <section className="modal-section" data-testid="credits-section">
          <h3>Score Sources &amp; Licenses</h3>
          <p className="muted-copy">
            All repertoire consists of human-composed scores with per-piece provenance shown in the
            Library and Practice headers:
          </p>
          <p className="muted-copy">
            <strong>PDMX Dataset</strong> (Long et al., 2024; Zenodo 15571083) — dataset licensed{' '}
            <strong>CC BY 4.0</strong>, individual scores CC0 1.0 / Public Domain Mark 1.0 (sliced
            and cleaned for sight-reading).
          </p>
          <p className="muted-copy">
            Also includes scores from <strong>DaCapo</strong> (MIT), <strong>Rexiano</strong>{' '}
            (GPL-3.0, optional), <strong>MuseTrainer</strong>, <strong>Open Hymnal Project</strong>,{' '}
            <strong>Nottingham Music Database</strong>, and <strong>music21 / CCARH</strong>{' '}
            (Public Domain). See <code>NOTICE.md</code> for full citations and App Store filtering.
          </p>
        </section>
      </div>
    </div>
  );
}

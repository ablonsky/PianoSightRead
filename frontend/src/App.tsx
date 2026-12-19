import { useCallback, useMemo, useState } from 'react';
import { getMetronomePulse } from './adapters/audio/meter';
import { DevMidiSimulator } from './components/DevMidiSimulator';
import { ImportScoreModal } from './components/ImportScoreModal';
import { ReviewDrawer } from './components/ReviewDrawer';
import { SettingsModal } from './components/SettingsModal';
import { SheetMusicView } from './components/SheetMusicView';
import { StatsModal } from './components/StatsModal';
import { ChordReadingScreen } from './screens/ChordReadingScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { midiPitchToName, usePracticeSession } from './state/usePracticeSession';

const MAJOR_KEYS: Record<number, string> = {
  [-7]: 'C♭',
  [-6]: 'G♭',
  [-5]: 'D♭',
  [-4]: 'A♭',
  [-3]: 'E♭',
  [-2]: 'B♭',
  [-1]: 'F',
  0: 'C',
  1: 'G',
  2: 'D',
  3: 'A',
  4: 'E',
  5: 'B',
  6: 'F♯',
  7: 'C♯',
};

const MINOR_KEYS: Record<number, string> = {
  [-7]: 'A♭',
  [-6]: 'E♭',
  [-5]: 'B♭',
  [-4]: 'F',
  [-3]: 'C',
  [-2]: 'G',
  [-1]: 'D',
  0: 'A',
  1: 'E',
  2: 'B',
  3: 'F♯',
  4: 'C♯',
  5: 'G♯',
  6: 'D♯',
  7: 'A♯',
};

function formatKey(fifths: number, mode: string): string {
  const isMinor = mode.toLowerCase() === 'minor';
  const tonic = (isMinor ? MINOR_KEYS : MAJOR_KEYS)[fifths] ?? 'C';
  return `${tonic} ${isMinor ? 'Min' : 'Maj'}`;
}

export function App() {
  const ps = usePracticeSession();
  const [screen, setScreen] = useState<'home' | 'library' | 'practice' | 'chord_reading'>('home');
  const [launchedFromLibrary, setLaunchedFromLibrary] = useState(false);
  const [mappedNoteIds, setMappedNoteIds] = useState<string[]>([]);
  const [showStats, setShowStats] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [importModalMode, setImportModalMode] = useState<'sight_reading' | 'lead_sheet' | null>(
    null,
  );
  const [pendingOpenLeadSheetId, setPendingOpenLeadSheetId] = useState<string | null>(null);

  const handleRendered = useCallback((ids: string[]) => {
    setMappedNoteIds(ids);
  }, []);

  const matchedExpectedCount = useMemo(() => {
    if (!ps.activeExcerpt || mappedNoteIds.length === 0) return 0;
    const mappedSet = new Set(mappedNoteIds);
    return ps.activeExcerpt.scoreEvents.filter((ev) => mappedSet.has(ev.note_id)).length;
  }, [ps.activeExcerpt, mappedNoteIds]);

  const isBusyPlaying = ps.phase === 'COUNT_IN' || ps.phase === 'PLAYING';
  const connectedPiano = ps.midiDevices.find((d) => d.source !== 'mock') ?? null;
  const activeExcerptPlayed = Boolean(
    ps.activeExcerpt && ps.playSummaries[ps.activeExcerpt.excerptId],
  );
  const activePulse = useMemo(
    () =>
      ps.activeExcerpt
        ? getMetronomePulse(
            ps.activeExcerpt.timeSigNum,
            ps.activeExcerpt.timeSigDen,
            ps.activeBpm,
          )
        : null,
    [ps.activeExcerpt, ps.activeBpm],
  );

  // Memoize the full corpus dropdown options so per-note live coloring never reconciles 500+ <option>s
  const excerptOptions = useMemo(
    () =>
      ps.allExcerpts.map((ex) => (
        <option key={ex.excerptId} value={ex.excerptId}>
          Grade {ex.gradeBand} ({Math.round(ex.difficultyRating)}) — {ex.title} · {ex.composer} (mm.{' '}
          {ex.measureStart}–{ex.measureEnd})
        </option>
      )),
    [ps.allExcerpts],
  );

  function handleGoHome() {
    ps.stopAndReturnToPreview();
    setLaunchedFromLibrary(false);
    setScreen('home');
  }

  function handleStartAdaptivePractice() {
    setLaunchedFromLibrary(false);
    setScreen('practice');
  }

  function handleSelectFromLibrary(excerptId: string) {
    setLaunchedFromLibrary(true);
    void ps.selectManualExcerpt(excerptId);
    setScreen('practice');
  }

  function handleOpenLibrary() {
    ps.stopAndReturnToPreview();
    setScreen('library');
  }

  function handleOpenChordReading() {
    ps.stopAndReturnToPreview();
    setLaunchedFromLibrary(false);
    setScreen('chord_reading');
  }

  return (
    <>
      {screen === 'home' ? (
        <HomeScreen
          engineInfo={ps.engineInfo}
          error={ps.error}
          profiles={ps.profiles}
          activeProfileId={ps.activeProfileId}
          activeProfileName={ps.activeProfileName}
          profile={ps.profile}
          userGrade={ps.userGrade}
          skills={ps.skills}
          recentAttempts={ps.recentAttempts}
          connectedPiano={connectedPiano}
          corpusLabel={ps.corpusLabel}
          excerptCount={ps.allExcerpts.length}
          leadSheetCount={ps.allLeadSheets.length}
          unseenInBandCount={ps.unseenInBandCount}
          targetWeaknesses={ps.settings.targetWeaknesses}
          ready={ps.phase !== 'LOADING' && ps.activeExcerpt !== null}
          onSwitchProfile={(id) => void ps.switchProfile(id)}
          onStartPractice={handleStartAdaptivePractice}
          onOpenLibrary={handleOpenLibrary}
          onOpenChordReading={handleOpenChordReading}
          onOpenStats={() => setShowStats(true)}
          onOpenSettings={() => setShowSettings(true)}
        />
      ) : screen === 'library' ? (
        <LibraryScreen
          excerpts={ps.allExcerpts}
          playSummaries={ps.playSummaries}
          corpusLabel={ps.corpusLabel}
          connectedPiano={connectedPiano}
          onSelectExcerpt={handleSelectFromLibrary}
          onDeleteUserExcerpt={(id) => void ps.deleteUserExcerpt(id)}
          onOpenImport={() => setImportModalMode('sight_reading')}
          onGoHome={handleGoHome}
          onOpenSettings={() => setShowSettings(true)}
        />
      ) : screen === 'chord_reading' ? (
        <ChordReadingScreen
          leadSheets={ps.allLeadSheets}
          playSummaries={ps.leadSheetPlaySummaries}
          connectedPiano={connectedPiano}
          liveColoring={ps.settings.liveColoring}
          continuousMetronome={ps.settings.continuousMetronome}
          pendingOpenLeadSheetId={pendingOpenLeadSheetId}
          onClearPendingLeadSheet={() => setPendingOpenLeadSheetId(null)}
          loadLeadSheetDetail={ps.loadLeadSheetDetail}
          saveLeadSheetResult={ps.saveLeadSheetResult}
          onDeleteUserLeadSheet={ps.deleteUserLeadSheet}
          onOpenImport={() => setImportModalMode('lead_sheet')}
          subscribeRawMidi={ps.subscribeRawMidi}
          startMetronomeCountIn={ps.startMetronomeCountIn}
          stopMetronome={ps.stopMetronome}
          onGoHome={handleGoHome}
          onOpenSettings={() => setShowSettings(true)}
        />
      ) : (
        <div className="app-layout" data-testid="practice-screen">
          <header className={`top-bar ${isBusyPlaying ? 'top-bar-dimmed' : ''}`}>
            <div className="brand-group">
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                data-testid="back-home-btn"
                onClick={handleGoHome}
              >
                ← Home
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                data-testid="open-library-btn"
                onClick={handleOpenLibrary}
              >
                Library
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                data-testid="open-stats-btn"
                onClick={() => setShowStats(true)}
              >
                Stats
              </button>
              <h1>PianoSightRead</h1>
              {ps.userGrade && (
                <span className="pill pill-rating" data-testid="user-rating-pill">
                  {ps.userGrade.label} ({Math.round(ps.profile.rating)})
                  {ps.profile.rating_rd > 120 ? ' · Calibrating' : ''}
                </span>
              )}
            </div>

            <div className="top-bar-right">
              <button
                type="button"
                className={`pill pill-button ${connectedPiano ? 'pill-connected' : 'pill-disconnected'}`}
                data-testid="piano-status-pill"
                onClick={() => setShowSettings(true)}
              >
                {connectedPiano ? `● ${connectedPiano.name}` : '○ Connect Piano'}
              </button>

              <span className="pill" data-testid="engine-status">
                {ps.error
                  ? `Error: ${ps.error}`
                  : ps.engineInfo
                    ? `${ps.engineInfo.name} v${ps.engineInfo.version} · Schema v${ps.engineInfo.corpus_schema_version}`
                    : 'Loading Engine...'}
              </span>

              <button
                type="button"
                className="btn btn-secondary btn-compact"
                data-testid="open-settings-btn"
                onClick={() => setShowSettings(true)}
              >
                Settings &amp; MIDI
              </button>
            </div>
          </header>

          {ps.activeExcerpt && (
            <section className="meta-strip" data-testid="excerpt-meta">
              <div className="meta-title">
                <strong data-testid="excerpt-title">{ps.activeExcerpt.title}</strong>
                <span className="meta-composer" data-testid="excerpt-composer">
                  {ps.activeExcerpt.composer} · mm. {ps.activeExcerpt.measureStart}–
                  {ps.activeExcerpt.measureEnd}
                </span>
                <span className="meta-source" data-testid="excerpt-source">
                  Source: {ps.activeExcerpt.source} ({ps.activeExcerpt.sourceLicense})
                </span>
              </div>
              <div className="meta-badges">
                <span className="badge badge-grade" data-testid="grade-output">
                  Excerpt Grade {ps.activeExcerpt.gradeBand} (
                  {Math.round(ps.activeExcerpt.difficultyRating)})
                </span>
                <div className="tempo-stepper" data-testid="tempo-stepper">
                  <button
                    type="button"
                    className="tempo-step-btn"
                    aria-label="Decrease tempo by 5 BPM"
                    disabled={isBusyPlaying || ps.activeBpm <= 40}
                    onClick={() => ps.adjustTempo(-5)}
                  >
                    −
                  </button>
                  <span className="tempo-value" data-testid="tempo-value">
                    {activePulse?.tempoBadge ?? `♩ = ${ps.activeBpm}`}
                  </span>
                  <button
                    type="button"
                    className="tempo-step-btn"
                    aria-label="Increase tempo by 5 BPM"
                    disabled={isBusyPlaying || ps.activeBpm >= 160}
                    onClick={() => ps.adjustTempo(5)}
                  >
                    +
                  </button>
                  {ps.tempoOverrideBpm !== null && (
                    <button
                      type="button"
                      className="tempo-reset-btn"
                      title={`Reset to default (${ps.activeExcerpt.suggestedBpm} BPM)`}
                      disabled={isBusyPlaying}
                      onClick={ps.resetTempo}
                    >
                      ↺
                    </button>
                  )}
                </div>
                <span className="badge">
                  {ps.activeExcerpt.timeSigNum}/{ps.activeExcerpt.timeSigDen}
                </span>
                <span className="badge">
                  {formatKey(ps.activeExcerpt.keyFifths, ps.activeExcerpt.mode)}
                </span>
                <span className="badge badge-muted" data-testid="note-mapping-status">
                  Notes mapped: {matchedExpectedCount}/{ps.activeExcerpt.scoreEvents.length}
                </span>
              </div>
            </section>
          )}

          {ps.phase === 'COUNT_IN' && (
            <div className="count-in-banner" data-testid="count-in-banner">
              <span className="count-in-label">
                Count-In ({ps.activeExcerpt?.timeSigNum ?? 4}/{ps.activeExcerpt?.timeSigDen ?? 4}
                {activePulse ? ` · ${activePulse.pulseLabel}` : ''}):
              </span>
              <div className="count-in-beats">
                {Array.from({ length: activePulse?.clicksPerBar ?? 4 }, (_, idx) => {
                  const beatNum = idx + 1;
                  const isActive = ps.countInBeat === beatNum;
                  const isSecondary = activePulse?.secondaryAccentBeat === beatNum;
                  return (
                    <span
                      key={beatNum}
                      className={`beat-dot ${beatNum === 1 ? 'beat-accent' : ''} ${
                        isSecondary ? 'beat-secondary' : ''
                      } ${isActive ? 'beat-active' : ''}`}
                    >
                      {beatNum}
                    </span>
                  );
                })}
              </div>
              <span className="count-in-hint">→ Play on next beat 1</span>
            </div>
          )}

          {ps.phase === 'WAIT_MODE' && (
            <div className="wait-banner" data-testid="wait-mode-banner">
              <span>
                <strong>Wait Mode (Unrated):</strong> Step {ps.waitProgress.step} /{' '}
                {ps.waitProgress.total}
              </span>
              {ps.wrongPitchFlash !== null && (
                <span className="wrong-flash">
                  Try again (pressed {midiPitchToName(ps.wrongPitchFlash)})
                </span>
              )}
            </div>
          )}

          <main className="paper-stage" data-testid="paper-stage">
            <SheetMusicView
              mxlBlob={ps.activeExcerpt?.mxlBlob ?? null}
              measureCount={ps.activeExcerpt?.measureCount ?? 8}
              noteGrades={ps.noteGrades}
              extraNotes={ps.phase === 'REVIEW' ? (ps.lastResult?.extra_note_events ?? []) : []}
              keyFifths={ps.activeExcerpt?.keyFifths ?? 0}
              onRendered={handleRendered}
            />
          </main>

          {ps.phase === 'REVIEW' && ps.lastResult ? (
            <ReviewDrawer
              result={ps.lastResult}
              preloadedNext={ps.preloadedNext}
              onNextExcerpt={() => {
                setLaunchedFromLibrary(false);
                void ps.loadNextExcerpt();
              }}
              onRetryTempoMode={() => ps.startTempoSession('unrated_tempo')}
              onRetryWaitMode={ps.startWaitMode}
            />
          ) : (
            <footer className="action-bar" data-testid="practice-action-bar">
              <div className="action-buttons">
                {ps.phase === 'PREVIEW' && (
                  <>
                    {launchedFromLibrary ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-primary"
                          data-testid="start-count-in-btn"
                          disabled={!ps.activeExcerpt || mappedNoteIds.length === 0}
                          onClick={() => ps.startTempoSession('unrated_tempo')}
                        >
                          ▶ Start (Unrated)
                        </button>
                        {!activeExcerptPlayed && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            data-testid="library-play-rated-btn"
                            disabled={!ps.activeExcerpt || mappedNoteIds.length === 0}
                            onClick={() => ps.startTempoSession('rated_tempo')}
                          >
                            ★ Play Rated
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-testid="start-count-in-btn"
                        disabled={!ps.activeExcerpt || mappedNoteIds.length === 0}
                        onClick={() => ps.startTempoSession('rated_tempo')}
                      >
                        ▶ Start (Rated)
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-testid="start-wait-btn"
                      disabled={!ps.activeExcerpt || mappedNoteIds.length === 0}
                      onClick={ps.startWaitMode}
                    >
                      Wait Mode
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-testid="next-excerpt-btn"
                      disabled={ps.allExcerpts.length <= 1}
                      onClick={() => {
                        setLaunchedFromLibrary(false);
                        void ps.loadNextExcerpt();
                      }}
                    >
                      Next →
                    </button>
                  </>
                )}

                {(ps.phase === 'COUNT_IN' || ps.phase === 'PLAYING') && (
                  <>
                    <span className="badge badge-grade" data-testid="playing-status-badge">
                      {ps.phase === 'COUNT_IN'
                        ? 'Count-In...'
                        : ps.activeMode === 'unrated_tempo'
                          ? 'Playing (Unrated) — auto-grades on finish'
                          : 'Playing (Rated) — auto-grades on finish'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-testid="cancel-play-btn"
                      onClick={ps.stopAndReturnToPreview}
                    >
                      Cancel
                    </button>
                  </>
                )}

                {ps.phase === 'WAIT_MODE' && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    data-testid="exit-wait-btn"
                    onClick={ps.stopAndReturnToPreview}
                  >
                    Exit Wait Mode
                  </button>
                )}
              </div>

              <div className="picker-inline">
                <label htmlFor="excerpt-select" className="sr-only">
                  Jump to Excerpt
                </label>
                <select
                  id="excerpt-select"
                  data-testid="excerpt-select"
                  className="excerpt-select"
                  value={ps.activeExcerpt?.excerptId ?? ''}
                  disabled={isBusyPlaying || ps.allExcerpts.length === 0}
                  onChange={(e) => void ps.selectManualExcerpt(e.target.value)}
                >
                  {excerptOptions}
                </select>
              </div>
            </footer>
          )}

          {import.meta.env.DEV && (
            <DevMidiSimulator
              phase={ps.phase}
              qwertyEnabled={ps.qwertyEnabled}
              qwertyOctave={ps.qwertyOctave}
              activeMockPitch={ps.activeMockPitch}
              lastPlayedNote={ps.lastPlayedNote}
              onToggleQwerty={ps.setQwertyEnabled}
              onChangeOctave={ps.setQwertyOctave}
              onPlayPitch={ps.triggerMockPitch}
              onSimulateRated={(simProfile) => void ps.runSimulatedRatedAttempt(simProfile)}
              onPlayNextWaitChord={ps.playNextWaitChord}
            />
          )}
        </div>
      )}

      {showStats && (
        <StatsModal
          profile={ps.profile}
          grade={ps.userGrade}
          skills={ps.skills}
          recentAttempts={ps.recentAttempts}
          corpusLabel={ps.corpusLabel}
          totalExcerpts={ps.allExcerpts.length}
          unseenInBandCount={ps.unseenInBandCount}
          targetWeaknesses={ps.settings.targetWeaknesses}
          onToggleTargetWeaknesses={(enabled) => void ps.updateSettings({ targetWeaknesses: enabled })}
          onClose={() => setShowStats(false)}
        />
      )}

      {showSettings && (
        <SettingsModal
          profiles={ps.profiles}
          activeProfileId={ps.activeProfileId}
          settings={ps.settings}
          midiDevices={ps.midiDevices}
          blePeripherals={ps.blePeripherals}
          bleStatus={ps.bleStatus}
          midiDiagnostics={ps.midiDiagnostics}
          midiLogs={ps.midiLogs}
          lastPlayedNote={ps.lastPlayedNote}
          onUpdateSettings={(patch) => void ps.updateSettings(patch)}
          onSwitchProfile={ps.switchProfile}
          onCreateProfile={ps.createProfile}
          onRenameProfile={ps.renameProfile}
          onDeleteProfile={ps.deleteProfile}
          onConnectMidi={ps.connectMidi}
          onPairNewPiano={ps.pairNewPiano}
          onOpenApplePicker={ps.openAppleMidiPicker}
          onRefreshDiagnostics={ps.refreshMidiDiagnostics}
          onScanBleMidi={ps.scanBleMidi}
          onConnectBlePeripheral={ps.connectBlePeripheral}
          onDisconnectBlePeripheral={ps.disconnectBlePeripheral}
          onForgetBlePeripheral={ps.forgetBlePeripheral}
          onResetBluetoothMidi={ps.resetBluetoothMidi}
          onClearLogs={ps.clearMidiLogs}
          onResetCalibration={(r) => void ps.resetCalibration(r)}
          onClose={() => setShowSettings(false)}
        />
      )}

      {importModalMode && (
        <ImportScoreModal
          defaultMode={importModalMode}
          onImportExcerpt={async (detail, openImmediately = true) => {
            await ps.importUserExcerpt(detail);
            if (openImmediately) {
              handleSelectFromLibrary(detail.excerptId);
            }
          }}
          onImportLeadSheet={async (detail, openImmediately = true) => {
            await ps.importUserLeadSheet(detail);
            if (openImmediately) {
              setPendingOpenLeadSheetId(detail.leadSheetId);
              setScreen('chord_reading');
            }
          }}
          onSyncNativeInbox={ps.syncNativeInbox}
          onClose={() => setImportModalMode(null)}
        />
      )}
    </>
  );
}

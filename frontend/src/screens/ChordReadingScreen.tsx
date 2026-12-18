import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getMetronomePulse } from '../adapters/audio/meter';
import type { LeadSheetDetail, LeadSheetSummary } from '../adapters/db/types';
import type { LeadSheetPlaySummary, SaveLeadSheetAttemptInput } from '../adapters/db/userDb';
import {
  createChordReadingSession,
  type ChordGrade,
  type ChordReadingResult,
  type ChordReadingSessionHandle,
  type MidiInputEvent,
  type NoteGrade,
} from '../adapters/engine';
import type { MidiDeviceInfo } from '../adapters/midi/types';
import { SheetMusicView } from '../components/SheetMusicView';
import type { NoteGradeColor } from '../renderer/types';

export interface ChordReadingScreenProps {
  leadSheets: LeadSheetSummary[];
  playSummaries: Record<string, LeadSheetPlaySummary>;
  connectedPiano: MidiDeviceInfo | null;
  liveColoring: boolean;
  continuousMetronome: boolean;
  pendingOpenLeadSheetId?: string | null;
  onClearPendingLeadSheet?: () => void;
  loadLeadSheetDetail: (id: string) => Promise<LeadSheetDetail | null>;
  saveLeadSheetResult: (input: SaveLeadSheetAttemptInput) => Promise<void>;
  onDeleteUserLeadSheet?: (id: string) => Promise<void>;
  onOpenImport?: () => void;
  subscribeRawMidi: (listener: (event: MidiInputEvent) => void) => () => void;
  startMetronomeCountIn: (opts: {
    bpm: number;
    beatsPerBar: number;
    secondaryAccentBeat?: number;
    continuousAfterCountIn: boolean;
    onScheduled?: (playStartPerfMs: number) => void;
    onBeat: (beatNum: number, isCountIn: boolean) => void;
    onPlayStart: (startPerfMs: number) => void;
  }) => void;
  stopMetronome: () => void;
  onGoHome: () => void;
  onOpenSettings: () => void;
}

type ChordPhase = 'PREVIEW' | 'COUNT_IN' | 'PLAYING' | 'REVIEW';

const PC_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function formatPitchClasses(pcs: number[]): string {
  return pcs.map((pc) => PC_NAMES[((pc % 12) + 12) % 12]).join('–');
}

function noteGradeToColor(grade: NoteGrade): NoteGradeColor {
  if (grade === 'correct') return 'correct';
  if (grade === 'timing_off') return 'timing_off';
  return 'missed';
}

function chordGradeBadgeClass(grade: ChordGrade): string {
  if (grade === 'correct') return 'chord-pill-correct';
  if (grade === 'partial') return 'chord-pill-partial';
  return 'chord-pill-missed';
}

function formatKey(fifths: number, mode: string): string {
  const majors = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
  const minors = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];
  const idx = Math.max(0, Math.min(14, fifths + 7));
  return mode === 'minor' ? `${minors[idx]} Min` : `${majors[idx]} Maj`;
}

export function ChordReadingScreen({
  leadSheets,
  playSummaries,
  connectedPiano,
  liveColoring,
  continuousMetronome,
  pendingOpenLeadSheetId,
  onClearPendingLeadSheet,
  loadLeadSheetDetail,
  saveLeadSheetResult,
  onDeleteUserLeadSheet,
  onOpenImport,
  subscribeRawMidi,
  startMetronomeCountIn,
  stopMetronome,
  onGoHome,
  onOpenSettings,
}: ChordReadingScreenProps) {
  const [subView, setSubView] = useState<'practice' | 'library'>('practice');
  const [activeSheet, setActiveSheet] = useState<LeadSheetDetail | null>(null);
  const [phase, setPhase] = useState<ChordPhase>('PREVIEW');
  const [countInBeat, setCountInBeat] = useState<number>(0);
  const [transpose, setTranspose] = useState<number>(0);
  const [tempoOverrideBpm, setTempoOverrideBpm] = useState<number | null>(null);
  const [noteGrades, setNoteGrades] = useState<Record<string, NoteGradeColor>>({});
  const [lastResult, setLastResult] = useState<ChordReadingResult | null>(null);

  // Fake Book Library filters
  const [search, setSearch] = useState('');
  const [eraFilter, setEraFilter] = useState<'all' | 'christmas' | 'broadway' | 'uploads'>('all');
  const [playedFilter, setPlayedFilter] = useState<'all' | 'unplayed' | 'played'>('all');

  const sessionRef = useRef<ChordReadingSessionHandle | null>(null);
  const tickRef = useRef<number | null>(null);
  const playStartPerfMsRef = useRef<number>(0);
  const phaseRef = useRef<ChordPhase>('PREVIEW');
  phaseRef.current = phase;
  const activeSheetRef = useRef<LeadSheetDetail | null>(null);
  activeSheetRef.current = activeSheet;
  const transposeRef = useRef<number>(0);
  transposeRef.current = transpose;
  const tempoOverrideRef = useRef<number | null>(null);
  tempoOverrideRef.current = tempoOverrideBpm;

  const stopPlayback = useCallback(() => {
    stopMetronome();
    if (tickRef.current !== null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
    if (sessionRef.current) {
      sessionRef.current.free();
      sessionRef.current = null;
    }
  }, [stopMetronome]);

  const openLeadSheet = useCallback(
    async (id: string) => {
      stopPlayback();
      setNoteGrades({});
      setLastResult(null);
      setCountInBeat(0);
      setTranspose(0);
      setTempoOverrideBpm(null);
      setPhase('PREVIEW');
      const detail = await loadLeadSheetDetail(id);
      if (detail) {
        setActiveSheet(detail);
        setSubView('practice');
      }
    },
    [loadLeadSheetDetail, stopPlayback],
  );

  // Open newly imported lead sheet automatically if requested
  useEffect(() => {
    if (!pendingOpenLeadSheetId) return;
    void openLeadSheet(pendingOpenLeadSheetId).then(() => {
      onClearPendingLeadSheet?.();
    });
  }, [pendingOpenLeadSheetId, openLeadSheet, onClearPendingLeadSheet]);

  // Auto-load the first unseen lead sheet on entry
  useEffect(() => {
    if (activeSheet || leadSheets.length === 0) return;
    const firstUnseen = leadSheets.find((ls) => !playSummaries[ls.leadSheetId]) ?? leadSheets[0];
    void openLeadSheet(firstUnseen.leadSheetId);
  }, [activeSheet, leadSheets, openLeadSheet, playSummaries]);

  useEffect(() => {
    return () => {
      stopPlayback();
    };
  }, [stopPlayback]);

  const finalizeChordSession = useCallback(async () => {
    const session = sessionRef.current;
    const sheet = activeSheetRef.current;
    if (!session || !sheet) return;

    const result = session.finish();
    stopPlayback();

    const grades: Record<string, NoteGradeColor> = {};
    for (const outcome of result.melody_outcomes) {
      grades[outcome.note_id] = noteGradeToColor(outcome.grade);
    }
    setNoteGrades(grades);
    setLastResult(result);
    setPhase('REVIEW');

    await saveLeadSheetResult({
      leadSheetId: sheet.leadSheetId,
      title: sheet.title,
      composer: sheet.composer,
      transposeSemitones: transposeRef.current,
      melodyAccuracy: result.melody_accuracy,
      chordAccuracy: result.chord_accuracy,
      compositeScore: result.composite_score,
    });
  }, [saveLeadSheetResult, stopPlayback]);

  // Subscribe to shared MIDI input while playing a lead sheet (including early Beat 1 at end of count-in)
  useEffect(() => {
    return subscribeRawMidi((event) => {
      const session = sessionRef.current;
      const curPhase = phaseRef.current;
      if (!session) return;
      if (curPhase === 'COUNT_IN') {
        if (
          playStartPerfMsRef.current <= 0 ||
          event.timestamp_ms < playStartPerfMsRef.current - 450
        ) {
          return;
        }
      } else if (curPhase !== 'PLAYING') {
        return;
      }
      const rel: MidiInputEvent = {
        ...event,
        timestamp_ms: event.timestamp_ms - playStartPerfMsRef.current,
      };
      const delta = session.pushMidi(rel);
      if (delta.newly_graded.length > 0) {
        setNoteGrades((prev) => {
          const next = { ...prev };
          for (const o of delta.newly_graded) {
            next[o.note_id] = noteGradeToColor(o.grade);
          }
          return next;
        });
      }
    });
  }, [subscribeRawMidi]);

  const startCountIn = useCallback(() => {
    const sheet = activeSheetRef.current;
    if (!sheet) return;

    stopPlayback();
    setNoteGrades({});
    setLastResult(null);
    setCountInBeat(1);
    setPhase('COUNT_IN');

    const bpm = Math.max(40, Math.min(160, tempoOverrideRef.current ?? sheet.suggestedBpm));
    const pulse = getMetronomePulse(sheet.timeSigNum, sheet.timeSigDen, bpm);

    const session = createChordReadingSession(
      {
        lead_sheet_id: sheet.leadSheetId,
        suggested_bpm: bpm,
        transpose_semitones: transposeRef.current,
        melody_notes: sheet.melodyEvents,
        chords: sheet.chordEvents,
      },
      {
        bpm,
        live_coloring: liveColoring,
        continuous_metronome: continuousMetronome,
      },
    );
    sessionRef.current = session;

    playStartPerfMsRef.current = 0;
    startMetronomeCountIn({
      bpm: pulse.clickBpm,
      beatsPerBar: pulse.clicksPerBar,
      secondaryAccentBeat: pulse.secondaryAccentBeat,
      continuousAfterCountIn: continuousMetronome,
      onScheduled: (scheduledStartMs) => {
        playStartPerfMsRef.current = scheduledStartMs;
      },
      onBeat: (beatNum, isCountIn) => {
        if (isCountIn) setCountInBeat(beatNum);
      },
      onPlayStart: (startPerfMs) => {
        playStartPerfMsRef.current = startPerfMs;
        setCountInBeat(0);
        setPhase('PLAYING');

        tickRef.current = window.setInterval(() => {
          const activeSession = sessionRef.current;
          if (!activeSession) return;
          const elapsed = performance.now() - playStartPerfMsRef.current;
          const delta = activeSession.tick(elapsed);
          if (delta.newly_graded.length > 0) {
            setNoteGrades((prev) => {
              const next = { ...prev };
              for (const o of delta.newly_graded) {
                next[o.note_id] = noteGradeToColor(o.grade);
              }
              return next;
            });
          }
          if (delta.completed) {
            void finalizeChordSession();
          }
        }, 25);
      },
    });
  }, [
    continuousMetronome,
    finalizeChordSession,
    liveColoring,
    startMetronomeCountIn,
    stopPlayback,
  ]);

  const loadNextUnseenSheet = useCallback(() => {
    if (leadSheets.length <= 1) return;
    const currentId = activeSheet?.leadSheetId;
    const unseen = leadSheets.find(
      (ls) => ls.leadSheetId !== currentId && !playSummaries[ls.leadSheetId],
    );
    if (unseen) {
      void openLeadSheet(unseen.leadSheetId);
      return;
    }
    const idx = leadSheets.findIndex((ls) => ls.leadSheetId === currentId);
    const next = leadSheets[(idx + 1) % leadSheets.length];
    void openLeadSheet(next.leadSheetId);
  }, [activeSheet?.leadSheetId, leadSheets, openLeadSheet, playSummaries]);

  // Windows dev helper: simulate playing melody + LH broken-chord voicing
  const runSimulatedChordRun = useCallback(async () => {
    const sheet = activeSheetRef.current;
    if (!sheet) return;
    stopPlayback();
    setNoteGrades({});
    setLastResult(null);

    const shift = transposeRef.current;
    const bpm = Math.max(40, Math.min(160, tempoOverrideRef.current ?? sheet.suggestedBpm));
    const msPerBeat = 60_000 / Math.max(40, bpm);
    const session = createChordReadingSession(
      {
        lead_sheet_id: sheet.leadSheetId,
        suggested_bpm: bpm,
        transpose_semitones: shift,
        melody_notes: sheet.melodyEvents,
        chords: sheet.chordEvents,
      },
      {
        bpm,
        live_coloring: false,
        continuous_metronome: false,
      },
    );
    sessionRef.current = session;

    const events: MidiInputEvent[] = [];
    for (const n of sheet.melodyEvents) {
      if (n.is_tied_continuation) continue;
      events.push({
        kind: 'note_on',
        midi_pitch: Math.max(21, Math.min(108, n.midi_pitch + shift)),
        velocity: 84,
        timestamp_ms: n.onset_beats * msPerBeat,
      });
    }
    for (const ch of sheet.chordEvents) {
      // Simulate a natural broken-chord / waltz LH accompaniment in octave 3
      const pcs = ch.chord_pcs.map((pc) => (((pc + shift) % 12) + 12) % 12);
      const baseMs = ch.onset_beats * msPerBeat;
      if (pcs.length > 0) {
        events.push({
          kind: 'note_on',
          midi_pitch: 48 + pcs[0],
          velocity: 74,
          timestamp_ms: baseMs + 10,
        });
      }
      if (pcs.length > 1) {
        events.push({
          kind: 'note_on',
          midi_pitch: 48 + pcs[1],
          velocity: 70,
          timestamp_ms: baseMs + Math.min(msPerBeat * 0.5, ch.duration_beats * msPerBeat * 0.4),
        });
      }
    }
    events.sort((a, b) => a.timestamp_ms - b.timestamp_ms);
    for (const ev of events) {
      session.pushMidi(ev);
    }

    await finalizeChordSession();
  }, [finalizeChordSession, stopPlayback]);

  const isBroadwayOrSongbook = useCallback((era: string | null | undefined) => {
    const lower = (era ?? '').toLowerCase();
    return (
      lower.includes('broadway') ||
      lower.includes('songbook') ||
      lower.includes('showtune') ||
      lower.includes('musical') ||
      lower.includes('vintage') ||
      lower.includes('ragtime')
    );
  }, []);

  const filteredSheets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leadSheets.filter((ls) => {
      if (q) {
        const hay = `${ls.title} ${ls.composer} ${ls.era ?? ''} ${ls.chordSymbols.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (eraFilter === 'christmas' && !(ls.era ?? '').toLowerCase().includes('christmas')) {
        return false;
      }
      if (eraFilter === 'broadway' && !isBroadwayOrSongbook(ls.era)) {
        return false;
      }
      if (eraFilter === 'uploads' && !ls.leadSheetId.startsWith('user_')) {
        return false;
      }
      const isPlayed = Boolean(playSummaries[ls.leadSheetId]);
      if (playedFilter === 'played' && !isPlayed) return false;
      if (playedFilter === 'unplayed' && isPlayed) return false;
      return true;
    });
  }, [leadSheets, playSummaries, search, eraFilter, playedFilter, isBroadwayOrSongbook]);

  const userUploadCount = useMemo(
    () => leadSheets.filter((ls) => ls.leadSheetId.startsWith('user_')).length,
    [leadSheets],
  );

  const christmasLeadSheetCount = useMemo(
    () => leadSheets.filter((ls) => (ls.era ?? '').toLowerCase().includes('christmas')).length,
    [leadSheets],
  );

  const broadwayLeadSheetCount = useMemo(
    () => leadSheets.filter((ls) => isBroadwayOrSongbook(ls.era)).length,
    [leadSheets, isBroadwayOrSongbook],
  );

  const playedLeadSheetCount = useMemo(
    () => leadSheets.filter((ls) => Boolean(playSummaries[ls.leadSheetId])).length,
    [leadSheets, playSummaries],
  );

  const isBusy = phase === 'COUNT_IN' || phase === 'PLAYING';
  const activeBpm = Math.max(
    40,
    Math.min(160, tempoOverrideBpm ?? activeSheet?.suggestedBpm ?? 76),
  );
  const activePulse = useMemo(
    () =>
      activeSheet
        ? getMetronomePulse(activeSheet.timeSigNum, activeSheet.timeSigDen, activeBpm)
        : null,
    [activeSheet, activeBpm],
  );

  return (
    <div className="app-layout" data-testid="chord-reading-screen">
      <header className={`top-bar ${isBusy ? 'top-bar-dimmed' : ''}`}>
        <div className="brand-group">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            data-testid="chord-back-home-btn"
            onClick={() => {
              stopPlayback();
              onGoHome();
            }}
          >
            ← Home
          </button>
          <h1>Chord Reading (Fake Book)</h1>
          <span className="pill">Unrated · Separate from Sight-Reading ELO</span>
        </div>

        <div className="top-bar-right">
          {onOpenImport && (
            <button
              type="button"
              className="btn btn-primary btn-compact"
              data-testid="chord-import-btn"
              disabled={isBusy}
              onClick={onOpenImport}
            >
              + Import MusicXML
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            data-testid="chord-toggle-library-btn"
            disabled={isBusy}
            onClick={() => setSubView((v) => (v === 'practice' ? 'library' : 'practice'))}
          >
            {subView === 'practice'
              ? `Fake Book Library (${leadSheets.length})`
              : '← Back to Chart'}
          </button>
          <button
            type="button"
            className={`pill pill-button ${connectedPiano ? 'pill-connected' : 'pill-disconnected'}`}
            onClick={onOpenSettings}
          >
            {connectedPiano ? `● ${connectedPiano.name}` : '○ Connect Piano'}
          </button>
        </div>
      </header>

      {subView === 'library' ? (
        <>
          <section className="library-controls">
            <div className="library-search-row">
              <input
                type="search"
                className="library-search-input"
                data-testid="chord-library-search"
                placeholder="Search Fake Book by title, composer, or chord symbol (e.g. G7, Dm, Broadway, Christmas)..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="library-chip-row">
              <button
                type="button"
                className={`filter-chip ${eraFilter === 'all' && playedFilter === 'all' ? 'chip-active' : ''}`}
                onClick={() => {
                  setEraFilter('all');
                  setPlayedFilter('all');
                  setSearch('');
                }}
              >
                All ({leadSheets.length})
              </button>
              <button
                type="button"
                className={`filter-chip ${eraFilter === 'christmas' ? 'chip-active' : ''}`}
                data-testid="chord-chip-christmas"
                onClick={() => setEraFilter((v) => (v === 'christmas' ? 'all' : 'christmas'))}
              >
                Christmas ({christmasLeadSheetCount})
              </button>
              <button
                type="button"
                className={`filter-chip ${eraFilter === 'broadway' ? 'chip-active' : ''}`}
                data-testid="chord-chip-broadway"
                onClick={() => setEraFilter((v) => (v === 'broadway' ? 'all' : 'broadway'))}
              >
                Broadway / Songbook ({broadwayLeadSheetCount})
              </button>
              {userUploadCount > 0 && (
                <button
                  type="button"
                  className={`filter-chip ${eraFilter === 'uploads' ? 'chip-active' : ''}`}
                  data-testid="chord-chip-uploads"
                  onClick={() => setEraFilter((v) => (v === 'uploads' ? 'all' : 'uploads'))}
                >
                  My Uploads ({userUploadCount})
                </button>
              )}
              <button
                type="button"
                className={`filter-chip ${playedFilter === 'unplayed' ? 'chip-active' : ''}`}
                onClick={() => setPlayedFilter((v) => (v === 'unplayed' ? 'all' : 'unplayed'))}
              >
                Unplayed
              </button>
              <button
                type="button"
                className={`filter-chip ${playedFilter === 'played' ? 'chip-active' : ''}`}
                onClick={() => setPlayedFilter((v) => (v === 'played' ? 'all' : 'played'))}
              >
                Played ({playedLeadSheetCount})
              </button>
            </div>
          </section>

          <main className="library-list-stage" data-testid="chord-library-list">
            <ul className="library-card-list">
              {filteredSheets.map((ls) => {
                const sum = playSummaries[ls.leadSheetId];
                return (
                  <li key={ls.leadSheetId} className="library-card" data-testid="chord-library-item">
                    <div className="library-card-main">
                      <div className="library-card-title-row">
                        <strong>{ls.title}</strong>
                        {sum ? (
                          <span className="badge badge-played">
                            ✓ Played · Best {Math.round(sum.bestScore * 100)}%
                          </span>
                        ) : (
                          <span className="badge badge-unplayed">Unplayed</span>
                        )}
                      </div>
                      <div className="library-card-sub">
                        <span>{ls.composer}</span>
                        {ls.era && <span>· {ls.era}</span>}
                        <span className="library-card-source">
                          · {ls.source} ({ls.sourceLicense})
                        </span>
                      </div>
                      <div className="library-card-badges">
                        <span className="badge badge-grade">Grade {ls.gradeBand}</span>
                        <span className="badge">{ls.measureCount} bars</span>
                        <span className="badge">♩ = {ls.suggestedBpm}</span>
                        <span className="badge">
                          {ls.timeSigNum}/{ls.timeSigDen}
                        </span>
                        <span className="badge">{formatKey(ls.keyFifths, ls.mode)}</span>
                        <span className="badge badge-muted">
                          Chords: {ls.chordSymbols.slice(0, 7).join(' · ')}
                          {ls.chordSymbols.length > 7 ? ' …' : ''}
                        </span>
                      </div>
                    </div>
                    <div className="library-card-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-compact"
                        data-testid="chord-library-open-btn"
                        onClick={() => void openLeadSheet(ls.leadSheetId)}
                      >
                        Play Chart →
                      </button>
                      {ls.leadSheetId.startsWith('user_') && onDeleteUserLeadSheet && (
                        <button
                          type="button"
                          className="btn btn-compact btn-danger-ghost"
                          data-testid="chord-delete-upload-btn"
                          onClick={() => void onDeleteUserLeadSheet(ls.leadSheetId)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </main>
        </>
      ) : (
        <>
          {activeSheet && (
            <section className="meta-strip" data-testid="chord-sheet-meta">
              <div className="meta-title">
                <strong data-testid="chord-sheet-title">{activeSheet.title}</strong>
                <span className="meta-composer">
                  {activeSheet.composer} · {activeSheet.measureCount} bars
                </span>
                <span className="meta-source">
                  Source: {activeSheet.source} ({activeSheet.sourceLicense})
                </span>
              </div>
              <div className="meta-badges">
                <span className="badge badge-grade">Lead Sheet Grade {activeSheet.gradeBand}</span>
                <div className="tempo-stepper" data-testid="chord-tempo-stepper">
                  <button
                    type="button"
                    className="tempo-step-btn"
                    aria-label="Decrease tempo by 5 BPM"
                    disabled={isBusy || activeBpm <= 40}
                    onClick={() => setTempoOverrideBpm(Math.max(40, activeBpm - 5))}
                  >
                    −
                  </button>
                  <span className="tempo-value">
                    {activePulse?.tempoBadge ?? `♩ = ${activeBpm}`}
                  </span>
                  <button
                    type="button"
                    className="tempo-step-btn"
                    aria-label="Increase tempo by 5 BPM"
                    disabled={isBusy || activeBpm >= 160}
                    onClick={() => setTempoOverrideBpm(Math.min(160, activeBpm + 5))}
                  >
                    +
                  </button>
                  {tempoOverrideBpm !== null && (
                    <button
                      type="button"
                      className="tempo-reset-btn"
                      title={`Reset to default (${activeSheet.suggestedBpm} BPM)`}
                      disabled={isBusy}
                      onClick={() => setTempoOverrideBpm(null)}
                    >
                      ↺
                    </button>
                  )}
                </div>
                <span className="badge">
                  {activeSheet.timeSigNum}/{activeSheet.timeSigDen}
                </span>
                <span className="badge">{formatKey(activeSheet.keyFifths, activeSheet.mode)}</span>
                <label className="transpose-picker">
                  <span>Transpose:</span>
                  <select
                    data-testid="chord-transpose-select"
                    value={transpose}
                    disabled={isBusy}
                    onChange={(e) => {
                      setNoteGrades({});
                      setLastResult(null);
                      setTranspose(Number(e.target.value));
                    }}
                  >
                    {[-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map((st) => (
                      <option key={st} value={st}>
                        {st === 0 ? 'Original Key' : st > 0 ? `+${st} st` : `${st} st`}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </section>
          )}

          {phase === 'COUNT_IN' && (
            <div className="count-in-banner" data-testid="chord-count-in-banner">
              <span className="count-in-label">
                Count-In ({activeSheet?.timeSigNum ?? 4}/{activeSheet?.timeSigDen ?? 4}
                {activePulse ? ` · ${activePulse.pulseLabel}` : ''}):
              </span>
              <div className="count-in-beats">
                {Array.from({ length: activePulse?.clicksPerBar ?? 4 }, (_, idx) => {
                  const beatNum = idx + 1;
                  const isSecondary = activePulse?.secondaryAccentBeat === beatNum;
                  return (
                    <span
                      key={beatNum}
                      className={`beat-dot ${beatNum === 1 ? 'beat-accent' : ''} ${
                        isSecondary ? 'beat-secondary' : ''
                      } ${countInBeat === beatNum ? 'beat-active' : ''}`}
                    >
                      {beatNum}
                    </span>
                  );
                })}
              </div>
              <span className="count-in-hint">RH melody + any valid LH chord voicing!</span>
            </div>
          )}

          <main className="paper-stage" data-testid="chord-paper-stage">
            {activeSheet ? (
              <SheetMusicView
                mxlBlob={activeSheet.mxlBlob}
                measureCount={activeSheet.measureCount}
                noteGrades={noteGrades}
                transposeSemitones={transpose}
              />
            ) : (
              <div className="library-empty">
                <p>No chorded lead sheets loaded in this corpus.</p>
              </div>
            )}
          </main>

          {phase === 'REVIEW' && lastResult ? (
            <section className="review-drawer" data-testid="chord-review-drawer">
              <div className="review-metrics">
                <div className="metric">
                  <span className="metric-label">Overall</span>
                  <strong className="metric-value" data-testid="chord-review-composite">
                    {Math.round(lastResult.composite_score * 100)}%
                  </strong>
                </div>
                <div className="metric">
                  <span className="metric-label">RH Melody</span>
                  <strong className="metric-value" data-testid="chord-review-melody">
                    {Math.round(lastResult.melody_accuracy * 100)}%
                  </strong>
                </div>
                <div className="metric">
                  <span className="metric-label">LH Chords</span>
                  <strong className="metric-value" data-testid="chord-review-chords">
                    {Math.round(lastResult.chord_accuracy * 100)}%
                  </strong>
                </div>
                <div className="metric">
                  <span className="metric-label">Chords Hit</span>
                  <strong className="metric-value">
                    {lastResult.correct_chords} ok · {lastResult.partial_chords} partial ·{' '}
                    {lastResult.missed_chords} miss
                  </strong>
                </div>
              </div>

              <div className="chord-outcome-strip" data-testid="chord-outcome-strip">
                {lastResult.chord_outcomes.map((co) => (
                  <span
                    key={co.chord_id}
                    className={`chord-outcome-pill ${chordGradeBadgeClass(co.grade)}`}
                    title={`Target chord tones: ${formatPitchClasses(co.chord_pcs)}`}
                  >
                    <strong>{co.symbol}</strong>
                    {co.grade !== 'correct' && (
                      <small> ({formatPitchClasses(co.chord_pcs)})</small>
                    )}
                  </span>
                ))}
              </div>

              <div className="review-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="chord-next-btn"
                  onClick={loadNextUnseenSheet}
                >
                  Next Unseen Lead Sheet →
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={startCountIn}
                >
                  Play Again
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setSubView('library')}
                >
                  Browse Fake Book
                </button>
              </div>
            </section>
          ) : (
            <footer className="action-bar" data-testid="chord-action-bar">
              <div className="action-buttons">
                {phase === 'PREVIEW' && (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid="chord-start-btn"
                      disabled={!activeSheet}
                      onClick={startCountIn}
                    >
                      ▶ Start (Melody + Chords)
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-testid="chord-skip-btn"
                      disabled={leadSheets.length <= 1}
                      onClick={loadNextUnseenSheet}
                    >
                      Next Chart →
                    </button>
                    {import.meta.env.DEV && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        data-testid="chord-sim-run-btn"
                        disabled={!activeSheet}
                        onClick={() => void runSimulatedChordRun()}
                      >
                        Dev: Simulate Broken-Chord Run
                      </button>
                    )}
                  </>
                )}

                {isBusy && (
                  <>
                    <span className="badge badge-grade">
                      {phase === 'COUNT_IN'
                        ? 'Count-In...'
                        : 'Playing — RH Melody + Any Valid LH Chord Voicing'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        stopPlayback();
                        setCountInBeat(0);
                        setPhase('PREVIEW');
                      }}
                    >
                      Cancel
                    </button>
                  </>
                )}
              </div>
            </footer>
          )}
        </>
      )}
    </div>
  );
}

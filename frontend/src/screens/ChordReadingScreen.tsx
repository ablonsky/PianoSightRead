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

type ChordPhase = 'PREVIEW' | 'COUNT_IN' | 'PLAYING' | 'FREE_PLAY' | 'WAIT_MODE' | 'REVIEW';

interface LeadSheetWaitStep {
  onsetBeats: number;
  noteIds: string[];
  melodyPitches: number[];
  chordSymbol: string | null;
  chordPcs: number[];
  requiresChord: boolean;
}

const PC_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function formatPitchClasses(pcs: number[]): string {
  return pcs.map((pc) => PC_NAMES[((pc % 12) + 12) % 12]).join('–');
}

function midiToPitchName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${PC_NAMES[((midi % 12) + 12) % 12]}${octave}`;
}

function transposeChordLabel(symbol: string, semitones: number): string {
  if (semitones === 0) return symbol;
  const noteToPc: Record<string, number> = {
    C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5,
    'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
  };
  return symbol.replace(/\b([A-G][#b]?)/g, (tok) => {
    const pc = noteToPc[tok];
    if (pc === undefined) return tok;
    return PC_NAMES[(((pc + semitones) % 12) + 12) % 12];
  });
}

function buildLeadSheetWaitSteps(sheet: LeadSheetDetail, shift: number): LeadSheetWaitStep[] {
  const melody = sheet.melodyEvents
    .filter((n) => !n.is_tied_continuation)
    .sort((a, b) => a.onset_beats - b.onset_beats || a.midi_pitch - b.midi_pitch);

  const chords = [...sheet.chordEvents].sort((a, b) => a.onset_beats - b.onset_beats);
  const steps: LeadSheetWaitStep[] = [];
  let lastChordId: string | null = null;

  for (const n of melody) {
    const shiftedPitch = Math.max(21, Math.min(108, n.midi_pitch + shift));
    const last = steps[steps.length - 1];
    if (last && Math.abs(last.onsetBeats - n.onset_beats) <= 0.02) {
      last.noteIds.push(n.note_id);
      if (!last.melodyPitches.includes(shiftedPitch)) {
        last.melodyPitches.push(shiftedPitch);
      }
      continue;
    }

    // Find the latest chord span active at or before this melody beat
    let activeChord = chords[0] ?? null;
    for (const ch of chords) {
      if (ch.onset_beats <= n.onset_beats + 0.05) {
        activeChord = ch;
      } else {
        break;
      }
    }

    const chordId = activeChord?.chord_id ?? null;
    const isNewChord = chordId !== null && chordId !== lastChordId;
    if (isNewChord) lastChordId = chordId;

    const shiftedPcs = activeChord
      ? Array.from(
          new Set(activeChord.chord_pcs.map((pc) => (((pc + shift) % 12) + 12) % 12)),
        )
      : [];

    steps.push({
      onsetBeats: n.onset_beats,
      noteIds: [n.note_id],
      melodyPitches: [shiftedPitch],
      chordSymbol: activeChord ? transposeChordLabel(activeChord.symbol, shift) : null,
      chordPcs: shiftedPcs,
      requiresChord: isNewChord && shiftedPcs.length > 0,
    });
  }

  return steps;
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
  const [waitStepIndex, setWaitStepIndex] = useState<number>(0);
  const [waitTotalSteps, setWaitTotalSteps] = useState<number>(0);
  const [waitWrongFlash, setWaitWrongFlash] = useState<string | null>(null);
  const [waitCompletedMessage, setWaitCompletedMessage] = useState<string | null>(null);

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

  const waitStepsRef = useRef<LeadSheetWaitStep[]>([]);
  const waitIndexRef = useRef<number>(0);
  const waitHitMelodyRef = useRef<Set<number>>(new Set());
  const waitHitChordPcsRef = useRef<Set<number>>(new Set());
  const freePlayCursorRef = useRef<number>(0);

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
      setWaitStepIndex(0);
      setWaitTotalSteps(0);
      setWaitWrongFlash(null);
      setWaitCompletedMessage(null);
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

  // Subscribe to shared MIDI input for graded playback, Free Play (Unrated), and Wait Mode
  useEffect(() => {
    return subscribeRawMidi((event) => {
      const curPhase = phaseRef.current;

      if (curPhase === 'WAIT_MODE') {
        if (event.kind !== 'note_on' || event.velocity <= 0) return;
        const steps = waitStepsRef.current;
        const idx = waitIndexRef.current;
        const step = steps[idx];
        if (!step) return;

        const pitch = event.midi_pitch;
        const pc = ((pitch % 12) + 12) % 12;
        const isTargetMelody = step.melodyPitches.includes(pitch);
        const isTargetChordTone = step.chordPcs.includes(pc);

        if (isTargetMelody) {
          waitHitMelodyRef.current.add(pitch);
        }
        if (step.requiresChord && isTargetChordTone && !isTargetMelody) {
          waitHitChordPcsRef.current.add(pc);
        } else if (step.requiresChord && isTargetChordTone && pitch < Math.min(...step.melodyPitches)) {
          waitHitChordPcsRef.current.add(pc);
        }

        if (!isTargetMelody && !(step.requiresChord && isTargetChordTone)) {
          setWaitWrongFlash(`Played ${midiToPitchName(pitch)}`);
          return;
        }
        setWaitWrongFlash(null);

        const melodyDone = step.melodyPitches.every((p) => waitHitMelodyRef.current.has(p));
        const neededChordTones = step.requiresChord ? Math.min(2, step.chordPcs.length) : 0;
        // Also count melody pitch-class if user voices a compact 2-note shell in LH + melody in RH
        const combinedChordHits = new Set<number>(waitHitChordPcsRef.current);
        if (melodyDone && step.requiresChord) {
          for (const mp of step.melodyPitches) {
            const mpc = ((mp % 12) + 12) % 12;
            if (step.chordPcs.includes(mpc) && waitHitChordPcsRef.current.size >= 1) {
              combinedChordHits.add(mpc);
            }
          }
        }
        const chordDone = !step.requiresChord || combinedChordHits.size >= neededChordTones;

        if (melodyDone && chordDone) {
          setNoteGrades((prev) => {
            const next = { ...prev };
            for (const nid of step.noteIds) {
              next[nid] = 'correct';
            }
            return next;
          });
          const nextIdx = idx + 1;
          waitIndexRef.current = nextIdx;
          waitHitMelodyRef.current = new Set();
          waitHitChordPcsRef.current = new Set();
          setWaitStepIndex(nextIdx);

          if (nextIdx >= steps.length) {
            setWaitCompletedMessage('Completed Wait Mode (unrated) — ready to play in tempo!');
            setPhase('PREVIEW');
          }
        }
        return;
      }

      if (curPhase === 'FREE_PLAY') {
        if (event.kind !== 'note_on' || event.velocity <= 0) return;
        const steps = waitStepsRef.current;
        const cur = freePlayCursorRef.current;
        // Gently highlight matching melody notes near the current cursor as the user plays freely
        for (let offset = 0; offset < 4 && cur + offset < steps.length; offset += 1) {
          const st = steps[cur + offset];
          if (st.melodyPitches.includes(event.midi_pitch)) {
            freePlayCursorRef.current = cur + offset + 1;
            setNoteGrades((prev) => {
              const next = { ...prev };
              for (const nid of st.noteIds) {
                next[nid] = 'correct';
              }
              return next;
            });
            break;
          }
        }
        return;
      }

      const session = sessionRef.current;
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
    setWaitWrongFlash(null);
    setWaitCompletedMessage(null);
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

  const startFreePlay = useCallback(() => {
    const sheet = activeSheetRef.current;
    if (!sheet) return;
    stopPlayback();
    setNoteGrades({});
    setLastResult(null);
    setWaitWrongFlash(null);
    setWaitCompletedMessage(null);
    waitStepsRef.current = buildLeadSheetWaitSteps(sheet, transposeRef.current);
    freePlayCursorRef.current = 0;
    setPhase('FREE_PLAY');
  }, [stopPlayback]);

  const startLeadSheetWaitMode = useCallback(() => {
    const sheet = activeSheetRef.current;
    if (!sheet) return;
    stopPlayback();
    setNoteGrades({});
    setLastResult(null);
    setWaitWrongFlash(null);
    setWaitCompletedMessage(null);
    const steps = buildLeadSheetWaitSteps(sheet, transposeRef.current);
    if (steps.length === 0) return;
    waitStepsRef.current = steps;
    waitIndexRef.current = 0;
    waitHitMelodyRef.current = new Set();
    waitHitChordPcsRef.current = new Set();
    setWaitStepIndex(0);
    setWaitTotalSteps(steps.length);
    setPhase('WAIT_MODE');
  }, [stopPlayback]);

  const skipWaitStep = useCallback(() => {
    const steps = waitStepsRef.current;
    const idx = waitIndexRef.current;
    if (idx >= steps.length) return;
    const nextIdx = idx + 1;
    waitIndexRef.current = nextIdx;
    waitHitMelodyRef.current = new Set();
    waitHitChordPcsRef.current = new Set();
    setWaitWrongFlash(null);
    setWaitStepIndex(nextIdx);
    if (nextIdx >= steps.length) {
      setWaitCompletedMessage('Completed Wait Mode (unrated) — ready to play in tempo!');
      setPhase('PREVIEW');
    }
  }, []);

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

  // Active traversal queue honors current Fake Book search/category filters
  const activeQueue = useMemo(
    () => (filteredSheets.length > 0 ? filteredSheets : leadSheets),
    [filteredSheets, leadSheets],
  );

  const activeQueueIndex = useMemo(() => {
    if (!activeSheet) return -1;
    return activeQueue.findIndex((ls) => ls.leadSheetId === activeSheet.leadSheetId);
  }, [activeQueue, activeSheet]);

  const navigateQueue = useCallback(
    (delta: 1 | -1) => {
      if (activeQueue.length <= 1) return;
      const curIdx = activeQueue.findIndex((ls) => ls.leadSheetId === activeSheet?.leadSheetId);
      const nextIdx =
        curIdx < 0
          ? 0
          : (curIdx + delta + activeQueue.length) % activeQueue.length;
      void openLeadSheet(activeQueue[nextIdx].leadSheetId);
    },
    [activeQueue, activeSheet?.leadSheetId, openLeadSheet],
  );

  const loadNextUnseenSheet = useCallback(() => {
    navigateQueue(1);
  }, [navigateQueue]);

  const isBusy =
    phase === 'COUNT_IN' ||
    phase === 'PLAYING' ||
    phase === 'FREE_PLAY' ||
    phase === 'WAIT_MODE';
  const currentWaitStep =
    phase === 'WAIT_MODE' ? (waitStepsRef.current[waitStepIndex] ?? null) : null;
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

          {phase === 'WAIT_MODE' && currentWaitStep && (
            <div className="wait-banner" data-testid="chord-wait-banner">
              <span>
                <strong>
                  Wait Mode: Step {Math.min(waitStepIndex + 1, waitTotalSteps)} / {waitTotalSteps}
                </strong>{' '}
                · Melody:{' '}
                <strong>
                  {currentWaitStep.melodyPitches.map(midiToPitchName).join(' + ')}
                </strong>
                {currentWaitStep.chordSymbol && (
                  <>
                    {' '}
                    · Chord: <strong>{currentWaitStep.chordSymbol}</strong> (
                    {formatPitchClasses(currentWaitStep.chordPcs)})
                    {currentWaitStep.requiresChord ? ' — play chord + melody' : ''}
                  </>
                )}
              </span>
              {waitWrongFlash && <span className="wrong-flash">{waitWrongFlash}</span>}
            </div>
          )}

          {phase === 'FREE_PLAY' && (
            <div className="wait-banner" data-testid="chord-free-play-banner">
              <span>
                <strong>Play Unrated (Free Play)</strong> — Play at your own pace; matching melody
                notes highlight as you go. Nothing is graded or recorded.
              </span>
            </div>
          )}

          {phase === 'PREVIEW' && waitCompletedMessage && (
            <div className="wait-banner" data-testid="chord-wait-done-banner">
              <span>✓ {waitCompletedMessage}</span>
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
                  Next Chart →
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
                      data-testid="chord-free-play-btn"
                      disabled={!activeSheet}
                      onClick={startFreePlay}
                    >
                      Play Unrated
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-testid="chord-wait-btn"
                      disabled={!activeSheet}
                      onClick={startLeadSheetWaitMode}
                    >
                      Wait Mode
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-compact"
                      data-testid="chord-prev-btn"
                      disabled={activeQueue.length <= 1}
                      onClick={() => navigateQueue(-1)}
                    >
                      ← Prev
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-testid="chord-skip-btn"
                      disabled={activeQueue.length <= 1}
                      onClick={() => navigateQueue(1)}
                    >
                      Next Chart →
                    </button>
                    {activeQueueIndex >= 0 && (
                      <span className="badge badge-muted" data-testid="chord-queue-pos">
                        {activeQueueIndex + 1} / {activeQueue.length}
                        {eraFilter !== 'all' || search.trim() ? ' (filtered)' : ''}
                      </span>
                    )}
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

                {(phase === 'COUNT_IN' || phase === 'PLAYING') && (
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

                {phase === 'FREE_PLAY' && (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid="chord-free-play-done-btn"
                      onClick={() => {
                        setNoteGrades({});
                        setPhase('PREVIEW');
                      }}
                    >
                      Done
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={activeQueue.length <= 1}
                      onClick={() => navigateQueue(1)}
                    >
                      Next Chart →
                    </button>
                  </>
                )}

                {phase === 'WAIT_MODE' && (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-testid="chord-wait-skip-btn"
                      onClick={skipWaitStep}
                    >
                      Skip Step →
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-testid="chord-exit-wait-btn"
                      onClick={() => {
                        setNoteGrades({});
                        setWaitWrongFlash(null);
                        setPhase('PREVIEW');
                      }}
                    >
                      Exit Wait Mode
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

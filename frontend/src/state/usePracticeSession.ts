import { useCallback, useEffect, useRef, useState } from 'react';
import { getMetronomePulse } from '../adapters/audio/meter';
import { WebAudioMetronome } from '../adapters/audio/metronome';
import { WebAudioPianoSynth } from '../adapters/audio/synth';
import type {
  CorpusRepo,
  ExcerptDetail,
  ExcerptSummary,
  LeadSheetDetail,
  LeadSheetSummary,
} from '../adapters/db/types';
import {
  DEFAULT_SETTINGS,
  openWebUserRepo,
  type AttemptRecord,
  type ExcerptPlaySummary,
  type LeadSheetPlaySummary,
  type SaveLeadSheetAttemptInput,
  type UserProfileSummary,
  type UserRepo,
  type UserSettings,
} from '../adapters/db/userDb';
import { openBestWebCorpus } from '../adapters/db/webSqlite';
import {
  createPracticeSession,
  getEngineInfo,
  getGradeBand,
  initEngine,
  selectNextExcerpt,
  type EngineInfo,
  type ExcerptCandidate,
  type GradeDisplay,
  type MidiInputEvent,
  type NoteGrade,
  type PracticeSessionHandle,
  type SelectionDecision,
  type SessionMode,
  type SessionResult,
  type SkillStat,
  type UserProfile,
} from '../adapters/engine';
import {
  MockMidiTransport,
  buildSimulatedPerformance,
  qwertyCodeToMidi,
  type SimulationProfile,
} from '../adapters/midi/mockMidi';
import {
  NativeCoreMidiTransport,
  type BleMidiPeripheralInfo,
  type BleStatusEvent,
  type CoreMidiDiagnostics,
} from '../adapters/midi/nativeMidi';
import type { MidiDeviceInfo } from '../adapters/midi/types';
import { WebMidiTransport } from '../adapters/midi/webMidi';
import { syncImportsFolder, type InboxSyncResult } from '../adapters/musicxml/inboxSync';
import { isNativeIos, setScreenKeepAwake } from '../adapters/platform';
import type { NoteGradeColor } from '../renderer/types';

export type SessionPhase =
  | 'LOADING'
  | 'PREVIEW'
  | 'COUNT_IN'
  | 'PLAYING'
  | 'REVIEW'
  | 'WAIT_MODE';

export interface PreloadedExcerpt {
  detail: ExcerptDetail;
  decision: SelectionDecision;
}

function noteGradeToColor(grade: NoteGrade): NoteGradeColor {
  switch (grade) {
    case 'correct':
      return 'correct';
    case 'timing_off':
      return 'timing_off';
    case 'missed':
    case 'wrong_pitch':
      return 'missed';
  }
}

export function midiPitchToName(pitch: number): string {
  const names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const octave = Math.floor(pitch / 12) - 1;
  return `${names[pitch % 12]}${octave}`;
}

export function usePracticeSession() {
  const corpusRef = useRef<CorpusRepo | null>(null);
  const userRepoRef = useRef<UserRepo | null>(null);
  const sessionRef = useRef<PracticeSessionHandle | null>(null);
  const metronomeRef = useRef<WebAudioMetronome | null>(null);
  const synthRef = useRef<WebAudioPianoSynth | null>(null);
  const nativeMidiRef = useRef<NativeCoreMidiTransport | null>(null);
  const webMidiRef = useRef<WebMidiTransport | null>(null);
  const mockMidiRef = useRef<MockMidiTransport | null>(null);
  const tickIntervalRef = useRef<number | null>(null);
  const playStartPerfMsRef = useRef<number>(0);

  const [phase, setPhase] = useState<SessionPhase>('LOADING');
  const [error, setError] = useState<string | null>(null);
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);

  const [profiles, setProfiles] = useState<UserProfileSummary[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<number>(1);
  const [profile, setProfile] = useState<UserProfile>({
    rating: 1000,
    rating_rd: 350,
    rating_vol: 0.06,
    attempts_count: 0,
  });
  const [skills, setSkills] = useState<SkillStat[]>([]);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [recentAttempts, setRecentAttempts] = useState<AttemptRecord[]>([]);

  const [allExcerpts, setAllExcerpts] = useState<ExcerptSummary[]>([]);
  const [allLeadSheets, setAllLeadSheets] = useState<LeadSheetSummary[]>([]);
  const [corpusLabel, setCorpusLabel] = useState<string>('Corpus');
  const [seenExcerptIds, setSeenExcerptIds] = useState<string[]>([]);
  const [playSummaries, setPlaySummaries] = useState<Record<string, ExcerptPlaySummary>>({});
  const [leadSheetPlaySummaries, setLeadSheetPlaySummaries] = useState<
    Record<string, LeadSheetPlaySummary>
  >({});
  const [activeExcerpt, setActiveExcerpt] = useState<ExcerptDetail | null>(null);
  const externalMidiListenersRef = useRef<Set<(event: MidiInputEvent) => void>>(new Set());
  const [selectionDecision, setSelectionDecision] = useState<SelectionDecision | null>(null);
  const [preloadedNext, setPreloadedNext] = useState<PreloadedExcerpt | null>(null);

  const [countInBeat, setCountInBeat] = useState<number>(0);
  const [tempoOverrideBpm, setTempoOverrideBpm] = useState<number | null>(null);
  const [activeMode, setActiveMode] = useState<SessionMode>('rated_tempo');
  const [noteGrades, setNoteGrades] = useState<Record<string, NoteGradeColor>>({});
  const [lastResult, setLastResult] = useState<SessionResult | null>(null);
  const [waitProgress, setWaitProgress] = useState<{ step: number; total: number }>({
    step: 0,
    total: 0,
  });
  const [wrongPitchFlash, setWrongPitchFlash] = useState<number | null>(null);

  const [midiDevices, setMidiDevices] = useState<MidiDeviceInfo[]>([]);
  const [blePeripherals, setBlePeripherals] = useState<BleMidiPeripheralInfo[]>([]);
  const [bleStatus, setBleStatus] = useState<BleStatusEvent | null>(null);
  const [midiDiagnostics, setMidiDiagnostics] = useState<CoreMidiDiagnostics | null>(null);
  const [midiLogs, setMidiLogs] = useState<string[]>([]);
  const [lastPlayedNote, setLastPlayedNote] = useState<string | null>(null);
  const [activeMockPitch, setActiveMockPitch] = useState<number | null>(null);
  const [qwertyEnabled, setQwertyEnabled] = useState<boolean>(false);
  const [qwertyOctave, setQwertyOctave] = useState<number>(4);

  // Refs mirroring latest values for MIDI/timer callbacks
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const skillsRef = useRef(skills);
  skillsRef.current = skills;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const activeExcerptRef = useRef(activeExcerpt);
  activeExcerptRef.current = activeExcerpt;
  const tempoOverrideRef = useRef(tempoOverrideBpm);
  tempoOverrideRef.current = tempoOverrideBpm;
  const allExcerptsRef = useRef(allExcerpts);
  allExcerptsRef.current = allExcerpts;

  const stopTimersAndSession = useCallback(() => {
    metronomeRef.current?.stop();
    if (tickIntervalRef.current !== null) {
      window.clearInterval(tickIntervalRef.current);
      tickIntervalRef.current = null;
    }
    sessionRef.current?.free();
    sessionRef.current = null;
  }, []);

  const pickNextExcerpt = useCallback(
    async (
      currentProfile: UserProfile,
      currentSkills: SkillStat[],
      currentSettings: UserSettings,
      excludeExcerptId?: string,
    ): Promise<PreloadedExcerpt | null> => {
      const corpus = corpusRef.current;
      const userRepo = userRepoRef.current;
      const summaries = allExcerptsRef.current.filter((s) => !s.excerptId.startsWith('user_'));
      if (!corpus || !userRepo || summaries.length === 0) return null;

      const [seenMap, recents] = await Promise.all([
        userRepo.getSeenExcerptTimestamps(),
        userRepo.getRecentAttempts(4),
      ]);

      const filtered =
        excludeExcerptId && summaries.length > 1
          ? summaries.filter((s) => s.excerptId !== excludeExcerptId)
          : summaries;

      const candidates: ExcerptCandidate[] = filtered.map((s) => ({
        excerpt_id: s.excerptId,
        work_id: s.workId,
        composer: s.composer,
        key_fifths: s.keyFifths,
        difficulty_rating: s.difficultyRating,
        skill_tags: s.skillTags,
        last_played_ms: seenMap[s.excerptId] ?? null,
      }));

      const excerptById = new Map(summaries.map((s) => [s.excerptId, s]));
      const recentHandModes = recents.slice(0, 3).map((r) => {
        const tags = excerptById.get(r.excerptId)?.skillTags ?? [];
        if (tags.includes('rh_only')) return 'rh_only';
        if (tags.includes('lh_only')) return 'lh_only';
        return 'two_hands';
      });

      const decision = selectNextExcerpt({
        profile: currentProfile,
        skills: currentSkills,
        candidates,
        config: {
          target_weaknesses: currentSettings.targetWeaknesses,
          recent_work_ids: recents.slice(0, 3).map((r) => r.workId),
          recent_composers: recents.slice(0, 3).map((r) => r.composer),
          recent_key_fifths: recents.slice(0, 3).map((r) => r.keyFifths),
          recent_hand_modes: recentHandModes,
          random_seed: Date.now() + currentProfile.attempts_count * 997,
        },
      });

      const detail = await corpus.getExcerpt(decision.selected_excerpt_id);
      if (!detail) return null;
      return { detail, decision };
    },
    [],
  );

  const finalizeCurrentSession = useCallback(async () => {
    const session = sessionRef.current;
    const excerpt = activeExcerptRef.current;
    const userRepo = userRepoRef.current;
    if (!session || !excerpt || !userRepo) return;

    const result = session.finish(profileRef.current, skillsRef.current);
    stopTimersAndSession();

    const finalGrades: Record<string, NoteGradeColor> = {};
    for (const outcome of result.note_outcomes) {
      finalGrades[outcome.note_id] = noteGradeToColor(outcome.grade);
    }

    setNoteGrades(finalGrades);
    setLastResult(result);
    setPhase('REVIEW');

    await userRepo.saveAttempt({
      result,
      workId: excerpt.workId,
      title: excerpt.title,
      composer: excerpt.composer,
      keyFifths: excerpt.keyFifths,
      bpmUsed: excerpt.suggestedBpm,
    });

    const [nextProfile, nextSkills, nextRecents, nextSeenMap, nextPlaySummaries, nextProfiles] =
      await Promise.all([
        userRepo.getProfile(),
        userRepo.getSkillStats(),
        userRepo.getRecentAttempts(30),
        userRepo.getSeenExcerptTimestamps(),
        userRepo.getExcerptPlaySummaries(),
        userRepo.listProfiles(),
      ]);

    setProfile(nextProfile);
    setProfiles(nextProfiles);
    setSkills(nextSkills);
    setRecentAttempts(nextRecents);
    setSeenExcerptIds(Object.keys(nextSeenMap));
    setPlaySummaries(nextPlaySummaries);

    // Silently preload the next sight-reading excerpt in memory WITHOUT changing the Review screen!
    setPreloadedNext(null);
    const nextItem = await pickNextExcerpt(
      nextProfile,
      nextSkills,
      settingsRef.current,
      excerpt.excerptId,
    );
    setPreloadedNext(nextItem);
  }, [pickNextExcerpt, stopTimersAndSession]);

  const handleIncomingMidi = useCallback(
    (event: MidiInputEvent) => {
      if (event.kind === 'note_on' && event.velocity > 0) {
        setLastPlayedNote(`${midiPitchToName(event.midi_pitch)} (vel ${event.velocity})`);
      }

      for (const listener of externalMidiListenersRef.current) {
        listener(event);
      }

      const currentPhase = phaseRef.current;
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      const isEarlyBeatOne =
        currentPhase === 'COUNT_IN' &&
        playStartPerfMsRef.current > 0 &&
        event.timestamp_ms >= playStartPerfMsRef.current - 450;
      if (currentPhase !== 'PLAYING' && currentPhase !== 'WAIT_MODE' && !isEarlyBeatOne) {
        return;
      }

      const relativeEvent: MidiInputEvent = {
        ...event,
        timestamp_ms:
          currentPhase === 'PLAYING' || isEarlyBeatOne
            ? event.timestamp_ms - playStartPerfMsRef.current
            : event.timestamp_ms,
      };

      const delta = session.pushMidi(relativeEvent);

      if (delta.newly_graded.length > 0) {
        setNoteGrades((prev) => {
          const next = { ...prev };
          for (const outcome of delta.newly_graded) {
            next[outcome.note_id] = noteGradeToColor(outcome.grade);
          }
          return next;
        });
      }

      if (currentPhase === 'WAIT_MODE') {
        setWaitProgress({ step: delta.cursor_step_index, total: delta.total_steps });
        if (delta.wrong_pitch_flash !== null && delta.wrong_pitch_flash !== undefined) {
          setWrongPitchFlash(delta.wrong_pitch_flash);
          window.setTimeout(() => setWrongPitchFlash(null), 350);
        }
        if (delta.completed) {
          void finalizeCurrentSession();
        }
      }
    },
    [finalizeCurrentSession],
  );

  const handleIncomingMockMidi = useCallback(
    (event: MidiInputEvent) => {
      if (event.kind === 'note_on' && event.velocity > 0) {
        synthRef.current?.playNote(event.midi_pitch, event.velocity);
        setActiveMockPitch(event.midi_pitch);
        window.setTimeout(() => {
          setActiveMockPitch((cur) => (cur === event.midi_pitch ? null : cur));
        }, 220);
      }
      handleIncomingMidi(event);
    },
    [handleIncomingMidi],
  );

  // Initial bootstrap: Rust WASM + corpus_dev.db + user.db + MIDI transports
  useEffect(() => {
    let active = true;
    const metronome = new WebAudioMetronome();
    const synth = new WebAudioPianoSynth();
    const nativeMidi = new NativeCoreMidiTransport();
    const webMidi = new WebMidiTransport();
    const mockMidi = new MockMidiTransport();
    metronomeRef.current = metronome;
    synthRef.current = synth;
    nativeMidiRef.current = nativeMidi;
    webMidiRef.current = webMidi;
    mockMidiRef.current = mockMidi;

    const unsubNative = nativeMidi.onMidi(handleIncomingMidi);
    const unsubNativeDevices = nativeMidi.onDevicesChanged((devices) => {
      setMidiDevices(devices);
    });
    const unsubBleDevices = nativeMidi.onBleDevicesChanged((peripherals) => {
      setBlePeripherals(peripherals);
    });
    const unsubBleStatus = nativeMidi.onBleStatus((status) => {
      setBleStatus(status);
    });
    const unsubMidiLog = nativeMidi.onLog((line) => {
      setMidiLogs((prev) => [...prev.slice(-79), line]);
    });
    const unsubWeb = webMidi.onMidi(handleIncomingMidi);
    const unsubMock = mockMidi.onMidi(handleIncomingMockMidi);

    if (isNativeIos()) {
      void setScreenKeepAwake(true);
      void nativeMidi
        .connect()
        .then((devices) => {
          if (active) setMidiDevices(devices);
        })
        .catch(() => {});
    }

    Promise.all([initEngine(), openBestWebCorpus(), openWebUserRepo()])
      .then(async ([, corpusBundle, userRepo]) => {
        const { repo: corpus, corpusLabel: loadedLabel } = corpusBundle;
        if (!active) {
          corpus.close();
          userRepo.close();
          return;
        }
        corpusRef.current = corpus;
        userRepoRef.current = userRepo;

        const info = getEngineInfo();
        const dbSchema = await corpus.getSchemaVersion();
        if (dbSchema !== info.corpus_schema_version) {
          throw new Error(`Schema mismatch: DB v${dbSchema} != Engine v${info.corpus_schema_version}`);
        }

        // On iPad, auto-validate and import any MusicXML files placed in Documents/Imports/
        await syncImportsFolder(userRepo).catch(() => {});

        const [
          corpusSummaries,
          corpusLeadSheets,
          userExcerpts,
          userLeadSheets,
          allProfiles,
          curProfileId,
          userProfile,
          userSkills,
          userSettings,
          recents,
          seenMap,
          playSum,
          lsPlaySum,
        ] = await Promise.all([
          corpus.listExcerpts(),
          corpus.listLeadSheets(),
          userRepo.listUserExcerpts(),
          userRepo.listUserLeadSheets(),
          userRepo.listProfiles(),
          userRepo.getActiveProfileId(),
          userRepo.getProfile(),
          userRepo.getSkillStats(),
          userRepo.getSettings(),
          userRepo.getRecentAttempts(30),
          userRepo.getSeenExcerptTimestamps(),
          userRepo.getExcerptPlaySummaries(),
          userRepo.getLeadSheetPlaySummaries(),
        ]);

        if (!active) return;
        const summaries = [...userExcerpts, ...corpusSummaries];
        const leadSheets = [...userLeadSheets, ...corpusLeadSheets];
        allExcerptsRef.current = summaries;
        setEngineInfo(info);
        setCorpusLabel(loadedLabel);
        setAllExcerpts(summaries);
        setAllLeadSheets(leadSheets);
        setProfiles(allProfiles);
        setActiveProfileId(curProfileId);
        setSeenExcerptIds(Object.keys(seenMap));
        setPlaySummaries(playSum);
        setLeadSheetPlaySummaries(lsPlaySum);
        setProfile(userProfile);
        setSkills(userSkills);
        setSettings(userSettings);
        setRecentAttempts(recents);
        if (!isNativeIos()) {
          setMidiDevices(mockMidi.getDevices());
        }

        const initial = await pickNextExcerpt(userProfile, userSkills, userSettings);
        if (!active) return;
        if (initial) {
          setActiveExcerpt(initial.detail);
          setSelectionDecision(initial.decision);
        }
        setPhase('PREVIEW');
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      active = false;
      unsubNative();
      unsubNativeDevices();
      unsubBleDevices();
      unsubBleStatus();
      unsubMidiLog();
      unsubWeb();
      unsubMock();
      stopTimersAndSession();
      void setScreenKeepAwake(false);
      metronome.dispose();
      synth.dispose();
      nativeMidi.disconnect();
      webMidi.disconnect();
      corpusRef.current?.close();
      userRepoRef.current?.close();
    };
  }, [handleIncomingMidi, handleIncomingMockMidi, pickNextExcerpt, stopTimersAndSession]);

  // Optional QWERTY keyboard piano listener (uses physical e.code + Z/X octave shift)
  useEffect(() => {
    if (!qwertyEnabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      const isTextField =
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLInputElement &&
          target.type !== 'checkbox' &&
          target.type !== 'button' &&
          target.type !== 'range');
      if (isTextField) return;

      if (e.code === 'KeyZ') {
        e.preventDefault();
        setQwertyOctave((o) => Math.max(2, o - 1));
        return;
      }
      if (e.code === 'KeyX') {
        e.preventDefault();
        setQwertyOctave((o) => Math.min(6, o + 1));
        return;
      }

      const pitch = qwertyCodeToMidi(e.code, qwertyOctave);
      if (pitch !== undefined) {
        e.preventDefault();
        mockMidiRef.current?.emitNoteOn(pitch, 82, performance.now());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [qwertyEnabled, qwertyOctave]);

  const startTempoSession = useCallback(
    (mode: SessionMode = 'rated_tempo') => {
      const excerpt = activeExcerptRef.current;
      if (!excerpt) return;

      stopTimersAndSession();
      setActiveMode(mode);
      setNoteGrades({});
      setLastResult(null);
      setCountInBeat(1);
      setPhase('COUNT_IN');

      const curSettings = settingsRef.current;
      const effectiveBpm = Math.max(
        40,
        Math.min(160, tempoOverrideRef.current ?? excerpt.suggestedBpm),
      );
      const pulse = getMetronomePulse(excerpt.timeSigNum, excerpt.timeSigDen, effectiveBpm);
      const session = createPracticeSession(
        {
          excerpt_id: excerpt.excerptId,
          difficulty_rating: excerpt.difficultyRating,
          suggested_bpm: effectiveBpm,
          skill_tags: excerpt.skillTags,
          notes: excerpt.scoreEvents,
        },
        {
          mode,
          bpm: effectiveBpm,
          live_coloring: curSettings.liveColoring,
          continuous_metronome: curSettings.continuousMetronome,
        },
      );
      sessionRef.current = session;

      playStartPerfMsRef.current = 0;
      metronomeRef.current?.startCountIn({
        bpm: pulse.clickBpm,
        beatsPerBar: pulse.clicksPerBar,
        secondaryAccentBeat: pulse.secondaryAccentBeat,
        continuousAfterCountIn: curSettings.continuousMetronome,
        volume: curSettings.metronomeVolume,
        onScheduled: (scheduledStartMs) => {
          playStartPerfMsRef.current = scheduledStartMs;
        },
        onBeat: (beatNum, isCountIn) => {
          if (isCountIn) {
            setCountInBeat(beatNum);
          }
        },
        onPlayStart: (startPerfMs) => {
          playStartPerfMsRef.current = startPerfMs;
          setCountInBeat(0);
          setPhase('PLAYING');

          tickIntervalRef.current = window.setInterval(() => {
            const activeSession = sessionRef.current;
            if (!activeSession) return;
            const elapsed = performance.now() - playStartPerfMsRef.current;
            const delta = activeSession.tick(elapsed);
            if (delta.newly_graded.length > 0) {
              setNoteGrades((prev) => {
                const next = { ...prev };
                for (const outcome of delta.newly_graded) {
                  next[outcome.note_id] = noteGradeToColor(outcome.grade);
                }
                return next;
              });
            }
            if (delta.completed) {
              void finalizeCurrentSession();
            }
          }, 25);
        },
      });
    },
    [finalizeCurrentSession, stopTimersAndSession],
  );

  const startWaitMode = useCallback(() => {
    const excerpt = activeExcerptRef.current;
    if (!excerpt) return;

    stopTimersAndSession();
    setActiveMode('unrated_wait');
    setNoteGrades({});
    setLastResult(null);
    setWrongPitchFlash(null);

    const session = createPracticeSession(
      {
        excerpt_id: excerpt.excerptId,
        difficulty_rating: excerpt.difficultyRating,
        suggested_bpm: excerpt.suggestedBpm,
        skill_tags: excerpt.skillTags,
        notes: excerpt.scoreEvents,
      },
      {
        mode: 'unrated_wait',
        bpm: excerpt.suggestedBpm,
        live_coloring: true,
        continuous_metronome: false,
      },
    );
    sessionRef.current = session;

    const initDelta = session.tick(0);
    setWaitProgress({ step: 0, total: initDelta.total_steps });
    setPhase('WAIT_MODE');
  }, [stopTimersAndSession]);

  /**
   * Windows Dev Simulator: runs a complete rated attempt instantaneously through the real
   * Rust PracticeSession with realistic simulated MIDI NoteOn timestamps.
   */
  const runSimulatedRatedAttempt = useCallback(
    async (simProfile: SimulationProfile) => {
      const excerpt = activeExcerptRef.current;
      if (!excerpt) return;

      stopTimersAndSession();
      setNoteGrades({});
      setLastResult(null);

      const curSettings = settingsRef.current;
      const session = createPracticeSession(
        {
          excerpt_id: excerpt.excerptId,
          difficulty_rating: excerpt.difficultyRating,
          suggested_bpm: excerpt.suggestedBpm,
          skill_tags: excerpt.skillTags,
          notes: excerpt.scoreEvents,
        },
        {
          mode: 'rated_tempo',
          bpm: excerpt.suggestedBpm,
          live_coloring: curSettings.liveColoring,
          continuous_metronome: curSettings.continuousMetronome,
        },
      );
      sessionRef.current = session;

      const simEvents = buildSimulatedPerformance(
        excerpt.scoreEvents,
        excerpt.suggestedBpm,
        simProfile,
      );
      for (const ev of simEvents) {
        session.pushMidi(ev);
      }

      await finalizeCurrentSession();
    },
    [finalizeCurrentSession, stopTimersAndSession],
  );

  /**
   * Wait Mode Dev Helper: emits the exact pitches of the current Wait Mode chord step.
   */
  const playNextWaitChord = useCallback(() => {
    const excerpt = activeExcerptRef.current;
    if (!excerpt || phaseRef.current !== 'WAIT_MODE') return;

    const strikeNotes = excerpt.scoreEvents
      .filter((n) => !n.is_tied_continuation)
      .sort((a, b) => a.onset_beats - b.onset_beats);

    // Group into chords matching Rust's 0.02 beat epsilon
    const chords: number[][] = [];
    let lastOnset = -999;
    for (const n of strikeNotes) {
      if (chords.length === 0 || Math.abs(n.onset_beats - lastOnset) > 0.02) {
        chords.push([n.midi_pitch]);
        lastOnset = n.onset_beats;
      } else {
        chords[chords.length - 1].push(n.midi_pitch);
      }
    }

    const stepIdx = waitProgress.step;
    const pitches = chords[stepIdx];
    if (!pitches) return;
    for (const p of pitches) {
      mockMidiRef.current?.emitNoteOn(p, 84, performance.now());
    }
  }, [waitProgress.step]);

  const stopAndReturnToPreview = useCallback(() => {
    stopTimersAndSession();
    setCountInBeat(0);
    setNoteGrades({});
    setPhase('PREVIEW');
  }, [stopTimersAndSession]);

  const loadNextExcerpt = useCallback(async () => {
    stopTimersAndSession();
    setActiveMode('unrated_wait');
    setNoteGrades({});
    setLastResult(null);
    setCountInBeat(0);
    setTempoOverrideBpm(null);

    // Use the already-preloaded excerpt immediately for zero-latency transition!
    if (preloadedNext) {
      setActiveExcerpt(preloadedNext.detail);
      setSelectionDecision(preloadedNext.decision);
      setPreloadedNext(null);
      setPhase('PREVIEW');
      return;
    }

    setPhase('LOADING');
    const nextItem = await pickNextExcerpt(
      profileRef.current,
      skillsRef.current,
      settingsRef.current,
      activeExcerptRef.current?.excerptId,
    );
    if (nextItem) {
      setActiveExcerpt(nextItem.detail);
      setSelectionDecision(nextItem.decision);
    }
    setPhase('PREVIEW');
  }, [pickNextExcerpt, preloadedNext, stopTimersAndSession]);

  const selectManualExcerpt = useCallback(
    async (excerptId: string) => {
      const corpus = corpusRef.current;
      if (!corpus) return;
      stopTimersAndSession();
      setNoteGrades({});
      setLastResult(null);
      setPreloadedNext(null);
      setTempoOverrideBpm(null);
      const detail = excerptId.startsWith('user_')
        ? await userRepoRef.current?.getUserExcerpt(excerptId)
        : await corpus.getExcerpt(excerptId);
      if (detail) {
        setActiveExcerpt(detail);
        setSelectionDecision({
          selected_excerpt_id: excerptId,
          used_fallback_seen: false,
          score: 1,
          reason: 'Manually selected excerpt',
        });
        setPhase('PREVIEW');
      }
    },
    [stopTimersAndSession],
  );

  const updateSettings = useCallback(async (patch: Partial<UserSettings>) => {
    const next = { ...settingsRef.current, ...patch };
    setSettings(next);
    await userRepoRef.current?.saveSettings(next);
  }, []);

  const reloadActiveProfileState = useCallback(async () => {
    const userRepo = userRepoRef.current;
    if (!userRepo) return;
    stopTimersAndSession();
    setNoteGrades({});
    setLastResult(null);
    setPreloadedNext(null);
    setTempoOverrideBpm(null);

    const [
      allProfiles,
      curId,
      nextProfile,
      nextSkills,
      nextRecents,
      nextSeenMap,
      nextPlaySum,
      nextLsPlaySum,
    ] = await Promise.all([
      userRepo.listProfiles(),
      userRepo.getActiveProfileId(),
      userRepo.getProfile(),
      userRepo.getSkillStats(),
      userRepo.getRecentAttempts(30),
      userRepo.getSeenExcerptTimestamps(),
      userRepo.getExcerptPlaySummaries(),
      userRepo.getLeadSheetPlaySummaries(),
    ]);

    setProfiles(allProfiles);
    setActiveProfileId(curId);
    setProfile(nextProfile);
    setSkills(nextSkills);
    setRecentAttempts(nextRecents);
    setSeenExcerptIds(Object.keys(nextSeenMap));
    setPlaySummaries(nextPlaySum);
    setLeadSheetPlaySummaries(nextLsPlaySum);

    const nextItem = await pickNextExcerpt(nextProfile, nextSkills, settingsRef.current);
    if (nextItem) {
      setActiveExcerpt(nextItem.detail);
      setSelectionDecision(nextItem.decision);
    }
    setPhase('PREVIEW');
  }, [pickNextExcerpt, stopTimersAndSession]);

  const switchProfile = useCallback(
    async (profileId: number) => {
      const userRepo = userRepoRef.current;
      if (!userRepo) return;
      await userRepo.switchProfile(profileId);
      await reloadActiveProfileState();
    },
    [reloadActiveProfileState],
  );

  const createProfile = useCallback(
    async (name: string, startingRating = 1000) => {
      const userRepo = userRepoRef.current;
      if (!userRepo) return;
      await userRepo.createProfile(name, startingRating);
      await reloadActiveProfileState();
    },
    [reloadActiveProfileState],
  );

  const renameProfile = useCallback(async (profileId: number, name: string) => {
    const userRepo = userRepoRef.current;
    if (!userRepo) return;
    await userRepo.renameProfile(profileId, name);
    setProfiles(await userRepo.listProfiles());
  }, []);

  const deleteProfile = useCallback(
    async (profileId: number) => {
      const userRepo = userRepoRef.current;
      if (!userRepo) return;
      await userRepo.deleteProfile(profileId);
      await reloadActiveProfileState();
    },
    [reloadActiveProfileState],
  );

  const resetCalibration = useCallback(
    async (startingRating = 1000) => {
      const userRepo = userRepoRef.current;
      if (!userRepo) return;
      await userRepo.resetCalibration(startingRating);
      await reloadActiveProfileState();
    },
    [reloadActiveProfileState],
  );

  const connectMidi = useCallback(async (): Promise<string> => {
    if (isNativeIos()) {
      const nativeMidi = nativeMidiRef.current;
      if (!nativeMidi) return 'MIDI service unavailable';
      try {
        // Check CoreMIDI sources & refresh saved/connected BLE pianos
        const diag = await nativeMidi.refreshDiagnostics();
        setMidiDiagnostics(diag);
        setMidiLogs(diag.logs);
        setBlePeripherals(diag.blePeripherals);
        const onlineCore = diag.sources.filter((s) => !s.offline);
        if (onlineCore.length > 0) {
          setMidiDevices(nativeMidi.getDevices());
          return `Connected: ${onlineCore.map((d) => d.name).join(', ')}`;
        }

        // Broad BLE sweep catches both standard BLE-MIDI pianos and devices omitting the 128-bit UUID
        const scanRes = await nativeMidi.scanBleMidi(true);
        setBlePeripherals(scanRes.peripherals);
        const midiCandidates = scanRes.peripherals.filter(
          (p) => p.isSaved || p.isMidiAdvertised || p.alreadyConnected,
        );
        if (midiCandidates.length === 1) {
          await nativeMidi.connectBlePeripheral(midiCandidates[0].id);
          return `Connecting to ${midiCandidates[0].name}...`;
        }
        return scanRes.peripherals.length > 0
          ? `Found ${scanRes.peripherals.length} device(s) — tap Connect below.`
          : 'Sweeping for nearby Bluetooth MIDI pianos...';
      } catch (err: unknown) {
        return err instanceof Error ? err.message : String(err);
      }
    }

    const webMidi = webMidiRef.current;
    if (!webMidi || !webMidi.isSupported()) {
      return 'Web MIDI not supported in this browser (use Chrome/Edge or Mock Simulator)';
    }
    try {
      const found = await webMidi.connect();
      const mockDevices = mockMidiRef.current?.getDevices() ?? [];
      setMidiDevices([...found, ...mockDevices]);
      return found.length > 0
        ? `Connected: ${found.map((d) => d.name).join(', ')}`
        : 'Web MIDI active — no hardware MIDI keyboard detected yet';
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const pairNewPiano = useCallback(async (): Promise<string> => {
    if (!isNativeIos() || !nativeMidiRef.current) {
      return connectMidi();
    }
    try {
      // Always perform a fresh broad Bluetooth sweep even if another piano is currently connected
      const res = await nativeMidiRef.current.scanBleMidi(true);
      setBlePeripherals(res.peripherals);
      return res.bluetoothState === 'poweredOn'
        ? 'Sweeping for new Bluetooth pianos nearby (12s)... tap Connect when yours appears.'
        : `Bluetooth state: ${res.bluetoothState}. Turn on Bluetooth in iPad Settings to pair a piano.`;
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  }, [connectMidi]);

  const openAppleMidiPicker = useCallback(async (): Promise<string> => {
    if (!isNativeIos() || !nativeMidiRef.current) {
      return 'Apple Bluetooth MIDI picker is only available on iPadOS.';
    }
    try {
      const found = await nativeMidiRef.current.openBluetoothMidiPicker();
      setMidiDevices(found);
      return found.length > 0
        ? `Connected: ${found.map((d) => d.name).join(', ')}`
        : 'Apple Bluetooth MIDI picker opened.';
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const refreshMidiDiagnostics = useCallback(async (): Promise<string> => {
    if (!isNativeIos() || !nativeMidiRef.current) {
      return 'Native CoreMIDI diagnostics are available on iPadOS.';
    }
    try {
      const diag = await nativeMidiRef.current.refreshDiagnostics();
      setMidiDiagnostics(diag);
      setBlePeripherals(diag.blePeripherals);
      setMidiLogs(diag.logs);
      setMidiDevices(nativeMidiRef.current.getDevices());
      return `CoreMIDI sources: ${diag.sourceCount}, devices: ${diag.deviceCount}, BT: ${diag.bluetoothState}`;
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const scanBleMidi = useCallback(async (): Promise<string> => {
    if (!isNativeIos() || !nativeMidiRef.current) {
      return 'Direct CoreBluetooth BLE MIDI scan is available on iPadOS.';
    }
    try {
      const res = await nativeMidiRef.current.scanBleMidi(true);
      setBlePeripherals(res.peripherals);
      return `Sweeping BLE MIDI & nearby Bluetooth pianos (BT state: ${res.bluetoothState})...`;
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const connectBlePeripheral = useCallback(async (id: string): Promise<string> => {
    if (!isNativeIos() || !nativeMidiRef.current) {
      return 'Direct BLE MIDI connect is available on iPadOS.';
    }
    try {
      await nativeMidiRef.current.connectBlePeripheral(id);
      return 'Connecting to Bluetooth piano...';
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const disconnectBlePeripheral = useCallback(async (id?: string): Promise<string> => {
    if (!isNativeIos() || !nativeMidiRef.current) {
      return 'Direct BLE MIDI disconnect is available on iPadOS.';
    }
    try {
      const next = await nativeMidiRef.current.disconnectBlePeripheral(id);
      setBlePeripherals(next);
      return 'Disconnected Bluetooth piano.';
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const forgetBlePeripheral = useCallback(async (id: string, name?: string): Promise<string> => {
    if (!isNativeIos() || !nativeMidiRef.current) {
      return 'Forget piano is available on iPadOS.';
    }
    try {
      const next = await nativeMidiRef.current.forgetBlePeripheral(id);
      setBlePeripherals(next);
      return `Forgot ${name ?? 'piano'}. Tap "+ Pair New Piano" anytime to re-pair.`;
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const resetBluetoothMidi = useCallback(async (): Promise<string> => {
    if (!isNativeIos() || !nativeMidiRef.current) {
      return 'Bluetooth MIDI reset is available on iPadOS.';
    }
    try {
      const res = await nativeMidiRef.current.resetBluetoothMidi();
      setMidiDevices(res.devices);
      setBlePeripherals(res.peripherals);
      return `Bluetooth & MIDI reset complete (BT state: ${res.bluetoothState}).`;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setBleStatus({ level: 'error', message: `Reset failed: ${msg}` });
      return msg;
    }
  }, []);

  const clearMidiLogs = useCallback(async (): Promise<void> => {
    setMidiLogs([]);
    await nativeMidiRef.current?.clearLogs().catch(() => {});
  }, []);

  const triggerMockPitch = useCallback((midiPitch: number) => {
    mockMidiRef.current?.emitNoteOn(midiPitch, 84, performance.now());
  }, []);

  const loadLeadSheetDetail = useCallback(async (leadSheetId: string): Promise<LeadSheetDetail | null> => {
    if (leadSheetId.startsWith('user_')) {
      return (await userRepoRef.current?.getUserLeadSheet(leadSheetId)) ?? null;
    }
    const corpus = corpusRef.current;
    if (!corpus) return null;
    return corpus.getLeadSheet(leadSheetId);
  }, []);

  const importUserExcerpt = useCallback(async (detail: ExcerptDetail): Promise<void> => {
    const userRepo = userRepoRef.current;
    if (!userRepo) return;
    await userRepo.saveUserExcerpt(detail);
    const { mxlBlob: _blob, scoreEvents: _events, ...summary } = detail;
    setAllExcerpts((prev) => {
      const next = [summary, ...prev.filter((item) => item.excerptId !== detail.excerptId)];
      allExcerptsRef.current = next;
      return next;
    });
  }, []);

  const deleteUserExcerpt = useCallback(async (excerptId: string): Promise<void> => {
    const userRepo = userRepoRef.current;
    if (!userRepo) return;
    await userRepo.deleteUserExcerpt(excerptId);
    setAllExcerpts((prev) => {
      const next = prev.filter((item) => item.excerptId !== excerptId);
      allExcerptsRef.current = next;
      return next;
    });
  }, []);

  const importUserLeadSheet = useCallback(async (detail: LeadSheetDetail): Promise<void> => {
    const userRepo = userRepoRef.current;
    if (!userRepo) return;
    await userRepo.saveUserLeadSheet(detail);
    const { mxlBlob: _blob, melodyEvents: _mel, chordEvents: _ch, ...summary } = detail;
    setAllLeadSheets((prev) => [
      summary,
      ...prev.filter((item) => item.leadSheetId !== detail.leadSheetId),
    ]);
  }, []);

  const deleteUserLeadSheet = useCallback(async (leadSheetId: string): Promise<void> => {
    const userRepo = userRepoRef.current;
    if (!userRepo) return;
    await userRepo.deleteUserLeadSheet(leadSheetId);
    setAllLeadSheets((prev) => prev.filter((item) => item.leadSheetId !== leadSheetId));
  }, []);

  const syncNativeInbox = useCallback(async (): Promise<InboxSyncResult> => {
    const userRepo = userRepoRef.current;
    if (!userRepo) {
      return { importedExcerpts: [], importedLeadSheets: [], failed: [] };
    }
    const result = await syncImportsFolder(userRepo);
    if (result.importedExcerpts.length > 0) {
      const [userExcerpts, corpusSummaries] = await Promise.all([
        userRepo.listUserExcerpts(),
        corpusRef.current?.listExcerpts() ?? Promise.resolve([]),
      ]);
      const merged = [...userExcerpts, ...corpusSummaries];
      allExcerptsRef.current = merged;
      setAllExcerpts(merged);
    }
    if (result.importedLeadSheets.length > 0) {
      const [userLeadSheets, corpusLeadSheets] = await Promise.all([
        userRepo.listUserLeadSheets(),
        corpusRef.current?.listLeadSheets() ?? Promise.resolve([]),
      ]);
      setAllLeadSheets([...userLeadSheets, ...corpusLeadSheets]);
    }
    return result;
  }, []);

  const saveLeadSheetResult = useCallback(async (input: SaveLeadSheetAttemptInput): Promise<void> => {
    const userRepo = userRepoRef.current;
    if (!userRepo) return;
    await userRepo.saveLeadSheetAttempt(input);
    const nextSummaries = await userRepo.getLeadSheetPlaySummaries();
    setLeadSheetPlaySummaries(nextSummaries);
  }, []);

  const subscribeRawMidi = useCallback((listener: (event: MidiInputEvent) => void): (() => void) => {
    externalMidiListenersRef.current.add(listener);
    return () => {
      externalMidiListenersRef.current.delete(listener);
    };
  }, []);

  const startMetronomeCountIn = useCallback(
    (opts: {
      bpm: number;
      beatsPerBar: number;
      secondaryAccentBeat?: number;
      continuousAfterCountIn: boolean;
      onScheduled?: (playStartPerfMs: number) => void;
      onBeat: (beatNum: number, isCountIn: boolean) => void;
      onPlayStart: (startPerfMs: number) => void;
    }) => {
      metronomeRef.current?.startCountIn({
        ...opts,
        volume: settingsRef.current.metronomeVolume,
      });
    },
    [],
  );

  const adjustTempo = useCallback((deltaBpm: number) => {
    const base = tempoOverrideRef.current ?? activeExcerptRef.current?.suggestedBpm ?? 76;
    setTempoOverrideBpm(Math.max(40, Math.min(160, base + deltaBpm)));
  }, []);

  const resetTempo = useCallback(() => {
    setTempoOverrideBpm(null);
  }, []);

  const stopMetronome = useCallback(() => {
    metronomeRef.current?.stop();
  }, []);

  const userGrade: GradeDisplay | null = engineInfo ? getGradeBand(profile.rating) : null;
  const seenSet = new Set(seenExcerptIds);
  const unseenInBandCount = userGrade
    ? allExcerpts.filter((ex) => ex.gradeBand === userGrade.band && !seenSet.has(ex.excerptId))
        .length
    : allExcerpts.length;

  const activeBpm = Math.max(
    40,
    Math.min(160, tempoOverrideBpm ?? activeExcerpt?.suggestedBpm ?? 76),
  );

  return {
    phase,
    activeMode,
    activeBpm,
    tempoOverrideBpm,
    adjustTempo,
    resetTempo,
    error,
    engineInfo,
    corpusLabel,
    unseenInBandCount,
    playSummaries,
    allLeadSheets,
    leadSheetPlaySummaries,
    profiles,
    activeProfileId,
    activeProfileName:
      profiles.find((p) => p.profileId === activeProfileId)?.name ?? 'Player 1',
    profile,
    userGrade,
    skills,
    settings,
    recentAttempts,
    allExcerpts,
    activeExcerpt,
    selectionDecision,
    preloadedNext,
    countInBeat,
    noteGrades,
    lastResult,
    waitProgress,
    wrongPitchFlash,
    midiDevices,
    blePeripherals,
    bleStatus,
    midiDiagnostics,
    midiLogs,
    lastPlayedNote,
    activeMockPitch,
    qwertyEnabled,
    setQwertyEnabled,
    qwertyOctave,
    setQwertyOctave,
    triggerMockPitch,
    startTempoSession,
    startWaitMode,
    finishEarly: finalizeCurrentSession,
    stopAndReturnToPreview,
    loadNextExcerpt,
    selectManualExcerpt,
    runSimulatedRatedAttempt,
    playNextWaitChord,
    updateSettings,
    switchProfile,
    createProfile,
    renameProfile,
    deleteProfile,
    resetCalibration,
    connectMidi,
    pairNewPiano,
    openAppleMidiPicker,
    refreshMidiDiagnostics,
    scanBleMidi,
    connectBlePeripheral,
    disconnectBlePeripheral,
    forgetBlePeripheral,
    resetBluetoothMidi,
    clearMidiLogs,
    loadLeadSheetDetail,
    saveLeadSheetResult,
    importUserExcerpt,
    deleteUserExcerpt,
    importUserLeadSheet,
    deleteUserLeadSheet,
    syncNativeInbox,
    subscribeRawMidi,
    startMetronomeCountIn,
    stopMetronome,
  };
}

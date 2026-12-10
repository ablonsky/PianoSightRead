import initWasm, {
  ChordReadingSession,
  PracticeSession,
  decode_ble_midi_packet,
  decode_midi_bytes,
  engine_info,
  initSync,
  rating_to_grade_band,
  select_next_excerpt,
  type ChordGrade,
  type ChordOutcome,
  type ChordReadingConfig,
  type ChordReadingResult,
  type EngineInfo,
  type ExcerptCandidate,
  type ExcerptScore,
  type ExpectedChordSpan,
  type ExpectedNote,
  type ExtraNoteEvent,
  type FinishRequest,
  type GradeDisplay,
  type LeadSheetScore,
  type LiveFeedbackDelta,
  type MidiInputEvent,
  type MidiKind,
  type NoteGrade,
  type NoteOutcome,
  type SelectionConfig,
  type SelectionDecision,
  type SelectionRequest,
  type SessionConfig,
  type SessionMode,
  type SessionResult,
  type SkillStat,
  type UserProfile,
} from '../wasm-pkg/sightread_engine.js';

export type {
  ChordGrade,
  ChordOutcome,
  ChordReadingConfig,
  ChordReadingResult,
  EngineInfo,
  ExcerptCandidate,
  ExcerptScore,
  ExpectedChordSpan,
  ExpectedNote,
  ExtraNoteEvent,
  FinishRequest,
  GradeDisplay,
  LeadSheetScore,
  LiveFeedbackDelta,
  MidiInputEvent,
  MidiKind,
  NoteGrade,
  NoteOutcome,
  SelectionConfig,
  SelectionDecision,
  SelectionRequest,
  SessionConfig,
  SessionMode,
  SessionResult,
  SkillStat,
  UserProfile,
};

let initialized = false;
let initPromise: Promise<void> | null = null;

export async function initEngine(): Promise<void> {
  if (initialized) return;
  if (!initPromise) {
    initPromise = initWasm().then(() => {
      initialized = true;
    });
  }
  await initPromise;
}

export function initEngineFromBytes(bytes: BufferSource): void {
  if (initialized) return;
  initSync({ module: bytes });
  initialized = true;
}

function assertInitialized(): void {
  if (!initialized) {
    throw new Error('Rust WASM engine not initialized. Call initEngine() first.');
  }
}

export function getEngineInfo(): EngineInfo {
  assertInitialized();
  return engine_info();
}

export function getGradeBand(rating: number): GradeDisplay {
  assertInitialized();
  return rating_to_grade_band(rating);
}

export function decodeMidiPacket(bytes: Uint8Array, timestampMs: number): MidiInputEvent[] {
  assertInitialized();
  return decode_midi_bytes(bytes, timestampMs).events;
}

export function decodeBleMidiPacket(bytes: Uint8Array, timestampMs: number): MidiInputEvent[] {
  assertInitialized();
  return decode_ble_midi_packet(bytes, timestampMs).events;
}

export function selectNextExcerpt(request: SelectionRequest): SelectionDecision {
  assertInitialized();
  return select_next_excerpt(request);
}

export interface PracticeSessionHandle {
  pushMidi(event: MidiInputEvent): LiveFeedbackDelta;
  tick(currentMs: number): LiveFeedbackDelta;
  finish(profile: UserProfile, skills: SkillStat[]): SessionResult;
  free(): void;
}

export function createPracticeSession(
  excerpt: ExcerptScore,
  config: SessionConfig,
): PracticeSessionHandle {
  assertInitialized();
  const inner = new PracticeSession(excerpt, config);
  let freed = false;

  return {
    pushMidi(event) {
      return inner.push_midi(event);
    },
    tick(currentMs) {
      return inner.tick(currentMs);
    },
    finish(profile, skills) {
      return inner.finish({ profile, skills });
    },
    free() {
      if (!freed) {
        freed = true;
        inner.free();
      }
    },
  };
}

export interface ChordReadingSessionHandle {
  pushMidi(event: MidiInputEvent): LiveFeedbackDelta;
  tick(currentMs: number): LiveFeedbackDelta;
  finish(): ChordReadingResult;
  free(): void;
}

export function createChordReadingSession(
  score: LeadSheetScore,
  config: ChordReadingConfig,
): ChordReadingSessionHandle {
  assertInitialized();
  const inner = new ChordReadingSession(score, config);
  let freed = false;

  return {
    pushMidi(event) {
      return inner.push_midi(event);
    },
    tick(currentMs) {
      return inner.tick(currentMs);
    },
    finish() {
      return inner.finish();
    },
    free() {
      if (!freed) {
        freed = true;
        inner.free();
      }
    },
  };
}

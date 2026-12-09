import { Directory, Filesystem } from '@capacitor/filesystem';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import type { SessionMode, SessionResult, SkillStat, UserProfile } from '../engine';
import { isNativePlatform } from '../platform';

const STORAGE_KEY = 'pianosightread_user_db_v1';
const NATIVE_USER_DB_FILE = 'user.db';

const USER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_profile (
    profile_id INTEGER PRIMARY KEY CHECK (profile_id = 1),
    rating REAL NOT NULL DEFAULT 1000.0,
    rating_rd REAL NOT NULL DEFAULT 350.0,
    rating_vol REAL NOT NULL DEFAULT 0.06,
    attempts_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_stats (
    skill_tag TEXT PRIMARY KEY,
    ema_accuracy REAL NOT NULL DEFAULT 0.85,
    sample_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attempts (
    attempt_id INTEGER PRIMARY KEY AUTOINCREMENT,
    excerpt_id TEXT NOT NULL,
    work_id TEXT NOT NULL,
    title TEXT NOT NULL,
    composer TEXT NOT NULL,
    key_fifths INTEGER NOT NULL DEFAULT 0,
    mode TEXT NOT NULL,
    played_at TEXT NOT NULL,
    played_at_ms REAL NOT NULL,
    bpm_used INTEGER NOT NULL,
    pitch_accuracy REAL NOT NULL,
    rhythm_accuracy REAL NOT NULL,
    composite_score REAL NOT NULL,
    rating_before REAL NOT NULL,
    rating_after REAL NOT NULL,
    summary_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attempts_excerpt ON attempts(excerpt_id);
CREATE INDEX IF NOT EXISTS idx_attempts_played_at ON attempts(played_at_ms);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lead_sheet_attempts (
    attempt_id INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_sheet_id TEXT NOT NULL,
    title TEXT NOT NULL,
    composer TEXT NOT NULL,
    played_at TEXT NOT NULL,
    played_at_ms REAL NOT NULL,
    transpose_semitones INTEGER NOT NULL DEFAULT 0,
    melody_accuracy REAL NOT NULL,
    chord_accuracy REAL NOT NULL,
    composite_score REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ls_attempts_id ON lead_sheet_attempts(lead_sheet_id);
`;

export interface UserSettings {
  liveColoring: boolean;
  continuousMetronome: boolean;
  targetWeaknesses: boolean;
  metronomeVolume: number;
  showMidiDebug: boolean;
}

export const DEFAULT_SETTINGS: UserSettings = {
  liveColoring: false,
  continuousMetronome: false,
  targetWeaknesses: false,
  metronomeVolume: 0.7,
  showMidiDebug: false,
};

export interface AttemptRecord {
  attemptId: number;
  excerptId: string;
  workId: string;
  title: string;
  composer: string;
  keyFifths: number;
  mode: SessionMode;
  playedAt: string;
  playedAtMs: number;
  bpmUsed: number;
  pitchAccuracy: number;
  rhythmAccuracy: number;
  compositeScore: number;
  ratingBefore: number;
  ratingAfter: number;
}

export interface ExcerptPlaySummary {
  excerptId: string;
  playCount: number;
  bestScore: number;
  lastPlayedMs: number;
}

export interface LeadSheetPlaySummary {
  leadSheetId: string;
  playCount: number;
  bestScore: number;
  lastPlayedMs: number;
}

export interface SaveLeadSheetAttemptInput {
  leadSheetId: string;
  title: string;
  composer: string;
  transposeSemitones: number;
  melodyAccuracy: number;
  chordAccuracy: number;
  compositeScore: number;
}

export interface SaveAttemptInput {
  result: SessionResult;
  workId: string;
  title: string;
  composer: string;
  keyFifths: number;
  bpmUsed: number;
  playedAtMs?: number;
}

export interface UserRepo {
  getProfile(): Promise<UserProfile>;
  getSkillStats(): Promise<SkillStat[]>;
  getSettings(): Promise<UserSettings>;
  saveSettings(settings: UserSettings): Promise<void>;
  saveAttempt(input: SaveAttemptInput): Promise<void>;
  getSeenExcerptTimestamps(): Promise<Record<string, number>>;
  getExcerptPlaySummaries(): Promise<Record<string, ExcerptPlaySummary>>;
  saveLeadSheetAttempt(input: SaveLeadSheetAttemptInput): Promise<void>;
  getLeadSheetPlaySummaries(): Promise<Record<string, LeadSheetPlaySummary>>;
  getRecentAttempts(limit?: number): Promise<AttemptRecord[]>;
  resetCalibration(startingRating?: number): Promise<UserProfile>;
  close(): void;
}

let sqlPromise: Promise<SqlJsStatic> | null = null;

function getSqlJs(locateWasm?: () => string): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({
      locateFile: locateWasm ?? (() => sqlWasmUrl),
    });
  }
  return sqlPromise;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

class WebSqlUserRepo implements UserRepo {
  private readonly db: Database;
  private readonly persistToStorage: boolean;

  constructor(db: Database, persistToStorage: boolean) {
    this.db = db;
    this.persistToStorage = persistToStorage;
    this.db.exec(USER_SCHEMA_SQL);
    this.ensureDefaultProfile();
    this.flush();
  }

  private ensureDefaultProfile(): void {
    const stmt = this.db.prepare('SELECT profile_id FROM user_profile WHERE profile_id = 1');
    try {
      if (!stmt.step()) {
        this.db.run(
          `INSERT INTO user_profile (profile_id, rating, rating_rd, rating_vol, attempts_count, updated_at)
           VALUES (1, 1000.0, 350.0, 0.06, 0, ?)`,
          [new Date().toISOString()],
        );
      }
    } finally {
      stmt.free();
    }
  }

  private flush(): void {
    if (!this.persistToStorage || typeof window === 'undefined') return;
    try {
      const b64 = uint8ToBase64(this.db.export());
      if (isNativePlatform()) {
        void Filesystem.writeFile({
          path: NATIVE_USER_DB_FILE,
          data: b64,
          directory: Directory.Documents,
        }).catch(() => {});
      } else {
        window.localStorage.setItem(STORAGE_KEY, b64);
      }
    } catch {
      // Ignore storage quota errors in private browsing
    }
  }

  async getProfile(): Promise<UserProfile> {
    const stmt = this.db.prepare(
      'SELECT rating, rating_rd, rating_vol, attempts_count FROM user_profile WHERE profile_id = 1',
    );
    try {
      stmt.step();
      const row = stmt.getAsObject();
      return {
        rating: Number(row.rating),
        rating_rd: Number(row.rating_rd),
        rating_vol: Number(row.rating_vol),
        attempts_count: Number(row.attempts_count),
      };
    } finally {
      stmt.free();
    }
  }

  async getSkillStats(): Promise<SkillStat[]> {
    const stmt = this.db.prepare(
      'SELECT skill_tag, ema_accuracy, sample_count FROM skill_stats ORDER BY skill_tag ASC',
    );
    const out: SkillStat[] = [];
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        out.push({
          skill_tag: String(row.skill_tag),
          ema_accuracy: Number(row.ema_accuracy),
          sample_count: Number(row.sample_count),
        });
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  async getSettings(): Promise<UserSettings> {
    const stmt = this.db.prepare('SELECT key, value FROM settings');
    const raw: Record<string, string> = {};
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        raw[String(row.key)] = String(row.value);
      }
    } finally {
      stmt.free();
    }

    return {
      liveColoring:
        raw.liveColoring !== undefined ? raw.liveColoring === 'true' : DEFAULT_SETTINGS.liveColoring,
      continuousMetronome:
        raw.continuousMetronome !== undefined
          ? raw.continuousMetronome === 'true'
          : DEFAULT_SETTINGS.continuousMetronome,
      targetWeaknesses:
        raw.targetWeaknesses !== undefined
          ? raw.targetWeaknesses === 'true'
          : DEFAULT_SETTINGS.targetWeaknesses,
      metronomeVolume:
        raw.metronomeVolume !== undefined
          ? Number(raw.metronomeVolume)
          : DEFAULT_SETTINGS.metronomeVolume,
      showMidiDebug:
        raw.showMidiDebug !== undefined
          ? raw.showMidiDebug === 'true'
          : DEFAULT_SETTINGS.showMidiDebug,
    };
  }

  async saveSettings(settings: UserSettings): Promise<void> {
    const pairs: Array<[string, string]> = [
      ['liveColoring', String(settings.liveColoring)],
      ['continuousMetronome', String(settings.continuousMetronome)],
      ['targetWeaknesses', String(settings.targetWeaknesses)],
      ['metronomeVolume', String(settings.metronomeVolume)],
      ['showMidiDebug', String(settings.showMidiDebug)],
    ];
    for (const [k, v] of pairs) {
      this.db.run(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [k, v],
      );
    }
    this.flush();
  }

  async saveAttempt(input: SaveAttemptInput): Promise<void> {
    const { result, workId, title, composer, keyFifths, bpmUsed } = input;
    const nowMs = input.playedAtMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    this.db.run(
      `INSERT INTO attempts (
        excerpt_id, work_id, title, composer, key_fifths, mode,
        played_at, played_at_ms, bpm_used,
        pitch_accuracy, rhythm_accuracy, composite_score,
        rating_before, rating_after, summary_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        result.excerpt_id,
        workId,
        title,
        composer,
        keyFifths,
        result.mode,
        nowIso,
        nowMs,
        bpmUsed,
        result.pitch_accuracy,
        result.rhythm_accuracy,
        result.composite_score,
        result.rating_before,
        result.rating_after,
        JSON.stringify({
          correct: result.correct_notes,
          timing_off: result.timing_off_notes,
          missed: result.missed_notes,
          extra: result.extra_notes,
        }),
      ],
    );

    if (result.mode === 'rated_tempo') {
      const p = result.updated_profile;
      this.db.run(
        `UPDATE user_profile
         SET rating = ?, rating_rd = ?, rating_vol = ?, attempts_count = ?, updated_at = ?
         WHERE profile_id = 1`,
        [p.rating, p.rating_rd, p.rating_vol, p.attempts_count, nowIso],
      );

      for (const stat of result.updated_skills) {
        this.db.run(
          `INSERT INTO skill_stats (skill_tag, ema_accuracy, sample_count, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(skill_tag) DO UPDATE SET
             ema_accuracy = excluded.ema_accuracy,
             sample_count = excluded.sample_count,
             updated_at = excluded.updated_at`,
          [stat.skill_tag, stat.ema_accuracy, stat.sample_count, nowIso],
        );
      }
    }

    this.flush();
  }

  async getSeenExcerptTimestamps(): Promise<Record<string, number>> {
    const stmt = this.db.prepare(
      'SELECT excerpt_id, MAX(played_at_ms) AS last_ms FROM attempts GROUP BY excerpt_id',
    );
    const out: Record<string, number> = {};
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        out[String(row.excerpt_id)] = Number(row.last_ms);
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  async getExcerptPlaySummaries(): Promise<Record<string, ExcerptPlaySummary>> {
    const stmt = this.db.prepare(
      `SELECT excerpt_id,
              COUNT(*) AS play_count,
              MAX(composite_score) AS best_score,
              MAX(played_at_ms) AS last_ms
       FROM attempts
       GROUP BY excerpt_id`,
    );
    const out: Record<string, ExcerptPlaySummary> = {};
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        const id = String(row.excerpt_id);
        out[id] = {
          excerptId: id,
          playCount: Number(row.play_count),
          bestScore: Number(row.best_score),
          lastPlayedMs: Number(row.last_ms),
        };
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  async saveLeadSheetAttempt(input: SaveLeadSheetAttemptInput): Promise<void> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    this.db.run(
      `INSERT INTO lead_sheet_attempts (
        lead_sheet_id, title, composer, played_at, played_at_ms,
        transpose_semitones, melody_accuracy, chord_accuracy, composite_score
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.leadSheetId,
        input.title,
        input.composer,
        nowIso,
        nowMs,
        input.transposeSemitones,
        input.melodyAccuracy,
        input.chordAccuracy,
        input.compositeScore,
      ],
    );
    this.flush();
  }

  async getLeadSheetPlaySummaries(): Promise<Record<string, LeadSheetPlaySummary>> {
    const stmt = this.db.prepare(
      `SELECT lead_sheet_id,
              COUNT(*) AS play_count,
              MAX(composite_score) AS best_score,
              MAX(played_at_ms) AS last_ms
       FROM lead_sheet_attempts
       GROUP BY lead_sheet_id`,
    );
    const out: Record<string, LeadSheetPlaySummary> = {};
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        const id = String(row.lead_sheet_id);
        out[id] = {
          leadSheetId: id,
          playCount: Number(row.play_count),
          bestScore: Number(row.best_score),
          lastPlayedMs: Number(row.last_ms),
        };
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  async getRecentAttempts(limit = 20): Promise<AttemptRecord[]> {
    const stmt = this.db.prepare(
      `SELECT attempt_id, excerpt_id, work_id, title, composer, key_fifths, mode,
              played_at, played_at_ms, bpm_used, pitch_accuracy, rhythm_accuracy,
              composite_score, rating_before, rating_after
       FROM attempts
       ORDER BY attempt_id DESC
       LIMIT ?`,
    );
    const out: AttemptRecord[] = [];
    try {
      stmt.bind([limit]);
      while (stmt.step()) {
        const row = stmt.getAsObject();
        out.push({
          attemptId: Number(row.attempt_id),
          excerptId: String(row.excerpt_id),
          workId: String(row.work_id),
          title: String(row.title),
          composer: String(row.composer),
          keyFifths: Number(row.key_fifths),
          mode: String(row.mode) as SessionMode,
          playedAt: String(row.played_at),
          playedAtMs: Number(row.played_at_ms),
          bpmUsed: Number(row.bpm_used),
          pitchAccuracy: Number(row.pitch_accuracy),
          rhythmAccuracy: Number(row.rhythm_accuracy),
          compositeScore: Number(row.composite_score),
          ratingBefore: Number(row.rating_before),
          ratingAfter: Number(row.rating_after),
        });
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  async resetCalibration(startingRating = 1000.0): Promise<UserProfile> {
    const nowIso = new Date().toISOString();
    this.db.run(
      `UPDATE user_profile
       SET rating = ?, rating_rd = 350.0, rating_vol = 0.06, attempts_count = 0, updated_at = ?
       WHERE profile_id = 1`,
      [startingRating, nowIso],
    );
    this.flush();
    return this.getProfile();
  }

  close(): void {
    this.db.close();
  }
}

export async function openWebUserRepo(): Promise<UserRepo> {
  const SQL = await getSqlJs();
  let savedBase64: string | null = null;

  if (isNativePlatform()) {
    try {
      const file = await Filesystem.readFile({
        path: NATIVE_USER_DB_FILE,
        directory: Directory.Documents,
      });
      if (typeof file.data === 'string' && file.data.length > 0) {
        savedBase64 = file.data;
      }
    } catch {
      // Fresh install on iPad — user.db will be created on first flush
    }
  } else if (typeof window !== 'undefined') {
    savedBase64 = window.localStorage.getItem(STORAGE_KEY);
  }

  let db: Database;
  if (savedBase64) {
    try {
      db = new SQL.Database(base64ToUint8(savedBase64));
    } catch {
      db = new SQL.Database();
    }
  } else {
    db = new SQL.Database();
  }
  return new WebSqlUserRepo(db, true);
}

export async function openInMemoryUserRepo(wasmFilePath?: string): Promise<UserRepo> {
  const SQL = await initSqlJs(wasmFilePath ? { locateFile: () => wasmFilePath } : undefined);
  return new WebSqlUserRepo(new SQL.Database(), false);
}

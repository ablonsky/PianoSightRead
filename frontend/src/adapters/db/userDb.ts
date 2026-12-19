import { Directory, Filesystem } from '@capacitor/filesystem';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import type { SessionMode, SessionResult, SkillStat, UserProfile } from '../engine';
import { isNativePlatform } from '../platform';
import type {
  ExcerptDetail,
  ExcerptSummary,
  ExpectedChordSpan,
  ExpectedNote,
  LeadSheetDetail,
  LeadSheetSummary,
} from './types';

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

CREATE TABLE IF NOT EXISTS profiles (
    profile_id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    rating REAL NOT NULL DEFAULT 1000.0,
    rating_rd REAL NOT NULL DEFAULT 350.0,
    rating_vol REAL NOT NULL DEFAULT 0.06,
    attempts_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_skill_stats (
    profile_id INTEGER NOT NULL,
    skill_tag TEXT NOT NULL,
    ema_accuracy REAL NOT NULL DEFAULT 0.85,
    sample_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (profile_id, skill_tag)
);

CREATE TABLE IF NOT EXISTS user_excerpts (
    excerpt_id TEXT PRIMARY KEY,
    work_id TEXT NOT NULL,
    title TEXT NOT NULL,
    composer TEXT NOT NULL,
    era TEXT,
    measure_count INTEGER NOT NULL,
    key_fifths INTEGER NOT NULL,
    mode TEXT NOT NULL,
    time_sig_num INTEGER NOT NULL,
    time_sig_den INTEGER NOT NULL,
    suggested_bpm INTEGER NOT NULL,
    note_count INTEGER NOT NULL,
    difficulty_rating REAL NOT NULL,
    grade_band INTEGER NOT NULL,
    skill_tags_json TEXT NOT NULL,
    mxl_blob BLOB NOT NULL,
    score_events_json TEXT NOT NULL,
    created_at_ms REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS user_lead_sheets (
    lead_sheet_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    composer TEXT NOT NULL,
    era TEXT,
    measure_count INTEGER NOT NULL,
    key_fifths INTEGER NOT NULL,
    mode TEXT NOT NULL,
    time_sig_num INTEGER NOT NULL,
    time_sig_den INTEGER NOT NULL,
    suggested_bpm INTEGER NOT NULL,
    difficulty_rating REAL NOT NULL,
    grade_band INTEGER NOT NULL,
    chord_symbols_json TEXT NOT NULL,
    mxl_blob BLOB NOT NULL,
    melody_events_json TEXT NOT NULL,
    chord_events_json TEXT NOT NULL,
    created_at_ms REAL NOT NULL
);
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

export interface UserProfileSummary {
  profileId: number;
  name: string;
  rating: number;
  ratingRd: number;
  attemptsCount: number;
}

export interface UserRepo {
  listProfiles(): Promise<UserProfileSummary[]>;
  getActiveProfileId(): Promise<number>;
  switchProfile(profileId: number): Promise<void>;
  createProfile(name: string, startingRating?: number): Promise<UserProfileSummary>;
  renameProfile(profileId: number, name: string): Promise<void>;
  deleteProfile(profileId: number): Promise<void>;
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
  listUserExcerpts(): Promise<ExcerptSummary[]>;
  getUserExcerpt(excerptId: string): Promise<ExcerptDetail | null>;
  saveUserExcerpt(detail: ExcerptDetail): Promise<void>;
  deleteUserExcerpt(excerptId: string): Promise<void>;
  listUserLeadSheets(): Promise<LeadSheetSummary[]>;
  getUserLeadSheet(leadSheetId: string): Promise<LeadSheetDetail | null>;
  saveUserLeadSheet(detail: LeadSheetDetail): Promise<void>;
  deleteUserLeadSheet(leadSheetId: string): Promise<void>;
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
  private activeProfileId = 1;

  constructor(db: Database, persistToStorage: boolean) {
    this.db = db;
    this.persistToStorage = persistToStorage;
    this.db.exec(USER_SCHEMA_SQL);
    this.ensureDefaultProfile();
    this.migrateMultiProfileSchema();
    this.flush();
  }

  private tableHasColumn(table: string, col: string): boolean {
    const stmt = this.db.prepare(`PRAGMA table_info(${table})`);
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        if (String(row.name) === col) return true;
      }
      return false;
    } finally {
      stmt.free();
    }
  }

  private migrateMultiProfileSchema(): void {
    if (!this.tableHasColumn('attempts', 'profile_id')) {
      this.db.run('ALTER TABLE attempts ADD COLUMN profile_id INTEGER NOT NULL DEFAULT 1');
    }
    if (!this.tableHasColumn('lead_sheet_attempts', 'profile_id')) {
      this.db.run(
        'ALTER TABLE lead_sheet_attempts ADD COLUMN profile_id INTEGER NOT NULL DEFAULT 1',
      );
    }

    // Seed profiles table from legacy single user_profile row on first migration
    const countStmt = this.db.prepare('SELECT COUNT(*) AS cnt FROM profiles');
    let profileCount = 0;
    try {
      if (countStmt.step()) {
        profileCount = Number(countStmt.getAsObject().cnt);
      }
    } finally {
      countStmt.free();
    }

    if (profileCount === 0) {
      const legacyStmt = this.db.prepare(
        'SELECT rating, rating_rd, rating_vol, attempts_count, updated_at FROM user_profile WHERE profile_id = 1',
      );
      let rating = 1000.0;
      let rd = 350.0;
      let vol = 0.06;
      let attempts = 0;
      let updatedAt = new Date().toISOString();
      try {
        if (legacyStmt.step()) {
          const r = legacyStmt.getAsObject();
          rating = Number(r.rating);
          rd = Number(r.rating_rd);
          vol = Number(r.rating_vol);
          attempts = Number(r.attempts_count);
          updatedAt = String(r.updated_at || updatedAt);
        }
      } finally {
        legacyStmt.free();
      }
      this.db.run(
        `INSERT INTO profiles (profile_id, name, rating, rating_rd, rating_vol, attempts_count, created_at, updated_at)
         VALUES (1, 'Player 1', ?, ?, ?, ?, ?, ?)`,
        [rating, rd, vol, attempts, updatedAt, updatedAt],
      );

      // Copy legacy skill_stats into profile_skill_stats for Profile #1
      this.db.run(
        `INSERT OR IGNORE INTO profile_skill_stats (profile_id, skill_tag, ema_accuracy, sample_count, updated_at)
         SELECT 1, skill_tag, ema_accuracy, sample_count, updated_at FROM skill_stats`,
      );
    }

    // Restore saved active_profile_id if still valid, else fall back to first existing profile
    const activeStmt = this.db.prepare("SELECT value FROM settings WHERE key = 'active_profile_id'");
    let savedId: number | null = null;
    try {
      if (activeStmt.step()) {
        const parsed = Number.parseInt(String(activeStmt.getAsObject().value), 10);
        if (Number.isFinite(parsed) && parsed > 0) savedId = parsed;
      }
    } finally {
      activeStmt.free();
    }

    const firstStmt = this.db.prepare('SELECT profile_id FROM profiles ORDER BY profile_id ASC');
    const validIds: number[] = [];
    try {
      while (firstStmt.step()) {
        validIds.push(Number(firstStmt.getAsObject().profile_id));
      }
    } finally {
      firstStmt.free();
    }

    this.activeProfileId =
      savedId !== null && validIds.includes(savedId) ? savedId : (validIds[0] ?? 1);
    this.db.run(
      "INSERT INTO settings (key, value) VALUES ('active_profile_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [String(this.activeProfileId)],
    );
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

  async listProfiles(): Promise<UserProfileSummary[]> {
    const stmt = this.db.prepare(
      'SELECT profile_id, name, rating, rating_rd, attempts_count FROM profiles ORDER BY profile_id ASC',
    );
    const out: UserProfileSummary[] = [];
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        out.push({
          profileId: Number(row.profile_id),
          name: String(row.name),
          rating: Number(row.rating),
          ratingRd: Number(row.rating_rd),
          attemptsCount: Number(row.attempts_count),
        });
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  async getActiveProfileId(): Promise<number> {
    return this.activeProfileId;
  }

  async switchProfile(profileId: number): Promise<void> {
    const stmt = this.db.prepare('SELECT profile_id FROM profiles WHERE profile_id = ?');
    let exists = false;
    try {
      stmt.bind([profileId]);
      exists = stmt.step();
    } finally {
      stmt.free();
    }
    if (!exists) {
      throw new Error(`Profile #${profileId} does not exist.`);
    }
    this.activeProfileId = profileId;
    this.db.run(
      "INSERT INTO settings (key, value) VALUES ('active_profile_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [String(profileId)],
    );
    this.flush();
  }

  async createProfile(name: string, startingRating = 1000.0): Promise<UserProfileSummary> {
    const cleanName = name.trim().slice(0, 32);
    if (!cleanName) {
      throw new Error('Please enter a profile name.');
    }
    const nowIso = new Date().toISOString();
    this.db.run(
      `INSERT INTO profiles (name, rating, rating_rd, rating_vol, attempts_count, created_at, updated_at)
       VALUES (?, ?, 350.0, 0.06, 0, ?, ?)`,
      [cleanName, startingRating, nowIso, nowIso],
    );
    const idStmt = this.db.prepare('SELECT last_insert_rowid() AS id');
    let newId = 1;
    try {
      if (idStmt.step()) {
        newId = Number(idStmt.getAsObject().id);
      }
    } finally {
      idStmt.free();
    }
    this.activeProfileId = newId;
    this.db.run(
      "INSERT INTO settings (key, value) VALUES ('active_profile_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [String(newId)],
    );
    this.flush();
    return {
      profileId: newId,
      name: cleanName,
      rating: startingRating,
      ratingRd: 350.0,
      attemptsCount: 0,
    };
  }

  async renameProfile(profileId: number, name: string): Promise<void> {
    const cleanName = name.trim().slice(0, 32);
    if (!cleanName) {
      throw new Error('Profile name cannot be empty.');
    }
    this.db.run('UPDATE profiles SET name = ?, updated_at = ? WHERE profile_id = ?', [
      cleanName,
      new Date().toISOString(),
      profileId,
    ]);
    this.flush();
  }

  async deleteProfile(profileId: number): Promise<void> {
    const profiles = await this.listProfiles();
    if (profiles.length <= 1) {
      throw new Error('Cannot delete the only remaining profile.');
    }
    this.db.run('DELETE FROM profile_skill_stats WHERE profile_id = ?', [profileId]);
    this.db.run('DELETE FROM attempts WHERE profile_id = ?', [profileId]);
    this.db.run('DELETE FROM lead_sheet_attempts WHERE profile_id = ?', [profileId]);
    this.db.run('DELETE FROM profiles WHERE profile_id = ?', [profileId]);

    if (this.activeProfileId === profileId) {
      const remaining = profiles.find((p) => p.profileId !== profileId);
      this.activeProfileId = remaining?.profileId ?? 1;
      this.db.run(
        "INSERT INTO settings (key, value) VALUES ('active_profile_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [String(this.activeProfileId)],
      );
    }
    this.flush();
  }

  async getProfile(): Promise<UserProfile> {
    const stmt = this.db.prepare(
      'SELECT rating, rating_rd, rating_vol, attempts_count FROM profiles WHERE profile_id = ?',
    );
    try {
      stmt.bind([this.activeProfileId]);
      if (stmt.step()) {
        const row = stmt.getAsObject();
        return {
          rating: Number(row.rating),
          rating_rd: Number(row.rating_rd),
          rating_vol: Number(row.rating_vol),
          attempts_count: Number(row.attempts_count),
        };
      }
      return { rating: 1000.0, rating_rd: 350.0, rating_vol: 0.06, attempts_count: 0 };
    } finally {
      stmt.free();
    }
  }

  async getSkillStats(): Promise<SkillStat[]> {
    const stmt = this.db.prepare(
      'SELECT skill_tag, ema_accuracy, sample_count FROM profile_skill_stats WHERE profile_id = ? ORDER BY skill_tag ASC',
    );
    const out: SkillStat[] = [];
    try {
      stmt.bind([this.activeProfileId]);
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
        profile_id, excerpt_id, work_id, title, composer, key_fifths, mode,
        played_at, played_at_ms, bpm_used,
        pitch_accuracy, rhythm_accuracy, composite_score,
        rating_before, rating_after, summary_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        this.activeProfileId,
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
        `UPDATE profiles
         SET rating = ?, rating_rd = ?, rating_vol = ?, attempts_count = ?, updated_at = ?
         WHERE profile_id = ?`,
        [p.rating, p.rating_rd, p.rating_vol, p.attempts_count, nowIso, this.activeProfileId],
      );

      for (const stat of result.updated_skills) {
        this.db.run(
          `INSERT INTO profile_skill_stats (profile_id, skill_tag, ema_accuracy, sample_count, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(profile_id, skill_tag) DO UPDATE SET
             ema_accuracy = excluded.ema_accuracy,
             sample_count = excluded.sample_count,
             updated_at = excluded.updated_at`,
          [this.activeProfileId, stat.skill_tag, stat.ema_accuracy, stat.sample_count, nowIso],
        );
      }
    }

    this.flush();
  }

  async getSeenExcerptTimestamps(): Promise<Record<string, number>> {
    const stmt = this.db.prepare(
      'SELECT excerpt_id, MAX(played_at_ms) AS last_ms FROM attempts WHERE profile_id = ? GROUP BY excerpt_id',
    );
    const out: Record<string, number> = {};
    try {
      stmt.bind([this.activeProfileId]);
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
       WHERE profile_id = ?
       GROUP BY excerpt_id`,
    );
    const out: Record<string, ExcerptPlaySummary> = {};
    try {
      stmt.bind([this.activeProfileId]);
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
        profile_id, lead_sheet_id, title, composer, played_at, played_at_ms,
        transpose_semitones, melody_accuracy, chord_accuracy, composite_score
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        this.activeProfileId,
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
       WHERE profile_id = ?
       GROUP BY lead_sheet_id`,
    );
    const out: Record<string, LeadSheetPlaySummary> = {};
    try {
      stmt.bind([this.activeProfileId]);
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
       WHERE profile_id = ?
       ORDER BY attempt_id DESC
       LIMIT ?`,
    );
    const out: AttemptRecord[] = [];
    try {
      stmt.bind([this.activeProfileId, limit]);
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
      `UPDATE profiles
       SET rating = ?, rating_rd = 350.0, rating_vol = 0.06, attempts_count = 0, updated_at = ?
       WHERE profile_id = ?`,
      [startingRating, nowIso, this.activeProfileId],
    );
    this.flush();
    return this.getProfile();
  }

  async listUserExcerpts(): Promise<ExcerptSummary[]> {
    const stmt = this.db.prepare(
      `SELECT excerpt_id, work_id, title, composer, era, measure_count,
              key_fifths, mode, time_sig_num, time_sig_den, suggested_bpm,
              note_count, difficulty_rating, grade_band, skill_tags_json
       FROM user_excerpts
       ORDER BY created_at_ms DESC`,
    );
    const out: ExcerptSummary[] = [];
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        const measureCount = Number(row.measure_count);
        out.push({
          excerptId: String(row.excerpt_id),
          workId: String(row.work_id),
          title: String(row.title),
          composer: String(row.composer),
          source: 'My Uploads',
          sourceLicense: 'Personal File',
          era: row.era ? String(row.era) : 'My Uploads',
          measureStart: 1,
          measureEnd: measureCount,
          measureCount,
          isFullWork: true,
          keyFifths: Number(row.key_fifths),
          mode: String(row.mode),
          timeSigNum: Number(row.time_sig_num),
          timeSigDen: Number(row.time_sig_den),
          suggestedBpm: Number(row.suggested_bpm),
          noteCount: Number(row.note_count),
          difficultyRating: Number(row.difficulty_rating),
          gradeBand: Number(row.grade_band),
          skillTags: JSON.parse(String(row.skill_tags_json)) as string[],
        });
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  async getUserExcerpt(excerptId: string): Promise<ExcerptDetail | null> {
    const stmt = this.db.prepare(
      `SELECT excerpt_id, work_id, title, composer, era, measure_count,
              key_fifths, mode, time_sig_num, time_sig_den, suggested_bpm,
              note_count, difficulty_rating, grade_band, skill_tags_json,
              mxl_blob, score_events_json
       FROM user_excerpts
       WHERE excerpt_id = ?`,
    );
    try {
      stmt.bind([excerptId]);
      if (!stmt.step()) return null;
      const row = stmt.getAsObject();
      const measureCount = Number(row.measure_count);
      const blobRaw = row.mxl_blob;
      const mxlBlob =
        blobRaw instanceof Uint8Array ? new Uint8Array(blobRaw) : new Uint8Array(0);
      return {
        excerptId: String(row.excerpt_id),
        workId: String(row.work_id),
        title: String(row.title),
        composer: String(row.composer),
        source: 'My Uploads',
        sourceLicense: 'Personal File',
        era: row.era ? String(row.era) : 'My Uploads',
        measureStart: 1,
        measureEnd: measureCount,
        measureCount,
        isFullWork: true,
        keyFifths: Number(row.key_fifths),
        mode: String(row.mode),
        timeSigNum: Number(row.time_sig_num),
        timeSigDen: Number(row.time_sig_den),
        suggestedBpm: Number(row.suggested_bpm),
        noteCount: Number(row.note_count),
        difficultyRating: Number(row.difficulty_rating),
        gradeBand: Number(row.grade_band),
        skillTags: JSON.parse(String(row.skill_tags_json)) as string[],
        mxlBlob,
        scoreEvents: JSON.parse(String(row.score_events_json)) as ExpectedNote[],
      };
    } finally {
      stmt.free();
    }
  }

  async saveUserExcerpt(detail: ExcerptDetail): Promise<void> {
    this.db.run(
      `INSERT OR REPLACE INTO user_excerpts (
        excerpt_id, work_id, title, composer, era, measure_count,
        key_fifths, mode, time_sig_num, time_sig_den, suggested_bpm,
        note_count, difficulty_rating, grade_band, skill_tags_json,
        mxl_blob, score_events_json, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        detail.excerptId,
        detail.workId,
        detail.title,
        detail.composer,
        detail.era ?? 'My Uploads',
        detail.measureCount,
        detail.keyFifths,
        detail.mode,
        detail.timeSigNum,
        detail.timeSigDen,
        detail.suggestedBpm,
        detail.noteCount,
        detail.difficultyRating,
        detail.gradeBand,
        JSON.stringify(detail.skillTags),
        detail.mxlBlob,
        JSON.stringify(detail.scoreEvents),
        Date.now(),
      ],
    );
    this.flush();
  }

  async deleteUserExcerpt(excerptId: string): Promise<void> {
    this.db.run('DELETE FROM user_excerpts WHERE excerpt_id = ?', [excerptId]);
    this.flush();
  }

  async listUserLeadSheets(): Promise<LeadSheetSummary[]> {
    const stmt = this.db.prepare(
      `SELECT lead_sheet_id, title, composer, era, measure_count,
              key_fifths, mode, time_sig_num, time_sig_den, suggested_bpm,
              difficulty_rating, grade_band, chord_symbols_json
       FROM user_lead_sheets
       ORDER BY created_at_ms DESC`,
    );
    const out: LeadSheetSummary[] = [];
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        out.push({
          leadSheetId: String(row.lead_sheet_id),
          title: String(row.title),
          composer: String(row.composer),
          era: row.era ? String(row.era) : 'My Uploads',
          source: 'My Uploads',
          sourceLicense: 'Personal File',
          measureCount: Number(row.measure_count),
          keyFifths: Number(row.key_fifths),
          mode: String(row.mode),
          timeSigNum: Number(row.time_sig_num),
          timeSigDen: Number(row.time_sig_den),
          suggestedBpm: Number(row.suggested_bpm),
          difficultyRating: Number(row.difficulty_rating),
          gradeBand: Number(row.grade_band),
          chordSymbols: JSON.parse(String(row.chord_symbols_json)) as string[],
        });
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  async getUserLeadSheet(leadSheetId: string): Promise<LeadSheetDetail | null> {
    const stmt = this.db.prepare(
      `SELECT lead_sheet_id, title, composer, era, measure_count,
              key_fifths, mode, time_sig_num, time_sig_den, suggested_bpm,
              difficulty_rating, grade_band, chord_symbols_json,
              mxl_blob, melody_events_json, chord_events_json
       FROM user_lead_sheets
       WHERE lead_sheet_id = ?`,
    );
    try {
      stmt.bind([leadSheetId]);
      if (!stmt.step()) return null;
      const row = stmt.getAsObject();
      const blobRaw = row.mxl_blob;
      const mxlBlob =
        blobRaw instanceof Uint8Array ? new Uint8Array(blobRaw) : new Uint8Array(0);
      return {
        leadSheetId: String(row.lead_sheet_id),
        title: String(row.title),
        composer: String(row.composer),
        era: row.era ? String(row.era) : 'My Uploads',
        source: 'My Uploads',
        sourceLicense: 'Personal File',
        measureCount: Number(row.measure_count),
        keyFifths: Number(row.key_fifths),
        mode: String(row.mode),
        timeSigNum: Number(row.time_sig_num),
        timeSigDen: Number(row.time_sig_den),
        suggestedBpm: Number(row.suggested_bpm),
        difficultyRating: Number(row.difficulty_rating),
        gradeBand: Number(row.grade_band),
        chordSymbols: JSON.parse(String(row.chord_symbols_json)) as string[],
        mxlBlob,
        melodyEvents: JSON.parse(String(row.melody_events_json)) as ExpectedNote[],
        chordEvents: JSON.parse(String(row.chord_events_json)) as ExpectedChordSpan[],
      };
    } finally {
      stmt.free();
    }
  }

  async saveUserLeadSheet(detail: LeadSheetDetail): Promise<void> {
    this.db.run(
      `INSERT OR REPLACE INTO user_lead_sheets (
        lead_sheet_id, title, composer, era, measure_count,
        key_fifths, mode, time_sig_num, time_sig_den, suggested_bpm,
        difficulty_rating, grade_band, chord_symbols_json,
        mxl_blob, melody_events_json, chord_events_json, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        detail.leadSheetId,
        detail.title,
        detail.composer,
        detail.era ?? 'My Uploads',
        detail.measureCount,
        detail.keyFifths,
        detail.mode,
        detail.timeSigNum,
        detail.timeSigDen,
        detail.suggestedBpm,
        detail.difficultyRating,
        detail.gradeBand,
        JSON.stringify(detail.chordSymbols),
        detail.mxlBlob,
        JSON.stringify(detail.melodyEvents),
        JSON.stringify(detail.chordEvents),
        Date.now(),
      ],
    );
    this.flush();
  }

  async deleteUserLeadSheet(leadSheetId: string): Promise<void> {
    this.db.run('DELETE FROM user_lead_sheets WHERE lead_sheet_id = ?', [leadSheetId]);
    this.flush();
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

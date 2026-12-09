import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import type {
  CorpusRepo,
  ExcerptDetail,
  ExcerptSummary,
  ExpectedChordSpan,
  ExpectedNote,
  LeadSheetDetail,
  LeadSheetSummary,
} from './types';

let sqlPromise: Promise<SqlJsStatic> | null = null;

function getSqlJs(locateWasm?: () => string): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({
      locateFile: locateWasm ?? (() => sqlWasmUrl),
    });
  }
  return sqlPromise;
}

function rowToSummary(row: Record<string, unknown>): ExcerptSummary {
  return {
    excerptId: String(row.excerpt_id),
    workId: String(row.work_id),
    title: String(row.title),
    composer: String(row.composer),
    source: String(row.source),
    sourceLicense: String(row.source_license),
    era: row.era == null ? null : String(row.era),
    measureStart: Number(row.measure_start),
    measureEnd: Number(row.measure_end),
    measureCount: Number(row.measure_count),
    isFullWork: Boolean(row.is_full_work),
    keyFifths: Number(row.key_fifths),
    mode: String(row.mode),
    timeSigNum: Number(row.time_sig_num),
    timeSigDen: Number(row.time_sig_den),
    suggestedBpm: Number(row.suggested_bpm),
    noteCount: Number(row.note_count),
    difficultyRating: Number(row.difficulty_rating),
    gradeBand: Number(row.grade_band),
    skillTags: JSON.parse(String(row.skill_tags_json)) as string[],
  };
}

function rowToLeadSheetSummary(row: Record<string, unknown>): LeadSheetSummary {
  return {
    leadSheetId: String(row.lead_sheet_id),
    title: String(row.title),
    composer: String(row.composer),
    era: row.era == null ? null : String(row.era),
    source: String(row.source),
    sourceLicense: String(row.source_license),
    measureCount: Number(row.measure_count),
    keyFifths: Number(row.key_fifths),
    mode: String(row.mode),
    timeSigNum: Number(row.time_sig_num),
    timeSigDen: Number(row.time_sig_den),
    suggestedBpm: Number(row.suggested_bpm),
    difficultyRating: Number(row.difficulty_rating),
    gradeBand: Number(row.grade_band),
    chordSymbols: JSON.parse(String(row.chord_symbols_json)) as string[],
  };
}

class WebSqlCorpusRepo implements CorpusRepo {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  private hasLeadSheetsTable(): boolean {
    const stmt = this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='lead_sheets'",
    );
    try {
      return stmt.step();
    } finally {
      stmt.free();
    }
  }

  async getSchemaVersion(): Promise<number> {
    const stmt = this.db.prepare("SELECT value FROM corpus_meta WHERE key = 'schema_version'");
    try {
      if (!stmt.step()) {
        throw new Error('corpus_meta missing schema_version');
      }
      const row = stmt.getAsObject();
      return Number(row.value);
    } finally {
      stmt.free();
    }
  }

  async listExcerpts(): Promise<ExcerptSummary[]> {
    const stmt = this.db.prepare(`
      SELECT
        e.excerpt_id, e.work_id, w.title, w.composer, w.source, w.source_license, w.era,
        e.measure_start, e.measure_end, e.measure_count, e.is_full_work,
        e.key_fifths, e.mode, e.time_sig_num, e.time_sig_den,
        e.suggested_bpm, e.note_count, e.difficulty_rating, e.grade_band,
        e.skill_tags_json
      FROM excerpts e
      JOIN works w ON w.work_id = e.work_id
      ORDER BY e.difficulty_rating ASC, e.excerpt_id ASC
    `);

    const results: ExcerptSummary[] = [];
    try {
      while (stmt.step()) {
        results.push(rowToSummary(stmt.getAsObject()));
      }
    } finally {
      stmt.free();
    }
    return results;
  }

  async getExcerpt(excerptId: string): Promise<ExcerptDetail | null> {
    const stmt = this.db.prepare(`
      SELECT
        e.excerpt_id, e.work_id, w.title, w.composer, w.source, w.source_license, w.era,
        e.measure_start, e.measure_end, e.measure_count, e.is_full_work,
        e.key_fifths, e.mode, e.time_sig_num, e.time_sig_den,
        e.suggested_bpm, e.note_count, e.difficulty_rating, e.grade_band,
        e.skill_tags_json, e.mxl_blob, e.score_events_json
      FROM excerpts e
      JOIN works w ON w.work_id = e.work_id
      WHERE e.excerpt_id = :excerptId
    `);

    try {
      stmt.bind({ ':excerptId': excerptId });
      if (!stmt.step()) {
        return null;
      }
      const row = stmt.getAsObject();
      const summary = rowToSummary(row);
      const rawBlob = row.mxl_blob;
      if (!(rawBlob instanceof Uint8Array)) {
        throw new Error(`Invalid mxl_blob for excerpt ${excerptId}`);
      }
      const scoreEvents = JSON.parse(String(row.score_events_json)) as ExpectedNote[];
      return {
        ...summary,
        mxlBlob: new Uint8Array(rawBlob),
        scoreEvents,
      };
    } finally {
      stmt.free();
    }
  }

  async listLeadSheets(): Promise<LeadSheetSummary[]> {
    if (!this.hasLeadSheetsTable()) {
      return [];
    }
    const stmt = this.db.prepare(`
      SELECT
        lead_sheet_id, title, composer, era, source, source_license,
        measure_count, key_fifths, mode, time_sig_num, time_sig_den,
        suggested_bpm, difficulty_rating, grade_band, chord_symbols_json
      FROM lead_sheets
      ORDER BY difficulty_rating ASC, lead_sheet_id ASC
    `);
    const results: LeadSheetSummary[] = [];
    try {
      while (stmt.step()) {
        results.push(rowToLeadSheetSummary(stmt.getAsObject()));
      }
    } finally {
      stmt.free();
    }
    return results;
  }

  async getLeadSheet(leadSheetId: string): Promise<LeadSheetDetail | null> {
    if (!this.hasLeadSheetsTable()) {
      return null;
    }
    const stmt = this.db.prepare(`
      SELECT
        lead_sheet_id, title, composer, era, source, source_license,
        measure_count, key_fifths, mode, time_sig_num, time_sig_den,
        suggested_bpm, difficulty_rating, grade_band, chord_symbols_json,
        mxl_blob, melody_events_json, chord_events_json
      FROM lead_sheets
      WHERE lead_sheet_id = :leadSheetId
    `);
    try {
      stmt.bind({ ':leadSheetId': leadSheetId });
      if (!stmt.step()) {
        return null;
      }
      const row = stmt.getAsObject();
      const summary = rowToLeadSheetSummary(row);
      const rawBlob = row.mxl_blob;
      if (!(rawBlob instanceof Uint8Array)) {
        throw new Error(`Invalid mxl_blob for lead sheet ${leadSheetId}`);
      }
      return {
        ...summary,
        mxlBlob: new Uint8Array(rawBlob),
        melodyEvents: JSON.parse(String(row.melody_events_json)) as ExpectedNote[],
        chordEvents: JSON.parse(String(row.chord_events_json)) as ExpectedChordSpan[],
      };
    } finally {
      stmt.free();
    }
  }

  close(): void {
    this.db.close();
  }
}

function isSqliteHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  const sig = 'SQLite format 3\0';
  for (let i = 0; i < sig.length; i++) {
    if (bytes[i] !== sig.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Open a bundled corpus SQLite database in the browser via fetch().
 */
export async function openWebCorpus(dbUrl = '/corpus_dev.db'): Promise<CorpusRepo> {
  const [SQL, response] = await Promise.all([getSqlJs(), fetch(dbUrl)]);
  if (!response.ok) {
    throw new Error(`Failed to fetch corpus database at ${dbUrl} (${response.status})`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!isSqliteHeader(bytes)) {
    throw new Error(`Resource at ${dbUrl} is not a valid SQLite database`);
  }
  return new WebSqlCorpusRepo(new SQL.Database(bytes));
}

/**
 * Prefer the full production `/corpus.db` when bundled, gracefully falling back to `/corpus_dev.db`.
 */
export async function openBestWebCorpus(): Promise<{ repo: CorpusRepo; corpusLabel: string }> {
  try {
    const repo = await openWebCorpus('/corpus.db');
    return { repo, corpusLabel: 'Full Corpus' };
  } catch {
    const repo = await openWebCorpus('/corpus_dev.db');
    return { repo, corpusLabel: 'Dev Corpus' };
  }
}

/**
 * Open a corpus SQLite database directly from bytes (used in Node/Vitest tests).
 */
export async function openWebCorpusFromBytes(
  bytes: Uint8Array,
  wasmFilePath?: string,
): Promise<CorpusRepo> {
  const SQL = await initSqlJs(wasmFilePath ? { locateFile: () => wasmFilePath } : undefined);
  return new WebSqlCorpusRepo(new SQL.Database(bytes));
}

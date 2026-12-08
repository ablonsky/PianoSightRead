import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openWebCorpusFromBytes } from '../src/adapters/db/webSqlite';
import type { CorpusRepo } from '../src/adapters/db/types';
import { getEngineInfo, initEngineFromBytes } from '../src/adapters/engine';

const here = dirname(fileURLToPath(import.meta.url));
const dbPath = resolve(here, '../public/corpus_dev.db');
const sqlWasmPath = resolve(here, '../node_modules/sql.js/dist/sql-wasm.wasm');
const engineWasmPath = resolve(here, '../src/wasm-pkg/sightread_engine_bg.wasm');

describe('Web SQLite CorpusRepo against corpus_dev.db', () => {
  let repo: CorpusRepo;

  beforeAll(async () => {
    initEngineFromBytes(readFileSync(engineWasmPath));
    repo = await openWebCorpusFromBytes(new Uint8Array(readFileSync(dbPath)), sqlWasmPath);
  });

  afterAll(() => {
    repo.close();
  });

  it('matches the Rust WASM engine corpus schema version', async () => {
    const dbVersion = await repo.getSchemaVersion();
    const engineInfo = getEngineInfo();
    expect(dbVersion).toBe(engineInfo.corpus_schema_version);
  });

  it('lists excerpts ordered by difficulty spanning Grades 1 through 8', async () => {
    const excerpts = await repo.listExcerpts();
    expect(excerpts.length).toBeGreaterThanOrEqual(15);

    const bands = new Set(excerpts.map((e) => e.gradeBand));
    expect(bands.has(1)).toBe(true);
    expect(bands.has(8)).toBe(true);

    for (let i = 1; i < excerpts.length; i++) {
      expect(excerpts[i].difficultyRating).toBeGreaterThanOrEqual(
        excerpts[i - 1].difficultyRating,
      );
    }

    for (const ex of excerpts) {
      expect(ex.composer.trim().length).toBeGreaterThan(0);
      expect(ex.source.trim().length).toBeGreaterThan(0);
      expect(ex.sourceLicense.trim().length).toBeGreaterThan(0);
    }
  });

  it('loads excerpt detail with valid .mxl ZIP bytes and canonical score_events', async () => {
    const excerpts = await repo.listExcerpts();
    const detail = await repo.getExcerpt(excerpts[0].excerptId);
    expect(detail).not.toBeNull();
    // Standard ZIP magic header ("PK") for compressed MusicXML (.mxl)
    expect(detail!.mxlBlob[0]).toBe(0x50);
    expect(detail!.mxlBlob[1]).toBe(0x4b);
    expect(detail!.scoreEvents.length).toBe(detail!.noteCount);
    expect(detail!.scoreEvents[0].note_id).toMatch(/^m\d+_s[12]_b\d+_p\d+$/);
  });
});

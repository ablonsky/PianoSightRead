import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { getEngineInfo, getGradeBand, initEngineFromBytes } from '../src/adapters/engine';

const here = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(here, '../src/wasm-pkg/sightread_engine_bg.wasm');

describe('Rust WASM engine adapter', () => {
  beforeAll(() => {
    initEngineFromBytes(readFileSync(wasmPath));
  });

  it('reports expected engine metadata and corpus schema version', () => {
    const info = getEngineInfo();
    expect(info.name).toBe('sightread-engine');
    expect(info.corpus_schema_version).toBe(1);
    expect(info.version.length).toBeGreaterThan(0);
  });

  it('maps ratings accurately across Grade 1-8 bands', () => {
    expect(getGradeBand(600)).toEqual({ band: 1, label: 'Prep / Grade 1', rating: 600 });
    expect(getGradeBand(1000)).toEqual({ band: 3, label: 'Grade 3', rating: 1000 });
    expect(getGradeBand(1600)).toEqual({ band: 6, label: 'Grade 6', rating: 1600 });
    expect(getGradeBand(2100)).toEqual({ band: 8, label: 'Grade 8+', rating: 2100 });
  });
});

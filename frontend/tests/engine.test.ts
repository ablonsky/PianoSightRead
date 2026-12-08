import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  decodeBleMidiPacket,
  getEngineInfo,
  getGradeBand,
  initEngineFromBytes,
} from '../src/adapters/engine';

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

  it('decodes standard BLE-MIDI 1.0 packets with running status via Rust WASM', () => {
    // Header 0x80, ts 0x81, NoteOn C4(60) vel 80, ts 0x82, running E4(64) vel 76
    const events = decodeBleMidiPacket(new Uint8Array([0x80, 0x81, 0x90, 60, 80, 0x82, 64, 76]), 42);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ kind: 'note_on', midi_pitch: 60, velocity: 80 });
    expect(events[1]).toMatchObject({ kind: 'note_on', midi_pitch: 64, velocity: 76 });
  });
});

import type { ExpectedNote, MidiInputEvent } from '../engine';
import type { MidiDeviceInfo, MidiEventListener, MidiTransport } from './types';

export type SimulationProfile = 'perfect' | 'good' | 'struggling';

/**
 * Desk-friendly Mock MIDI Piano & Auto-Play Simulator for Windows development and BDD tests.
 */
export class MockMidiTransport implements MidiTransport {
  readonly kind = 'mock' as const;
  private listeners = new Set<MidiEventListener>();

  isSupported(): boolean {
    return true;
  }

  async connect(): Promise<MidiDeviceInfo[]> {
    return this.getDevices();
  }

  disconnect(): void {
    // Nothing to release
  }

  getDevices(): MidiDeviceInfo[] {
    return [{ id: 'mock-piano', name: 'Mock Piano Simulator', source: 'mock' }];
  }

  onMidi(listener: MidiEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emitNoteOn(midiPitch: number, velocity = 82, timestampMs = performance.now()): void {
    const ev: MidiInputEvent = {
      kind: 'note_on',
      midi_pitch: midiPitch,
      velocity,
      timestamp_ms: timestampMs,
    };
    for (const listener of this.listeners) {
      listener(ev);
    }
  }

  emitNoteOff(midiPitch: number, timestampMs = performance.now()): void {
    const ev: MidiInputEvent = {
      kind: 'note_off',
      midi_pitch: midiPitch,
      velocity: 0,
      timestamp_ms: timestampMs,
    };
    for (const listener of this.listeners) {
      listener(ev);
    }
  }
}

/**
 * Generates deterministic simulated MIDI NoteOn events (relative to beat 0 in ms)
 * to test perfect, good (~88% rubato), and struggling (~60%) sight-reading runs.
 */
export function buildSimulatedPerformance(
  notes: ExpectedNote[],
  bpm: number,
  profile: SimulationProfile,
): MidiInputEvent[] {
  const msPerBeat = 60_000 / Math.max(30, bpm);
  const strikeNotes = notes.filter((n) => !n.is_tied_continuation);
  const events: MidiInputEvent[] = [];

  strikeNotes.forEach((n, idx) => {
    const baseMs = n.onset_beats * msPerBeat;

    if (profile === 'perfect') {
      // Natural tiny 10-20ms chord roll
      const jitter = (idx % 3) * 8;
      events.push({
        kind: 'note_on',
        midi_pitch: n.midi_pitch,
        velocity: 84,
        timestamp_ms: baseMs + jitter,
      });
      return;
    }

    if (profile === 'good') {
      // Gentle +5% rubato drift, occasional slight timing error, ~1 in 12 notes missed
      if (idx % 12 === 9) {
        return;
      }
      const rubatoMs = baseMs * 1.05;
      const timingError = idx % 8 === 5 ? msPerBeat * 0.3 : (idx % 3 - 1) * 18;
      events.push({
        kind: 'note_on',
        midi_pitch: n.midi_pitch,
        velocity: 78,
        timestamp_ms: Math.max(0, rubatoMs + timingError),
      });
      return;
    }

    // 'struggling': skips ~35% of notes and hits occasional wrong pitches
    if (idx % 3 === 1) {
      return;
    }
    const wrongPitch = idx % 5 === 2 ? Math.min(108, n.midi_pitch + 1) : n.midi_pitch;
    const jitter = idx % 4 === 0 ? msPerBeat * 0.34 : 35;
    events.push({
      kind: 'note_on',
      midi_pitch: wrongPitch,
      velocity: 72,
      timestamp_ms: Math.max(0, baseMs + jitter),
    });
  });

  events.sort((a, b) => a.timestamp_ms - b.timestamp_ms);
  return events;
}

/**
 * Simple 1-octave QWERTY keyboard mapping (C4..C5) for quick desk Wait Mode testing.
 */
export const QWERTY_TO_MIDI: Record<string, number> = {
  a: 60, // C4
  w: 61,
  s: 62, // D4
  e: 63,
  d: 64, // E4
  f: 65, // F4
  t: 66,
  g: 67, // G4
  y: 68,
  h: 69, // A4
  u: 70,
  j: 71, // B4
  k: 72, // C5
};

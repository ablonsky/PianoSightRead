import type { MidiInputEvent } from '../engine';

export interface MidiDeviceInfo {
  id: string;
  name: string;
  source: 'web_midi' | 'core_midi' | 'mock';
}

export type MidiEventListener = (event: MidiInputEvent) => void;

export interface MidiTransport {
  readonly kind: 'web_midi' | 'core_midi' | 'mock';
  isSupported(): boolean;
  connect(): Promise<MidiDeviceInfo[]>;
  disconnect(): void;
  getDevices(): MidiDeviceInfo[];
  onMidi(listener: MidiEventListener): () => void;
}

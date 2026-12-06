import { decodeMidiPacket } from '../engine';
import type { MidiDeviceInfo, MidiEventListener, MidiTransport } from './types';

/**
 * Browser Web MIDI API transport for connecting a real USB/BLE MIDI piano on Windows Chrome/Edge.
 */
export class WebMidiTransport implements MidiTransport {
  readonly kind = 'web_midi' as const;
  private access: MIDIAccess | null = null;
  private listeners = new Set<MidiEventListener>();
  private devices: MidiDeviceInfo[] = [];

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  }

  async connect(): Promise<MidiDeviceInfo[]> {
    if (!this.isSupported()) {
      throw new Error('Web MIDI API is not supported in this browser.');
    }
    this.access = await navigator.requestMIDIAccess({ sysex: false });
    this.bindInputs();
    this.access.onstatechange = () => this.bindInputs();
    return this.devices;
  }

  disconnect(): void {
    if (!this.access) return;
    for (const input of this.access.inputs.values()) {
      input.onmidimessage = null;
    }
    this.access.onstatechange = null;
    this.access = null;
    this.devices = [];
  }

  getDevices(): MidiDeviceInfo[] {
    return this.devices;
  }

  onMidi(listener: MidiEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private bindInputs(): void {
    if (!this.access) return;
    const found: MidiDeviceInfo[] = [];
    for (const input of this.access.inputs.values()) {
      found.push({
        id: input.id,
        name: input.name ?? 'MIDI Keyboard',
        source: 'web_midi',
      });
      input.onmidimessage = (msg: MIDIMessageEvent) => {
        if (!msg.data) return;
        const ts = typeof msg.timeStamp === 'number' && msg.timeStamp > 0 ? msg.timeStamp : performance.now();
        const events = decodeMidiPacket(new Uint8Array(msg.data), ts);
        for (const ev of events) {
          for (const listener of this.listeners) {
            listener(ev);
          }
        }
      };
    }
    this.devices = found;
  }
}

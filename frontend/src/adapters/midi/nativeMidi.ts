import type { PluginListenerHandle } from '@capacitor/core';
import { CoreMidi } from 'capacitor-core-midi';
import { decodeMidiPacket } from '../engine';
import { isNativeIos } from '../platform';
import type { MidiDeviceInfo, MidiEventListener, MidiTransport } from './types';

/**
 * Native iPadOS CoreMIDI + Bluetooth MIDI transport backed by our Swift CoreMidiPlugin.
 */
export class NativeCoreMidiTransport implements MidiTransport {
  readonly kind = 'core_midi' as const;
  private listeners = new Set<MidiEventListener>();
  private deviceListeners = new Set<(devices: MidiDeviceInfo[]) => void>();
  private devices: MidiDeviceInfo[] = [];
  private handles: PluginListenerHandle[] = [];
  private connected = false;

  isSupported(): boolean {
    return isNativeIos();
  }

  async connect(): Promise<MidiDeviceInfo[]> {
    if (!this.isSupported()) {
      throw new Error('CoreMIDI transport is only available on native iPadOS/iOS.');
    }

    if (!this.connected) {
      const packetHandle = await CoreMidi.addListener('midiPacket', (packet) => {
        // Align packet arrival directly with JS performance.now() clock used by metronome beat 0
        const ts = performance.now();
        const events = decodeMidiPacket(new Uint8Array(packet.bytes), ts);
        for (const ev of events) {
          for (const listener of this.listeners) {
            listener(ev);
          }
        }
      });

      const devicesHandle = await CoreMidi.addListener('devicesChanged', (payload) => {
        this.devices = payload.devices.map((d) => ({
          id: d.id,
          name: d.name,
          source: 'core_midi',
        }));
        for (const cb of this.deviceListeners) {
          cb(this.devices);
        }
      });

      this.handles.push(packetHandle, devicesHandle);
      this.connected = true;
    }

    const res = await CoreMidi.connect();
    this.devices = res.devices.map((d) => ({
      id: d.id,
      name: d.name,
      source: 'core_midi',
    }));
    return this.devices;
  }

  async openBluetoothMidiPicker(): Promise<MidiDeviceInfo[]> {
    if (!this.connected) {
      await this.connect();
    }
    await CoreMidi.openBluetoothMidiPicker();
    const res = await CoreMidi.getDevices();
    this.devices = res.devices.map((d) => ({
      id: d.id,
      name: d.name,
      source: 'core_midi',
    }));
    return this.devices;
  }

  disconnect(): void {
    for (const h of this.handles) {
      void h.remove();
    }
    this.handles = [];
    if (this.connected) {
      void CoreMidi.disconnect();
      this.connected = false;
    }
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

  onDevicesChanged(listener: (devices: MidiDeviceInfo[]) => void): () => void {
    this.deviceListeners.add(listener);
    return () => {
      this.deviceListeners.delete(listener);
    };
  }
}

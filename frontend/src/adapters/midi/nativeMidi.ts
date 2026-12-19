import type { PluginListenerHandle } from '@capacitor/core';
import {
  CoreMidi,
  type BleMidiPeripheralInfo,
  type BleStatusEvent,
  type CoreMidiDiagnostics,
} from 'capacitor-core-midi';
import { decodeBleMidiPacket, decodeMidiPacket } from '../engine';
import { isNativeIos } from '../platform';
import type { MidiDeviceInfo, MidiEventListener, MidiTransport } from './types';

export type { BleMidiPeripheralInfo, BleStatusEvent, CoreMidiDiagnostics };

/**
 * Native iPadOS CoreMIDI + Bluetooth MIDI transport backed by our Swift CoreMidiPlugin.
 * Uses Apple's standard CoreMIDI as primary, plus CoreBluetooth diagnostics & standard
 * MMA BLE-MIDI 1.0 packet decoding fallback.
 */
export class NativeCoreMidiTransport implements MidiTransport {
  readonly kind = 'core_midi' as const;
  private listeners = new Set<MidiEventListener>();
  private deviceListeners = new Set<(devices: MidiDeviceInfo[]) => void>();
  private bleDeviceListeners = new Set<(peripherals: BleMidiPeripheralInfo[]) => void>();
  private bleStatusListeners = new Set<(status: BleStatusEvent) => void>();
  private logListeners = new Set<(line: string) => void>();
  private devices: MidiDeviceInfo[] = [];
  private blePeripherals: BleMidiPeripheralInfo[] = [];
  private handles: PluginListenerHandle[] = [];
  private connected = false;
  private lastNoteOnMsByPitch = new Map<number, number>();

  private dispatchDeduplicated(events: ReturnType<typeof decodeMidiPacket>): void {
    const DEDUP_WINDOW_MS = 35;
    for (const ev of events) {
      if (ev.kind === 'note_on' && ev.velocity > 0) {
        const prevMs = this.lastNoteOnMsByPitch.get(ev.midi_pitch);
        if (prevMs !== undefined && ev.timestamp_ms - prevMs < DEDUP_WINDOW_MS) {
          continue;
        }
        this.lastNoteOnMsByPitch.set(ev.midi_pitch, ev.timestamp_ms);
      }
      for (const listener of this.listeners) {
        listener(ev);
      }
    }
  }

  isSupported(): boolean {
    return isNativeIos();
  }

  async connect(): Promise<MidiDeviceInfo[]> {
    if (!this.isSupported()) {
      throw new Error('CoreMIDI transport is only available on native iPadOS/iOS.');
    }

    if (!this.connected) {
      const packetHandle = await CoreMidi.addListener('midiPacket', (packet) => {
        const ts = performance.now();
        const events = decodeMidiPacket(new Uint8Array(packet.bytes), ts);
        this.dispatchDeduplicated(events);
      });

      const blePacketHandle = await CoreMidi.addListener('bleMidiPacket', (packet) => {
        const ts = performance.now();
        const events = decodeBleMidiPacket(new Uint8Array(packet.bytes), ts);
        this.dispatchDeduplicated(events);
      });

      const devicesHandle = await CoreMidi.addListener('devicesChanged', (payload) => {
        this.devices = payload.devices.map((d) => ({
          id: d.id,
          name: d.offline ? `${d.name} (offline)` : d.name,
          source: 'core_midi',
        }));
        for (const cb of this.deviceListeners) {
          cb(this.devices);
        }
      });

      const bleDevicesHandle = await CoreMidi.addListener('bleDevicesChanged', (payload) => {
        this.blePeripherals = payload.peripherals;
        for (const cb of this.bleDeviceListeners) {
          cb(this.blePeripherals);
        }
      });

      const logHandle = await CoreMidi.addListener('midiLog', (payload) => {
        for (const cb of this.logListeners) {
          cb(payload.line);
        }
      });

      const statusHandle = await CoreMidi.addListener('bleStatus', (payload) => {
        for (const cb of this.bleStatusListeners) {
          cb(payload);
        }
      });

      this.handles.push(
        packetHandle,
        blePacketHandle,
        devicesHandle,
        bleDevicesHandle,
        logHandle,
        statusHandle,
      );
      this.connected = true;
    }

    const res = await CoreMidi.connect();
    this.devices = res.devices.map((d) => ({
      id: d.id,
      name: d.offline ? `${d.name} (offline)` : d.name,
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
      name: d.offline ? `${d.name} (offline)` : d.name,
      source: 'core_midi',
    }));
    return this.devices;
  }

  async refreshDiagnostics(): Promise<CoreMidiDiagnostics> {
    if (!this.connected) {
      await this.connect();
    }
    const diag = await CoreMidi.refreshDiagnostics();
    this.devices = diag.sources.map((d) => ({
      id: d.id,
      name: d.offline ? `${d.name} (offline)` : d.name,
      source: 'core_midi',
    }));
    this.blePeripherals = diag.blePeripherals;
    return diag;
  }

  async scanBleMidi(
    broad = true,
  ): Promise<{ bluetoothState: string; peripherals: BleMidiPeripheralInfo[] }> {
    if (!this.connected) {
      await this.connect();
    }
    const res = await CoreMidi.scanBleMidi({ broad });
    this.blePeripherals = res.peripherals;
    return res;
  }

  async connectBlePeripheral(id: string): Promise<void> {
    if (!this.connected) {
      await this.connect();
    }
    await CoreMidi.connectBlePeripheral({ id });
  }

  async disconnectBlePeripheral(id?: string): Promise<BleMidiPeripheralInfo[]> {
    if (!this.connected) {
      await this.connect();
    }
    const res = await CoreMidi.disconnectBlePeripheral(id ? { id } : {});
    this.blePeripherals = res.peripherals;
    return res.peripherals;
  }

  async forgetBlePeripheral(id: string): Promise<BleMidiPeripheralInfo[]> {
    if (!this.connected) {
      await this.connect();
    }
    const res = await CoreMidi.forgetBlePeripheral({ id });
    this.blePeripherals = res.peripherals;
    return res.peripherals;
  }

  async resetBluetoothMidi(): Promise<{
    bluetoothState: string;
    devices: MidiDeviceInfo[];
    peripherals: BleMidiPeripheralInfo[];
  }> {
    if (!this.connected) {
      await this.connect();
    }
    const res = await CoreMidi.resetBluetoothMidi();
    this.devices = res.devices.map((d) => ({
      id: d.id,
      name: d.offline ? `${d.name} (offline)` : d.name,
      source: 'core_midi',
    }));
    this.blePeripherals = res.peripherals;
    for (const cb of this.deviceListeners) {
      cb(this.devices);
    }
    for (const cb of this.bleDeviceListeners) {
      cb(this.blePeripherals);
    }
    return {
      bluetoothState: res.bluetoothState,
      devices: this.devices,
      peripherals: this.blePeripherals,
    };
  }

  async clearLogs(): Promise<void> {
    if (!this.isSupported()) return;
    await CoreMidi.clearLogs();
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
    this.blePeripherals = [];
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

  onBleDevicesChanged(listener: (peripherals: BleMidiPeripheralInfo[]) => void): () => void {
    this.bleDeviceListeners.add(listener);
    return () => {
      this.bleDeviceListeners.delete(listener);
    };
  }

  onBleStatus(listener: (status: BleStatusEvent) => void): () => void {
    this.bleStatusListeners.add(listener);
    return () => {
      this.bleStatusListeners.delete(listener);
    };
  }

  onLog(listener: (line: string) => void): () => void {
    this.logListeners.add(listener);
    return () => {
      this.logListeners.delete(listener);
    };
  }
}

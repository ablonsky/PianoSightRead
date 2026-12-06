import type { PluginListenerHandle } from '@capacitor/core';

export interface CoreMidiDevice {
  id: string;
  name: string;
}

export interface CoreMidiPacketEvent {
  bytes: number[];
  timestampMs: number;
}

export interface CoreMidiDevicesEvent {
  devices: CoreMidiDevice[];
}

export interface CoreMidiPlugin {
  connect(): Promise<{ devices: CoreMidiDevice[] }>;
  disconnect(): Promise<void>;
  getDevices(): Promise<{ devices: CoreMidiDevice[] }>;
  openBluetoothMidiPicker(): Promise<void>;
  setKeepAwake(options: { enabled: boolean }): Promise<void>;
  addListener(
    eventName: 'midiPacket',
    listenerFunc: (event: CoreMidiPacketEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'devicesChanged',
    listenerFunc: (event: CoreMidiDevicesEvent) => void,
  ): Promise<PluginListenerHandle>;
  removeAllListeners(): Promise<void>;
}

export declare const CoreMidi: CoreMidiPlugin;

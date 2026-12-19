import type { PluginListenerHandle } from '@capacitor/core';

export interface CoreMidiDevice {
  id: string;
  name: string;
  offline?: boolean;
  driverOwner?: string;
}

export interface CoreMidiPacketEvent {
  bytes: number[];
  timestampMs: number;
}

export interface CoreMidiDevicesEvent {
  devices: CoreMidiDevice[];
}

export interface BleMidiPeripheralInfo {
  id: string;
  name: string;
  rssi: number;
  state: string;
  alreadyConnected: boolean;
  isSaved?: boolean;
  isMidiAdvertised?: boolean;
  looksLikePiano?: boolean;
}

export interface BleDevicesEvent {
  peripherals: BleMidiPeripheralInfo[];
}

export interface MidiLogEvent {
  line: string;
}

export interface BleStatusEvent {
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
  peripheralId?: string;
}

export interface CoreMidiDiagnostics {
  bluetoothState: string;
  activateDriverStatus: number;
  sourceCount: number;
  destinationCount: number;
  deviceCount: number;
  sources: CoreMidiDevice[];
  allCoreMidiDevices: Array<{
    name: string;
    manufacturer: string;
    model: string;
    driverOwner: string;
    offline: boolean;
  }>;
  blePeripherals: BleMidiPeripheralInfo[];
  logs: string[];
}

export interface CoreMidiPlugin {
  connect(): Promise<{ devices: CoreMidiDevice[] }>;
  disconnect(): Promise<void>;
  getDevices(): Promise<{ devices: CoreMidiDevice[] }>;
  openBluetoothMidiPicker(): Promise<void>;
  setKeepAwake(options: { enabled: boolean }): Promise<void>;
  refreshDiagnostics(): Promise<CoreMidiDiagnostics>;
  scanBleMidi(options?: {
    broad?: boolean;
  }): Promise<{ bluetoothState: string; peripherals: BleMidiPeripheralInfo[] }>;
  connectBlePeripheral(options: { id: string }): Promise<void>;
  disconnectBlePeripheral(options?: { id?: string }): Promise<{ peripherals: BleMidiPeripheralInfo[] }>;
  forgetBlePeripheral(options: { id: string }): Promise<{ peripherals: BleMidiPeripheralInfo[] }>;
  resetBluetoothMidi(): Promise<{
    bluetoothState: string;
    devices: CoreMidiDevice[];
    peripherals: BleMidiPeripheralInfo[];
  }>;
  clearLogs(): Promise<void>;
  addListener(
    eventName: 'midiPacket',
    listenerFunc: (event: CoreMidiPacketEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'bleMidiPacket',
    listenerFunc: (event: CoreMidiPacketEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'devicesChanged',
    listenerFunc: (event: CoreMidiDevicesEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'bleDevicesChanged',
    listenerFunc: (event: BleDevicesEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'midiLog',
    listenerFunc: (event: MidiLogEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'bleStatus',
    listenerFunc: (event: BleStatusEvent) => void,
  ): Promise<PluginListenerHandle>;
  removeAllListeners(): Promise<void>;
}

export declare const CoreMidi: CoreMidiPlugin;

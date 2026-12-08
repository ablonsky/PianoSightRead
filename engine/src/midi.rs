use crate::types::{MidiInputEvent, MidiKind};

/// Decode raw MIDI 1.0 channel voice bytes (including running status) into normalized events.
pub fn decode_midi_bytes(bytes: &[u8], timestamp_ms: f64) -> Vec<MidiInputEvent> {
    let mut events = Vec::new();
    let mut i = 0;
    let mut running_status: u8 = 0;

    while i < bytes.len() {
        let byte = bytes[i];

        // Ignore System Real-Time messages (0xF8..=0xFF) without disturbing running status
        if byte >= 0xF8 {
            i += 1;
            continue;
        }

        // Skip SysEx (0xF0..0xF7)
        if byte == 0xF0 {
            running_status = 0;
            i += 1;
            while i < bytes.len() && bytes[i] != 0xF7 {
                i += 1;
            }
            if i < bytes.len() {
                i += 1;
            }
            continue;
        }

        // Other System Common messages clear running status
        if byte >= 0xF1 {
            running_status = 0;
            i += match byte {
                0xF1 | 0xF3 => 2,
                0xF2 => 3,
                _ => 1,
            };
            continue;
        }

        let status = if byte & 0x80 != 0 {
            running_status = byte;
            i += 1;
            byte
        } else if running_status != 0 {
            running_status
        } else {
            i += 1;
            continue;
        };

        let msg_type = status & 0xF0;
        let data_len = match msg_type {
            0xC0 | 0xD0 => 1,
            0x80 | 0x90 | 0xA0 | 0xB0 | 0xE0 => 2,
            _ => 0,
        };

        if i + data_len > bytes.len() {
            break;
        }

        match msg_type {
            0x90 => {
                let pitch = bytes[i] & 0x7F;
                let velocity = bytes[i + 1] & 0x7F;
                let kind = if velocity == 0 {
                    MidiKind::NoteOff
                } else {
                    MidiKind::NoteOn
                };
                events.push(MidiInputEvent {
                    kind,
                    midi_pitch: pitch,
                    velocity,
                    timestamp_ms,
                });
            }
            0x80 => {
                let pitch = bytes[i] & 0x7F;
                let velocity = bytes[i + 1] & 0x7F;
                events.push(MidiInputEvent {
                    kind: MidiKind::NoteOff,
                    midi_pitch: pitch,
                    velocity,
                    timestamp_ms,
                });
            }
            0xB0 => {
                let controller = bytes[i] & 0x7F;
                let value = bytes[i + 1] & 0x7F;
                if controller == 64 {
                    events.push(MidiInputEvent {
                        kind: MidiKind::SustainPedal,
                        midi_pitch: 0,
                        velocity: value,
                        timestamp_ms,
                    });
                }
            }
            _ => {}
        }

        i += data_len;
    }

    events
}

/// Decode a standard MIDI Association / Apple BLE-MIDI 1.0 notification payload
/// (Characteristic `7772E5DB-3868-4112-A1A9-F2669D106BF3`) into normalized MIDI events.
///
/// Packet layout (BLE-MIDI 1.0 spec):
/// - Byte 0: Header byte (`10xxxxxx`, bit 7 = 1, bit 6 = 0)
/// - Subsequent bytes: `[timestamp_low (1xxxxxxx)] [status (1xxxxxxx)] data...`
///   with support for running status across timestamped messages and SysEx skipping.
pub fn decode_ble_midi_packet(bytes: &[u8], timestamp_ms: f64) -> Vec<MidiInputEvent> {
    if bytes.len() < 3 || (bytes[0] & 0x80) == 0 {
        return Vec::new();
    }

    let mut raw_midi = Vec::with_capacity(bytes.len());
    let mut i = 1;
    let mut in_sysex = false;

    while i < bytes.len() {
        let b = bytes[i];

        if in_sysex {
            // In BLE-MIDI, SysEx end (0xF7) is preceded by a timestamp byte (bit 7 = 1)
            if b & 0x80 != 0 {
                if i + 1 < bytes.len() && bytes[i + 1] == 0xF7 {
                    in_sysex = false;
                    i += 2;
                    continue;
                }
                if b == 0xF7 {
                    in_sysex = false;
                }
            }
            i += 1;
            continue;
        }

        if b & 0x80 != 0 {
            // Timestamp low byte (1xxxxxxx)
            i += 1;
            if i >= bytes.len() {
                break;
            }
            let next = bytes[i];
            if next == 0xF0 {
                in_sysex = true;
                i += 1;
                continue;
            }
            if next >= 0xF8 {
                // System Real-Time message (single byte)
                i += 1;
                continue;
            }
            if next & 0x80 != 0 {
                // New MIDI status byte (0x80..0xF7)
                raw_midi.push(next);
                i += 1;
            }
            // Otherwise `next` is a running-status data byte; read data bytes below
            while i < bytes.len() && (bytes[i] & 0x80) == 0 {
                raw_midi.push(bytes[i]);
                i += 1;
            }
        } else {
            // Stray data byte (e.g. continuation of a multi-byte message without timestamp)
            raw_midi.push(b);
            i += 1;
        }
    }

    decode_midi_bytes(&raw_midi, timestamp_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_note_on_off_and_velocity_zero_as_note_off() {
        let bytes = [0x90, 60, 80, 0x90, 60, 0, 0x80, 64, 40];
        let events = decode_midi_bytes(&bytes, 123.5);
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].kind, MidiKind::NoteOn);
        assert_eq!(events[0].midi_pitch, 60);
        assert_eq!(events[0].velocity, 80);
        assert_eq!(events[1].kind, MidiKind::NoteOff);
        assert_eq!(events[1].midi_pitch, 60);
        assert_eq!(events[2].kind, MidiKind::NoteOff);
        assert_eq!(events[2].midi_pitch, 64);
    }

    #[test]
    fn supports_running_status_and_sustain_pedal() {
        // Two C-major chord notes with running status + sustain pedal down
        let bytes = [0x90, 60, 75, 64, 72, 0xB0, 64, 127];
        let events = decode_midi_bytes(&bytes, 50.0);
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].midi_pitch, 60);
        assert_eq!(events[1].midi_pitch, 64);
        assert_eq!(events[2].kind, MidiKind::SustainPedal);
        assert_eq!(events[2].velocity, 127);
    }

    #[test]
    fn decodes_ble_midi_chord_with_running_status_and_note_off() {
        // Header 0x80 | ts 0x81 | NoteOn C4(60) vel 80 | ts 0x82 | running E4(64) vel 78 | ts 0x85 | vel=0 NoteOff C4
        let packet = [0x80, 0x81, 0x90, 60, 80, 0x82, 64, 78, 0x85, 60, 0];
        let events = decode_ble_midi_packet(&packet, 200.0);
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].kind, MidiKind::NoteOn);
        assert_eq!(events[0].midi_pitch, 60);
        assert_eq!(events[1].kind, MidiKind::NoteOn);
        assert_eq!(events[1].midi_pitch, 64);
        assert_eq!(events[2].kind, MidiKind::NoteOff);
        assert_eq!(events[2].midi_pitch, 60);
    }

    #[test]
    fn decodes_ble_midi_packet_skipping_sysex_and_handling_short_packets() {
        assert!(decode_ble_midi_packet(&[], 0.0).is_empty());
        assert!(decode_ble_midi_packet(&[0x80, 0x80], 0.0).is_empty());

        // Header | ts | SysEx start 0xF0 0x7E 0x01 | ts | SysEx end 0xF7 | ts | NoteOn G4(67) vel 90
        let packet = [0x80, 0x80, 0xF0, 0x7E, 0x01, 0x81, 0xF7, 0x82, 0x90, 67, 90];
        let events = decode_ble_midi_packet(&packet, 300.0);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, MidiKind::NoteOn);
        assert_eq!(events[0].midi_pitch, 67);
        assert_eq!(events[0].velocity, 90);
    }
}

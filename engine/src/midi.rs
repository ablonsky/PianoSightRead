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
}

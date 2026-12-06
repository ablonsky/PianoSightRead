/**
 * Lightweight zero-asset Web Audio API piano-like tone synthesizer
 * used for simulated / QWERTY MIDI key presses during Windows dev.
 * (Not triggered for real hardware MIDI pianos so acoustic/digital output never doubles.)
 */
export class WebAudioPianoSynth {
  private ctx: AudioContext | null = null;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playNote(midiPitch: number, velocity = 82, durationSec = 0.65): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const freq = 440 * Math.pow(2, (midiPitch - 69) / 12);
    const velScale = Math.max(0.15, Math.min(1, velocity / 127));

    // Warm electric/acoustic piano-like harmonic blend (fundamental + soft 2nd & 3rd partials)
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.gain.linearRampToValueAtTime(0.24 * velScale, now + 0.008);
    masterGain.gain.exponentialRampToValueAtTime(0.06 * velScale, now + 0.18);
    masterGain.gain.exponentialRampToValueAtTime(0.0008, now + durationSec);
    masterGain.connect(ctx.destination);

    const partials: Array<{ mult: number; type: OscillatorType; gain: number }> = [
      { mult: 1, type: 'triangle', gain: 0.72 },
      { mult: 2, type: 'sine', gain: 0.22 },
      { mult: 3, type: 'sine', gain: 0.06 },
    ];

    for (const p of partials) {
      const osc = ctx.createOscillator();
      const partialGain = ctx.createGain();
      osc.type = p.type;
      osc.frequency.setValueAtTime(freq * p.mult, now);
      partialGain.gain.setValueAtTime(p.gain, now);

      osc.connect(partialGain);
      partialGain.connect(masterGain);
      osc.start(now);
      osc.stop(now + durationSec + 0.02);
    }
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

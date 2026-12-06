export interface CountInOptions {
  bpm: number;
  beatsPerBar: number;
  continuousAfterCountIn: boolean;
  volume: number;
  onBeat?: (beatNumber: number, isCountIn: boolean) => void;
  onPlayStart: (playStartPerfMs: number) => void;
}

/**
 * Zero-asset Web Audio API count-in and optional continuous metronome.
 * Defaults to count-in only (stops clicking once beat 0 of the piece begins).
 */
export class WebAudioMetronome {
  private ctx: AudioContext | null = null;
  private timers: number[] = [];
  private intervalId: number | null = null;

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

  private playClick(accent: boolean, volume: number): void {
    const ctx = this.ensureContext();
    if (!ctx || volume <= 0) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1180 : 820, now);

    const peak = Math.max(0.01, Math.min(1, volume)) * (accent ? 0.32 : 0.2);
    gain.gain.setValueAtTime(peak, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.045);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  startCountIn(options: CountInOptions): void {
    this.stop();
    this.ensureContext();

    const msPerBeat = 60_000 / Math.max(30, Math.min(240, options.bpm));
    const countInBeats = Math.max(2, Math.min(12, options.beatsPerBar));

    for (let i = 0; i < countInBeats; i++) {
      const beatNum = i + 1;
      const delay = Math.round(i * msPerBeat);
      const id = window.setTimeout(() => {
        this.playClick(beatNum === 1, options.volume);
        options.onBeat?.(beatNum, true);
      }, delay);
      this.timers.push(id);
    }

    const startDelay = Math.round(countInBeats * msPerBeat);
    const startTimer = window.setTimeout(() => {
      const playStartMs = performance.now();
      options.onPlayStart(playStartMs);

      if (options.continuousAfterCountIn) {
        let beatIdx = 0;
        const tickPlay = () => {
          const beatNum = (beatIdx % countInBeats) + 1;
          this.playClick(beatNum === 1, options.volume);
          options.onBeat?.(beatNum, false);
          beatIdx += 1;
        };
        tickPlay();
        this.intervalId = window.setInterval(tickPlay, msPerBeat);
      }
    }, startDelay);

    this.timers.push(startTimer);
  }

  stop(): void {
    for (const id of this.timers) {
      window.clearTimeout(id);
    }
    this.timers = [];
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

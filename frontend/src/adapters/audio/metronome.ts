export interface CountInOptions {
  /** Click rate in clicks-per-minute (already converted for non-/4 meters via getMetronomePulse). */
  bpm: number;
  beatsPerBar: number;
  /** Optional 1-based secondary accent beat (e.g. beat 4 in 6/8). */
  secondaryAccentBeat?: number;
  continuousAfterCountIn: boolean;
  volume: number;
  onScheduled?: (playStartPerfMs: number) => void;
  onBeat?: (beatNumber: number, isCountIn: boolean) => void;
  onPlayStart: (playStartPerfMs: number) => void;
}

/**
 * Hardware-clock Web Audio API lookahead metronome.
 *
 * Unlike `setTimeout`-triggered audio (which drifts and stutters on beat 1 while iPadOS
 * wakes the audio DAC), this primes `AudioContext.resume()` first, waits a brief 120ms
 * warm-up lead, and schedules every click directly on `AudioContext.currentTime`.
 */
export class WebAudioMetronome {
  private ctx: AudioContext | null = null;
  private visualTimers: number[] = [];
  private lookaheadId: number | null = null;
  private runId = 0;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    return this.ctx;
  }

  private scheduleClickAt(
    ctx: AudioContext,
    audioTimeSec: number,
    accentLevel: 'primary' | 'secondary' | 'weak',
    volume: number,
  ): void {
    if (volume <= 0) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    const freq = accentLevel === 'primary' ? 1240 : accentLevel === 'secondary' ? 1020 : 840;
    osc.frequency.setValueAtTime(freq, audioTimeSec);

    const amp = accentLevel === 'primary' ? 0.34 : accentLevel === 'secondary' ? 0.27 : 0.19;
    const peak = Math.max(0.01, Math.min(1, volume)) * amp;
    gain.gain.setValueAtTime(0.0001, audioTimeSec);
    gain.gain.linearRampToValueAtTime(peak, audioTimeSec + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0008, audioTimeSec + 0.048);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(audioTimeSec);
    osc.stop(audioTimeSec + 0.055);
  }

  startCountIn(options: CountInOptions): void {
    this.stop();
    const myRunId = this.runId;
    const ctx = this.ensureContext();

    // Allow up to 360 clicks/min so 6/8 eighth-note clicks stay exact even at brisk tempos
    const safeBpm = Math.max(20, Math.min(360, options.bpm));
    const secPerBeat = 60.0 / safeBpm;
    const msPerBeat = secPerBeat * 1000.0;
    const countInBeats = Math.max(2, Math.min(12, options.beatsPerBar));
    const accentFor = (beatNum: number): 'primary' | 'secondary' | 'weak' =>
      beatNum === 1
        ? 'primary'
        : options.secondaryAccentBeat === beatNum
          ? 'secondary'
          : 'weak';

    const beginScheduled = () => {
      if (this.runId !== myRunId) return;

      // 120ms hardware warm-up lead so beat 1 is crystal-steady on iPadOS
      const leadSec = 0.12;
      const anchorPerfMs = performance.now() + leadSec * 1000.0;
      const anchorAudioSec = ctx ? ctx.currentTime + leadSec : 0;

      // Schedule every count-in click directly on the Web Audio hardware clock
      for (let i = 0; i < countInBeats; i++) {
        const beatNum = i + 1;
        if (ctx) {
          this.scheduleClickAt(ctx, anchorAudioSec + i * secPerBeat, accentFor(beatNum), options.volume);
        }
        const visualDelayMs = Math.max(0, Math.round(leadSec * 1000 + i * msPerBeat));
        const tId = window.setTimeout(() => {
          if (this.runId !== myRunId) return;
          options.onBeat?.(beatNum, true);
        }, visualDelayMs);
        this.visualTimers.push(tId);
      }

      const playStartAudioSec = anchorAudioSec + countInBeats * secPerBeat;
      const playStartPerfMs = anchorPerfMs + countInBeats * msPerBeat;
      options.onScheduled?.(playStartPerfMs);
      const startDelayMs = Math.max(0, Math.round(playStartPerfMs - performance.now()));

      const startTimer = window.setTimeout(() => {
        if (this.runId !== myRunId) return;
        options.onPlayStart(playStartPerfMs);
      }, startDelayMs);
      this.visualTimers.push(startTimer);

      // Optional continuous metronome using hardware lookahead scheduling
      if (options.continuousAfterCountIn && ctx) {
        let nextBeatIndex = 0;
        const scheduleAheadSec = 0.2;

        const schedulePending = () => {
          if (this.runId !== myRunId) return;
          const horizon = ctx.currentTime + scheduleAheadSec;
          while (playStartAudioSec + nextBeatIndex * secPerBeat < horizon) {
            const beatTime = playStartAudioSec + nextBeatIndex * secPerBeat;
            const beatNum = (nextBeatIndex % countInBeats) + 1;
            this.scheduleClickAt(ctx, beatTime, accentFor(beatNum), options.volume);

            const uiDelayMs = Math.max(0, Math.round((beatTime - ctx.currentTime) * 1000));
            const uiTimer = window.setTimeout(() => {
              if (this.runId !== myRunId) return;
              options.onBeat?.(beatNum, false);
            }, uiDelayMs);
            this.visualTimers.push(uiTimer);
            nextBeatIndex += 1;
          }
        };

        schedulePending();
        this.lookaheadId = window.setInterval(schedulePending, 25);
      }
    };

    if (ctx && ctx.state === 'suspended') {
      void ctx
        .resume()
        .catch(() => {})
        .finally(() => {
          beginScheduled();
        });
    } else {
      beginScheduled();
    }
  }

  stop(): void {
    this.runId += 1;
    for (const id of this.visualTimers) {
      window.clearTimeout(id);
    }
    this.visualTimers = [];
    if (this.lookaheadId !== null) {
      window.clearInterval(this.lookaheadId);
      this.lookaheadId = null;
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

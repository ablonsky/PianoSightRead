export interface MetronomePulse {
  /** Number of metronome clicks per single measure. */
  clicksPerBar: number;
  /** Click rate in clicks-per-minute (derived from quarter-note BPM so 1 bar lasts exact musical duration). */
  clickBpm: number;
  /** Optional secondary accented beat number (1-based), e.g. beat 4 in 6/8. */
  secondaryAccentBeat?: number;
  /** Human-readable beat-unit description for the count-in banner (e.g. "eighth beats"). */
  pulseLabel: string;
  /** Compact tempo display string matching the time signature (e.g. "♩. = 48" in 6/8 or "♩ = 76" in 4/4). */
  tempoBadge: string;
}

/**
 * Derive mathematically exact metronome click count and click BPM from any time signature
 * and canonical quarter-note BPM (matching Rust's `onset_beats`, which is always in quarter notes).
 *
 * Invariant: `(clicksPerBar / clickBpm) * 60` ALWAYS equals the exact bar duration
 * `(timeSigNum * (4 / timeSigDen) / quarterBpm) * 60` seconds!
 */
export function getMetronomePulse(
  timeSigNum: number,
  timeSigDen: number,
  quarterBpm: number,
): MetronomePulse {
  const safeQuarterBpm = Math.max(30, Math.min(240, quarterBpm));
  const num = Math.max(1, Math.round(timeSigNum));
  const den = Math.max(1, Math.round(timeSigDen));

  // Compound /8 meters: 6/8, 3/8, 9/8, 12/8
  if (den === 8) {
    if (num === 6) {
      // 6 eighth-note clicks (accent on 1, medium accent on 4) = exact 3.0 quarter notes
      const dottedQuarterBpm = Math.round(safeQuarterBpm / 1.5);
      return {
        clicksPerBar: 6,
        clickBpm: safeQuarterBpm * 2,
        secondaryAccentBeat: 4,
        pulseLabel: 'eighth beats (1-2-3, 4-5-6)',
        tempoBadge: `♩. = ${dottedQuarterBpm} (♪ = ${Math.round(safeQuarterBpm * 2)})`,
      };
    }
    if (num === 3) {
      // 3 eighth-note clicks = exact 1.5 quarter notes
      return {
        clicksPerBar: 3,
        clickBpm: safeQuarterBpm * 2,
        pulseLabel: 'eighth beats',
        tempoBadge: `♪ = ${Math.round(safeQuarterBpm * 2)}`,
      };
    }
    if (num % 3 === 0 && num >= 9) {
      // 9/8 -> 3 dotted-quarter beats, 12/8 -> 4 dotted-quarter beats
      const dottedQuarterBpm = safeQuarterBpm / 1.5;
      return {
        clicksPerBar: num / 3,
        clickBpm: dottedQuarterBpm,
        pulseLabel: 'dotted-quarter beats',
        tempoBadge: `♩. = ${Math.round(dottedQuarterBpm)}`,
      };
    }
    // Irregular /8 meters (e.g. 5/8, 7/8): click eighth notes
    return {
      clicksPerBar: num,
      clickBpm: safeQuarterBpm * 2,
      pulseLabel: 'eighth beats',
      tempoBadge: `♪ = ${Math.round(safeQuarterBpm * 2)}`,
    };
  }

  // Cut time & /2 meters (2/2, 3/2, 4/2): each beat is a half note (2 quarter notes)
  if (den === 2) {
    const halfBpm = safeQuarterBpm / 2;
    return {
      clicksPerBar: num,
      clickBpm: halfBpm,
      pulseLabel: 'half-note beats',
      tempoBadge: `𝅗𝅥 = ${Math.round(halfBpm)}`,
    };
  }

  // Standard /4 meters (2/4, 3/4, 4/4, 5/4, ...)
  return {
    clicksPerBar: num,
    clickBpm: safeQuarterBpm,
    pulseLabel: 'quarter beats',
    tempoBadge: `♩ = ${Math.round(safeQuarterBpm)}`,
  };
}

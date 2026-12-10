import { describe, expect, it } from 'vitest';
import { getMetronomePulse } from '../src/adapters/audio/meter';

describe('getMetronomePulse across /4, /8, and /2 time signatures', () => {
  const cases: Array<[number, number, number, number]> = [
    // [num, den, quarterBpm, expectedClicksPerBar]
    [4, 4, 80, 4],
    [3, 4, 72, 3],
    [2, 4, 84, 2],
    [6, 8, 72, 6],
    [3, 8, 72, 3],
    [9, 8, 72, 3],
    [12, 8, 72, 4],
    [2, 2, 96, 2],
    [3, 2, 90, 3],
  ];

  it.each(cases)(
    '%i/%i at quarterBpm=%i preserves exact single-measure duration',
    (num, den, quarterBpm, expectedClicks) => {
      const pulse = getMetronomePulse(num, den, quarterBpm);
      expect(pulse.clicksPerBar).toBe(expectedClicks);

      const expectedBarSec = (num * (4 / den) * 60) / quarterBpm;
      const actualBarSec = (pulse.clicksPerBar * 60) / pulse.clickBpm;
      expect(actualBarSec).toBeCloseTo(expectedBarSec, 5);
    },
  );

  it('adds secondary accent on beat 4 for 6/8 compound duple feel', () => {
    const pulse = getMetronomePulse(6, 8, 72);
    expect(pulse.secondaryAccentBeat).toBe(4);
    expect(pulse.clickBpm).toBe(144);
  });
});

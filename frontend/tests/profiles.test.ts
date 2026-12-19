import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openInMemoryUserRepo } from '../src/adapters/db/userDb';
import type { SessionResult } from '../src/adapters/engine';

const here = dirname(fileURLToPath(import.meta.url));
const sqlWasmPath = resolve(here, '../node_modules/sql.js/dist/sql-wasm.wasm');

function makeSessionResult(
  excerptId: string,
  ratingAfter: number,
  compositeScore: number,
  skillTag = 'key_c_major',
): SessionResult {
  return {
    excerpt_id: excerptId,
    mode: 'rated_tempo',
    note_outcomes: [],
    pitch_accuracy: 0.95,
    rhythm_accuracy: 0.9,
    composite_score: compositeScore,
    correct_notes: 15,
    timing_off_notes: 1,
    missed_notes: 0,
    extra_notes: 0,
    extra_note_events: [],
    rating_before: 1000,
    rating_after: ratingAfter,
    updated_profile: {
      rating: ratingAfter,
      rating_rd: 220,
      rating_vol: 0.06,
      attempts_count: 1,
    },
    updated_skills: [
      {
        skill_tag: skillTag,
        ema_accuracy: compositeScore,
        sample_count: 1,
      },
    ],
    grade_display: {
      band: 2,
      label: 'Grade 2',
      rating: ratingAfter,
    },
  };
}

describe('Local multi-user profiles in userDb', () => {
  it('starts with a single default Player 1 profile and isolates ratings, skills, and history per player', async () => {
    const repo = await openInMemoryUserRepo(sqlWasmPath);
    try {
      const initialProfiles = await repo.listProfiles();
      expect(initialProfiles).toHaveLength(1);
      expect(initialProfiles[0].name).toBe('Player 1');
      expect(await repo.getActiveProfileId()).toBe(initialProfiles[0].profileId);

      // Rename Player 1 to Alice and save an attempt + lead-sheet attempt
      await repo.renameProfile(initialProfiles[0].profileId, 'Alice');
      await repo.saveAttempt({
        result: makeSessionResult('ex_1', 1120, 0.92, 'hand_two_hand'),
        workId: 'w_1',
        title: 'Minuet',
        composer: 'Petzold',
        keyFifths: 1,
        bpmUsed: 80,
      });
      await repo.saveLeadSheetAttempt({
        leadSheetId: 'ls_1',
        title: 'Silent Night',
        composer: 'Gruber',
        transposeSemitones: 0,
        melodyAccuracy: 0.9,
        chordAccuracy: 0.85,
        compositeScore: 0.88,
      });

      expect((await repo.getProfile()).rating).toBe(1120);
      expect(await repo.getRecentAttempts()).toHaveLength(1);
      expect(await repo.getSkillStats()).toHaveLength(1);
      expect(Object.keys(await repo.getLeadSheetPlaySummaries())).toEqual(['ls_1']);

      // Create second local profile Bob at Grade 1 (750) — auto-activates Bob
      const bob = await repo.createProfile('Bob', 750);
      expect(bob.name).toBe('Bob');
      expect(bob.rating).toBe(750);
      expect(await repo.getActiveProfileId()).toBe(bob.profileId);

      // Bob should have clean history, rating 750, and 0 skills/lead-sheet attempts
      expect((await repo.getProfile()).rating).toBe(750);
      expect(await repo.getRecentAttempts()).toHaveLength(0);
      expect(await repo.getSkillStats()).toHaveLength(0);
      expect(Object.keys(await repo.getLeadSheetPlaySummaries())).toEqual([]);
      expect(Object.keys(await repo.getExcerptPlaySummaries())).toEqual([]);

      // Save an attempt for Bob
      await repo.saveAttempt({
        result: makeSessionResult('ex_2', 790, 0.84, 'key_c_major'),
        workId: 'w_2',
        title: 'Folk Tune',
        composer: 'Traditional',
        keyFifths: 0,
        bpmUsed: 72,
      });
      expect((await repo.getProfile()).rating).toBe(790);
      expect(Object.keys(await repo.getExcerptPlaySummaries())).toEqual(['ex_2']);

      // Switch back to Alice — her rating and history remain untouched
      await repo.switchProfile(initialProfiles[0].profileId);
      expect((await repo.getProfile()).rating).toBe(1120);
      expect(Object.keys(await repo.getExcerptPlaySummaries())).toEqual(['ex_1']);
      expect(Object.keys(await repo.getLeadSheetPlaySummaries())).toEqual(['ls_1']);
      expect((await repo.getSkillStats())[0].skill_tag).toBe('hand_two_hand');

      // Deleting the active profile switches cleanly to the remaining profile
      await repo.deleteProfile(initialProfiles[0].profileId);
      const afterDelete = await repo.listProfiles();
      expect(afterDelete).toHaveLength(1);
      expect(afterDelete[0].profileId).toBe(bob.profileId);
      expect(await repo.getActiveProfileId()).toBe(bob.profileId);
      expect((await repo.getProfile()).rating).toBe(790);

      // Guard: cannot delete the last remaining profile
      await expect(repo.deleteProfile(bob.profileId)).rejects.toThrow(/only remaining profile/i);
    } finally {
      repo.close();
    }
  });
});

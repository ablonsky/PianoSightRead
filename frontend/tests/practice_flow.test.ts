import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CorpusRepo } from '../src/adapters/db/types';
import { openInMemoryUserRepo, type UserRepo } from '../src/adapters/db/userDb';
import { openWebCorpusFromBytes } from '../src/adapters/db/webSqlite';
import {
  createPracticeSession,
  initEngineFromBytes,
  selectNextExcerpt,
} from '../src/adapters/engine';
import { buildSimulatedPerformance } from '../src/adapters/midi/mockMidi';

const here = dirname(fileURLToPath(import.meta.url));
const dbPath = resolve(here, '../public/corpus_dev.db');
const sqlWasmPath = resolve(here, '../node_modules/sql.js/dist/sql-wasm.wasm');
const engineWasmPath = resolve(here, '../src/wasm-pkg/sightread_engine_bg.wasm');

describe('End-to-end headless practice flow (Rust WASM + corpus_dev.db + user.db)', () => {
  let corpus: CorpusRepo;
  let userRepo: UserRepo;

  beforeAll(async () => {
    initEngineFromBytes(readFileSync(engineWasmPath));
    corpus = await openWebCorpusFromBytes(new Uint8Array(readFileSync(dbPath)), sqlWasmPath);
    userRepo = await openInMemoryUserRepo(sqlWasmPath);
  });

  afterAll(() => {
    corpus.close();
    userRepo.close();
  });

  it('selects an excerpt, grades a simulated run in Rust, updates Glicko-2 in user.db, and picks a fresh unseen next excerpt', async () => {
    const summaries = await corpus.listExcerpts();
    const initialProfile = await userRepo.getProfile();
    expect(initialProfile.rating).toBe(1000);
    expect(initialProfile.rating_rd).toBe(350);

    // 1. Select first excerpt
    const firstPick = selectNextExcerpt({
      profile: initialProfile,
      skills: [],
      candidates: summaries.map((s) => ({
        excerpt_id: s.excerptId,
        work_id: s.workId,
        composer: s.composer,
        key_fifths: s.keyFifths,
        difficulty_rating: s.difficultyRating,
        skill_tags: s.skillTags,
        last_played_ms: null,
      })),
      config: {
        target_weaknesses: false,
        recent_work_ids: [],
        recent_composers: [],
        recent_key_fifths: [],
        recent_hand_modes: [],
        random_seed: 12345,
      },
    });

    const detail = await corpus.getExcerpt(firstPick.selected_excerpt_id);
    expect(detail).not.toBeNull();

    // 2. Run a simulated perfect performance through real Rust WASM PracticeSession
    const session = createPracticeSession(
      {
        excerpt_id: detail!.excerptId,
        difficulty_rating: detail!.difficultyRating,
        suggested_bpm: detail!.suggestedBpm,
        skill_tags: detail!.skillTags,
        notes: detail!.scoreEvents,
      },
      {
        mode: 'rated_tempo',
        bpm: detail!.suggestedBpm,
        live_coloring: false,
        continuous_metronome: false,
      },
    );

    const midiEvents = buildSimulatedPerformance(
      detail!.scoreEvents,
      detail!.suggestedBpm,
      'perfect',
    );
    for (const ev of midiEvents) {
      session.pushMidi(ev);
    }

    const result = session.finish(initialProfile, []);
    session.free();

    expect(result.composite_score).toBeGreaterThanOrEqual(0.95);
    expect(result.rating_after).toBeGreaterThan(result.rating_before);

    // 3. Persist into user.db
    await userRepo.saveAttempt({
      result,
      workId: detail!.workId,
      title: detail!.title,
      composer: detail!.composer,
      keyFifths: detail!.keyFifths,
      bpmUsed: detail!.suggestedBpm,
    });

    const updatedProfile = await userRepo.getProfile();
    const updatedSkills = await userRepo.getSkillStats();
    const seenMap = await userRepo.getSeenExcerptTimestamps();

    expect(updatedProfile.rating).toBe(result.rating_after);
    expect(updatedProfile.attempts_count).toBe(1);
    expect(updatedSkills.length).toBeGreaterThan(0);
    expect(seenMap[detail!.excerptId]).toBeDefined();

    // 4. Next selection picks a different unseen excerpt
    const secondPick = selectNextExcerpt({
      profile: updatedProfile,
      skills: updatedSkills,
      candidates: summaries.map((s) => ({
        excerpt_id: s.excerptId,
        work_id: s.workId,
        composer: s.composer,
        key_fifths: s.keyFifths,
        difficulty_rating: s.difficultyRating,
        skill_tags: s.skillTags,
        last_played_ms: seenMap[s.excerptId] ?? null,
      })),
      config: {
        target_weaknesses: false,
        recent_work_ids: [detail!.workId],
        recent_composers: [detail!.composer],
        recent_key_fifths: [detail!.keyFifths],
        recent_hand_modes: [],
        random_seed: 67890,
      },
    });

    expect(secondPick.selected_excerpt_id).not.toBe(detail!.excerptId);
    expect(secondPick.used_fallback_seen).toBe(false);
  });

  it('auto-completes unrated_tempo via tick(), grades notes, and leaves Glicko-2 rating unchanged', async () => {
    const summaries = await corpus.listExcerpts();
    const detail = await corpus.getExcerpt(summaries[0].excerptId);
    expect(detail).not.toBeNull();

    const profileBefore = await userRepo.getProfile();
    const session = createPracticeSession(
      {
        excerpt_id: detail!.excerptId,
        difficulty_rating: detail!.difficultyRating,
        suggested_bpm: detail!.suggestedBpm,
        skill_tags: detail!.skillTags,
        notes: detail!.scoreEvents,
      },
      {
        mode: 'unrated_tempo',
        bpm: detail!.suggestedBpm,
        live_coloring: false,
        continuous_metronome: false,
      },
    );

    const midiEvents = buildSimulatedPerformance(
      detail!.scoreEvents,
      detail!.suggestedBpm,
      'good',
    );
    for (const ev of midiEvents) {
      session.pushMidi(ev);
    }

    // Advance clock past excerpt duration -> tick() automatically signals completion
    const lastEndBeats = Math.max(
      ...detail!.scoreEvents.map((n) => n.onset_beats + n.duration_beats),
    );
    const msPerBeat = 60_000 / detail!.suggestedBpm;
    const midTick = session.tick(msPerBeat);
    expect(midTick.completed).toBe(false);

    const endTick = session.tick((lastEndBeats * 1.1 + 2.5) * msPerBeat);
    expect(endTick.completed).toBe(true);

    const result = session.finish(profileBefore, []);
    session.free();

    expect(result.mode).toBe('unrated_tempo');
    expect(result.composite_score).toBeGreaterThan(0.75);
    expect(result.rating_after).toBe(profileBefore.rating);
    expect(result.updated_profile.attempts_count).toBe(profileBefore.attempts_count);
  });
});

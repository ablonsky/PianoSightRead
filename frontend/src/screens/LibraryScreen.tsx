import { useMemo, useState } from 'react';
import type { ExcerptSummary } from '../adapters/db/types';
import type { ExcerptPlaySummary } from '../adapters/db/userDb';
import type { MidiDeviceInfo } from '../adapters/midi/types';

export interface LibraryScreenProps {
  excerpts: ExcerptSummary[];
  playSummaries: Record<string, ExcerptPlaySummary>;
  corpusLabel: string;
  connectedPiano: MidiDeviceInfo | null;
  onSelectExcerpt: (excerptId: string) => void;
  onDeleteUserExcerpt?: (excerptId: string) => void;
  onOpenImport?: () => void;
  onGoHome: () => void;
  onOpenSettings: () => void;
}

type PlayedFilter = 'all' | 'unplayed' | 'played';
type HandFilter = 'all' | 'two_hands' | 'rh_only' | 'lh_only';
type SortKey = 'difficulty_asc' | 'difficulty_desc' | 'title_asc' | 'composer_asc' | 'recent_played';

function formatKey(fifths: number, mode: string): string {
  const majors = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
  const minors = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];
  const idx = Math.max(0, Math.min(14, fifths + 7));
  return mode === 'minor' ? `${minors[idx]} minor` : `${majors[idx]} major`;
}

function getHandMode(ex: ExcerptSummary): 'two_hands' | 'rh_only' | 'lh_only' {
  if (ex.skillTags.includes('rh_only')) return 'rh_only';
  if (ex.skillTags.includes('lh_only')) return 'lh_only';
  return 'two_hands';
}

function formatHandLabel(hand: 'two_hands' | 'rh_only' | 'lh_only'): string {
  if (hand === 'rh_only') return 'RH Solo';
  if (hand === 'lh_only') return 'LH Solo';
  return 'Two Hands';
}

export function LibraryScreen({
  excerpts,
  playSummaries,
  corpusLabel,
  connectedPiano,
  onSelectExcerpt,
  onDeleteUserExcerpt,
  onOpenImport,
  onGoHome,
  onOpenSettings,
}: LibraryScreenProps) {
  const [search, setSearch] = useState('');
  const [gradeFilter, setGradeFilter] = useState<string>('all');
  const [composerFilter, setComposerFilter] = useState<string>('all');
  const [eraFilter, setEraFilter] = useState<string>('all');
  const [handFilter, setHandFilter] = useState<HandFilter>('all');
  const [meterFilter, setMeterFilter] = useState<string>('all');
  const [playedFilter, setPlayedFilter] = useState<PlayedFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('difficulty_asc');

  const composers = useMemo(() => {
    return Array.from(new Set(excerpts.map((e) => e.composer))).sort((a, b) =>
      a.localeCompare(b),
    );
  }, [excerpts]);

  const eras = useMemo(() => {
    const raw = excerpts
      .map((e) => e.era)
      .filter((era): era is string => Boolean(era && era.trim()));
    return Array.from(new Set(raw)).sort((a, b) => a.localeCompare(b));
  }, [excerpts]);

  const meters = useMemo(() => {
    return Array.from(new Set(excerpts.map((e) => `${e.timeSigNum}/${e.timeSigDen}`))).sort();
  }, [excerpts]);

  const playedCount = useMemo(() => {
    return excerpts.filter((e) => Boolean(playSummaries[e.excerptId])).length;
  }, [excerpts, playSummaries]);

  const userUploadCount = useMemo(
    () => excerpts.filter((e) => e.excerptId.startsWith('user_')).length,
    [excerpts],
  );

  const hasChristmas = useMemo(() => {
    return excerpts.some(
      (e) =>
        (e.era ?? '').toLowerCase().includes('christmas') ||
        e.title.toLowerCase().includes('christmas') ||
        e.title.toLowerCase().includes('carol'),
    );
  }, [excerpts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = excerpts.filter((ex) => {
      if (q) {
        const hay = `${ex.title} ${ex.composer} ${ex.era ?? ''} ${ex.source}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (gradeFilter !== 'all') {
        if (gradeFilter === '1-2') {
          if (ex.gradeBand > 2) return false;
        } else if (ex.gradeBand !== Number(gradeFilter)) {
          return false;
        }
      }
      if (composerFilter !== 'all' && ex.composer !== composerFilter) return false;
      if (eraFilter !== 'all') {
        if (eraFilter === '__uploads__') {
          if (!ex.excerptId.startsWith('user_')) return false;
        } else if (eraFilter === '__christmas__') {
          const isXmas =
            (ex.era ?? '').toLowerCase().includes('christmas') ||
            ex.title.toLowerCase().includes('christmas') ||
            ex.title.toLowerCase().includes('carol');
          if (!isXmas) return false;
        } else if (ex.era !== eraFilter) {
          return false;
        }
      }
      if (handFilter !== 'all' && getHandMode(ex) !== handFilter) return false;
      if (meterFilter !== 'all' && `${ex.timeSigNum}/${ex.timeSigDen}` !== meterFilter) {
        return false;
      }
      const isPlayed = Boolean(playSummaries[ex.excerptId]);
      if (playedFilter === 'played' && !isPlayed) return false;
      if (playedFilter === 'unplayed' && isPlayed) return false;
      return true;
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      switch (sortBy) {
        case 'difficulty_desc':
          return b.difficultyRating - a.difficultyRating || a.title.localeCompare(b.title);
        case 'title_asc':
          return a.title.localeCompare(b.title) || a.measureStart - b.measureStart;
        case 'composer_asc':
          return a.composer.localeCompare(b.composer) || a.difficultyRating - b.difficultyRating;
        case 'recent_played': {
          const ta = playSummaries[a.excerptId]?.lastPlayedMs ?? 0;
          const tb = playSummaries[b.excerptId]?.lastPlayedMs ?? 0;
          return tb - ta || a.difficultyRating - b.difficultyRating;
        }
        case 'difficulty_asc':
        default:
          return a.difficultyRating - b.difficultyRating || a.title.localeCompare(b.title);
      }
    });
    return sorted;
  }, [
    excerpts,
    playSummaries,
    search,
    gradeFilter,
    composerFilter,
    eraFilter,
    handFilter,
    meterFilter,
    playedFilter,
    sortBy,
  ]);

  const hasActiveFilters =
    search.trim() !== '' ||
    gradeFilter !== 'all' ||
    composerFilter !== 'all' ||
    eraFilter !== 'all' ||
    handFilter !== 'all' ||
    meterFilter !== 'all' ||
    playedFilter !== 'all';

  function resetFilters() {
    setSearch('');
    setGradeFilter('all');
    setComposerFilter('all');
    setEraFilter('all');
    setHandFilter('all');
    setMeterFilter('all');
    setPlayedFilter('all');
    setSortBy('difficulty_asc');
  }

  return (
    <div className="app-layout" data-testid="library-screen">
      <header className="top-bar">
        <div className="brand-group">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            data-testid="library-back-home-btn"
            onClick={onGoHome}
          >
            ← Home
          </button>
          <h1>Music Library</h1>
          <span className="pill" data-testid="library-count-pill">
            {filtered.length} / {excerpts.length} excerpts · {playedCount} played ({corpusLabel})
          </span>
        </div>

        <div className="top-bar-right">
          {onOpenImport && (
            <button
              type="button"
              className="btn btn-primary btn-compact"
              data-testid="library-import-btn"
              onClick={onOpenImport}
            >
              + Import MusicXML
            </button>
          )}
          <button
            type="button"
            className={`pill pill-button ${connectedPiano ? 'pill-connected' : 'pill-disconnected'}`}
            onClick={onOpenSettings}
          >
            {connectedPiano ? `● ${connectedPiano.name}` : '○ Connect Piano'}
          </button>
        </div>
      </header>

      <section className="library-controls" aria-label="Library search and filters">
        <div className="library-search-row">
          <input
            type="search"
            className="library-search-input"
            data-testid="library-search-input"
            placeholder="Search by title, composer/author, era, or source..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {hasActiveFilters && (
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              data-testid="library-reset-filters-btn"
              onClick={resetFilters}
            >
              Clear Filters
            </button>
          )}
        </div>

        <div className="library-chip-row">
          {userUploadCount > 0 && (
            <button
              type="button"
              className={`filter-chip ${eraFilter === '__uploads__' ? 'chip-active' : ''}`}
              data-testid="library-chip-uploads"
              onClick={() =>
                setEraFilter((v) => (v === '__uploads__' ? 'all' : '__uploads__'))
              }
            >
              My Uploads ({userUploadCount})
            </button>
          )}
          <button
            type="button"
            className={`filter-chip ${playedFilter === 'all' && eraFilter === 'all' && gradeFilter === 'all' ? 'chip-active' : ''}`}
            onClick={resetFilters}
          >
            All
          </button>
          <button
            type="button"
            className={`filter-chip ${playedFilter === 'unplayed' ? 'chip-active' : ''}`}
            data-testid="chip-unplayed"
            onClick={() => setPlayedFilter((v) => (v === 'unplayed' ? 'all' : 'unplayed'))}
          >
            Unplayed
          </button>
          <button
            type="button"
            className={`filter-chip ${playedFilter === 'played' ? 'chip-active' : ''}`}
            data-testid="chip-played"
            onClick={() => setPlayedFilter((v) => (v === 'played' ? 'all' : 'played'))}
          >
            Played ({playedCount})
          </button>
          {hasChristmas && (
            <button
              type="button"
              className={`filter-chip ${eraFilter === '__christmas__' ? 'chip-active' : ''}`}
              data-testid="chip-christmas"
              onClick={() =>
                setEraFilter((v) => (v === '__christmas__' ? 'all' : '__christmas__'))
              }
            >
              Christmas
            </button>
          )}
          <button
            type="button"
            className={`filter-chip ${gradeFilter === '1-2' ? 'chip-active' : ''}`}
            onClick={() => setGradeFilter((v) => (v === '1-2' ? 'all' : '1-2'))}
          >
            Grades 1–2
          </button>
          <button
            type="button"
            className={`filter-chip ${gradeFilter === '3' ? 'chip-active' : ''}`}
            onClick={() => setGradeFilter((v) => (v === '3' ? 'all' : '3'))}
          >
            Grade 3
          </button>
          <button
            type="button"
            className={`filter-chip ${handFilter === 'two_hands' ? 'chip-active' : ''}`}
            onClick={() => setHandFilter((v) => (v === 'two_hands' ? 'all' : 'two_hands'))}
          >
            Two Hands
          </button>
        </div>

        <div className="library-filter-grid">
          <select
            aria-label="Filter by Grade"
            data-testid="library-grade-select"
            className="library-select"
            value={gradeFilter}
            onChange={(e) => setGradeFilter(e.target.value)}
          >
            <option value="all">All Grades</option>
            <option value="1-2">Grades 1–2 (Beginner)</option>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((g) => (
              <option key={g} value={String(g)}>
                Grade {g}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Author"
            data-testid="library-composer-select"
            className="library-select"
            value={composerFilter}
            onChange={(e) => setComposerFilter(e.target.value)}
          >
            <option value="all">All Authors / Composers ({composers.length})</option>
            {composers.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Era or Category"
            data-testid="library-era-select"
            className="library-select"
            value={eraFilter}
            onChange={(e) => setEraFilter(e.target.value)}
          >
            <option value="all">All Categories / Eras</option>
            {hasChristmas && <option value="__christmas__">All Christmas Music</option>}
            {eras.map((era) => (
              <option key={era} value={era}>
                {era}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Hand"
            data-testid="library-hand-select"
            className="library-select"
            value={handFilter}
            onChange={(e) => setHandFilter(e.target.value as HandFilter)}
          >
            <option value="all">All Hand Modes</option>
            <option value="two_hands">Two Hands</option>
            <option value="rh_only">Right Hand Solo</option>
            <option value="lh_only">Left Hand Solo</option>
          </select>

          <select
            aria-label="Filter by Time Signature"
            data-testid="library-meter-select"
            className="library-select"
            value={meterFilter}
            onChange={(e) => setMeterFilter(e.target.value)}
          >
            <option value="all">All Meters</option>
            {meters.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            aria-label="Sort Library"
            data-testid="library-sort-select"
            className="library-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
          >
            <option value="difficulty_asc">Sort: Easiest First</option>
            <option value="difficulty_desc">Sort: Hardest First</option>
            <option value="title_asc">Sort: Title (A–Z)</option>
            <option value="composer_asc">Sort: Author (A–Z)</option>
            <option value="recent_played">Sort: Recently Played</option>
          </select>
        </div>
      </section>

      <main className="library-list-stage" data-testid="library-list">
        {filtered.length === 0 ? (
          <div className="library-empty">
            <p>No pieces match your current filters.</p>
            <button type="button" className="btn btn-secondary" onClick={resetFilters}>
              Reset Filters
            </button>
          </div>
        ) : (
          <ul className="library-card-list">
            {filtered.map((ex) => {
              const summary = playSummaries[ex.excerptId];
              const hand = getHandMode(ex);
              return (
                <li key={ex.excerptId} className="library-card" data-testid="library-item">
                  <div className="library-card-main">
                    <div className="library-card-title-row">
                      <strong>{ex.title}</strong>
                      <span className="library-measures">
                        mm. {ex.measureStart}–{ex.measureEnd}
                      </span>
                      {summary ? (
                        <span className="badge badge-played" data-testid="played-badge">
                          ✓ Played{summary.playCount > 1 ? ` ×${summary.playCount}` : ''} · Best{' '}
                          {Math.round(summary.bestScore * 100)}%
                        </span>
                      ) : (
                        <span className="badge badge-unplayed">Unplayed</span>
                      )}
                    </div>

                    <div className="library-card-sub">
                      <span>{ex.composer}</span>
                      {ex.era && <span>· {ex.era}</span>}
                      <span className="library-card-source">
                        · {ex.source} ({ex.sourceLicense})
                      </span>
                    </div>

                    <div className="library-card-badges">
                      <span className="badge badge-grade">
                        Grade {ex.gradeBand} ({Math.round(ex.difficultyRating)})
                      </span>
                      <span className="badge">{formatHandLabel(hand)}</span>
                      {ex.skillTags.includes('four_voice') && (
                        <span className="badge">4-Voice Chorale</span>
                      )}
                      <span className="badge">♩ = {ex.suggestedBpm}</span>
                      <span className="badge">
                        {ex.timeSigNum}/{ex.timeSigDen}
                      </span>
                      <span className="badge">{formatKey(ex.keyFifths, ex.mode)}</span>
                    </div>
                  </div>

                  <div className="library-card-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-compact"
                      data-testid="library-open-btn"
                      onClick={() => onSelectExcerpt(ex.excerptId)}
                    >
                      Practice →
                    </button>
                    {ex.excerptId.startsWith('user_') && onDeleteUserExcerpt && (
                      <button
                        type="button"
                        className="btn btn-compact btn-danger-ghost"
                        data-testid="library-delete-upload-btn"
                        onClick={() => onDeleteUserExcerpt(ex.excerptId)}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </div>
  );
}

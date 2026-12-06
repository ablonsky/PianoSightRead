import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openWebCorpus } from './adapters/db/webSqlite';
import type { CorpusRepo, ExcerptDetail, ExcerptSummary } from './adapters/db/types';
import { getEngineInfo, getGradeBand, initEngine, type EngineInfo } from './adapters/engine';
import { SheetMusicView } from './components/SheetMusicView';
import type { NoteGradeColor } from './renderer/types';

const MAJOR_KEYS: Record<number, string> = {
  [-7]: 'C♭',
  [-6]: 'G♭',
  [-5]: 'D♭',
  [-4]: 'A♭',
  [-3]: 'E♭',
  [-2]: 'B♭',
  [-1]: 'F',
  0: 'C',
  1: 'G',
  2: 'D',
  3: 'A',
  4: 'E',
  5: 'B',
  6: 'F♯',
  7: 'C♯',
};

const MINOR_KEYS: Record<number, string> = {
  [-7]: 'A♭',
  [-6]: 'E♭',
  [-5]: 'B♭',
  [-4]: 'F',
  [-3]: 'C',
  [-2]: 'G',
  [-1]: 'D',
  0: 'A',
  1: 'E',
  2: 'B',
  3: 'F♯',
  4: 'C♯',
  5: 'G♯',
  6: 'D♯',
  7: 'A♯',
};

function formatKey(fifths: number, mode: string): string {
  const isMinor = mode.toLowerCase() === 'minor';
  const tonic = (isMinor ? MINOR_KEYS : MAJOR_KEYS)[fifths] ?? 'C';
  return `${tonic} ${isMinor ? 'Min' : 'Maj'}`;
}

export function App() {
  const repoRef = useRef<CorpusRepo | null>(null);
  const [info, setInfo] = useState<EngineInfo | null>(null);
  const [excerpts, setExcerpts] = useState<ExcerptSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [activeExcerpt, setActiveExcerpt] = useState<ExcerptDetail | null>(null);
  const [mappedNoteIds, setMappedNoteIds] = useState<string[]>([]);
  const [noteGrades, setNoteGrades] = useState<Record<string, NoteGradeColor>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([initEngine(), openWebCorpus('/corpus_dev.db')])
      .then(async ([, repo]) => {
        if (!active) {
          repo.close();
          return;
        }
        repoRef.current = repo;
        const engineInfo = getEngineInfo();
        const schemaVersion = await repo.getSchemaVersion();
        if (schemaVersion !== engineInfo.corpus_schema_version) {
          throw new Error(
            `Corpus schema mismatch: DB v${schemaVersion} != Engine v${engineInfo.corpus_schema_version}`,
          );
        }
        const list = await repo.listExcerpts();
        if (!active) return;
        setInfo(engineInfo);
        setExcerpts(list);
        if (list.length > 0) {
          setSelectedId(list[0].excerptId);
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      active = false;
      repoRef.current?.close();
      repoRef.current = null;
    };
  }, []);

  useEffect(() => {
    const repo = repoRef.current;
    if (!repo || !selectedId) return;

    let active = true;
    setNoteGrades({});
    setMappedNoteIds([]);

    repo
      .getExcerpt(selectedId)
      .then((detail) => {
        if (!active) return;
        setActiveExcerpt(detail);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      active = false;
    };
  }, [selectedId]);

  const activeGrade = useMemo(() => {
    if (!info || !activeExcerpt) return null;
    return getGradeBand(activeExcerpt.difficultyRating);
  }, [info, activeExcerpt]);

  const matchedExpectedCount = useMemo(() => {
    if (!activeExcerpt || mappedNoteIds.length === 0) return 0;
    const mappedSet = new Set(mappedNoteIds);
    return activeExcerpt.scoreEvents.filter((ev) => mappedSet.has(ev.note_id)).length;
  }, [activeExcerpt, mappedNoteIds]);

  const handleRendered = useCallback((ids: string[]) => {
    setMappedNoteIds(ids);
  }, []);

  function handleSimulateGrading() {
    if (!activeExcerpt) return;
    const grades: Record<string, NoteGradeColor> = {};
    activeExcerpt.scoreEvents.forEach((ev, idx) => {
      if (idx % 10 === 7) {
        grades[ev.note_id] = 'missed';
      } else if (idx % 7 === 4) {
        grades[ev.note_id] = 'timing_off';
      } else {
        grades[ev.note_id] = 'correct';
      }
    });
    setNoteGrades(grades);
  }

  function handleResetColors() {
    setNoteGrades({});
  }

  function handleNextExcerpt() {
    if (excerpts.length === 0) return;
    const currentIdx = excerpts.findIndex((ex) => ex.excerptId === selectedId);
    const nextIdx = (currentIdx + 1) % excerpts.length;
    setSelectedId(excerpts[nextIdx].excerptId);
  }

  const gradeCounts = useMemo(() => {
    const counts = { correct: 0, timing_off: 0, missed: 0 };
    for (const g of Object.values(noteGrades)) {
      if (g === 'correct') counts.correct += 1;
      else if (g === 'timing_off') counts.timing_off += 1;
      else if (g === 'missed') counts.missed += 1;
    }
    return counts;
  }, [noteGrades]);

  return (
    <div className="app-layout">
      <header className="top-bar">
        <div className="brand-group">
          <h1>PianoSightRead</h1>
          <span className="pill" data-testid="engine-status">
            {error
              ? `Error: ${error}`
              : info
                ? `${info.name} v${info.version} · Schema v${info.corpus_schema_version}`
                : 'Loading Engine & Corpus...'}
          </span>
        </div>

        <div className="picker-group">
          <label htmlFor="excerpt-select" className="sr-only">
            Select Sight-Reading Excerpt
          </label>
          <select
            id="excerpt-select"
            data-testid="excerpt-select"
            className="excerpt-select"
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            disabled={excerpts.length === 0}
          >
            {excerpts.map((ex) => (
              <option key={ex.excerptId} value={ex.excerptId}>
                Grade {ex.gradeBand} ({Math.round(ex.difficultyRating)}) — {ex.title} (mm.{' '}
                {ex.measureStart}–{ex.measureEnd})
              </option>
            ))}
          </select>
        </div>
      </header>

      {activeExcerpt && (
        <section className="meta-strip" data-testid="excerpt-meta">
          <div className="meta-title">
            <strong data-testid="excerpt-title">{activeExcerpt.title}</strong>
            <span className="meta-composer">
              {activeExcerpt.composer} · mm. {activeExcerpt.measureStart}–{activeExcerpt.measureEnd}
            </span>
          </div>
          <div className="meta-badges">
            {activeGrade && (
              <span className="badge badge-grade" data-testid="grade-output">
                {activeGrade.label} ({Math.round(activeExcerpt.difficultyRating)})
              </span>
            )}
            <span className="badge">♩ = {activeExcerpt.suggestedBpm}</span>
            <span className="badge">
              {activeExcerpt.timeSigNum}/{activeExcerpt.timeSigDen}
            </span>
            <span className="badge">
              {formatKey(activeExcerpt.keyFifths, activeExcerpt.mode)}
            </span>
            <span className="badge badge-muted" data-testid="note-mapping-status">
              Notes mapped: {matchedExpectedCount}/{activeExcerpt.scoreEvents.length}
            </span>
          </div>
        </section>
      )}

      <main className="paper-stage">
        <SheetMusicView
          mxlBlob={activeExcerpt?.mxlBlob ?? null}
          measureCount={activeExcerpt?.measureCount ?? 8}
          noteGrades={noteGrades}
          onRendered={handleRendered}
        />
      </main>

      <footer className="action-bar">
        <div className="action-buttons">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="simulate-grading-btn"
            onClick={handleSimulateGrading}
            disabled={!activeExcerpt || mappedNoteIds.length === 0}
          >
            Simulate Grading (Green / Amber / Red)
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            data-testid="reset-colors-btn"
            onClick={handleResetColors}
            disabled={Object.keys(noteGrades).length === 0}
          >
            Reset Colors
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            data-testid="next-excerpt-btn"
            onClick={handleNextExcerpt}
            disabled={excerpts.length <= 1}
          >
            Next Excerpt →
          </button>
        </div>

        <div className="legend" data-testid="grade-legend">
          <span className="legend-item legend-correct">
            ● Correct: {gradeCounts.correct}
          </span>
          <span className="legend-item legend-timing">
            ● Timing Off: {gradeCounts.timing_off}
          </span>
          <span className="legend-item legend-missed">
            ● Missed: {gradeCounts.missed}
          </span>
        </div>
      </footer>
    </div>
  );
}

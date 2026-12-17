import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ExtraNoteEvent } from '../adapters/engine';
import { OsmdSheetRenderer } from '../renderer/osmdRenderer';
import type { NoteGradeColor } from '../renderer/types';

export interface SheetMusicViewProps {
  mxlBlob: Uint8Array | null;
  measureCount: number;
  noteGrades: Record<string, NoteGradeColor>;
  extraNotes?: ExtraNoteEvent[];
  keyFifths?: number;
  transposeSemitones?: number;
  onRendered?: (mappedNoteIds: string[]) => void;
}

export function SheetMusicView({
  mxlBlob,
  measureCount,
  noteGrades,
  extraNotes = [],
  keyFifths = 0,
  transposeSemitones = 0,
  onRendered,
}: SheetMusicViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<OsmdSheetRenderer | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const renderer = new OsmdSheetRenderer(el);
    rendererRef.current = renderer;
    return () => {
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !mxlBlob) return;

    let cancelled = false;
    setIsLoading(true);
    setRenderError(null);

    renderer
      .loadMxl(mxlBlob, measureCount, transposeSemitones)
      .then((summary) => {
        if (cancelled) return;
        setIsLoading(false);
        onRendered?.(summary.mappedNoteIds);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setIsLoading(false);
        setRenderError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [mxlBlob, measureCount, transposeSemitones, onRendered]);

  useLayoutEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !mxlBlob || isLoading) return;
    if (Object.keys(noteGrades).length === 0) {
      renderer.clearNoteGrades();
    } else {
      renderer.applyNoteGrades(noteGrades);
    }
  }, [noteGrades, mxlBlob, isLoading]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !mxlBlob || isLoading) return;
    renderer.applyExtraNotes(extraNotes, keyFifths);
  }, [extraNotes, keyFifths, mxlBlob, isLoading]);

  return (
    <div className="sheet-wrapper" data-testid="sheet-wrapper">
      {isLoading && <div className="sheet-status">Rendering score...</div>}
      {renderError && (
        <div className="sheet-error" role="alert">
          Failed to render score: {renderError}
        </div>
      )}
      <div ref={containerRef} className="sheet-canvas" data-testid="osmd-container" />
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { OsmdSheetRenderer } from '../renderer/osmdRenderer';
import type { NoteGradeColor } from '../renderer/types';

export interface SheetMusicViewProps {
  mxlBlob: Uint8Array | null;
  measureCount: number;
  noteGrades: Record<string, NoteGradeColor>;
  onRendered?: (mappedNoteIds: string[]) => void;
}

export function SheetMusicView({
  mxlBlob,
  measureCount,
  noteGrades,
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
      .loadMxl(mxlBlob, measureCount)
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
  }, [mxlBlob, measureCount, onRendered]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !mxlBlob || isLoading) return;
    if (Object.keys(noteGrades).length === 0) {
      renderer.clearNoteGrades();
    } else {
      renderer.applyNoteGrades(noteGrades);
    }
  }, [noteGrades, mxlBlob, isLoading]);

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

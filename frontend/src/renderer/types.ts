import type { ExtraNoteEvent } from '../adapters/engine';

export type NoteGradeColor = 'correct' | 'timing_off' | 'missed' | 'default';

export const GRADE_HEX_COLORS: Record<NoteGradeColor, string> = {
  correct: '#15803d',
  timing_off: '#d97706',
  missed: '#dc2626',
  default: '#000000',
};

export interface RenderSummary {
  mappedNoteCount: number;
  mappedNoteIds: string[];
}

export interface SheetRenderer {
  loadMxl(
    mxlBlob: Uint8Array,
    measureCount?: number,
    transposeSemitones?: number,
  ): Promise<RenderSummary>;
  applyNoteGrades(grades: Record<string, NoteGradeColor>): number;
  applyExtraNotes(extraNotes: ExtraNoteEvent[], keyFifths?: number): void;
  clearNoteGrades(): void;
  getMappedNoteIds(): string[];
  dispose(): void;
}

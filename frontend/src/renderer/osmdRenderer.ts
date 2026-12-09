import {
  OpenSheetMusicDisplay,
  TransposeCalculator,
  type VexFlowGraphicalNote,
} from 'opensheetmusicdisplay';
import {
  GRADE_HEX_COLORS,
  type NoteGradeColor,
  type RenderSummary,
  type SheetRenderer,
} from './types';

const TICKS_PER_QUARTER = 480;

function computeZoomForExcerpt(measureCount: number, containerHeight: number): number {
  // Fit 4-16 bars comfortably on a single iPad / desktop landscape viewport
  const base =
    measureCount <= 6 ? 1.05 : measureCount <= 8 ? 0.92 : measureCount <= 12 ? 0.8 : 0.72;
  if (containerHeight > 0 && containerHeight < 420) {
    return Math.max(0.6, base * 0.85);
  }
  return base;
}

function makeNoteId(
  measureIndex: number,
  staff: number,
  onsetInMeasureQuarters: number,
  midiPitch: number,
): string {
  const onsetTicks = Math.round(onsetInMeasureQuarters * TICKS_PER_QUARTER);
  return `m${measureIndex}_s${staff}_b${onsetTicks}_p${midiPitch}`;
}

export class OsmdSheetRenderer implements SheetRenderer {
  private readonly osmd: OpenSheetMusicDisplay;
  private readonly container: HTMLElement;
  private noteMap = new Map<string, VexFlowGraphicalNote[]>();
  private activeGrades: Record<string, NoteGradeColor> = {};
  private activeTranspose = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.osmd = new OpenSheetMusicDisplay(container, {
      autoResize: true,
      backend: 'svg',
      drawTitle: false,
      drawSubtitle: false,
      drawComposer: false,
      drawLyricist: false,
      drawCredits: false,
      drawPartNames: false,
      drawPartAbbreviations: false,
      drawMeasureNumbers: true,
      measureNumberInterval: 4,
      followCursor: false,
    });

    this.osmd.TransposeCalculator = new TransposeCalculator();
    this.osmd.EngravingRules.FixedMeasureWidth = true;
    this.osmd.EngravingRules.StretchLastSystemLine = true;
    this.osmd.EngravingRules.RenderXMeasuresPerLineAkaSystem = 4;
    this.osmd.EngravingRules.ChordSymbolYAlignment = true;
    this.osmd.EngravingRules.ChordSymbolYAlignmentScope = 'measure';

    // Re-index and re-apply note colors whenever OSMD re-renders (e.g., on window resize)
    this.osmd.OnRender = () => {
      this.rebuildNoteMap();
      if (Object.keys(this.activeGrades).length > 0) {
        this.paintGrades(this.activeGrades);
      }
    };
  }

  async loadMxl(
    mxlBlob: Uint8Array,
    measureCount = 8,
    transposeSemitones = 0,
  ): Promise<RenderSummary> {
    this.activeGrades = {};
    this.noteMap.clear();
    this.activeTranspose = transposeSemitones;

    const copy = new Uint8Array(mxlBlob);
    const blob = new Blob([copy.buffer], {
      type: 'application/vnd.recordare.musicxml',
    });

    await this.osmd.load(blob);
    this.osmd.EngravingRules.FixedMeasureWidth = true;
    this.osmd.EngravingRules.StretchLastSystemLine = true;
    this.osmd.EngravingRules.RenderXMeasuresPerLineAkaSystem =
      measureCount >= 4 ? 4 : Math.max(1, measureCount);
    this.osmd.EngravingRules.ChordSymbolYAlignment = true;
    this.osmd.EngravingRules.ChordSymbolYAlignmentScope = 'measure';
    if (this.osmd.Sheet) {
      this.osmd.Sheet.Transpose = transposeSemitones;
    }
    this.osmd.Zoom = computeZoomForExcerpt(measureCount, this.container.clientHeight);
    if (transposeSemitones !== 0) {
      this.osmd.updateGraphic();
    }
    this.osmd.render();

    return {
      mappedNoteCount: this.noteMap.size,
      mappedNoteIds: Array.from(this.noteMap.keys()),
    };
  }

  applyNoteGrades(grades: Record<string, NoteGradeColor>): number {
    this.activeGrades = { ...grades };
    return this.paintGrades(this.activeGrades);
  }

  clearNoteGrades(): void {
    this.activeGrades = {};
    for (const [noteId, notes] of this.noteMap.entries()) {
      for (const gNote of notes) {
        this.colorGraphicalNote(gNote, 'default');
        this.tagNoteElements(gNote, noteId, 'default');
      }
    }
  }

  getMappedNoteIds(): string[] {
    return Array.from(this.noteMap.keys());
  }

  dispose(): void {
    this.noteMap.clear();
    this.activeGrades = {};
    this.osmd.clear();
  }

  private rebuildNoteMap(): void {
    this.noteMap.clear();
    const measureList = this.osmd.GraphicSheet?.MeasureList;
    if (!measureList) return;

    for (let mIdx = 0; mIdx < measureList.length; mIdx++) {
      const staves = measureList[mIdx];
      if (!staves) continue;

      for (let sIdx = 0; sIdx < staves.length; sIdx++) {
        const measure = staves[sIdx];
        if (!measure) continue;
        const staffNum = sIdx + 1;

        for (const staffEntry of measure.staffEntries) {
          // OSMD Fraction.RealValue is in whole notes -> multiply by 4 for quarter-note beats
          const onsetQuarters = staffEntry.relInMeasureTimestamp.RealValue * 4;

          for (const gve of staffEntry.graphicalVoiceEntries) {
            for (const gNote of gve.notes) {
              const src = gNote.sourceNote;
              if (!src || src.isRest()) continue;
              // OSMD Note.halfTone has C4 = 48 while MIDI C4 = 60 (+12 offset);
              // normalize back to source concert pitch if Sheet.Transpose shifted halfTone.
              const rawMidi = src.halfTone + 12;
              const concertMidi = rawMidi - this.activeTranspose;
              const noteId = makeNoteId(mIdx, staffNum, onsetQuarters, concertMidi);

              const vfNote = gNote as VexFlowGraphicalNote;
              const existing = this.noteMap.get(noteId);
              if (existing) {
                existing.push(vfNote);
              } else {
                this.noteMap.set(noteId, [vfNote]);
              }

              this.tagNoteElements(vfNote, noteId, 'default');
            }
          }
        }
      }
    }
  }

  private paintGrades(grades: Record<string, NoteGradeColor>): number {
    let coloredCount = 0;
    for (const [noteId, notes] of this.noteMap.entries()) {
      const grade: NoteGradeColor = grades[noteId] ?? 'default';
      for (const gNote of notes) {
        this.colorGraphicalNote(gNote, grade);
        this.tagNoteElements(gNote, noteId, grade);
      }
      if (grade !== 'default') {
        coloredCount += 1;
      }
    }
    return coloredCount;
  }

  private colorGraphicalNote(gNote: VexFlowGraphicalNote, grade: NoteGradeColor): void {
    const hex = GRADE_HEX_COLORS[grade];
    if (typeof gNote.setColor === 'function') {
      gNote.setColor(hex, {
        applyToNoteheads: true,
        applyToModifiers: true,
        applyToStem: false,
        applyToBeams: false,
        applyToFlag: false,
      });
    }
  }

  private tagNoteElements(
    gNote: VexFlowGraphicalNote,
    noteId: string,
    grade: NoteGradeColor,
  ): void {
    if (typeof gNote.getNoteheadSVGs !== 'function') return;
    const heads = gNote.getNoteheadSVGs();
    for (const el of heads) {
      el.setAttribute('data-note-id', noteId);
      el.setAttribute('data-note-grade', grade);
    }
  }
}

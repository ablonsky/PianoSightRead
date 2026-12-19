import {
  OpenSheetMusicDisplay,
  TransposeCalculator,
  type VexFlowGraphicalNote,
  type VexFlowMeasure,
} from 'opensheetmusicdisplay';
import type { ExtraNoteEvent } from '../adapters/engine';
import {
  GRADE_HEX_COLORS,
  type NoteGradeColor,
  type RenderSummary,
  type SheetRenderer,
} from './types';

const TICKS_PER_QUARTER = 480;
const SVG_NS = 'http://www.w3.org/2000/svg';

// Pitch class -> [diatonic letter index 0..6 (C..B), accidental glyph]
const SHARP_SPELLING: Array<[number, '' | '♯' | '♭']> = [
  [0, ''], // C
  [0, '♯'], // C#
  [1, ''], // D
  [2, '♭'], // Eb
  [2, ''], // E
  [3, ''], // F
  [3, '♯'], // F#
  [4, ''], // G
  [4, '♯'], // G#
  [5, ''], // A
  [6, '♭'], // Bb
  [6, ''], // B
];

const FLAT_SPELLING: Array<[number, '' | '♯' | '♭']> = [
  [0, ''], // C
  [1, '♭'], // Db
  [1, ''], // D
  [2, '♭'], // Eb
  [2, ''], // E
  [3, ''], // F
  [4, '♭'], // Gb
  [4, ''], // G
  [5, '♭'], // Ab
  [5, ''], // A
  [6, '♭'], // Bb
  [6, ''], // B
];

function midiToStaffLine(
  midiPitch: number,
  isBassClef: boolean,
  keyFifths: number,
): { line: number; accidental: '' | '♯' | '♭' } {
  const pc = ((midiPitch % 12) + 12) % 12;
  const octave = Math.floor(midiPitch / 12) - 1;
  const [letterIdx, accidental] = keyFifths < 0 ? FLAT_SPELLING[pc] : SHARP_SPELLING[pc];
  const diatonicStep = octave * 7 + letterIdx;
  // Treble top line = F5 (step 38, line 0); Bass top line = A3 (step 26, line 0)
  const topLineStep = isBassClef ? 26 : 38;
  return {
    line: (topLineStep - diatonicStep) * 0.5,
    accidental,
  };
}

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
  private paintedGrades = new Map<string, NoteGradeColor>();
  private activeExtraNotes: ExtraNoteEvent[] = [];
  private activeKeyFifths = 0;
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
      drawMetronomeMarks: false,
      measureNumberInterval: 4,
      followCursor: false,
    });

    this.osmd.TransposeCalculator = new TransposeCalculator();
    this.osmd.EngravingRules.FixedMeasureWidth = true;
    this.osmd.EngravingRules.StretchLastSystemLine = true;
    this.osmd.EngravingRules.RenderXMeasuresPerLineAkaSystem = 4;
    this.osmd.EngravingRules.ChordSymbolYAlignment = true;
    this.osmd.EngravingRules.ChordSymbolYAlignmentScope = 'measure';

    // Re-index and re-apply note colors & unwanted-note dots whenever OSMD re-renders (e.g., on window resize)
    this.osmd.OnRender = () => {
      this.rebuildNoteMap();
      if (Object.keys(this.activeGrades).length > 0) {
        this.paintGrades(this.activeGrades);
      }
      if (this.activeExtraNotes.length > 0) {
        this.paintExtraNotes(this.activeExtraNotes, this.activeKeyFifths);
      }
    };
  }

  async loadMxl(
    mxlBlob: Uint8Array,
    measureCount = 8,
    transposeSemitones = 0,
  ): Promise<RenderSummary> {
    this.activeGrades = {};
    this.paintedGrades.clear();
    this.activeExtraNotes = [];
    this.noteMap.clear();
    this.activeTranspose = transposeSemitones;

    const copy = new Uint8Array(mxlBlob);
    const isZipMxl =
      copy.byteLength >= 4 &&
      copy[0] === 0x50 &&
      copy[1] === 0x4b &&
      copy[2] === 0x03 &&
      copy[3] === 0x04;

    if (isZipMxl) {
      const blob = new Blob([copy.buffer], {
        type: 'application/vnd.recordare.musicxml',
      });
      await this.osmd.load(blob);
    } else {
      const xmlText = new TextDecoder('utf-8').decode(copy).replace(/^\uFEFF/, '').trim();
      if (!xmlText.startsWith('<')) {
        throw new Error('Invalid MusicXML payload (expected XML document or .mxl archive).');
      }
      await this.osmd.load(xmlText);
    }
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

  applyExtraNotes(extraNotes: ExtraNoteEvent[], keyFifths = 0): void {
    this.activeExtraNotes = extraNotes;
    this.activeKeyFifths = keyFifths;
    this.paintExtraNotes(extraNotes, keyFifths);
  }

  clearNoteGrades(): void {
    this.activeGrades = {};
    this.paintedGrades.clear();
    this.activeExtraNotes = [];
    this.removeExtraNotesLayer();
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
    this.paintedGrades.clear();
    this.activeExtraNotes = [];
    this.removeExtraNotesLayer();
    this.osmd.clear();
  }

  private rebuildNoteMap(): void {
    this.noteMap.clear();
    this.paintedGrades.clear();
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
      const prevGrade: NoteGradeColor = this.paintedGrades.get(noteId) ?? 'default';
      if (grade !== prevGrade) {
        for (const gNote of notes) {
          this.colorGraphicalNote(gNote, grade);
          this.tagNoteElements(gNote, noteId, grade);
        }
        if (grade === 'default') {
          this.paintedGrades.delete(noteId);
        } else {
          this.paintedGrades.set(noteId, grade);
        }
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

  private removeExtraNotesLayer(): void {
    const existing = this.container.querySelector('.psr-extra-notes-layer');
    if (existing) {
      existing.remove();
    }
  }

  private resolveIsBassClef(
    measureList: VexFlowMeasure[][],
    targetMeasureIdx: number,
    staffIdx: number,
  ): boolean {
    // In a 2-staff grand staff, staff 0 defaults to Treble and staff 1 defaults to Bass.
    // Note: VexFlow initializes every Stave with `clef = "treble"` unless an explicit clef symbol
    // is drawn on THAT measure, so reading `vfStave.clef` on continuation measures wrongly turns
    // bass staves into treble. Instead, track actual ClefInstructions from measure 0..target.
    let isBass = staffIdx === 1;
    for (let m = 0; m <= targetMeasureIdx; m += 1) {
      const gMeasure = measureList[m]?.[staffIdx];
      if (!gMeasure) continue;

      const srcMeasure = gMeasure.parentSourceMeasure as unknown as {
        FirstInstructionsStaffEntries?: Array<{
          Instructions?: Array<{ ClefType?: number }>;
        }>;
      };
      const entry = srcMeasure?.FirstInstructionsStaffEntries?.[staffIdx];
      if (entry?.Instructions) {
        for (const instr of entry.Instructions) {
          if (typeof instr.ClefType === 'number') {
            // OSMD ClefEnum: G = 0 (Treble), F = 1 (Bass)
            isBass = instr.ClefType === 1;
          }
        }
      }
    }
    return isBass;
  }

  /**
   * Overlay unwanted/extra MIDI strikes directly onto OSMD's rendered SVG as red notehead dots
   * positioned by exact measure, beat fraction, staff clef, and diatonic pitch line.
   */
  private paintExtraNotes(extraNotes: ExtraNoteEvent[], keyFifths: number): void {
    this.removeExtraNotesLayer();
    if (extraNotes.length === 0) return;

    const svg = this.container.querySelector('svg');
    const measureList = this.osmd.GraphicSheet?.MeasureList as VexFlowMeasure[][] | undefined;
    if (!svg || !measureList || measureList.length === 0) return;

    const layer = document.createElementNS(SVG_NS, 'g');
    layer.setAttribute('class', 'psr-extra-notes-layer');
    layer.setAttribute('data-testid', 'extra-notes-overlay');
    layer.setAttribute('pointer-events', 'none');

    const placedPoints: Array<{ x: number; y: number }> = [];

    for (const ev of extraNotes) {
      const mIdx = Math.max(0, Math.min(measureList.length - 1, ev.measure_index));
      const staves = measureList[mIdx];
      if (!staves || staves.length === 0) continue;

      // Choose Treble (staff 0) for >= C4 (MIDI 60), Bass (staff 1) for < C4 when grand staff exists
      const staffIdx = staves.length >= 2 && ev.midi_pitch < 60 ? 1 : 0;
      const gMeasure = staves[staffIdx] as VexFlowMeasure | undefined;
      if (!gMeasure || typeof gMeasure.getVFStave !== 'function') continue;

      const vfStave = gMeasure.getVFStave();
      if (!vfStave) continue;

      const noteStartX = vfStave.getNoteStartX() + 6;
      const noteEndX = Math.max(noteStartX + 12, vfStave.getNoteEndX() - 8);

      const srcMeasure = gMeasure.parentSourceMeasure;
      const measureStartBeats = srcMeasure?.AbsoluteTimestamp
        ? srcMeasure.AbsoluteTimestamp.RealValue * 4
        : mIdx * 4;
      const measureDurBeats = srcMeasure?.Duration
        ? Math.max(0.5, srcMeasure.Duration.RealValue * 4)
        : 4;

      const beatFrac = Math.max(
        0.04,
        Math.min(0.95, (ev.beat_position - measureStartBeats) / measureDurBeats),
      );
      let cx = noteStartX + beatFrac * (noteEndX - noteStartX);

      const isBassClef = this.resolveIsBassClef(measureList, mIdx, staffIdx);
      const { line, accidental } = midiToStaffLine(ev.midi_pitch, isBassClef, keyFifths);
      const cy = vfStave.getYForLine(line);
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;

      // Slightly nudge horizontally if multiple unwanted strikes land right on top of each other
      for (const prev of placedPoints) {
        if (Math.abs(prev.x - cx) < 8 && Math.abs(prev.y - cy) < 6) {
          cx = Math.min(noteEndX, cx + 9);
        }
      }
      placedPoints.push({ x: cx, y: cy });

      // Draw crisp red ledger lines if the wrong note falls outside the 5 staff lines
      if (line >= 5) {
        for (let l = 5; l <= Math.floor(line); l += 1) {
          const ly = vfStave.getYForLine(l);
          const ledger = document.createElementNS(SVG_NS, 'line');
          ledger.setAttribute('x1', String(cx - 8));
          ledger.setAttribute('x2', String(cx + 8));
          ledger.setAttribute('y1', String(ly));
          ledger.setAttribute('y2', String(ly));
          ledger.setAttribute('stroke', '#dc2626');
          ledger.setAttribute('stroke-width', '1.25');
          ledger.setAttribute('stroke-opacity', '0.85');
          layer.appendChild(ledger);
        }
      } else if (line <= -1) {
        for (let l = -1; l >= Math.ceil(line); l -= 1) {
          const ly = vfStave.getYForLine(l);
          const ledger = document.createElementNS(SVG_NS, 'line');
          ledger.setAttribute('x1', String(cx - 8));
          ledger.setAttribute('x2', String(cx + 8));
          ledger.setAttribute('y1', String(ly));
          ledger.setAttribute('y2', String(ly));
          ledger.setAttribute('stroke', '#dc2626');
          ledger.setAttribute('stroke-width', '1.25');
          ledger.setAttribute('stroke-opacity', '0.85');
          layer.appendChild(ledger);
        }
      }

      // Draw optional sharp/flat glyph just left of the red dot for black-key wrong strikes
      if (accidental) {
        const accText = document.createElementNS(SVG_NS, 'text');
        accText.setAttribute('x', String(cx - 12));
        accText.setAttribute('y', String(cy + 4));
        accText.setAttribute('fill', '#b91c1c');
        accText.setAttribute('font-size', '12');
        accText.setAttribute('font-weight', '700');
        accText.textContent = accidental;
        layer.appendChild(accText);
      }

      // Crisp tilted red notehead dot
      const dot = document.createElementNS(SVG_NS, 'ellipse');
      dot.setAttribute('cx', String(cx));
      dot.setAttribute('cy', String(cy));
      dot.setAttribute('rx', '5.2');
      dot.setAttribute('ry', '3.8');
      dot.setAttribute('transform', `rotate(-18 ${cx} ${cy})`);
      dot.setAttribute('fill', '#dc2626');
      dot.setAttribute('fill-opacity', '0.86');
      dot.setAttribute('stroke', '#7f1d1d');
      dot.setAttribute('stroke-width', '1.1');
      dot.setAttribute('data-testid', 'extra-note-dot');
      dot.setAttribute('data-extra-midi', String(ev.midi_pitch));
      layer.appendChild(dot);
    }

    if (layer.childElementCount > 0) {
      svg.appendChild(layer);
    }
  }
}

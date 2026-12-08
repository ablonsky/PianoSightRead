export interface ExpectedNote {
  note_id: string;
  measure_index: number;
  staff: 1 | 2;
  midi_pitch: number;
  onset_beats: number;
  duration_beats: number;
  is_tied_continuation: boolean;
  skill_tags: string[];
}

export interface ExcerptSummary {
  excerptId: string;
  workId: string;
  title: string;
  composer: string;
  source: string;
  sourceLicense: string;
  era: string | null;
  measureStart: number;
  measureEnd: number;
  measureCount: number;
  isFullWork: boolean;
  keyFifths: number;
  mode: string;
  timeSigNum: number;
  timeSigDen: number;
  suggestedBpm: number;
  noteCount: number;
  difficultyRating: number;
  gradeBand: number;
  skillTags: string[];
}

export interface ExcerptDetail extends ExcerptSummary {
  mxlBlob: Uint8Array;
  scoreEvents: ExpectedNote[];
}

export interface CorpusRepo {
  getSchemaVersion(): Promise<number>;
  listExcerpts(): Promise<ExcerptSummary[]>;
  getExcerpt(excerptId: string): Promise<ExcerptDetail | null>;
  close(): void;
}

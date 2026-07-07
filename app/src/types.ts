// Data model per SPEC.md §5. Keep this file the single source of truth for
// the IndexedDB record shapes.

export interface AnswerKeyEntry {
  question: number;
  answer: string; // "A".."E"
  marks: number;
}

export interface AnswerSet {
  id: string;
  name: string;
  createdAt: number;
  questionCount: number;
  optionsPerQuestion: number;
  key: AnswerKeyEntry[];
}

export interface ExtractionAnswer {
  question: number;
  answer: string | null;
  flagged: boolean;
}

export type HeaderSource = "docling" | "trocr" | "manual";

export interface Extraction {
  name: string;
  date: string;
  assignment: string;
  headerSource: HeaderSource;
  answers: ExtractionAnswer[];
  inkFractions?: number[][]; // per-question option ink fractions, for debugging/threshold tuning
  rawDocTags?: string; // legacy Granite field, kept optional so old records/tests still type-check
}

// Human edits overlay on top of `extraction`. Never mutate extraction itself;
// merge corrections on top when reading (see grade.ts / Review screen).
export type Corrections = Partial<Extraction>;

export type SheetStatus = "queued" | "processing" | "done" | "error";

export interface Sheet {
  id: string;
  setId: string;
  imageBlob: Blob;
  uploadedAt: number;
  status: SheetStatus;
  extraction?: Extraction;
  corrections?: Corrections;
  error?: string; // set when status === "error"
}

// Recognition pipeline entry point (SPEC.md §4). Not implemented yet — M0
// (the feasibility spike) gates the real Granite-Docling/TrOCR implementation.
// This stub keeps the app shell wired up end-to-end (queue -> error state)
// without pulling in @huggingface/transformers.
import type { AnswerSet, Extraction } from "./types";

export async function processSheet(
  image: Blob,
  set: AnswerSet,
  onProgress: (msg: string) => void,
): Promise<Extraction> {
  void image;
  void set;
  onProgress("pipeline not implemented — M0 pending");
  throw new Error("pipeline not implemented — M0 pending");
}

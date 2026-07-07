// Minimal CSV helpers: parsing the answer-key upload and building export CSVs.
import type { AnswerKeyEntry } from "./types";

export function escapeCsvField(value: string | number): string {
  const s = String(value);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsvRow(fields: (string | number)[]): string {
  return fields.map(escapeCsvField).join(",");
}

export function toCsv(rows: (string | number)[][]): string {
  return rows.map(toCsvRow).join("\r\n") + "\r\n";
}

/** Parses "question,answer,marks" rows. Header row optional; marks default 1. */
export function parseKeyCSV(text: string): AnswerKeyEntry[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const entries: AnswerKeyEntry[] = [];
  for (const line of lines) {
    const fields = line.split(",").map((f) => f.trim());
    const [rawQ, rawA, rawM] = fields;
    const question = Number(rawQ);
    if (!Number.isFinite(question)) continue; // skip header row
    const answer = (rawA ?? "").toUpperCase();
    const marks = rawM && rawM.length > 0 ? Number(rawM) : 1;
    entries.push({ question, answer, marks: Number.isFinite(marks) ? marks : 1 });
  }
  return entries.sort((a, b) => a.question - b.question);
}

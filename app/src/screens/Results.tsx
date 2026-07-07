import { useEffect, useState } from "preact/hooks";
import { zipSync, strToU8 } from "fflate";
import { db } from "../db";
import { gradeSheet } from "../grade";
import { toCsv } from "../csv";
import { useAnswerSets } from "../useAnswerSets";
import type { AnswerSet, Sheet } from "../types";

function SetPicker() {
  const { sets } = useAnswerSets();
  if (sets.length === 0) {
    return <p class="muted">No answer sets yet. Create one on the Sets screen first.</p>;
  }
  return (
    <div class="card">
      <label>
        Answer set
        <select onChange={(e) => (location.hash = `#/results/${e.currentTarget.value}`)}>
          <option value="">Choose a set&hellip;</option>
          {sets.map((s) => (
            <option value={s.id}>{s.name}</option>
          ))}
        </select>
      </label>
    </div>
  );
}

function sanitize(name: string): string {
  const s = name.trim().replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "");
  return s || "unnamed";
}

function effectiveField(sheet: Sheet, key: "name" | "date" | "assignment"): string {
  return sheet.corrections?.[key] ?? sheet.extraction?.[key] ?? "";
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function buildSummaryCsv(set: AnswerSet, sheets: Sheet[]): string {
  const header = [
    "name",
    "date",
    "assignment",
    "score",
    "total",
    "percent",
    ...set.key.map((k) => `Q${k.question}`),
  ];
  const rows = sheets.map((sheet) => {
    const result = gradeSheet(set, sheet.extraction!, sheet.corrections);
    return [
      effectiveField(sheet, "name"),
      effectiveField(sheet, "date"),
      effectiveField(sheet, "assignment"),
      result.score,
      result.total,
      result.percent.toFixed(1),
      ...result.perQuestion.map((q) => q.answer ?? ""),
    ];
  });
  return toCsv([header, ...rows]);
}

function buildKeyCsv(set: AnswerSet): string {
  return toCsv([
    ["question", "answer", "marks"],
    ...set.key.map((k) => [k.question, k.answer, k.marks]),
  ]);
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function Results({ setId }: { setId?: string }) {
  const [set, setSet] = useState<AnswerSet | null>(null);
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!setId) return;
    db.getAnswerSet(setId).then((s) => setSet(s ?? null));
    db.listSheetsBySet(setId).then((s) =>
      setSheets(s.filter((x) => x.status === "done" && x.extraction)),
    );
  }, [setId]);

  const exportCsv = () => {
    if (!set) return;
    const csv = buildSummaryCsv(set, sheets);
    downloadBlob(new Blob([csv], { type: "text/csv" }), `summary-${sanitize(set.name)}-${todayStr()}.csv`);
  };

  const exportZip = async () => {
    if (!set) return;
    setExporting(true);
    try {
      const files: Record<string, Uint8Array> = {};
      files["summary.csv"] = strToU8(buildSummaryCsv(set, sheets));
      files["key.csv"] = strToU8(buildKeyCsv(set));
      for (const sheet of sheets) {
        const dir = `students/${sanitize(effectiveField(sheet, "name"))}-${sheet.id}`;
        const buf = new Uint8Array(await sheet.imageBlob.arrayBuffer());
        files[`${dir}/sheet.jpg`] = buf;
        const grade = gradeSheet(set, sheet.extraction!, sheet.corrections);
        files[`${dir}/result.json`] = strToU8(
          JSON.stringify(
            { extraction: sheet.extraction, corrections: sheet.corrections ?? null, grade },
            null,
            2,
          ),
        );
      }
      const zipped = zipSync(files);
      downloadBlob(
        new Blob([zipped], { type: "application/zip" }),
        `results-${sanitize(set.name)}-${todayStr()}.zip`,
      );
    } finally {
      setExporting(false);
    }
  };

  if (!setId) return <SetPicker />;
  if (!set) return <p class="muted">Loading&hellip;</p>;

  return (
    <div class="screen">
      <h1>Results &mdash; {set.name}</h1>
      <div class="toolbar">
        <button onClick={exportZip} disabled={exporting || sheets.length === 0}>
          Export ZIP
        </button>
        <button onClick={exportCsv} disabled={sheets.length === 0}>
          Export summary CSV
        </button>
      </div>
      <div class="table-scroll">
        <table class="results-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Date</th>
              <th>Score</th>
              <th>%</th>
              {set.key.map((k) => (
                <th>Q{k.question}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheets.map((sheet) => {
              const result = gradeSheet(set, sheet.extraction!, sheet.corrections);
              return (
                <tr key={sheet.id}>
                  <td>
                    <a href={`#/review/${setId}/${sheet.id}`}>{effectiveField(sheet, "name") || "(unnamed)"}</a>
                  </td>
                  <td>{effectiveField(sheet, "date")}</td>
                  <td>
                    {result.score}/{result.total}
                  </td>
                  <td>{result.percent.toFixed(1)}%</td>
                  {result.perQuestion.map((q) => (
                    <td class={q.correct ? "tick" : "cross"}>{q.correct ? "✓" : "✗"}</td>
                  ))}
                </tr>
              );
            })}
            {sheets.length === 0 && (
              <tr>
                <td colSpan={4 + set.key.length} class="muted">
                  No finished sheets yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

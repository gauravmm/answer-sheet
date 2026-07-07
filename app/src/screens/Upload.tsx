import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import { db } from "../db";
import { processSheet } from "../pipeline";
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
        <select onChange={(e) => (location.hash = `#/upload/${e.currentTarget.value}`)}>
          <option value="">Choose a set&hellip;</option>
          {sets.map((s) => (
            <option value={s.id}>{s.name}</option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function Upload({ setId }: { setId?: string }) {
  const [set, setSet] = useState<AnswerSet | null>(null);
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState<Record<string, string>>({});
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const reloadSheets = async (id: string) => {
    const s = await db.listSheetsBySet(id);
    s.sort((a, b) => b.uploadedAt - a.uploadedAt);
    setSheets(s);
  };

  useEffect(() => {
    if (!setId) {
      setSet(null);
      return;
    }
    db.getAnswerSet(setId).then((s) => setSet(s ?? null));
    reloadSheets(setId);
  }, [setId]);

  const addFiles = async (files: FileList | File[]) => {
    if (!setId) return;
    const list = Array.from(files).filter((f) => /^image\/(jpeg|png)$/.test(f.type));
    for (const file of list) {
      const sheet: Sheet = {
        id: crypto.randomUUID(),
        setId,
        imageBlob: file,
        uploadedAt: Date.now(),
        status: "queued",
      };
      await db.putSheet(sheet);
    }
    await reloadSheets(setId);
  };

  const onDrop = (e: JSX.TargetedDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer?.files) addFiles(e.dataTransfer.files);
  };

  const onPick = (e: JSX.TargetedEvent<HTMLInputElement>) => {
    if (e.currentTarget.files) addFiles(e.currentTarget.files);
    e.currentTarget.value = "";
  };

  const runQueue = async () => {
    if (!set || !setId) return;
    setProcessing(true);
    let queued = sheets.filter((s) => s.status === "queued");
    for (const sheet of queued) {
      sheet.status = "processing";
      await db.putSheet(sheet);
      await reloadSheets(setId);
      try {
        const extraction = await processSheet(sheet.imageBlob, set, (msg) =>
          setProgress((p) => ({ ...p, [sheet.id]: msg })),
        );
        sheet.status = "done";
        sheet.extraction = extraction;
        sheet.error = undefined;
      } catch (err) {
        sheet.status = "error";
        sheet.error = err instanceof Error ? err.message : String(err);
      }
      await db.putSheet(sheet);
      await reloadSheets(setId);
    }
    setProcessing(false);
  };

  const removeSheet = async (id: string) => {
    await db.deleteSheet(id);
    if (setId) await reloadSheets(setId);
  };

  if (!setId || !set) return <SetPicker />;

  const queuedCount = sheets.filter((s) => s.status === "queued").length;

  return (
    <div class="screen">
      <h1>Upload &amp; process &mdash; {set.name}</h1>

      <div
        class={`dropzone ${dragOver ? "dragover" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        onClick={() => fileInputRef.current?.click()}
      >
        Drag &amp; drop JPEG/PNG scans here, or click to choose files.
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png"
          multiple
          onChange={onPick}
          style={{ display: "none" }}
        />
      </div>

      <div class="toolbar">
        <button onClick={runQueue} disabled={processing || queuedCount === 0}>
          {processing ? "Processing&hellip;" : `Process ${queuedCount} queued sheet(s)`}
        </button>
      </div>

      <table class="sheet-table">
        <thead>
          <tr>
            <th>Uploaded</th>
            <th>Status</th>
            <th>Detail</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {sheets.map((sheet) => (
            <tr key={sheet.id}>
              <td>{new Date(sheet.uploadedAt).toLocaleString()}</td>
              <td>
                <span class={`status status-${sheet.status}`}>{sheet.status}</span>
              </td>
              <td>
                {sheet.status === "error" && <span class="error-text">{sheet.error}</span>}
                {sheet.status === "processing" && (progress[sheet.id] ?? "")}
                {sheet.status === "done" && (
                  <a href={`#/review/${setId}/${sheet.id}`}>Review</a>
                )}
              </td>
              <td>
                <button class="danger" onClick={() => removeSheet(sheet.id)}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
          {sheets.length === 0 && (
            <tr>
              <td colSpan={4} class="muted">
                No sheets uploaded yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

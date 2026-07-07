import { useEffect, useMemo, useState } from "preact/hooks";
import { db } from "../db";
import { useAnswerSets } from "../useAnswerSets";
import type { AnswerSet, Corrections, ExtractionAnswer, Sheet } from "../types";

function letters(n: number): string[] {
  return Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i));
}

function SetPicker() {
  const { sets } = useAnswerSets();
  if (sets.length === 0) {
    return <p class="muted">No answer sets yet. Create one on the Sets screen first.</p>;
  }
  return (
    <div class="card">
      <label>
        Answer set
        <select onChange={(e) => (location.hash = `#/review/${e.currentTarget.value}`)}>
          <option value="">Choose a set&hellip;</option>
          {sets.map((s) => (
            <option value={s.id}>{s.name}</option>
          ))}
        </select>
      </label>
    </div>
  );
}

function SheetPicker({ setId }: { setId: string }) {
  const [sheets, setSheets] = useState<Sheet[]>([]);
  useEffect(() => {
    db.listSheetsBySet(setId).then((s) => {
      s.sort((a, b) => b.uploadedAt - a.uploadedAt);
      setSheets(s);
    });
  }, [setId]);
  return (
    <div class="card">
      <label>
        Sheet
        <select onChange={(e) => (location.hash = `#/review/${setId}/${e.currentTarget.value}`)}>
          <option value="">Choose a sheet&hellip;</option>
          {sheets.map((s) => (
            <option value={s.id}>
              {new Date(s.uploadedAt).toLocaleString()} &mdash; {s.status}
            </option>
          ))}
        </select>
      </label>
      {sheets.length === 0 && <p class="muted">No sheets uploaded for this set yet.</p>}
    </div>
  );
}

export function Review({ setId, sheetId }: { setId?: string; sheetId?: string }) {
  const [set, setSet] = useState<AnswerSet | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [corrections, setCorrections] = useState<Corrections>({});
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [selected, setSelected] = useState(1);

  useEffect(() => {
    if (!setId) return;
    db.getAnswerSet(setId).then((s) => setSet(s ?? null));
  }, [setId]);

  useEffect(() => {
    if (!sheetId) {
      setSheet(null);
      return;
    }
    db.getSheet(sheetId).then((s) => {
      setSheet(s ?? null);
      setCorrections(s?.corrections ?? {});
    });
  }, [sheetId]);

  useEffect(() => {
    if (!sheet) {
      setImgUrl(null);
      return;
    }
    const url = URL.createObjectURL(sheet.imageBlob);
    setImgUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [sheet]);

  const effectiveAnswers: ExtractionAnswer[] = useMemo(() => {
    if (!sheet?.extraction) return [];
    return corrections.answers ?? sheet.extraction.answers;
  }, [sheet, corrections]);

  const save = async (next: Corrections) => {
    if (!sheet) return;
    const updated: Sheet = { ...sheet, corrections: next };
    setSheet(updated);
    setCorrections(next);
    await db.putSheet(updated);
  };

  const setQuestionAnswer = (question: number, answer: string | null) => {
    if (!sheet?.extraction) return;
    const base = corrections.answers ?? sheet.extraction.answers;
    const next = base.map((a) =>
      a.question === question ? { ...a, answer, flagged: false } : a,
    );
    save({ ...corrections, answers: next });
  };

  const cycleAnswer = (question: number) => {
    if (!set) return;
    const opts = [...letters(set.optionsPerQuestion), null];
    const current = effectiveAnswers.find((a) => a.question === question)?.answer ?? null;
    const idx = opts.indexOf(current);
    const next = opts[(idx + 1) % opts.length];
    setQuestionAnswer(question, next);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!set) return;
    if (["ArrowUp", "ArrowLeft"].includes(e.key)) {
      e.preventDefault();
      setSelected((q) => Math.max(1, q - 1));
    } else if (["ArrowDown", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      setSelected((q) => Math.min(set.questionCount, q + 1));
    } else if (/^[a-eA-E]$/.test(e.key)) {
      const letter = e.key.toUpperCase();
      if (letters(set.optionsPerQuestion).includes(letter)) {
        setQuestionAnswer(selected, letter);
      }
    } else if (e.key === "Backspace" || e.key === "Delete" || e.key === " ") {
      e.preventDefault();
      setQuestionAnswer(selected, null);
    }
  };

  const field = (key: "name" | "date" | "assignment", label: string) => {
    const value = (corrections[key] ?? sheet?.extraction?.[key] ?? "") as string;
    return (
      <label>
        {label}
        <input
          value={value}
          onInput={(e) =>
            save({ ...corrections, [key]: e.currentTarget.value, headerSource: "manual" })
          }
        />
      </label>
    );
  };

  if (!setId) return <SetPicker />;
  if (!sheetId) return <SheetPicker setId={setId} />;
  if (!set || !sheet) return <p class="muted">Loading&hellip;</p>;
  if (!sheet.extraction) {
    return (
      <div class="screen">
        <p class="muted">
          This sheet has no extraction yet (status: {sheet.status}
          {sheet.error ? ` — ${sheet.error}` : ""}). Process it from the Upload screen first.
        </p>
      </div>
    );
  }

  return (
    <div class="screen review" onKeyDown={onKeyDown} tabIndex={0}>
      <h1>Review &mdash; {set.name}</h1>
      <div class="review-grid">
        <div class="review-image">
          {imgUrl && <img src={imgUrl} alt="Scanned sheet" />}
        </div>
        <div class="review-panel">
          <div class="card header-fields">
            {field("name", "Name")}
            {field("date", "Date")}
            {field("assignment", "Assignment")}
            <div class="muted">
              Header source: {corrections.headerSource ?? sheet.extraction.headerSource}
            </div>
          </div>

          <p class="muted">
            Click a question to cycle its answer. Or select a question and use arrow keys to
            move, letter keys (A&ndash;E) to set, Backspace/Space to clear.
          </p>

          <div class="answer-grid">
            {Array.from({ length: set.questionCount }, (_, i) => i + 1).map((q) => {
              const a = effectiveAnswers.find((x) => x.question === q);
              const flagged = a?.flagged ?? false;
              return (
                <button
                  key={q}
                  class={`answer-cell ${flagged ? "flagged" : ""} ${
                    selected === q ? "selected" : ""
                  }`}
                  onClick={() => {
                    setSelected(q);
                    cycleAnswer(q);
                  }}
                >
                  <span class="q-num">{q}</span>
                  <span class="q-answer">{a?.answer ?? "—"}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

import { useState } from "preact/hooks";
import type { JSX } from "preact";
import { db } from "../db";
import { useAnswerSets } from "../useAnswerSets";
import { parseKeyCSV } from "../csv";
import type { AnswerKeyEntry, AnswerSet } from "../types";

function letters(n: number): string[] {
  return Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i));
}

function defaultKey(questionCount: number): AnswerKeyEntry[] {
  return Array.from({ length: questionCount }, (_, i) => ({
    question: i + 1,
    answer: "A",
    marks: 1,
  }));
}

function KeyEditor({ set, onSaved }: { set: AnswerSet; onSaved: () => void }) {
  const [key, setKey] = useState<AnswerKeyEntry[]>(set.key);
  const opts = letters(set.optionsPerQuestion);

  const setAnswer = (q: number, answer: string) => {
    setKey((k) => k.map((e) => (e.question === q ? { ...e, answer } : e)));
  };
  const setMarks = (q: number, marks: number) => {
    setKey((k) => k.map((e) => (e.question === q ? { ...e, marks } : e)));
  };

  const save = async () => {
    await db.putAnswerSet({ ...set, key });
    onSaved();
  };

  const onCsvFile = async (e: JSX.TargetedEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseKeyCSV(text);
    if (parsed.length > 0) setKey(parsed);
    e.currentTarget.value = "";
  };

  return (
    <div class="key-editor">
      <label class="file-input">
        Upload CSV (question,answer,marks)
        <input type="file" accept=".csv,text/csv" onChange={onCsvFile} />
      </label>
      <table class="key-table">
        <thead>
          <tr>
            <th>Q</th>
            <th>Answer</th>
            <th>Marks</th>
          </tr>
        </thead>
        <tbody>
          {key.map((entry) => (
            <tr key={entry.question}>
              <td>{entry.question}</td>
              <td>
                <select
                  value={entry.answer}
                  onChange={(e) => setAnswer(entry.question, e.currentTarget.value)}
                >
                  {opts.map((o) => (
                    <option value={o}>{o}</option>
                  ))}
                </select>
              </td>
              <td>
                <input
                  type="number"
                  min={0}
                  value={entry.marks}
                  onInput={(e) => setMarks(entry.question, Number(e.currentTarget.value))}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button onClick={save}>Save key</button>
    </div>
  );
}

export function Sets() {
  const { sets, reload } = useAnswerSets();
  const [name, setName] = useState("");
  const [questionCount, setQuestionCount] = useState(48);
  const [optionsPerQuestion, setOptionsPerQuestion] = useState(4);
  const [editingKeyFor, setEditingKeyFor] = useState<string | null>(null);

  const create = async (e: Event) => {
    e.preventDefault();
    if (!name.trim()) return;
    const clampedOptions = Math.min(5, Math.max(2, optionsPerQuestion));
    const set: AnswerSet = {
      id: crypto.randomUUID(),
      name: name.trim(),
      createdAt: Date.now(),
      questionCount,
      optionsPerQuestion: clampedOptions,
      key: defaultKey(questionCount),
    };
    await db.putAnswerSet(set);
    setName("");
    setQuestionCount(48);
    setOptionsPerQuestion(4);
    reload();
  };

  const remove = async (id: string) => {
    if (!confirm("Delete this answer set and all its uploaded sheets?")) return;
    await db.deleteSheetsBySet(id);
    await db.deleteAnswerSet(id);
    reload();
  };

  return (
    <div class="screen">
      <h1>Answer sets</h1>

      <form class="card" onSubmit={create}>
        <h2>New answer set</h2>
        <label>
          Assignment name
          <input value={name} onInput={(e) => setName(e.currentTarget.value)} required />
        </label>
        <label>
          Question count
          <input
            type="number"
            min={1}
            value={questionCount}
            onInput={(e) => setQuestionCount(Number(e.currentTarget.value))}
          />
        </label>
        <label>
          Options per question (max 5)
          <input
            type="number"
            min={2}
            max={5}
            value={optionsPerQuestion}
            onInput={(e) => setOptionsPerQuestion(Number(e.currentTarget.value))}
          />
        </label>
        <button type="submit">Create</button>
      </form>

      <ul class="set-list">
        {sets.map((set) => (
          <li key={set.id} class="card">
            <div class="set-row">
              <div>
                <strong>{set.name}</strong>
                <div class="muted">
                  {set.questionCount} questions &middot; {set.optionsPerQuestion} options &middot;{" "}
                  {new Date(set.createdAt).toLocaleDateString()}
                </div>
              </div>
              <div class="set-actions">
                <a href={`#/upload/${set.id}`}>Upload</a>
                <a href={`#/review/${set.id}`}>Review</a>
                <a href={`#/results/${set.id}`}>Results</a>
                <button
                  onClick={() =>
                    setEditingKeyFor(editingKeyFor === set.id ? null : set.id)
                  }
                >
                  {editingKeyFor === set.id ? "Close key" : "Edit key"}
                </button>
                <a href={`${import.meta.env.BASE_URL}answersheet.pdf`} target="_blank" rel="noreferrer">
                  Download blank sheet (PDF)
                </a>
                <button class="danger" onClick={() => remove(set.id)}>
                  Delete
                </button>
              </div>
            </div>
            {editingKeyFor === set.id && (
              <KeyEditor set={set} onSaved={() => { reload(); setEditingKeyFor(null); }} />
            )}
          </li>
        ))}
        {sets.length === 0 && <p class="muted">No answer sets yet — create one above.</p>}
      </ul>

      <p class="muted">
        Note: the blank-sheet PDF link points at <code>answersheet.pdf</code> in the
        deployed site root. It is not present yet — pre-rendered PDFs from{" "}
        <code>sheet/answersheet.typ</code> will be copied into <code>app/public/</code>{" "}
        once M1 lands.
      </p>
    </div>
  );
}

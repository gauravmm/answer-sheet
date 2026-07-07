// Plain-node self-check for grade.ts. Run with: node src/grade.test.ts
// (Node ≥23.6 runs .ts files directly via type stripping — no test runner needed.)
import assert from "node:assert/strict";
import { gradeSheet } from "./grade.ts";
import type { AnswerSet, Extraction } from "./types.ts";

const set: AnswerSet = {
  id: "set1",
  name: "Quiz 1",
  createdAt: 0,
  questionCount: 4,
  optionsPerQuestion: 4,
  key: [
    { question: 1, answer: "A", marks: 1 },
    { question: 2, answer: "B", marks: 2 },
    { question: 3, answer: "C", marks: 1 },
    { question: 4, answer: "D", marks: 1 },
  ],
};

// 1. Correct answers score full marks.
{
  const extraction: Extraction = {
    name: "Ada",
    date: "2026-07-07",
    assignment: "Quiz 1",
    headerSource: "manual",
    rawDocTags: "",
    answers: [
      { question: 1, answer: "A", flagged: false },
      { question: 2, answer: "B", flagged: false },
      { question: 3, answer: "X", flagged: false }, // wrong
      { question: 4, answer: null, flagged: false }, // unanswered
    ],
  };
  const result = gradeSheet(set, extraction);
  assert.equal(result.score, 3); // 1 + 2 + 0 + 0
  assert.equal(result.total, 5);
  assert.equal(result.percent, 60);
  assert.equal(result.perQuestion[0].correct, true);
  assert.equal(result.perQuestion[2].correct, false);
  assert.equal(result.perQuestion[3].answer, null);
}

// 2. Flagged-unresolved questions score 0 even if the raw answer matches the key.
{
  const extraction: Extraction = {
    name: "Bob",
    date: "2026-07-07",
    assignment: "Quiz 1",
    headerSource: "docling",
    rawDocTags: "",
    answers: [
      { question: 1, answer: "A", flagged: true }, // flagged: must not count
      { question: 2, answer: "B", flagged: false },
      { question: 3, answer: "C", flagged: false },
      { question: 4, answer: "D", flagged: false },
    ],
  };
  const result = gradeSheet(set, extraction);
  assert.equal(result.score, 4); // 0 + 2 + 1 + 1
  assert.equal(result.perQuestion[0].correct, false);
}

// 3. Corrections overlay wins over extraction and can resolve a flag.
{
  const extraction: Extraction = {
    name: "Cy",
    date: "2026-07-07",
    assignment: "Quiz 1",
    headerSource: "docling",
    rawDocTags: "",
    answers: [
      { question: 1, answer: "A", flagged: true },
      { question: 2, answer: "B", flagged: false },
      { question: 3, answer: "C", flagged: false },
      { question: 4, answer: "D", flagged: false },
    ],
  };
  const corrected = [...extraction.answers];
  corrected[0] = { question: 1, answer: "A", flagged: false }; // human confirms it
  const result = gradeSheet(set, extraction, { answers: corrected });
  assert.equal(result.score, 5); // full marks now
  assert.equal(result.perQuestion[0].correct, true);
  // original extraction object must be untouched
  assert.equal(extraction.answers[0].flagged, true);
}

// 4. A key question missing from the extraction entirely scores 0, not a crash.
{
  const extraction: Extraction = {
    name: "Di",
    date: "2026-07-07",
    assignment: "Quiz 1",
    headerSource: "manual",
    rawDocTags: "",
    answers: [{ question: 1, answer: "A", flagged: false }],
  };
  const result = gradeSheet(set, extraction);
  assert.equal(result.score, 1);
  assert.equal(result.perQuestion.length, 4);
}

console.log("grade.test.ts: all checks passed");

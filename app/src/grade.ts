// Grading logic per SPEC.md §7.
import type { AnswerSet, Corrections, Extraction, ExtractionAnswer } from "./types";

export interface QuestionResult {
  question: number;
  awarded: number;
  possible: number;
  correct: boolean;
  answer: string | null;
}

export interface GradeResult {
  score: number;
  total: number;
  percent: number;
  perQuestion: QuestionResult[];
}

/** corrections overlays extraction; never mutates either input. */
function effectiveAnswers(
  extraction: Extraction,
  corrections?: Corrections,
): Map<number, ExtractionAnswer> {
  const answers = corrections?.answers ?? extraction.answers;
  const map = new Map<number, ExtractionAnswer>();
  for (const a of answers) map.set(a.question, a);
  return map;
}

/**
 * Score = sum of marks over questions where the corrected-or-extracted
 * answer equals the key. Unanswered or unresolved-flagged questions score 0.
 */
export function gradeSheet(
  set: AnswerSet,
  extraction: Extraction,
  corrections?: Corrections,
): GradeResult {
  const answers = effectiveAnswers(extraction, corrections);
  const perQuestion: QuestionResult[] = [];
  let score = 0;
  let total = 0;

  for (const keyEntry of set.key) {
    total += keyEntry.marks;
    const a = answers.get(keyEntry.question);
    const correct = !!a && !a.flagged && a.answer !== null && a.answer === keyEntry.answer;
    const awarded = correct ? keyEntry.marks : 0;
    score += awarded;
    perQuestion.push({
      question: keyEntry.question,
      awarded,
      possible: keyEntry.marks,
      correct,
      answer: a?.answer ?? null,
    });
  }

  const percent = total > 0 ? (score / total) * 100 : 0;
  return { score, total, percent, perQuestion };
}

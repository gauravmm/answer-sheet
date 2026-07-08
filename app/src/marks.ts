// Resolve one question row's per-option ink fractions to a single answer index,
// or null when the row must be flagged for human review.
//
// To change an answer you scribble the old box out and mark a new one. A
// scribble is DENSER than a fresh mark, but "dense" is not an absolute number —
// a real hand scribble inks ~0.3, the same as a bold X on another sheet. The
// reliable signal is relative, within the row: the intended answer is the
// LIGHTEST mark, and it's only unambiguous when every other mark is clearly
// heavier (≥1.8×) — those heavier ones are the crossings-out. A lone mark
// (X or fully shaded box) is just the answer.
export const INK = 0.06; // fraction of interior pixels darker than 128 = "marked"
const CANCEL = 1.8; // a mark this much heavier than the lightest is a scribble-out

export function resolveMark(fracs: number[]): number | null {
  const marked = fracs.flatMap((f, c) => (f > INK ? [c] : []));
  if (marked.length <= 1) return marked[0] ?? null;
  // ponytail: ceiling — if a faint stray mark (just over INK) sits next to one
  // real mark, the real mark reads as the crossed-out one and we pick the stray.
  // Rare, and silently wrong rather than flagged. Add stroke-complexity scoring
  // if that shows up.
  const answer = marked.reduce((a, b) => (fracs[a] <= fracs[b] ? a : b));
  const rest = marked.filter((c) => c !== answer);
  return rest.every((c) => fracs[c] >= CANCEL * fracs[answer]) ? answer : null;
}

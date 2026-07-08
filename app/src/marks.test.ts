// Plain-node self-check for marks.ts. Run with: node src/marks.test.ts
import assert from "node:assert/strict";
import { resolveMark } from "./marks.ts";

assert.equal(resolveMark([0, 0.31, 0, 0]), 1); // single X
assert.equal(resolveMark([0, 0, 0, 1]), 3); // single solid fill = valid shaded answer
assert.equal(resolveMark([0, 1, 0.31, 0]), 2); // scribble B cancelled, X in C is the answer
assert.equal(resolveMark([0.3, 0, 0.1, 0, 0]), 2); // real photo row 4: scribble A (0.3), X in C (0.1)
assert.equal(resolveMark([0.28, 0.3, 0, 0]), null); // two comparable X marks -> flag
assert.equal(resolveMark([0, 0, 0, 0]), null); // blank row -> flag
assert.equal(resolveMark([1, 0, 0, 1]), null); // scribble + shaded re-answer, ambiguous -> flag
console.log("marks.test.ts ok");

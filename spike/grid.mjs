// End-to-end classical pipeline spike: deskew -> find ruling grid -> slice cells ->
// TrOCR -> answers. Scores against ground truth. Usage: node grid.mjs <photo> <marks.json>
import sharp from "sharp";
import { pipeline } from "@huggingface/transformers";
import { readFileSync } from "node:fs";

const [src, marksFile] = process.argv.slice(2);

// --- deskew: try angles, keep the one with the sharpest horizontal-ruling profile
const gray = await sharp(src).greyscale().resize(1000).raw().toBuffer({ resolveWithObject: true });
const profileVariance = (data, W, H) => {
  let sum = 0, sq = 0;
  for (let y = 0; y < H; y++) {
    let dark = 0;
    for (let x = 0; x < W; x++) if (data[y * W + x] < 180) dark++;
    sum += dark; sq += dark * dark;
  }
  return sq / H - (sum / H) ** 2;
};
let best = { angle: 0, v: -1 };
for (let a = -6; a <= 6; a += 0.25) {
  const r = await sharp(gray.data, { raw: gray.info }).rotate(a, { background: "white" })
    .raw().toBuffer({ resolveWithObject: true });
  const v = profileVariance(r.data, r.info.width, r.info.height);
  if (v > best.v) best = { angle: a, v };
}
console.log(`deskew: ${best.angle}°`);

// --- work on the deskewed full-res image, binarized profile
const page = await sharp(src).rotate(best.angle, { background: "white" })
  .greyscale().normalise().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = page.info;
const px = (x, y) => page.data[y * W + x];

// The 7mm answer boxes have bold black edges; each box row/column shows up in the
// ink profile as a line PAIR separated by the box size. Detect lines, then pairs.
const inkLines = (profile) => {
  const sorted = [...profile].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const thresh = median + (sorted.at(-1) - median) * 0.3;
  const out = [];
  profile.forEach((v, i) => {
    if (v <= thresh) return;
    if (out.length && i - out.at(-1).end <= 3) out.at(-1).end = i;
    else out.push({ start: i, end: i });
  });
  return out.map((c) => Math.round((c.start + c.end) / 2));
};
// box size = the dominant gap between consecutive lines. Cluster gaps (±3px) and
// take the biggest cluster; on a near-tie prefer the LARGER gap — boxes are always
// wider than the slivers between them.
const boxPairs = (lines) => {
  const gaps = lines.slice(1).map((x, i) => x - lines[i]).sort((a, b) => a - b);
  const clusters = [];
  for (const g of gaps) {
    if (clusters.length && g - clusters.at(-1).at(-1) <= 3) clusters.at(-1).push(g);
    else clusters.push([g]);
  }
  const maxN = Math.max(...clusters.map((c) => c.length));
  const winner = clusters.filter((c) => c.length >= maxN * 0.8).at(-1);
  const boxSize = winner[Math.floor(winner.length / 2)];
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const g = lines[i + 1] - lines[i];
    if (Math.abs(g - boxSize) <= Math.max(3, boxSize * 0.2)) { pairs.push([lines[i], lines[i + 1]]); i++; }
  }
  return pairs;
};

const rowProfile = Array.from({ length: H }, (_, y) => {
  let s = 0; for (let x = 0; x < W; x++) s += 255 - px(x, y);
  return s / W;
});
// keep the longest evenly-pitched run of row pairs — header field boxes are box-height
// too but sit at a different pitch, so they fall off the chain
const uniformChain = (pairs) => {
  const ctr = pairs.map(([a, b]) => (a + b) / 2);
  let best = [0, 0];
  for (let i = 0; i + 1 < pairs.length; i++) {
    const gap0 = ctr[i + 1] - ctr[i];
    let j = i + 1;
    while (j + 1 < pairs.length && Math.abs(ctr[j + 1] - ctr[j] - gap0) < gap0 * 0.25) j++;
    if (j - i > best[1] - best[0]) best = [i, j];
  }
  return pairs.slice(best[0], best[1] + 1);
};
const rowPairs = uniformChain(boxPairs(inkLines(rowProfile)));
if (rowPairs.length < 4) { console.error(`only ${rowPairs.length} box rows — abort`); process.exit(1); }
const bandTop = rowPairs[0][0], bandBottom = rowPairs.at(-1)[1];
console.log(`${rowPairs.length} box rows, band ${bandTop}..${bandBottom}`);

// vertical box pairs within the band, clustered into tables by pitch jumps
const colProfile = Array.from({ length: W }, (_, x) => {
  let s = 0; for (let y = bandTop; y < bandBottom; y++) s += 255 - px(x, y);
  return s / (bandBottom - bandTop);
});
const colPairs = boxPairs(inkLines(colProfile));
const centers = colPairs.map(([a, b]) => (a + b) / 2);
const pitches = centers.slice(1).map((c, i) => c - centers[i]).sort((a, b) => a - b);
const pitch = pitches[Math.floor(pitches.length / 2)];
const tables = [[colPairs[0]]];
for (let i = 1; i < colPairs.length; i++) {
  if (centers[i] - centers[i - 1] > pitch * 1.6) tables.push([]);
  tables.at(-1).push(colPairs[i]);
}
console.log(`${colPairs.length} box columns -> ${tables.length} tables of ${tables.map(t => t.length)}`);

// --- classify cells by ink fraction in the box interior.
// ponytail: STATIC fixed threshold on purpose — no per-sheet baselining, no adaptive
// reset (that specific algorithm is Gravic US8,503,785; plain mark-sense ink counting
// is public domain since Lindquist). Keep it static if you touch this.
const INK = 0.06; // fraction of interior pixels darker than 128
const answers = {};
let q = 0;
console.time("classify");
for (const tcols of tables) {
  const letters = "ABCDE";
  const qBase = q;
  for (let r = 0; r < rowPairs.length; r++) {
    const qn = qBase + r + 1;
    const [top, bot] = rowPairs[r];
    const fracs = {};
    for (let c = 0; c < tcols.length; c++) {
      const [left, right] = tcols[c];
      // inset past the border strokes; marks overshooting the box don't matter,
      // there's plenty of X in the middle
      const ix = Math.round((right - left) * 0.18), iy = Math.round((bot - top) * 0.18);
      let dark = 0, tot = 0;
      for (let y = top + iy; y < bot - iy; y++)
        for (let x = left + ix; x < right - ix; x++, tot++) if (px(x, y) < 128) dark++;
      fracs[letters[c]] = dark / tot;
    }
    const marked = Object.entries(fracs).filter(([, f]) => f > INK).map(([c]) => c);
    answers[qn] = marked.length === 1 ? marked[0]
      : { flag: marked, raw: Object.fromEntries(Object.entries(fracs).map(([k, v]) => [k, +v.toFixed(3)])) };
  }
  q += rowPairs.length;
}
console.timeEnd("classify");

// --- score
const truth = JSON.parse(readFileSync(marksFile, "utf8"));
let ok = 0, flagged = 0, wrong = 0;
for (const [qn, want] of Object.entries(truth)) {
  const got = answers[qn];
  if (got === want) ok++;
  else if (typeof got === "object") { flagged++; console.log(`Q${qn} FLAG want=${want} ${JSON.stringify(got)}`); }
  else { wrong++; console.log(`Q${qn} WRONG want=${want} got=${JSON.stringify(got)}`); }
}
console.log(`score: ${ok} ok, ${flagged} flagged, ${wrong} wrong of ${Object.keys(truth).length}`);

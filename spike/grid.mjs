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
const inkLines = (profile, factor = 0.3) => {
  const sorted = [...profile].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  // p98, not max: the photo border (dark table edge) is a huge outlier spike a few
  // rows wide that would inflate the threshold past the real (fainter) box lines
  const thresh = median + (sorted[Math.floor(sorted.length * 0.98)] - median) * factor;
  const out = [];
  profile.forEach((v, i) => {
    if (v <= thresh) return;
    if (out.length && i - out.at(-1).end <= 3) out.at(-1).end = i;
    else out.push({ start: i, end: i });
  });
  return out.map((c) => Math.round((c.start + c.end) / 2));
};
// longest evenly-pitched run of pairs (by center); tolerates one table-gutter jump
const chainLen = (pairs) => {
  const ctr = pairs.map(([a, b]) => (a + b) / 2);
  let best = 0;
  for (let i = 0; i + 1 < pairs.length; i++) {
    const gap0 = ctr[i + 1] - ctr[i];
    let j = i + 1;
    while (j + 1 < pairs.length && Math.abs(ctr[j + 1] - ctr[j] - gap0) < gap0 * 0.25) j++;
    best = Math.max(best, j - i + 1);
  }
  return best;
};
// candidate box size = a dominant gap cluster between consecutive lines; the real
// one is whichever candidate's pairs form the longest uniform chain (box rows and
// box columns repeat at even pitch; border/gutter artifact lines don't)
const boxPairs = (lines, profile) => {
  const gaps = lines.slice(1).map((x, i) => x - lines[i]).sort((a, b) => a - b);
  const clusters = [];
  for (const g of gaps) {
    if (clusters.length && g - clusters.at(-1).at(-1) <= 3) clusters.at(-1).push(g);
    else clusters.push([g]);
  }
  const maxN = Math.max(...clusters.map((c) => c.length));
  const pairsFor = (boxSize) => {
    const pairs = [];
    for (let i = 0; i + 1 < lines.length; i++) {
      const g = lines[i + 1] - lines[i];
      if (Math.abs(g - boxSize) <= Math.max(3, boxSize * 0.2)) { pairs.push([lines[i], lines[i + 1]]); i++; }
    }
    return pairs;
  };
  // artifact chains (cell rects, gutters between boxes) are as evenly pitched as
  // the boxes. Winnow: longest chain, then darkest lines (box borders are the
  // boldest strokes), then widest gap (boxes are wider than the slivers between)
  const inkAt = (pairs) => pairs.flat().reduce((s, x) => s + profile[x], 0) / (pairs.length * 2 || 1);
  let candidates = clusters.filter((c) => c.length >= maxN * 0.3)
    .map((c) => ({ size: c[Math.floor(c.length / 2)], pairs: pairsFor(c[Math.floor(c.length / 2)]) }));
  const maxChain = Math.max(...candidates.map((c) => chainLen(c.pairs)), 0);
  candidates = candidates.filter((c) => chainLen(c.pairs) >= maxChain * 0.8);
  const maxInk = Math.max(...candidates.map((c) => inkAt(c.pairs)), 0);
  candidates = candidates.filter((c) => inkAt(c.pairs) >= maxInk * 0.9);
  return candidates.sort((a, b) => b.size - a.size)[0]?.pairs ?? [];
};

// gradient-energy profile: box borders are sharp light↔dark transitions; flat
// background shading (checkerboard bands) contributes nothing
const rowProfile = Array.from({ length: H }, (_, y) => {
  if (y < 1 || y + 1 >= H) return 0;
  let s = 0; for (let x = 0; x < W; x++) s += Math.abs(px(x, y + 1) - px(x, y - 1));
  return s / W;
});
// keep the longest evenly-pitched run of row pairs — header field boxes are box-height
// too but sit at a different pitch, so they fall off the chain. A single missing pair
// (edge lost to noise/shading transitions) shows up as a double-pitch gap: bridge it
// and interpolate the hole afterwards — the grid is uniform, so its position is exact.
const uniformChain = (pairs) => {
  const ctr = pairs.map(([a, b]) => (a + b) / 2);
  const stepOk = (g, gap0) => Math.abs(g - gap0) < gap0 * 0.25 || Math.abs(g - 2 * gap0) < gap0 * 0.25;
  let best = [0, 0], bestGap = 0;
  for (let i = 0; i + 1 < pairs.length; i++) {
    const gap0 = ctr[i + 1] - ctr[i];
    let j = i + 1;
    while (j + 1 < pairs.length && stepOk(ctr[j + 1] - ctr[j], gap0)) j++;
    if (j - i > best[1] - best[0]) { best = [i, j]; bestGap = gap0; }
  }
  const chain = pairs.slice(best[0], best[1] + 1);
  const out = [chain[0]];
  for (let k = 1; k < chain.length; k++) {
    const prev = out.at(-1), gap = (chain[k][0] + chain[k][1]) / 2 - (prev[0] + prev[1]) / 2;
    if (Math.abs(gap - 2 * bestGap) < bestGap * 0.25)
      out.push([Math.round(prev[0] + bestGap), Math.round(prev[1] + bestGap)]);
    out.push(chain[k]);
  }
  return out;
};
const rowPairs = uniformChain(boxPairs(inkLines(rowProfile), rowProfile));
if (rowPairs.length < 4) { console.error(`only ${rowPairs.length} box rows — abort`); process.exit(1); }
const bandTop = rowPairs[0][0], bandBottom = rowPairs.at(-1)[1];
console.log(`${rowPairs.length} box rows, band ${bandTop}..${bandBottom}`);

// Columns: boxes are SQUARE, so the box size B is already known from the row
// pairs. A box column is two profile lines exactly B apart — matched-pair search,
// no thresholds. We also know how many columns to expect (options × tables), so
// take the strongest N responses. (In the app, options/tables come from the set
// config; the spike infers them from the ground-truth file.)
const truthPeek = JSON.parse(readFileSync(marksFile, "utf8"));
const nOptions = Math.max(...Object.values(truthPeek).map((v) => "ABCDE".indexOf((v ?? "A")[0]) + 1), 2);
const nTables = Math.ceil(Object.keys(truthPeek).length / rowPairs.length);
const B = (() => {
  const s = rowPairs.map(([a, b]) => b - a).sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
})();
const colProfile = Array.from({ length: W }, (_, x) => {
  if (x < 1 || x + 1 >= W) return 0;
  let s = 0; for (let y = bandTop; y < bandBottom; y++) s += Math.abs(px(x + 1, y) - px(x - 1, y));
  return s / (bandBottom - bandTop);
});
const at = (x) => (x >= 0 && x < W ? colProfile[x] : 0);
const response = Array.from({ length: W }, (_, x) =>
  at(x) + Math.max(at(x + B - 1), at(x + B), at(x + B + 1)));
// local maxima with min separation ~B (boxes can't overlap)
const maxima = [];
for (let x = 1; x + 1 < W; x++)
  if (response[x] >= response[x - 1] && response[x] > response[x + 1]) maxima.push(x);
maxima.sort((a, b) => response[b] - response[a]);
const peaks = [];
for (const x of maxima) if (peaks.every((l) => Math.abs(l - x) > B * 0.8)) peaks.push(x);
peaks.sort((a, b) => a - b);
// Answer columns within a table repeat at one even pitch; the printed question-number
// column, box right edges, and handwriting don't stay on that pitch. Group peaks into
// evenly-pitched chains, then take each chain's strongest window of nOptions consecutive
// members (the digit column is weaker than real box columns, so it loses the window).
// ponytail: no hole-bridging across a missing column peak — a table that splits fails
// the table-count check below; bridge like the row chain does if that ever happens.
const pgaps = peaks.slice(1).map((x, i) => x - peaks[i]).filter((g) => g >= B && g <= B * 1.7).sort((a, b) => a - b);
const pitch = pgaps[Math.floor(pgaps.length / 2)] ?? B;
const chains = [[peaks[0]]];
for (let i = 1; i < peaks.length; i++) {
  const c = chains.at(-1);
  if (Math.abs(peaks[i] - c.at(-1) - pitch) <= pitch * 0.15) c.push(peaks[i]);
  else chains.push([peaks[i]]);
}
const windows = chains.filter((c) => c.length >= nOptions).map((c) => {
  let bestW = null, bestS = -1;
  for (let i = 0; i + nOptions <= c.length; i++) {
    const w = c.slice(i, i + nOptions);
    const s = w.reduce((t, x) => t + response[x], 0);
    if (s > bestS) { bestS = s; bestW = w; }
  }
  return { w: bestW, s: bestS };
});
const tables = windows.sort((a, b) => b.s - a.s).slice(0, nTables)
  .map((t) => t.w).sort((a, b) => a[0] - b[0])
  .map((w) => w.map((x) => [x, x + B]));
console.log(`${windows.length} column chains -> ${tables.length} tables of ${tables.map(t => t.length)}, B=${B}, pitch=${pitch}`);
if (tables.length < nTables) { console.error(`only ${tables.length} tables — abort`); process.exit(1); }

// --- classify cells by ink fraction in the box interior.
// ponytail: STATIC fixed threshold on purpose — no per-sheet baselining, no adaptive
// reset (that specific algorithm is Gravic US8,503,785; plain mark-sense ink counting
// is public domain since Lindquist). Keep it static if you touch this.
const INK = 0.06; // fraction of interior pixels darker than 128

// the printed header row ("# A B C D E") can register as a box row on sheets that
// frame it; a real answer row never has every cell inked — drop such leading rows
const cellInk = ([left, right], [top, bot]) => {
  const ix = Math.round((right - left) * 0.18), iy = Math.round((bot - top) * 0.18);
  let dark = 0, tot = 0;
  for (let y = top + iy; y < bot - iy; y++)
    for (let x = left + ix; x < right - ix; x++, tot++) if (px(x, y) < 128) dark++;
  return dark / tot;
};
while (rowPairs.length) {
  const cells = tables.flatMap((t) => t.map((c) => cellInk(c, rowPairs[0])));
  if (cells.filter((f) => f > INK).length < cells.length * 0.6) break;
  console.log("dropping header-like top row");
  rowPairs.shift();
}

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
    // scribbled-out corrections fill solid (~1); a bold X is light (~0.3). A solid
    // fill is a cancellation only when the row also has exactly one lighter X.
    const marked = Object.entries(fracs).filter(([, f]) => f > INK).map(([c]) => c);
    const light = marked.filter((c) => fracs[c] < 0.7);
    const pick = marked.length === 1 ? marked[0] : light.length === 1 ? light[0] : null;
    answers[qn] = pick ??
      { flag: marked, raw: Object.fromEntries(Object.entries(fracs).map(([k, v]) => [k, +v.toFixed(3)])) };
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

// Recognition pipeline (SPEC.md §4). Faithful browser port of spike/grid.mjs
// (validated 48/48): classical deskew -> box-edge grid -> static ink-fraction marks,
// plus TrOCR-small-handwritten on the header strips. Canvas 2D + ImageData replace
// sharp; @huggingface/transformers replaces the node TrOCR call.
import { pipeline } from "@huggingface/transformers";
import type { AnswerSet, Extraction, ExtractionAnswer } from "./types";

const MAX_EDGE = 1600; // downscale photos (4000px+) before processing; spike ran at ~1240px

type Pair = [number, number];

// ---------------------------------------------------------------- canvas helpers

function ctxOf(cv: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  return cv.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
}

async function decode(blob: Blob): Promise<OffscreenCanvas> {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const cv = new OffscreenCanvas(w, h);
  ctxOf(cv).drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return cv;
}

// rotate a canvas by `deg`, expanding the frame to fit and filling with white —
// matches sharp's `.rotate(a, { background: "white" })`.
function rotate(src: OffscreenCanvas, deg: number): OffscreenCanvas {
  const rad = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const w = src.width;
  const h = src.height;
  const nw = Math.round(w * c + h * s);
  const nh = Math.round(w * s + h * c);
  const cv = new OffscreenCanvas(nw, nh);
  const ctx = ctxOf(cv);
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, nw, nh);
  ctx.translate(nw / 2, nh / 2);
  ctx.rotate(rad);
  ctx.drawImage(src, -w / 2, -h / 2);
  return cv;
}

// a grayscale copy resized to `targetW` wide (sharp: `.greyscale().resize(1000)`)
function grayCanvasWidth(base: OffscreenCanvas, targetW: number): OffscreenCanvas {
  const scale = targetW / base.width;
  const w = targetW;
  const h = Math.round(base.height * scale);
  const cv = new OffscreenCanvas(w, h);
  const ctx = ctxOf(cv);
  ctx.drawImage(base, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

// grayscale luminance plane of a canvas
function toGray(cv: OffscreenCanvas): Uint8Array {
  const { data } = ctxOf(cv).getImageData(0, 0, cv.width, cv.height);
  const g = new Uint8Array(cv.width * cv.height);
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    g[j] = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0;
  }
  return g;
}

// contrast-stretch in place on the 1st/99th percentile (sharp `.normalise()` default)
function normalise(g: Uint8Array): void {
  const hist = new Uint32Array(256);
  for (let i = 0; i < g.length; i++) hist[g[i]]++;
  const loN = g.length * 0.01;
  const hiN = g.length * 0.99;
  let cum = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (cum >= loN) {
      lo = v;
      break;
    }
  }
  cum = 0;
  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (cum >= hiN) {
      hi = v;
      break;
    }
  }
  if (hi <= lo) return;
  const scale = 255 / (hi - lo);
  for (let i = 0; i < g.length; i++) {
    const v = (g[i] - lo) * scale;
    g[i] = v < 0 ? 0 : v > 255 ? 255 : v | 0;
  }
}

// ------------------------------------------------- grid detection (ported spike)

// deskew: keep the angle whose horizontal ink profile has the sharpest (highest
// variance) rulings. Operates on a 1000px-wide grayscale copy.
function deskew(base: OffscreenCanvas): number {
  const small = grayCanvasWidth(base, 1000);
  const profileVariance = (cv: OffscreenCanvas): number => {
    const { data, width: W, height: H } = ctxOf(cv).getImageData(0, 0, cv.width, cv.height);
    let sum = 0;
    let sq = 0;
    for (let y = 0; y < H; y++) {
      let dark = 0;
      for (let x = 0; x < W; x++) if (data[(y * W + x) * 4] < 180) dark++;
      sum += dark;
      sq += dark * dark;
    }
    return sq / H - (sum / H) ** 2;
  };
  let best = { angle: 0, v: -1 };
  for (let a = -6; a <= 6.0001; a += 0.25) {
    const v = profileVariance(rotate(small, a));
    if (v > best.v) best = { angle: a, v };
  }
  return best.angle;
}

// The 7mm answer boxes have bold black edges; each box row/column shows up in the
// ink profile as a line PAIR separated by the box size. Detect lines, then pairs.
function inkLines(profile: number[], factor = 0.3): number[] {
  const sorted = [...profile].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const thresh = median + (sorted[sorted.length - 1] - median) * factor;
  const out: { start: number; end: number }[] = [];
  profile.forEach((v, i) => {
    if (v <= thresh) return;
    const last = out[out.length - 1];
    if (out.length && i - last.end <= 3) last.end = i;
    else out.push({ start: i, end: i });
  });
  return out.map((c) => Math.round((c.start + c.end) / 2));
}

// longest evenly-pitched run of pairs (by center); tolerates one table-gutter jump
function chainLen(pairs: Pair[]): number {
  const ctr = pairs.map(([a, b]) => (a + b) / 2);
  let best = 0;
  for (let i = 0; i + 1 < pairs.length; i++) {
    const gap0 = ctr[i + 1] - ctr[i];
    let j = i + 1;
    while (j + 1 < pairs.length && Math.abs(ctr[j + 1] - ctr[j] - gap0) < gap0 * 0.25) j++;
    best = Math.max(best, j - i + 1);
  }
  return best;
}

// candidate box size = a dominant gap cluster between consecutive lines; the real
// one is whichever candidate's pairs form the longest uniform chain (box rows and
// box columns repeat at even pitch; border/gutter artifact lines don't)
function boxPairs(lines: number[], profile: number[]): Pair[] {
  const gaps = lines.slice(1).map((x, i) => x - lines[i]).sort((a, b) => a - b);
  if (gaps.length === 0) return [];
  const clusters: number[][] = [];
  for (const g of gaps) {
    const last = clusters[clusters.length - 1];
    if (clusters.length && g - last[last.length - 1] <= 3) last.push(g);
    else clusters.push([g]);
  }
  const maxN = Math.max(...clusters.map((c) => c.length));
  const pairsFor = (boxSize: number): Pair[] => {
    const pairs: Pair[] = [];
    for (let i = 0; i + 1 < lines.length; i++) {
      const g = lines[i + 1] - lines[i];
      if (Math.abs(g - boxSize) <= Math.max(3, boxSize * 0.2)) {
        pairs.push([lines[i], lines[i + 1]]);
        i++;
      }
    }
    return pairs;
  };
  // artifact chains (cell rects, gutters between boxes) are as evenly pitched as
  // the boxes. Winnow: longest chain, then darkest lines (box borders are the
  // boldest strokes), then widest gap (boxes are wider than the slivers between)
  const inkAt = (pairs: Pair[]) =>
    pairs.flat().reduce((s, x) => s + profile[x], 0) / (pairs.length * 2 || 1);
  let candidates = clusters
    .filter((c) => c.length >= maxN * 0.3)
    .map((c) => {
      const size = c[Math.floor(c.length / 2)];
      return { size, pairs: pairsFor(size) };
    });
  const maxChain = Math.max(...candidates.map((c) => chainLen(c.pairs)), 0);
  candidates = candidates.filter((c) => chainLen(c.pairs) >= maxChain * 0.8);
  const maxInk = Math.max(...candidates.map((c) => inkAt(c.pairs)), 0);
  candidates = candidates.filter((c) => inkAt(c.pairs) >= maxInk * 0.9);
  return candidates.sort((a, b) => b.size - a.size)[0]?.pairs ?? [];
}

// keep the longest evenly-pitched run of row pairs — header field boxes are box-height
// too but sit at a different pitch, so they fall off the chain. A single missing pair
// (edge lost to noise/shading transitions) shows up as a double-pitch gap: bridge it
// and interpolate the hole afterwards — the grid is uniform, so its position is exact.
function uniformChain(pairs: Pair[]): Pair[] {
  const ctr = pairs.map(([a, b]) => (a + b) / 2);
  const stepOk = (g: number, gap0: number) =>
    Math.abs(g - gap0) < gap0 * 0.25 || Math.abs(g - 2 * gap0) < gap0 * 0.25;
  let best = [0, 0];
  let bestGap = 0;
  for (let i = 0; i + 1 < pairs.length; i++) {
    const gap0 = ctr[i + 1] - ctr[i];
    let j = i + 1;
    while (j + 1 < pairs.length && stepOk(ctr[j + 1] - ctr[j], gap0)) j++;
    if (j - i > best[1] - best[0]) {
      best = [i, j];
      bestGap = gap0;
    }
  }
  const chain = pairs.slice(best[0], best[1] + 1);
  const out = [chain[0]];
  for (let k = 1; k < chain.length; k++) {
    const prev = out[out.length - 1];
    const gap = (chain[k][0] + chain[k][1]) / 2 - (prev[0] + prev[1]) / 2;
    if (Math.abs(gap - 2 * bestGap) < bestGap * 0.25)
      out.push([Math.round(prev[0] + bestGap), Math.round(prev[1] + bestGap)]);
    out.push(chain[k]);
  }
  return out;
}

// gradient-energy profiles: box borders are sharp light↔dark transitions; flat
// background shading (checkerboard bands) and illumination gradients contribute nothing
function rowProfileOf(g: Uint8Array, W: number, H: number): number[] {
  const out = new Array<number>(H);
  for (let y = 0; y < H; y++) {
    if (y < 1 || y + 1 >= H) {
      out[y] = 0;
      continue;
    }
    let s = 0;
    for (let x = 0; x < W; x++) s += Math.abs(g[(y + 1) * W + x] - g[(y - 1) * W + x]);
    out[y] = s / W;
  }
  return out;
}

function colProfileOf(g: Uint8Array, W: number, top: number, bot: number): number[] {
  const out = new Array<number>(W);
  const span = bot - top;
  for (let x = 0; x < W; x++) {
    if (x < 1 || x + 1 >= W) {
      out[x] = 0;
      continue;
    }
    let s = 0;
    for (let y = top; y < bot; y++) s += Math.abs(g[y * W + x + 1] - g[y * W + x - 1]);
    out[x] = s / span;
  }
  return out;
}

// ---------------------------------------------------------------- TrOCR (header)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ocr = (input: unknown, opts?: unknown) => Promise<any>;
let ocrPromise: Promise<Ocr> | null = null;

async function webgpuAvailable(): Promise<boolean> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function loadOcr(onProgress: (msg: string) => void): Promise<Ocr> {
  const progress_callback = (p: { status?: string; file?: string; progress?: number }) => {
    if (p.status === "progress" && p.file) {
      onProgress(`Downloading TrOCR model… ${p.file} ${Math.round(p.progress ?? 0)}%`);
    }
  };
  const build = (device?: "webgpu") =>
    pipeline("image-to-text", "Xenova/trocr-small-handwritten", {
      dtype: "q8",
      ...(device ? { device } : {}),
      progress_callback,
    }) as unknown as Promise<Ocr>;
  // Only ask for WebGPU when an adapter really exists — a failed webgpu init
  // poisons a later WASM retry in the same session ("no available backend found").
  if (await webgpuAvailable()) {
    try {
      return await build("webgpu");
    } catch (e) {
      console.warn("[trocr] webgpu load failed, falling back to WASM:", e);
      onProgress("WebGPU unavailable — loading TrOCR on WASM…");
    }
  }
  return build();
}

function getOcr(onProgress: (msg: string) => void): Promise<Ocr> {
  if (!ocrPromise) ocrPromise = loadOcr(onProgress);
  return ocrPromise;
}

async function readStrip(ocr: Ocr, cv: OffscreenCanvas): Promise<string> {
  try {
    const out = await ocr(cv, { max_new_tokens: 32 });
    return (out?.[0]?.generated_text ?? "").trim();
  } catch {
    return "";
  }
}

// crop [left,right] × [top,bot] out of a source canvas into a fresh canvas
function crop(src: OffscreenCanvas, left: number, top: number, right: number, bot: number): OffscreenCanvas {
  const w = Math.max(1, right - left);
  const h = Math.max(1, bot - top);
  const cv = new OffscreenCanvas(w, h);
  ctxOf(cv).drawImage(src, left, top, w, h, 0, 0, w, h);
  return cv;
}

// ---------------------------------------------------------------------- pipeline

const INK = 0.06; // fraction of interior pixels darker than 128

export async function processSheet(
  image: Blob,
  set: AnswerSet,
  onProgress: (msg: string) => void,
): Promise<Extraction> {
  onProgress("Decoding image…");
  const base = await decode(image);

  onProgress("Deskewing…");
  const angle = deskew(base);

  onProgress("Detecting grid…");
  const rotated = rotate(base, angle);
  const W = rotated.width;
  const H = rotated.height;
  const page = toGray(rotated);
  normalise(page);
  const px = (x: number, y: number) => page[y * W + x];

  // rows: box-height line pairs; the uniform chain is the answer grid, the pairs
  // above it are the header fields.
  const rowProfile = rowProfileOf(page, W, H);
  const allRowPairs = boxPairs(inkLines(rowProfile), rowProfile);
  const rowPairs = uniformChain(allRowPairs);
  if (rowPairs.length < 4) {
    throw new Error(`Grid detection failed: only ${rowPairs.length} answer-box rows found`);
  }
  const bandTop = rowPairs[0][0];
  const bandBottom = rowPairs[rowPairs.length - 1][1];

  // Columns: boxes are SQUARE, so the box size B is already known from the row
  // pairs. A box column is two profile lines exactly B apart — matched-pair search,
  // no thresholds. We also know how many columns to expect (options × tables) from
  // the answer-set config, so take the strongest N responses.
  const nOptions = set.optionsPerQuestion;
  const nTables = Math.ceil(set.questionCount / rowPairs.length);
  const B = (() => {
    const s = rowPairs.map(([a, b]) => b - a).sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  })();
  const colProfile = colProfileOf(page, W, bandTop, bandBottom);
  const at = (x: number) => (x >= 0 && x < W ? colProfile[x] : 0);
  const response = Array.from({ length: W }, (_, x) =>
    at(x) + Math.max(at(x + B - 1), at(x + B), at(x + B + 1)));
  // local maxima with min separation ~B (boxes can't overlap), strongest first
  const maxima: number[] = [];
  for (let x = 1; x + 1 < W; x++)
    if (response[x] >= response[x - 1] && response[x] > response[x + 1]) maxima.push(x);
  maxima.sort((a, b) => response[b] - response[a]);
  const lefts: number[] = [];
  for (const x of maxima) {
    if (lefts.length >= nOptions * nTables) break;
    if (lefts.every((l) => Math.abs(l - x) > B * 0.8)) lefts.push(x);
  }
  lefts.sort((a, b) => a - b);
  if (lefts.length < nOptions * nTables) {
    throw new Error(
      `Grid detection failed: found ${lefts.length} box columns, ` +
        `expected ${nOptions * nTables} (${nTables} tables × ${nOptions} options)`,
    );
  }
  // consecutive chunks of nOptions are the tables (left to right)
  const tables: Pair[][] = [];
  for (let i = 0; i < lefts.length; i += nOptions)
    tables.push(lefts.slice(i, i + nOptions).map((x) => [x, x + B]));

  // classify cells by ink fraction in the box interior.
  // ponytail: STATIC fixed threshold on purpose — no per-sheet baselining, no adaptive
  // reset (that specific algorithm is Gravic US8,503,785; plain mark-sense ink counting
  // is public domain since Lindquist). Keep it static if you touch this.
  onProgress("Classifying marks…");
  const cellInk = ([left, right]: Pair, [top, bot]: Pair): number => {
    // inset past the border strokes; marks overshooting the box don't matter,
    // there's plenty of X in the middle
    const ix = Math.round((right - left) * 0.18);
    const iy = Math.round((bot - top) * 0.18);
    let dark = 0;
    let tot = 0;
    for (let y = top + iy; y < bot - iy; y++)
      for (let x = left + ix; x < right - ix; x++, tot++) if (px(x, y) < 128) dark++;
    return dark / tot;
  };

  // the printed header row ("# A B C D E") can register as a box row on sheets that
  // frame it; a real answer row never has every cell inked — drop such leading rows
  while (rowPairs.length) {
    const cells = tables.flatMap((t) => t.map((c) => cellInk(c, rowPairs[0])));
    if (cells.filter((f) => f > INK).length < cells.length * 0.6) break;
    rowPairs.shift();
  }

  // sanity-check the grid capacity against the answer set: the last table may be
  // short (e.g. 50 questions = 17+17+16), so rows × tables only bounds the count
  if (
    rowPairs.length * tables.length < set.questionCount ||
    rowPairs.length * (tables.length - 1) >= set.questionCount
  ) {
    throw new Error(
      `Grid mismatch: detected ${tables.length} tables × ${rowPairs.length} rows, ` +
        `cannot hold exactly ${set.questionCount} questions`,
    );
  }

  const letters = "ABCDE";
  const answers: ExtractionAnswer[] = [];
  const inkFractions: number[][] = [];
  let q = 0;
  for (const tcols of tables) {
    const qBase = q;
    for (let r = 0; r < rowPairs.length; r++) {
      const qn = qBase + r + 1;
      // the last table may be short — skip the phantom trailing row(s)
      if (qn > set.questionCount) continue;
      const fracs = tcols.map((c) => cellInk(c, rowPairs[r]));
      const marked: number[] = [];
      fracs.forEach((f, c) => {
        if (f > INK) marked.push(c);
      });
      answers.push({
        question: qn,
        answer: marked.length === 1 ? letters[marked[0]] : null,
        flagged: marked.length !== 1,
      });
      inkFractions[qn - 1] = fracs.map((f) => +f.toFixed(3));
    }
    q += rowPairs.length;
  }

  // header strips: the box-height line pairs above the grid band. Expect two —
  // name (row 1, one wide box) and date + assignment (row 2, two boxes).
  const headerPairs = allRowPairs
    .filter(([a, b]) => (a + b) / 2 < bandTop)
    .sort((p1, p2) => p1[0] - p2[0]);

  let name = "";
  let date = "";
  let assignment = "";
  try {
    onProgress("Loading handwriting model…");
    const ocr = await getOcr(onProgress);
    onProgress("Reading header (TrOCR)…");
    if (headerPairs[0]) {
      // name: one wide box spanning (nearly) the full width. The handwriting inside
      // defeats box-edge detection, so just crop the whole band width.
      const [top, bot] = headerPairs[0];
      name = await readStrip(ocr, crop(rotated, 0, top, W, bot));
    }
    if (headerPairs[1]) {
      // date + assignment: split by vertical ink-edge detection within the band
      const [top, bot] = headerPairs[1];
      const bandProfile = colProfileOf(page, W, top, bot);
      let boxes = boxPairs(inkLines(bandProfile), bandProfile);
      // keep the two widest box pairs, ordered left-to-right
      boxes = boxes.sort((x, y) => y[1] - y[0] - (x[1] - x[0])).slice(0, 2).sort((x, y) => x[0] - y[0]);
      if (boxes.length === 2) {
        date = await readStrip(ocr, crop(rotated, boxes[0][0], top, boxes[0][1], bot));
        assignment = await readStrip(ocr, crop(rotated, boxes[1][0], top, boxes[1][1], bot));
      } else {
        // fallback: 1fr : 2fr split of the band width
        const mid = Math.round(W * 0.38);
        date = await readStrip(ocr, crop(rotated, 0, top, mid, bot));
        assignment = await readStrip(ocr, crop(rotated, mid, top, W, bot));
      }
    }
  } catch (err) {
    // TrOCR failed entirely — leave header blank (Review lets the teacher fix it)
    console.warn("[trocr] header OCR failed:", err);
    ocrPromise = null; // don't cache a rejected load — let the next sheet retry
    onProgress(`Header OCR failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    name,
    date,
    assignment,
    headerSource: "trocr",
    answers,
    inkFractions,
  };
}

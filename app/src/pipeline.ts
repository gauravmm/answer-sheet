// Recognition pipeline (SPEC.md §4). Faithful browser port of spike/grid.mjs
// (validated 48/48): classical deskew -> box-edge grid -> static ink-fraction marks,
// plus TrOCR-small-handwritten on the header strips. Canvas 2D + ImageData replace
// sharp; @huggingface/transformers replaces the node TrOCR call.
import { pipeline } from "@huggingface/transformers";
import type { AnswerSet, Extraction, ExtractionAnswer } from "./types";
import { INK, resolveMark } from "./marks";

const MAX_EDGE = 1600; // downscale photos (4000px+) before processing; spike ran at ~1240px

type Pair = [number, number];

// ---------------------------------------------------------------- canvas helpers

function ctxOf(cv: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  return cv.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
}

// full-res canvas for header OCR crops + a MAX_EDGE downscale for grid detection
async function decode(blob: Blob): Promise<{ base: OffscreenCanvas; full: OffscreenCanvas }> {
  const bmp = await createImageBitmap(blob);
  const full = new OffscreenCanvas(bmp.width, bmp.height);
  ctxOf(full).drawImage(bmp, 0, 0);
  bmp.close();
  const scale = Math.min(1, MAX_EDGE / Math.max(full.width, full.height));
  const w = Math.round(full.width * scale);
  const h = Math.round(full.height * scale);
  const cv = new OffscreenCanvas(w, h);
  const ctx = ctxOf(cv);
  ctx.imageSmoothingQuality = "high"; // default low-quality downscale blurs box edges
  ctx.drawImage(full, 0, 0, w, h);
  return { base: cv, full };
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
  // p98, not max: the photo border (dark table edge) is a huge outlier spike a few
  // rows wide that would inflate the threshold past the real (fainter) box lines
  const thresh = median + (sorted[Math.floor(sorted.length * 0.98)] - median) * factor;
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

function loadOcr(onProgress: (msg: string) => void): Promise<Ocr> {
  const progress_callback = (p: { status?: string; file?: string; progress?: number }) => {
    if (p.status === "progress" && p.file) {
      onProgress(`Downloading TrOCR model… ${p.file} ${Math.round(p.progress ?? 0)}%`);
    }
  };
  // WASM on purpose (browser auto-picks webgpu otherwise): webgpu + q8 hallucinates on
  // this model ("Gaurav Manek" → "Galloway. Mc ( Kenneth" on the same crop). Three small
  // strips per sheet — CPU is fine.
  return pipeline("image-to-text", "Xenova/trocr-small-handwritten", {
    dtype: "q8",
    device: "wasm",
    progress_callback,
  }) as unknown as Promise<Ocr>;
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

export async function processSheet(
  image: Blob,
  set: AnswerSet,
  onProgress: (msg: string) => void,
): Promise<Extraction> {
  onProgress("Decoding image…");
  const { base, full } = await decode(image);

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
  // local maxima with min separation ~B (boxes can't overlap)
  const maxima: number[] = [];
  for (let x = 1; x + 1 < W; x++)
    if (response[x] >= response[x - 1] && response[x] > response[x + 1]) maxima.push(x);
  maxima.sort((a, b) => response[b] - response[a]);
  const peaks: number[] = [];
  for (const x of maxima) if (peaks.every((l) => Math.abs(l - x) > B * 0.8)) peaks.push(x);
  peaks.sort((a, b) => a - b);
  // Answer columns within a table repeat at one even pitch; the printed question-number
  // column, box right edges, and handwriting don't stay on that pitch. Group peaks into
  // evenly-pitched chains, then take each chain's strongest window of nOptions consecutive
  // members (the digit column is weaker than real box columns, so it loses the window).
  // ponytail: no hole-bridging across a missing column peak — a table that splits fails
  // the table-count check below; bridge like the row chain does if that ever happens.
  const pgaps = peaks
    .slice(1)
    .map((x, i) => x - peaks[i])
    .filter((g) => g >= B && g <= B * 1.7)
    .sort((a, b) => a - b);
  const pitch = pgaps[Math.floor(pgaps.length / 2)] ?? B;
  const chains: number[][] = [[peaks[0]]];
  for (let i = 1; i < peaks.length; i++) {
    const c = chains[chains.length - 1];
    if (Math.abs(peaks[i] - c[c.length - 1] - pitch) <= pitch * 0.15) c.push(peaks[i]);
    else chains.push([peaks[i]]);
  }
  const windows = chains
    .filter((c) => c.length >= nOptions)
    .map((c) => {
      let bestW = c.slice(0, nOptions);
      let bestS = -1;
      for (let i = 0; i + nOptions <= c.length; i++) {
        const w = c.slice(i, i + nOptions);
        const s = w.reduce((t, x) => t + response[x], 0);
        if (s > bestS) {
          bestS = s;
          bestW = w;
        }
      }
      return { w: bestW, s: bestS };
    });
  if (windows.length < nTables) {
    throw new Error(
      `Grid detection failed: found ${windows.length} column chains, ` +
        `expected ${nTables} tables of ${nOptions} options`,
    );
  }
  const tables: Pair[][] = windows
    .sort((a, b) => b.s - a.s)
    .slice(0, nTables)
    .map((t) => t.w)
    .sort((a, b) => a[0] - b[0])
    .map((w) => w.map((x) => [x, x + B] as Pair));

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
      const pick = resolveMark(fracs); // handles scribbled-out corrections
      answers.push({
        question: qn,
        answer: pick === null ? null : letters[pick],
        flagged: pick === null,
      });
      inkFractions[qn - 1] = fracs.map((f) => +f.toFixed(3));
    }
    q += rowPairs.length;
  }

  // header strips: the box-height line pairs above the grid band. Expect two —
  // name (row 1, one wide box) and date + assignment (row 2, 1fr:2fr split per the
  // sheet layout). TrOCR hallucinates on wide mostly-blank strips and on the low-
  // contrast color photo, so: OCR the normalised-gray page, and trim each strip to
  // its handwriting bounding box first — no ink means a genuinely blank field.
  const headerPairs = allRowPairs
    .filter(([a, b]) => (a + b) / 2 < bandTop)
    .sort((p1, p2) => p1[0] - p2[0]);

  // content extent of the sheet — junk outside it (photo edges, wood grain) must
  // not count as ink
  const gridLeft = tables[0][0][0];
  const gridRight = tables[tables.length - 1][nOptions - 1][1];

  // ink bounding box of a strip: columns with a few dark pixels, excluding
  // full-height runs (those are the printed box borders). null = blank field.
  const inkTrim = (left: number, right: number, top: number, bot: number): Pair | null => {
    const iy = Math.round((bot - top) * 0.15);
    const h = bot - top - 2 * iy;
    let lo = -1;
    let hi = -1;
    for (let x = Math.max(left, gridLeft); x < Math.min(right, gridRight); x++) {
      let dark = 0;
      for (let y = top + iy; y < bot - iy; y++) if (px(x, y) < 128) dark++;
      if (dark >= 3 && dark <= h * 0.7) {
        if (lo < 0) lo = x;
        hi = x;
      }
    }
    if (lo < 0 || hi - lo < (bot - top) / 3) return null;
    const pad = Math.round((bot - top) / 2);
    return [Math.max(left, lo - pad), Math.min(right, hi + pad)];
  };

  let name = "";
  let date = "";
  let assignment = "";
  try {
    onProgress("Loading handwriting model…");
    const ocr = await getOcr(onProgress);
    onProgress("Reading header (TrOCR)…");
    // crops come from the FULL-resolution rotated image: at MAX_EDGE the ~40px-tall
    // strips sit on the model's decision boundary and it hallucinates on some of them
    const fullRotated = rotate(full, angle);
    const fx = fullRotated.width / W;
    const fy = fullRotated.height / H;
    const readField = async (left: number, right: number, pair: Pair): Promise<string> => {
      const [top, bot] = pair;
      const span = inkTrim(left, right, top, bot);
      if (!span) return "";
      // inset past the box's top/bottom border strokes — TrOCR otherwise reads them
      // as trailing junk ("Manek ___", "Test 1 0", a leading "1" on the date)
      const vin = Math.round((bot - top) * 0.15);
      const strip = crop(
        fullRotated,
        Math.round(span[0] * fx),
        Math.round((top + vin) * fy),
        Math.round(span[1] * fx),
        Math.round((bot - vin) * fy),
      );
      // grayscale + per-strip contrast stretch: TrOCR is unreliable on the raw
      // low-contrast color photo
      const g = toGray(strip);
      normalise(g);
      const img = new ImageData(strip.width, strip.height);
      for (let i = 0; i < g.length; i++) {
        img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = g[i];
        img.data[i * 4 + 3] = 255;
      }
      ctxOf(strip).putImageData(img, 0, 0);
      return readStrip(ocr, strip);
    };
    // The two genuine field boxes (Name, then Date+Assignment) sit directly above
    // the grid; stray box-height pairs from title/label stroke edges land higher
    // up, so anchor to the LAST two pairs, not the first — otherwise a spurious
    // pair shifts every field down one row (Name reads into Date, etc.).
    const nameRow = headerPairs.at(-2);
    const dateRow = headerPairs.at(-1);
    if (nameRow) name = await readField(0, W, nameRow);
    if (dateRow) {
      const mid = Math.round(W * 0.38); // 1fr date : 2fr assignment
      date = await readField(0, mid, dateRow);
      assignment = await readField(mid, W, dateRow);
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

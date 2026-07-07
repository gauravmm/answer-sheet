// Slice a grid-column crop into per-cell images by detecting the table rulings
// (rows/cols where most pixels are dark). Usage: node cells.mjs col1.png
import sharp from "sharp";
import { mkdirSync } from "node:fs";

const src = process.argv[2];
const { data, info: { width: W, height: H } } = await sharp(src)
  .greyscale().raw().toBuffer({ resolveWithObject: true });

const darkFrac = (idx, len, stride, offStride) => {
  const out = [];
  for (let i = 0; i < len; i++) {
    let dark = 0;
    for (let j = 0; j < idx; j++) if (data[i * stride + j * offStride] < 235) dark++;
    out.push(dark / idx);
  }
  return out;
};
const rowProfile = darkFrac(W, H, W, 1);        // fraction of dark pixels per row
const colProfile = darkFrac(H, W, 1, W);        // per column

const lines = (profile) => {
  const hits = profile.map((v, i) => (v > 0.85 ? i : -1)).filter((i) => i >= 0);
  const centers = [];
  for (const i of hits) {
    if (centers.length && i - centers.at(-1).end <= 3) centers.at(-1).end = i;
    else centers.push({ start: i, end: i });
  }
  return centers.map((c) => Math.round((c.start + c.end) / 2));
};
const rowLines = lines(rowProfile);
const colLines = lines(colProfile);
console.log(`rulings: ${rowLines.length} horizontal, ${colLines.length} vertical`);

mkdirSync("cells", { recursive: true });
let n = 0;
for (let r = 1; r + 1 < rowLines.length; r++) {          // skip header band (between lines 0-1)
  for (let c = 1; c + 1 < colLines.length; c++) {        // skip # column
    const pad = 3;
    await sharp(src).extract({
      left: colLines[c] + pad, top: rowLines[r] + pad,
      width: colLines[c + 1] - colLines[c] - 2 * pad,
      height: rowLines[r + 1] - rowLines[r] - 2 * pad,
    }).toFile(`cells/r${String(r).padStart(2, "0")}c${"ABCDE"[c - 1]}.png`);
    n++;
  }
}
console.log(`wrote ${n} cells`);

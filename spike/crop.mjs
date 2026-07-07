// Crop the three grid columns (and header strip) out of a rendered sheet PNG.
// Fractions match answersheet.typ's layout at default 48x4. Usage: node crop.mjs <sheet.png>
import sharp from "sharp";

const src = process.argv[2];
const { width: W, height: H } = await sharp(src).metadata();
const grid = { top: 0.235, bottom: 0.73 }; // grid band of the page, eyeballed from preview
const cols = [
  [0.09, 0.31],
  [0.385, 0.605],
  [0.68, 0.90],
];
for (const [i, [l, r]] of cols.entries()) {
  await sharp(src).extract({
    left: Math.round(l * W), top: Math.round(grid.top * H),
    width: Math.round((r - l) * W), height: Math.round((grid.bottom - grid.top) * H),
  }).toFile(`col${i + 1}.png`);
}
await sharp(src).extract({ left: 0, top: 0, width: W, height: Math.round(0.18 * H) }).toFile("header.png");
console.log("wrote col1-3.png, header.png");

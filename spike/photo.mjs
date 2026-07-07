// Simulate a phone photo of the sheet: rotate, dim unevenly, add noise, JPEG.
// Usage: node photo.mjs <in.png> <out.jpg> [degrees=2]
import sharp from "sharp";

const [src, out, deg = "2"] = process.argv.slice(2);
const base = sharp(src).rotate(Number(deg), { background: "#e8e4dc" })
  .modulate({ brightness: 0.94 })
  .linear(0.95, 8); // slight contrast loss
const { data, info } = await base.raw().toBuffer({ resolveWithObject: true });
for (let i = 0; i < data.length; i++) data[i] = Math.max(0, Math.min(255, data[i] + (Math.random() - 0.5) * 18));
await sharp(data, { raw: info }).jpeg({ quality: 82 }).toFile(out);
console.log(`wrote ${out}`);

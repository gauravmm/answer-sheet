// Classify each cell crop with TrOCR-small-handwritten; report per-row answer.
import { pipeline } from "@huggingface/transformers";
import { readdirSync } from "node:fs";

const ocr = await pipeline("image-to-text", "Xenova/trocr-small-handwritten", { dtype: "q8" });
const files = readdirSync("cells").sort();
console.time("ocr");
const rows = {};
for (const f of files) {
  const [, r, c] = f.match(/r(\d+)c([A-E])/);
  const [{ generated_text }] = await ocr(`cells/${f}`, { max_new_tokens: 4 });
  (rows[r] ??= {})[c] = generated_text.trim();
}
console.timeEnd("ocr");
for (const [r, cells] of Object.entries(rows)) {
  const marked = Object.entries(cells).filter(([, t]) => /[xX✗×+]/.test(t)).map(([c]) => c);
  console.log(`Q${r}: ${marked.join(",") || "-"}   raw=${JSON.stringify(cells)}`);
}

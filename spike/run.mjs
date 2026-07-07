// M0 spike: run granite-docling (quantized) on a filled answer sheet, dump DocTags.
// Usage: node run.mjs <image.png> [out.doctags.txt]
import { AutoProcessor, AutoModelForVision2Seq, RawImage, TextStreamer } from "@huggingface/transformers";
import { writeFileSync } from "node:fs";

const [img, out = "out.doctags.txt"] = process.argv.slice(2);
if (!img) { console.error("usage: node run.mjs <image> [out]"); process.exit(1); }

const model_id = "onnx-community/granite-docling-258M-ONNX";
console.time("load");
const processor = await AutoProcessor.from_pretrained(model_id);
const model = await AutoModelForVision2Seq.from_pretrained(model_id, {
  // ponytail: all-q8 ≈ 318 MB — the "300 MB first" browser target from SPEC §2
  dtype: { embed_tokens: "q8", vision_encoder: "q8", decoder_model_merged: "q8" },
});
console.timeEnd("load");

const messages = [{ role: "user", content: [{ type: "image" }, { type: "text", text: "Convert this page to docling." }] }];
const prompt = processor.apply_chat_template(messages, { add_generation_prompt: true });
const image = await RawImage.read(img);
const inputs = await processor(prompt, [image], { do_image_splitting: true });

let n = 0;
console.time("generate");
const output = await model.generate({
  ...inputs,
  max_new_tokens: 8192,
  streamer: new TextStreamer(processor.tokenizer, {
    skip_prompt: true, skip_special_tokens: false,
    callback_function: () => { if (++n % 100 === 0) process.stderr.write(`\r${n} tokens`); },
  }),
});
console.timeEnd("generate");

const text = processor.batch_decode(output.slice(null, [inputs.input_ids.dims[1], null]), { skip_special_tokens: false })[0];
writeFileSync(out, text);
console.log(`\nwrote ${out} (${text.length} chars, ${n} tokens)`);

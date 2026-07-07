// M0 spike: run granite-docling (quantized) on a filled answer sheet, dump DocTags.
// Usage: node run.mjs <image.png> [out.doctags.txt]
import { AutoProcessor, AutoModelForVision2Seq, RawImage, TextStreamer } from "@huggingface/transformers";
import { writeFileSync, appendFileSync } from "node:fs";

const [img, out = "out.doctags.txt"] = process.argv.slice(2);
if (!img) { console.error("usage: node run.mjs <image> [out]"); process.exit(1); }

// DTYPE=q8 (default, ~318 MB) or DTYPE=demo (IBM demo mix, ~1.16 GB). PROMPT overrides instruction.
const dtypes = {
  q8: { embed_tokens: "q8", vision_encoder: "q8", decoder_model_merged: "q8" },
  demo: { embed_tokens: "fp16", vision_encoder: "fp32", decoder_model_merged: "fp32" },
};
const model_id = "onnx-community/granite-docling-258M-ONNX";
console.time("load");
const processor = await AutoProcessor.from_pretrained(model_id);
const model = await AutoModelForVision2Seq.from_pretrained(model_id, {
  dtype: dtypes[process.env.DTYPE ?? "q8"],
});
console.timeEnd("load");

const instruction = process.env.PROMPT ?? "Convert this page to docling.";
const messages = [{ role: "user", content: [{ type: "image" }, { type: "text", text: instruction }] }];
const prompt = processor.apply_chat_template(messages, { add_generation_prompt: true });
const image = await RawImage.read(img);
const inputs = await processor(prompt, [image], { do_image_splitting: true });

const promptLen = inputs.input_ids.dims[1];
const maxNew = 8192 - promptLen - 8; // model context is 8192; overflow crashes GQA
console.log(`prompt: ${promptLen} tokens, budget: ${maxNew} new tokens`);

let n = 0;
writeFileSync(out, "");
console.time("generate");
const output = await model.generate({
  ...inputs,
  max_new_tokens: maxNew,
  streamer: new TextStreamer(processor.tokenizer, {
    skip_prompt: true, skip_special_tokens: false,
    callback_function: (chunk) => {
      appendFileSync(out, chunk); // stream to disk so crashes leave partial output
      if (++n % 200 === 0) console.log(`${n} tokens`);
    },
  }),
});
console.timeEnd("generate");

const text = processor.batch_decode(output.slice(null, [inputs.input_ids.dims[1], null]), { skip_special_tokens: false })[0];
writeFileSync(out, text);
console.log(`\nwrote ${out} (${text.length} chars, ${n} tokens)`);

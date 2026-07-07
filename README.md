# Answer Sheet Scanner

Grade multiple-choice answer sheets from phone photos or scans, entirely in your
browser. No server, no accounts — images never leave your machine. The only
download besides the app is a ~63 MB handwriting-OCR model (cached after first use).

## How it works

1. **Create an answer set** — question count, options per question, and the answer
   key (CSV `question,answer,marks` or typed in).
2. **Print the answer sheet** (download from the app, or compile
   `sheet/answersheet.typ` with [Typst](https://typst.app) for custom sizes:
   `typst compile --input questions=60 --input options=5 answersheet.typ`).
   Students mark one box per question with a bold ✗ or by filling the box, and
   write name, date, and assignment in the header.
3. **Upload photos/scans** of the filled sheets. Marks are read by a classical
   grid reader (deskew → box-edge detection → ink counting, validated 48/48 on
   skewed noisy photos); the handwritten header is read by
   [TrOCR](https://huggingface.co/Xenova/trocr-small-handwritten) running
   locally via transformers.js.
4. **Review** flagged sheets (blank or double-marked questions, unreadable
   names), then view the **score table** and export everything as a ZIP
   (per-student JSON + images + summary CSV).

## Development

```sh
cd app
npm install
npm run dev        # dev server
npm run build      # production build (deployed to GitHub Pages by CI)
node src/grade.test.ts   # grading self-check
```

`spike/` holds the M0 feasibility experiments (including why granite-docling was
evaluated and dropped); `spec/SPEC.md` is the design doc.

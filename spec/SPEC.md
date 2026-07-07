# SPEC: In-Browser Optical Answer Sheet Scanner

A static web app that grades scanned multiple-choice answer sheets entirely in the
browser using IBM Granite-Docling via transformers.js. No server, no accounts, no
per-use cost to the operator — users' own machines run inference. Hosted on GitHub
Pages. We also ship the answer sheet itself, generated with Typst.

## 1. Goals

- Teacher creates an **answer set** (assignment name, question count, options per
  question, answer key with per-question marks).
- Teacher uploads **scanned images** (or phone photos) of completed answer sheets.
- System extracts per sheet: student name, date, assignment name, and every
  (question → answer) pair.
- System shows a **score/grade table** across all students, with a per-sheet review
  UI to correct recognition errors.
- Teacher downloads results as a **ZIP** (per-student JSON + original image, plus a
  summary CSV).
- Everything runs client-side; the only network traffic is fetching the app and
  model weights (from the Hugging Face CDN, cached locally after first load).

### Non-goals (v1)

- Free-response grading — the sheet is multiple-choice only.
- Multi-page sheets, multiple sheet layouts, or custom sheet designers.
- Persistence beyond the browser (results live in IndexedDB; export is the backup).
- Batch sizes beyond ~200 sheets per set (sequential inference; see §9).

## 2. Architecture

```
GitHub Pages (static)
└── SPA (Vite + TypeScript + Preact)
    ├── transformers.js (@huggingface/transformers ≥ 3.7.5)
    │   ├── onnx-community/granite-docling-258M-ONNX   (page → DocTags)
    │   └── Xenova/trocr-small-handwritten             (header-strip crops → text)
    ├── DocTags parser → structured answers
    ├── IndexedDB: answer sets, uploaded images, extraction results
    └── fflate: ZIP export
```

- **Inference device:** `device: "webgpu"`, automatic WASM/CPU fallback (built into
  transformers.js). Show a warning banner on WASM — it works but is slow.
- **Model weights:** transformers.js caches weights in the browser (Cache Storage)
  after first download. UI shows per-file download progress.
  - Granite-Docling **default: quantized mix (~250–300 MB)**. Known caveat: q4
    decoders can produce repetition artifacts — if M0 shows unreliable output,
    step the decoder up toward IBM's demo mix (embed fp16 / vision fp32 /
    decoder fp32, ~1.16 GB), exposed as a "high-accuracy" toggle.
  - TrOCR-small-handwritten: ~63 MB quantized. Loaded lazily, used for the
    handwritten header strips (name, date, assignment).
- **Invocation** (per IBM's demo): `AutoProcessor` + `AutoModelForVision2Seq`,
  chat-template prompt "Convert this page to docling", streamed generation,
  `max_new_tokens: 4096`.
- **Deployment:** GitHub Actions workflow builds with Vite and pushes to Pages.
  Weights are never bundled — they come from the HF CDN at runtime.

## 3. The answer sheet (Typst)

One A4 page, `sheet/answersheet.typ`, parameterized by question count (default 48)
and options per question (default 4, A–D, max 5).

Layout, top to bottom:

1. **Header row:** solid black squares in all four corners (plain corner squares —
   publicly practiced registration marks; used in v1 only for human alignment and
   optional cropping, see §8).
2. **Name:** printed label + a single wide ruled box (free handwriting, not comb
   cells — TrOCR is line-level).
3. **Date** and **Assignment name:** two more ruled boxes on one line.
4. **Answer grid:** printed tables, questions down, options across, laid out in
   **three columns** (48 questions → 3 × 16). Each cell is a ~7 mm empty square
   printed next to its option letter: `12   [A] [B] [C] [D]` — question number and
   option letters are *printed*; the student marks one square.

**Mark style decision: cross (X) through the square, or fully shade it.** Both are
accepted and instructions on the sheet say so ("Mark ✗ or fill the box completely.
To change an answer, scribble out the old mark and mark another box.").

Why not the alternatives:
- *Writing a letter into the box*: Granite-Docling is documented as weak on
  handwriting (printed-document model); a per-cell handwritten character is its
  worst case.
- *Circling*: thin, low-ink marks; hardest to distinguish from the printed frame.
- A bold X or full shade is the highest-contrast structural change to a printed
  table cell — the best case for a document-conversion VLM, and equivalent to
  bubbles in patent risk (i.e., none; see §10).

The table layout is deliberately plain ruled tables because Granite-Docling emits
tables as structured OTSL in DocTags — we lean on its strongest capability. The
three grid columns will likely surface as three separate OTSL tables; the parser
maps them back to one question range via the printed question numbers, so column
order doesn't matter.

## 4. Recognition pipeline (per sheet)

1. **Preprocess:** downscale/letterbox the upload to the model's expected input,
   via canvas. No classical deskew/homography in v1 — the VLM tolerates modest
   skew, and skipping it also keeps us clear of fiducial-relative-position patent
   claims (§10).
2. **Granite-Docling pass:** full page → DocTags stream.
3. **Parse DocTags:**
   - Answer grid: find the OTSL table; for each row, question number = first cell's
     printed digits; answer = the column whose cell content indicates a mark
     (the exact DocTags signature of a crossed/shaded cell is **the subject of the
     feasibility spike, §11 M0** — candidates: cell text artifacts, `checkbox`
     element tags, or missing/garbled cell content vs. empty cells).
   - Header: text items near the top matching the printed labels give name/date/
     assignment values if the model read them.
4. **Header fallback:** handwritten fields (name, date, assignment) are expected
   to fail the Granite pass — crop each strip using its printed label's DocTags
   location tags (`<loc_*>`) and run TrOCR-small-handwritten on the crop.
5. **Confidence flags:** any question with zero or multiple marked cells, a failed
   name read, or an unparseable table row is flagged for human review. We do not
   guess.

Sheets process sequentially (one generation at a time), with a queue UI showing
progress and streaming DocTags for the nerds.

## 5. Data model

All in IndexedDB, one database, three stores:

```ts
AnswerSet {
  id, name, createdAt,
  questionCount, optionsPerQuestion,
  key: { question: number, answer: "A".."E", marks: number }[]
}

Sheet {
  id, setId, imageBlob, uploadedAt,
  status: "queued" | "processing" | "done" | "error",
  extraction: {
    name: string, date: string, assignment: string,
    headerSource: "docling" | "trocr" | "manual",
    answers: { question: number, answer: string | null, flagged: boolean }[],
    rawDocTags: string          // kept for debugging/re-parse
  },
  corrections: Partial<extraction>   // human edits overlay, never mutate extraction
}
```

**Answer key upload:** CSV, one row per question: `question,answer,marks`
(header optional, marks default 1). Also editable in a form in the UI.

## 6. UI flows

Single-page app, four screens:

1. **Sets** — list/create/delete answer sets; per-set: question count, options,
   key entry (CSV upload or inline form). Also: "Download blank sheet (PDF)" —
   pre-rendered PDFs for common configs committed to the repo (Typst does not run
   in-browser in v1; a config outside the pre-rendered matrix tells the user to run
   `typst compile` themselves with the provided `.typ`).
2. **Upload & process** — drag-drop multiple images (JPEG/PNG; multi-page PDF out
   of scope v1), queue with progress, model download progress on first run.
3. **Review** — per sheet: image left, extraction right; flagged fields
   highlighted; click a question to fix it; fix/confirm header fields.
   Keyboard-first.
4. **Results** — table: student × (score, grade %, per-question ✓/✗), sortable.
   Buttons: "Export ZIP", "Export summary CSV".

## 7. Grading & export

- Score = Σ marks over questions where corrected-or-extracted answer equals key.
  Unanswered/flagged-unresolved = 0 for that question (shown distinctly in the
  table).
- **ZIP layout** (built with fflate, streamed to a download):

```
results-{setName}-{date}.zip
├── summary.csv                  # name, date, score, total, percent, per-Q columns
├── key.csv
└── students/{sanitized-name}-{sheetId}/
    ├── sheet.jpg                # original upload
    └── result.json              # full extraction + corrections + score
```

## 8. Registration marks

Corner squares are printed on the sheet but v1 software ignores them (the VLM reads
the raw photo). If M0 shows the model needs cleaner input, v2 may use them for
crop/deskew — plain solid squares, detected ad hoc; see §10 for the constraint that
keeps this safe.

## 9. Performance expectations

- First load: app < 1 MB; model download ~300 MB (default, quantized) or 1.16 GB
  (high-accuracy toggle), one-time per browser.
- Per sheet on WebGPU (consumer GPU): expect tens of seconds (4096-token DocTags
  generation). 30 sheets ≈ a coffee break, not interactive. Set expectations in
  the UI; process in background while the teacher reviews finished sheets.
- WASM fallback: minutes per sheet — supported, discouraged.

## 10. Patent posture

(Engineering risk awareness from a 2026-07 search of Google Patents legal status;
not legal advice.)

- Foundational bubble-sheet OMR (Lindquist US3,050,248; Scantron US3,900,961) is
  long expired; Scantron's last relevant form patent US7,298,901 expired 2026-03.
  GradeCam's core camera-grading patent US8,336,779 lapsed for unpaid fees.
  Open-source OMR (AMC, SDAPS, OMRChecker, FormScanner) has practiced openly for
  ~18 years.
- Active patents to design around — all avoided by this spec:
  - **US10,713,528** (mark located *relative to* a pattern-detected printed
    marker): we do no fiducial detection or marker-relative coordinate math; the
    VLM reads the page holistically. If v2 adds corner-square cropping, use it for
    crop/deskew of the whole page only, never to compute mark positions relative
    to the markers.
  - **US8,331,740 / US8,503,785** (Gravic: bubble-template self-registration;
    per-bubble darkness baselining/thresholding): we implement neither algorithm —
    no per-cell darkness thresholding anywhere, including any v2 fallback.
  - **US9,349,064** (Intralot: fiducials with a scale-invariant filled/hollow
    area ratio): our corner marks are plain solid squares.
  - **Forum Education design patents** (GradeCam sheets): our sheet is an original
    ruled-table layout, not a copy of any commercial sheet's artwork.

## 11. Milestones

- **M0 — Feasibility spike (gate for everything else):** print the draft Typst
  sheet, fill 10 copies with real handwriting/marks, photograph with a phone, run
  through the IBM WebGPU demo. Questions to answer: how do crossed/shaded cells
  appear in DocTags? Is the OTSL table structure stable across skewed photos? Does
  the quantized decoder hold up? If cell marks are invisible to Granite-Docling,
  fall back to per-cell VLM queries or revisit model choice (SmolVLM2) **before
  building the app**. Granite-Docling is not a hard requirement. Run M0 on the
  quantized mix first; step precision up only if output is unreliable.
- **M1 — Sheet:** final `answersheet.typ`, pre-rendered PDFs for common configs.
- **M2 — Pipeline:** model loading, queue, DocTags parser, TrOCR name fallback.
- **M3 — App:** the four screens, IndexedDB, grading, ZIP export.
- **M4 — Ship:** GitHub Actions → Pages, README with a filled-sheet walkthrough.

## 12. Open questions

1. **M0 outcome** decides the whole recognition strategy — everything in §4 step 3
   is a hypothesis until validated against real DocTags output.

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
    ├── classical grid reader (no ML): deskew → box-edge grid → ink-fraction marks
    ├── transformers.js (@huggingface/transformers ≥ 3.7.5)
    │   └── Xenova/trocr-small-handwritten   (header-strip crops → text, ~63 MB q8)
    ├── IndexedDB: answer sets, uploaded images, extraction results
    └── fflate: ZIP export
```

> **M0 outcome (2026-07-07): Granite-Docling was dropped.** Empirically (spike/
> in this repo): at q8 (~318 MB) it degenerates on the full sheet (repetition
> loop, no table structure); at IBM's fp32 demo mix (~1.16 GB) it produces
> perfect OTSL *structure* (all 48 question numbers, 3 tables) but cannot
> attribute the X marks to the correct column (~14/48, strong column-C bias),
> including on high-res single-column crops. Per-cell TrOCR proved marks are
> machine-readable, and a classical deskew + box-edge-grid + static ink-fraction
> classifier then scored **48/48 with 0 errors in milliseconds** across ±4° skew,
> noise, JPEG artifacts, shaded boxes, blanks, and scribbled corrections
> (`spike/grid.mjs` is the reference implementation). The only ML the product
> needs is handwriting OCR for the header. Total weight download: ~63 MB, not
> 300 MB–1.16 GB; per-sheet time: seconds, not minutes.

- **Inference device:** `device: "wasm"`, on purpose. WebGPU + q8 hallucinates on
  this model (same crop: WASM "Gaurav Manek", WebGPU "Galloway. Mc ( Kenneth").
  Three small strips per sheet — CPU is fine.
- **Model weights:** transformers.js caches weights in the browser after first
  download; UI shows download progress. Only TrOCR-small-handwritten (~63 MB q8),
  loaded lazily for the handwritten header strips (name, date, assignment).
- **Deployment:** GitHub Actions workflow builds with Vite and pushes to Pages.
  Weights are never bundled — they come from the HF CDN at runtime.

## 3. The answer sheet (Typst)

One A4 page, `sheet/answersheet.typ`, parameterized by question count (default 48)
and options per question (default 4, A–D, max 5).

Layout, top to bottom:

1. **Corners:** solid black squares in three corners (plain corner squares —
   publicly practiced registration marks; used in v1 only for human alignment and
   optional cropping, see §8). The bottom-right corner is a 15 mm QR code encoding
   the app URL, with the URL repeated as faint grey text beneath it — so anyone
   handed a sheet can find the grader.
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

Reference implementation: `spike/grid.mjs` (validated 48/48, see §2). Steps:

1. **Deskew:** grayscale + normalize; sweep rotation −6°..+6° in 0.25° steps on a
   downscaled copy, keep the angle maximizing the variance of the horizontal
   ink profile (sharpest rulings). Classical projection-profile deskew.
2. **Grid detection:** the 7 mm answer boxes have bold black edges, appearing in
   the ink profiles as line *pairs* separated by the box size.
   *Rows:* candidate box sizes are dominant gap clusters; winnow by longest
   evenly-pitched chain, then darkest lines, then widest gap (framed rows and
   gutters produce equally-pitched impostor chains; box borders are boldest and
   boxes are wider than slivers). Filter to the longest uniform chain (drops
   header field boxes) and drop leading rows where nearly every cell is inked
   (a framed printed header row "# A B C D E" is not a data row).
   *Columns:* boxes are square, so the box size is already known from the rows —
   a box column is two profile lines exactly B apart. Matched-pair response
   `profile[x] + profile[x+B]` over local maxima; group the peaks into
   evenly-pitched chains and take each chain's strongest window of `options`
   consecutive members (the printed question-number column rides a chain but is
   weaker than real box columns, so it loses the window; taking the N strongest
   peaks globally instead misassigns tables on real photos). Chains are the
   tables, left to right. Line thresholds use the 98th percentile, not the max —
   the photo border (dark table edge) is an outlier spike that would drown the
   fainter box lines.
3. **Mark classification:** ink fraction (pixels < 128 after global normalize) in
   each box interior (inset 18% past the border strokes), against a **static**
   threshold (0.06). Exactly one marked cell → answer; zero or multiple → flagged.
   Deliberately static — no per-sheet baselining, no adaptive reset (§10).
   Scribbled-out corrections fill solid (~1.0) while a bold X is light (~0.3), so a
   row with one light X and the rest solid resolves to the X (the fills are
   cancellations); still-ambiguous rows flag for Review.
4. **Header strips:** the name / date / assignment boxes are box-height line pairs
   *above* the grid band (the same detector finds them; they're the rows the
   uniform-chain filter rejects). The two field boxes sit directly above the grid,
   so we anchor to the *last two* pairs (Name, then Date+Assignment) — stray pairs
   from title/label edges land higher and would otherwise shift every field down a
   row. Date/assignment split at the layout's fixed 0.38·W. Each strip is trimmed to its ink bounding box within the grid's
   horizontal extent (box borders — full-height dark runs — don't count; no ink
   means a blank field, skip OCR: TrOCR hallucinates on blank or mostly-blank
   strips). Crops are taken from the full-resolution rotated image, grayscaled
   and contrast-stretched per strip, then run through TrOCR-small-handwritten.
5. **Confidence flags:** any question with zero or multiple marked cells, or a
   failed/empty name read, is flagged for human review. We do not guess.

Sheets process sequentially with a queue UI; grid+marks take milliseconds, TrOCR
a few seconds per sheet at most.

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
    headerSource: "trocr" | "manual",
    answers: { question: number, answer: string | null, flagged: boolean }[],
    inkFractions?: number[][]   // kept for debugging/threshold tuning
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

Corner squares (and the bottom-right QR code) are printed on the sheet but the
software ignores them entirely — the grid is located from the answer boxes' own
edges. If a future version needs cleaner input it may use the corners for
crop/deskew; see §10 for the constraint that keeps this safe.

## 9. Performance expectations

- First load: app < 1 MB; TrOCR download ~63 MB, one-time per browser.
- Per sheet: grid + marks in milliseconds; TrOCR header reads a few seconds
  (WASM) or sub-second (WebGPU). A 30-sheet batch is interactive, not a
  coffee break.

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
    *dynamic* per-bubble darkness baselining with threshold reset): we implement
    neither algorithm. Our mark classifier is a **static, fixed** ink-fraction
    threshold with no unfilled-bubble baselining and no adaptive reset — plain
    mark-sense ink counting, public domain since Lindquist US3,050,248. Our grid
    registration comes from the answer boxes' own printed edges (document
    content), the same openly-practiced approach as AMC/SDAPS (~2008), not from
    matching a template of expected bubble positions.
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
- **M2 — Pipeline:** port `spike/grid.mjs` to browser TS (canvas instead of sharp),
  TrOCR header strips, queue integration.
- **M3 — App:** the four screens, IndexedDB, grading, ZIP export.
- **M4 — Ship:** GitHub Actions → Pages, README with a filled-sheet walkthrough.

## 12. Open questions

1. **M0 outcome** decides the whole recognition strategy — everything in §4 step 3
   is a hypothesis until validated against real DocTags output.

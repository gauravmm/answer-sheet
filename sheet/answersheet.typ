// Parametric multiple-choice answer sheet. Compile:
//   typst compile answersheet.typ                          # 50 Q, 5 options
//   typst compile --input questions=60 --input options=4 answersheet.typ
// Test-fixture inputs (M0 spike): --input marks='{"1":"A","2":"C"}' --input name="Jane Doe"
#import "@preview/tiaoma:0.3.0": qrcode
#let app-url = "https://gauravmm.github.io/answer-sheet/"
#let questions = int(sys.inputs.at("questions", default: "50"))
#let options = int(sys.inputs.at("options", default: "5"))
#let band = int(sys.inputs.at("band", default: "3")) // checkerboard block height in rows; 0 = off
#let marks = json(bytes(sys.inputs.at("marks", default: "{}")))
#let fill-name = sys.inputs.at("name", default: "")
#assert(options >= 2 and options <= 5, message: "options must be 2..5")

#let rows-per-col = int(sys.inputs.at("rows", default: "18"))
#let n-cols = calc.ceil(questions / rows-per-col)
#let letters = ("A", "B", "C", "D", "E").slice(0, options)
#let box-size = 7mm
#let corner = square(size: 8mm, fill: black)

#set page(paper: "a4", margin: 12mm, background: {
  // ponytail: corner squares are for humans/possible v2 cropping; software ignores them (SPEC §8)
  place(top + left, dx: 4mm, dy: 4mm, corner)
  place(top + right, dx: -4mm, dy: 4mm, corner)
  place(bottom + left, dx: 4mm, dy: -4mm, corner)
  place(bottom + right, dx: -8mm, dy: -4mm, qrcode(app-url, width: 25mm))
  place(bottom + right, dx: -4mm, dy: -20mm, rotate(90deg, origin: bottom + right, text(
    size: 7pt,
    fill: luma(140),
    app-url,
  )))
})
#set text(font: "DejaVu Sans", size: 10pt)

#let field(label, width, content: none) = box(width: width, inset: (y: 2pt), stack(
  spacing: 2pt,
  text(size: 8pt, weight: "bold", label),
  box(width: 100%, height: 8mm, stroke: 0.5pt + black, align(horizon + center, content)),
))

#align(center, text(size: 14pt, weight: "bold")[Answer Sheet])
#field([Name], 100%, content: if fill-name != "" {
  text(size: 13pt, style: "italic", fill-name)
})
#grid(
  columns: (1fr, 2fr),
  column-gutter: 6mm,
  field([Date], 100%), field([Assignment], 100%),
)
#text(size: 9pt)[
  Mark *one* box per question with a bold #text(weight: "bold")[✗] or fill it completely. To change an answer, scribble out the old mark first.
]
#v(1mm)

// mark spec per question (test fixtures): "A" = X in A, "A*" = shade A fully,
// "A~B" = scribble out A, X in B, "" / absent = blank
#let answer-cell(q, letter) = box(width: box-size, height: box-size, stroke: 0.7pt + black, fill: white, {
  let m = marks.at(str(q), default: "")
  let jig = calc.rem(q * 7, 5) - 2
  let X = place(center + horizon, dx: jig * 0.15mm, dy: jig * 0.1mm, rotate(jig * 3deg, text(
    size: 6.5mm,
    weight: "bold",
  )[✗]))
  if m.contains("~") {
    let (old, new) = m.split("~")
    if letter == old { place(center + horizon, rect(width: 5.5mm, height: 5mm, fill: black.lighten(15%))) }
    if letter == new { X }
  } else if m == letter + "*" {
    place(center + horizon, rect(width: 5.8mm, height: 5.6mm, fill: black.lighten(8%)))
  } else if m == letter { X }
})
#let column-table(t, from, to) = table(
  columns: (auto,) + (auto,) * options,
  align: center + horizon,
  stroke: 0.4pt + color.transparentize(black, 100%),
  // spacing lives in the inset (not row-gutter) so block shading is contiguous
  inset: (x: 5pt, y: 7pt),
  // checkerboard: row-block parity flips per table column. Light enough to stay
  // far above the reader's ink cutoff; boxes are white-filled
  fill: (x, y) => if band > 0 and y > 0 and calc.even(calc.div-euclid(y - 1, band) + t) { luma(235) },
  table.header([*\#*], ..letters.map(l => [*#l*])),
  ..range(from, to + 1).map(q => ([*#q*],) + letters.map(l => answer-cell(q, l))).flatten()
)

#grid(
  columns: (1fr,) * n-cols,
  column-gutter: 15mm,
  align: center,
  ..range(n-cols).map(c => {
    let from = c * rows-per-col + 1
    let to = calc.min((c + 1) * rows-per-col, questions)
    if from <= to { column-table(c, from, to) } else { none }
  })
)

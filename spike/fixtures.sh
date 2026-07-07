#!/bin/sh
# Regenerate all test fixtures (deterministic: seeded marks, fixed angles).
set -e
cd "$(dirname "$0")"

python3 -c "
import json, random
random.seed(42); json.dump({str(q): random.choice('ABCD') for q in range(1,49)}, open('../sheet/.tmp-marks.json','w'))
random.seed(43); json.dump({str(q): random.choice('ABCDE') for q in range(1,51)}, open('../sheet/.tmp-marks50.json','w'))
random.seed(7)
m = {str(q): random.choice('ABCD') for q in range(1,49)}
m['5']=''; m['40']=''; m['12']+='*'; m['23']='A~C' if m['23'][0]!='A' else 'B~C'
json.dump(m, open('../sheet/.tmp-marks2.json','w'))
e = {q: (None if v=='' or '~' in v else v.rstrip('*')) for q,v in m.items()}
json.dump(e, open('.tmp-expect.json','w'))
"

T=../sheet/answersheet.typ
typst compile --input questions=48 --input options=4 --input marks="$(cat ../sheet/.tmp-marks.json)" --input name="Priya Sharma" --format png --ppi 150 $T ../sheet/.tmp-filled.png
typst compile --input questions=48 --input options=4 --input marks="$(cat ../sheet/.tmp-marks2.json)" --input name="Alex Tan" --format png --ppi 150 $T ../sheet/.tmp-filled2.png
typst compile --input questions=50 --input marks="$(cat ../sheet/.tmp-marks50.json)" --input name="Ravi Kumar" --format png --ppi 150 $T ../sheet/.tmp-filled50.png

node photo.mjs ../sheet/.tmp-filled.png photo2deg.jpg 2
node photo.mjs ../sheet/.tmp-filled.png photo_4.jpg 4
node photo.mjs ../sheet/.tmp-filled.png photo_-3.jpg -3
node photo.mjs ../sheet/.tmp-filled.png photo_0.5.jpg 0.5
node photo.mjs ../sheet/.tmp-filled2.png photo_edge.jpg 2.5
node photo.mjs ../sheet/.tmp-filled50.png photo_50q.jpg 2
node photo.mjs ../sheet/.tmp-filled50.png photo_50q_-3.5.jpg -3.5
echo "done. NOTE: 48Q fixtures now compile from the CURRENT sheet layout;"
echo "historical 48Q scores were for the pre-checkerboard sheet."

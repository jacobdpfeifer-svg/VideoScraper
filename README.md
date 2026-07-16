# glyphocr

OCR for text whose font you already know. No model, no training data, no dependencies.

General OCR is hard because it must handle arbitrary fonts, rotation, and lighting.
Burned-in social captions are the opposite: heavy sans, white fill, dark stroke,
unrotated, high contrast, from a handful of typefaces the platform ships. When you
know the font, you can render your own ground truth — and recognition collapses from
a learning problem into a lookup.

## Measured results

Round-trip on rendered captions (DejaVu Sans Bold, `node test.mjs`):

| stage | mean CER |
|---|---|
| first working version | 0.232 |
| + union-find diacritic merge, cap-height spacing | 0.178 |
| + font-measured word gap | **0.059** |
| + lexicon pass (`node testlex.mjs`) | ~0 on in-vocabulary text |

Exact at every size from 24px to 80px. Unaffected by background noise — the
luminance threshold discards it before OCR runs.

## The two tricks

**Render your own atlas.** `buildAtlas()` draws each character to a canvas and stores
its normalized 20x20 grid. Ground truth is free and exact. Nobody trains anything.

**Measure, don't guess.** The word-space threshold was the single biggest error source.
Rather than tune a constant, `buildAtlas` renders `"nn"` and `"n n"`, reads the actual
white-to-white gap in each, and splits the difference. Same premise as the atlas:
if you know the font, the answer is a render away. That one change took CER 0.178 -> 0.059.

## Normalization throws away scale, so scale is kept as a feature

Resampling every glyph to a fixed grid makes `o` and `O` identical. Each atlas entry
therefore also stores `hRel` (height / cap height) and `yRel` (descent below baseline),
measured per-line against an estimated baseline and cap height. Case survives.

## What it cannot do

`l` vs `I` is unresolvable from pixels. In a bold sans they are the same rectangle;
the ascender is ~4% taller than the cap, which at caption sizes is about one pixel.
`lexicon.js` fixes it with context instead — a wordlist is data, not weights. It only
rewrites tokens it can improve, and leaves names, slang, and hashtags alone.

## API

```js
import { buildAtlas, readImageData, frameDelta } from './ocr.js';
import { resolve } from './lexicon.js';

const atlas = buildAtlas({ family: '"Helvetica Neue"', weight: 700 });
const { text, lines } = readImageData(atlas, ctx.getImageData(0, 0, w, h), { threshold: 200 });
const clean = resolve(text, wordlist);
```

`frameDelta(a, b)` is a cheap gate — most consecutive video frames are identical,
and OCR is the expensive step. Skip frames below a pixel-change threshold.

Every glyph result carries `confidence`, the margin between first and second place.
A confident `W` beats everything; an ambiguous `l/I` barely wins. Use it to decide
what to hand to the lexicon.

## Tests

```
npm install canvas
node test.mjs      # round-trip, scale sweep, noise sweep
node testlex.mjs   # lexicon resolution
```
# VideoScraper

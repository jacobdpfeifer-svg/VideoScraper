/**
 * glyphocr — OCR for text whose font you already know.
 *
 * No model, no training, no dependencies. The atlas is generated at runtime by
 * rendering the font to a canvas, so "ground truth" is free and exact.
 *
 * Pipeline: binarize -> connected components -> merge diacritics -> group lines
 *        -> estimate baseline/cap-height -> normalize glyphs -> nearest neighbor
 */

export const DEFAULT_CHARSET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,!?'\"-:;()&$%@#/+*=";

const GRID = 20;          // normalized glyph grid (GRID x GRID)
const RENDER_PX = 72;     // atlas render size; bigger = better normalization fidelity

/* ------------------------------------------------------------------ *
 * Low-level raster ops
 * ------------------------------------------------------------------ */

/**
 * Luminance threshold. Caption text is near-white; everything else is not.
 * Alpha is folded in so transparent atlas pixels don't read as bright.
 *
 * When captureHighlights is true, also keeps karaoke-style highlight pixels
 * (semi-transparent grey or warm/yellow tints) that sit below the main threshold.
 */
export function binarize(imageData, threshold = 200, captureHighlights = true) {
  const { data, width, height } = imageData;
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < mask.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const alpha = data[i + 3];
    const a = alpha / 255;
    const lumRaw = r * 0.299 + g * 0.587 + b * 0.114;
    const lum = lumRaw * a;

    let on = lum >= threshold;
    if (captureHighlights && !on) {
      on =
        (lumRaw >= 255 - 30 && alpha > 200) ||
        (r >= 230 && g >= 230);
    }
    mask[p] = on ? 1 : 0;
  }
  return { mask, width, height };
}

/** Tight bounding box of all set pixels, or null if the mask is empty. */
export function tightBox({ mask, width, height }) {
  let minX = width, maxX = -1, minY = height, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * 8-connected components via an explicit stack (no recursion — glyph blobs at
 * 1080p can be tens of thousands of pixels deep).
 */
export function components({ mask, width, height }, minPx = 6) {
  const seen = new Uint8Array(width * height);
  const out = [];
  const stack = [];

  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let minX = width, maxX = -1, minY = height, maxY = -1, count = 0;
    stack.push(start);
    seen[start] = 1;

    while (stack.length) {
      const p = stack.pop();
      const x = p % width;
      const y = (p / width) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count++;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width || (!dx && !dy)) continue;
          const q = ny * width + nx;
          if (mask[q] && !seen[q]) {
            seen[q] = 1;
            stack.push(q);
          }
        }
      }
    }
    if (count >= minPx) out.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, px: count });
  }
  return out;
}

/**
 * Resample a box region of the mask into a GRID x GRID float grid via area
 * averaging. Float (not binary) so antialiased edges carry information —
 * this matters a lot for distinguishing e.g. 'c' from 'e'.
 */
export function normalize({ mask, width }, box, grid = GRID) {
  const g = new Float32Array(grid * grid);
  for (let gy = 0; gy < grid; gy++) {
    const y0 = box.y + Math.floor((gy * box.h) / grid);
    const y1 = Math.max(box.y + Math.floor(((gy + 1) * box.h) / grid), y0 + 1);
    for (let gx = 0; gx < grid; gx++) {
      const x0 = box.x + Math.floor((gx * box.w) / grid);
      const x1 = Math.max(box.x + Math.floor(((gx + 1) * box.w) / grid), x0 + 1);
      let sum = 0, n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          sum += mask[y * width + x];
          n++;
        }
      }
      g[gy * grid + gx] = n ? sum / n : 0;
    }
  }
  return g;
}

/* ------------------------------------------------------------------ *
 * Atlas
 * ------------------------------------------------------------------ */

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Render every character in the charset and record its normalized grid plus two
 * metrics that survive normalization:
 *
 *   hRel — glyph height / cap height.  This is what separates 'o' from 'O'.
 *          Normalizing to a fixed grid deliberately throws away scale, so we
 *          keep scale as an explicit feature instead of losing case entirely.
 *   yRel — how far the glyph's bottom sits below the baseline / cap height.
 *          Nonzero only for descenders (p, g, y, q, j) — separates 'p' from 'P'
 *          once hRel has narrowed the field.
 */
export function buildAtlas({ family, weight = 700, charset = DEFAULT_CHARSET } = {}) {
  const S = RENDER_PX * 3;
  const cv = makeCanvas(S, S);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const baselineY = RENDER_PX * 2;
  const font = `${weight} ${RENDER_PX}px ${family}`;

  const measure = (ch) => {
    ctx.clearRect(0, 0, S, S);
    ctx.font = font;
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(ch, RENDER_PX, baselineY);
    const bin = binarize(ctx.getImageData(0, 0, S, S), 128);
    const box = tightBox(bin);
    return box ? { bin, box } : null;
  };

  const cap = measure('H');
  if (!cap) throw new Error(`Font "${family}" rendered nothing — is it loaded?`);
  const capHeight = cap.box.h;

  /**
   * Don't guess the word-space threshold — measure it. We know the font, so
   * render "nn" and "n n" and read the actual white-to-white gap in each. The
   * midpoint separates letters from words exactly, for this font, at any size.
   * Same trick as the atlas itself: ground truth is a render away.
   */
  const gapOf = (s) => {
    ctx.clearRect(0, 0, S, S);
    ctx.font = font;
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(s, RENDER_PX, baselineY);
    const bin = binarize(ctx.getImageData(0, 0, S, S), 128);
    const cs = components(bin, 4).sort((a, b) => a.x - b.x);
    if (cs.length < 2) return null;
    let max = 0;
    for (let i = 1; i < cs.length; i++) max = Math.max(max, cs[i].x - (cs[i - 1].x + cs[i - 1].w));
    return max;
  };
  const letterGap = gapOf('nn');
  const wordGap = gapOf('n n');
  const spaceRatio =
    letterGap != null && wordGap != null && wordGap > letterGap
      ? ((letterGap + wordGap) / 2) / capHeight
      : 0.35; // fallback if the font surprises us

  const entries = [];
  for (const ch of charset) {
    const m = measure(ch);
    if (!m) continue;
    entries.push({
      ch,
      grid: normalize(m.bin, m.box),
      hRel: m.box.h / capHeight,
      yRel: (m.box.y + m.box.h - baselineY) / capHeight,
      aspect: m.box.w / m.box.h,
    });
  }
  return { family, weight, capHeight, spaceRatio, letterGap, wordGap, entries };
}

/* ------------------------------------------------------------------ *
 * Matching
 * ------------------------------------------------------------------ */

function gridDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return sum / a.length;
}

/**
 * Weights are the tuning surface. Bump W_H when case is being confused; bump
 * W_GRID when unrelated letters are swapping.
 */
const W_GRID = 1.0;
const W_H = 0.55;
const W_Y = 0.35;
const W_ASPECT = 0.10;

export function matchGlyph(atlas, probe) {
  let best = null, bestD = Infinity, runnerUp = Infinity;
  for (const e of atlas.entries) {
    const d =
      W_GRID * gridDistance(probe.grid, e.grid) +
      W_H * Math.abs(probe.hRel - e.hRel) +
      W_Y * Math.abs(probe.yRel - e.yRel) +
      W_ASPECT * Math.abs(probe.aspect - e.aspect);
    if (d < bestD) {
      runnerUp = bestD;
      bestD = d;
      best = e;
    } else if (d < runnerUp) {
      runnerUp = d;
    }
  }
  // Margin between first and second place is a usable confidence proxy: a
  // confident 'W' beats everything; an ambiguous 'l/I' barely wins.
  const margin = runnerUp === Infinity ? 1 : Math.min(1, (runnerUp - bestD) / (bestD + 1e-6));
  return { ch: best ? best.ch : '?', distance: bestD, confidence: margin };
}

/* ------------------------------------------------------------------ *
 * Layout: components -> lines -> text
 * ------------------------------------------------------------------ */

function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Reassemble glyphs that binarize into several blobs: the dot of 'i'/'j', the
 * bar+dot of '!', both dots of ':' and ';', the bar of '?', the two ticks of '"'.
 *
 * Union-find over vertical stacks rather than "small attaches to big" — ':' has
 * no big part to attach to, and '!' has its small part *below* the big one.
 * Two components merge when they overlap horizontally and sit close vertically,
 * and at least one of them is short relative to the line.
 */
export function mergeDiacritics(comps) {
  const n = comps.length;
  if (!n) return comps;
  const medH = median(comps.map((c) => c.h));
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (i, j) => { parent[find(i)] = find(j); };

  const isSmall = (c) => c.h < medH * 0.55;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = comps[i], b = comps[j];
      if (!isSmall(a) && !isSmall(b)) continue;

      const xOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      if (xOverlap < Math.min(a.w, b.w) * 0.5) continue;

      // Vertical gap; negative means they already overlap vertically.
      const gap = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
      if (gap < medH * 0.55) union(i, j);
    }
  }

  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const c = comps[i];
    const g = groups.get(r);
    if (!g) {
      groups.set(r, { ...c });
    } else {
      const x1 = Math.max(g.x + g.w, c.x + c.w);
      const y1 = Math.max(g.y + g.h, c.y + c.h);
      g.x = Math.min(g.x, c.x);
      g.y = Math.min(g.y, c.y);
      g.w = x1 - g.x;
      g.h = y1 - g.y;
      g.px += c.px;
    }
  }
  return [...groups.values()];
}

/** Cluster components into text lines by vertical overlap. */
export function groupLines(comps) {
  const lines = [];
  for (const c of [...comps].sort((a, b) => a.y - b.y)) {
    let placed = false;
    for (const line of lines) {
      const overlap = Math.min(c.y + c.h, line.bottom) - Math.max(c.y, line.top);
      if (overlap > 0.4 * Math.min(c.h, line.bottom - line.top)) {
        line.items.push(c);
        line.top = Math.min(line.top, c.y);
        line.bottom = Math.max(line.bottom, c.y + c.h);
        placed = true;
        break;
      }
    }
    if (!placed) lines.push({ top: c.y, bottom: c.y + c.h, items: [c] });
  }
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

/**
 * Baseline is the median bottom edge — most glyphs sit on it, descenders are the
 * minority. Cap height is then the tallest glyph that actually sits on it.
 */
function lineMetrics(line) {
  const bottoms = line.items.map((c) => c.y + c.h);
  const baseline = median(bottoms);
  const lineH = line.bottom - line.top;
  const onBaseline = line.items.filter((c) => Math.abs(c.y + c.h - baseline) <= 0.18 * lineH);
  const capHeight = onBaseline.length
    ? Math.max(...onBaseline.map((c) => baseline - c.y))
    : lineH;
  return { baseline, capHeight: capHeight || lineH };
}

/**
 * `spaceRatio` is expressed against cap height, not glyph width, which makes it
 * scale-invariant and font-independent: a word space is ~0.25em and cap height
 * is ~0.7em, so spaces land near 0.35 * capHeight while inter-letter gaps stay
 * under ~0.1. Anything in between is the tuning margin.
 */
export function readLine(atlas, bin, line, opts = {}) {
  const { baseline, capHeight } = lineMetrics(line);
  const ratio = opts.spaceRatio ?? atlas.spaceRatio ?? 0.35;
  const spaceGap = capHeight * ratio;

  let text = '';
  const glyphs = [];
  for (let i = 0; i < line.items.length; i++) {
    const c = line.items[i];
    if (i > 0) {
      const gap = c.x - (line.items[i - 1].x + line.items[i - 1].w);
      if (gap > spaceGap) text += ' ';
    }
    const probe = {
      grid: normalize(bin, c),
      hRel: c.h / capHeight,
      yRel: (c.y + c.h - baseline) / capHeight,
      aspect: c.w / c.h,
    };
    const m = matchGlyph(atlas, probe);
    text += m.ch;
    glyphs.push({ box: c, ...m });
  }
  return { text, glyphs, baseline, capHeight };
}

/* ------------------------------------------------------------------ *
 * Top level
 * ------------------------------------------------------------------ */

export function readImageData(atlas, imageData, { threshold = 220, minPx = 6, captureHighlights = true } = {}) {
  const bin = binarize(imageData, threshold, captureHighlights);
  let comps = components(bin, minPx);
  if (!comps.length) return { text: '', lines: [] };
  comps = comps.filter((c) => c.px / (c.w * c.h) >= 0.15);
  if (!comps.length) return { text: '', lines: [] };
  comps = mergeDiacritics(comps);
  const lines = groupLines(comps).map((l) => readLine(atlas, bin, l));
  return { text: lines.map((l) => l.text).join('\n'), lines };
}

/**
 * Cheap frame-difference gate, lifted from videocr's similar_image_threshold.
 * OCR is the expensive step; most consecutive frames are identical. Returns the
 * count of pixels whose luminance moved more than `delta`.
 */
export function frameDelta(a, b, delta = 30) {
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const la = a.data[i] * 0.299 + a.data[i + 1] * 0.587 + a.data[i + 2] * 0.114;
    const lb = b.data[i] * 0.299 + b.data[i + 1] * 0.587 + b.data[i + 2] * 0.114;
    if (Math.abs(la - lb) > delta) n++;
  }
  return n;
}

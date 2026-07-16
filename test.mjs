import { createCanvas } from 'canvas';
import { buildAtlas, readImageData, DEFAULT_CHARSET } from './ocr.js';

// node-canvas has no OffscreenCanvas; ocr.js falls back to document.createElement,
// which doesn't exist here either. Shim just enough for the atlas builder.
globalThis.document = { createElement: () => createCanvas(256, 256) };

const FAMILY = 'DejaVu Sans';
const WEIGHT = 700;

/** Render text the way a reel caption looks: heavy white fill, dark stroke. */
function renderCaption(text, { px = 44, noise = 0 } = {}) {
  const cv = createCanvas(900, 260);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#1b2a3f';
  ctx.fillRect(0, 0, cv.width, cv.height);
  if (noise) {
    for (let i = 0; i < noise; i++) {
      ctx.fillStyle = `rgba(${Math.random() * 255 | 0},${Math.random() * 255 | 0},${Math.random() * 255 | 0},0.5)`;
      ctx.fillRect(Math.random() * cv.width, Math.random() * cv.height, 3, 3);
    }
  }
  ctx.font = `${WEIGHT} ${px}px "${FAMILY}"`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'center';
  ctx.lineWidth = px * 0.14;
  ctx.strokeStyle = '#000';
  ctx.lineJoin = 'round';
  const lines = text.split('\n');
  lines.forEach((ln, i) => {
    const y = 90 + i * px * 1.35;
    ctx.strokeText(ln, cv.width / 2, y);
    ctx.fillStyle = '#fff';
    ctx.fillText(ln, cv.width / 2, y);
  });
  return ctx.getImageData(0, 0, cv.width, cv.height);
}

function cer(truth, got) {
  // Levenshtein / length
  const a = truth, b = got;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] !== b[j - 1] ? 0 : 1) * 0 + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length] / Math.max(1, a.length);
}

console.log('Building atlas…');
const t0 = Date.now();
const atlas = buildAtlas({ family: `"${FAMILY}"`, weight: WEIGHT });
console.log(`  ${atlas.entries.length}/${DEFAULT_CHARSET.length} glyphs, capHeight=${atlas.capHeight}px, ${Date.now() - t0}ms\n`);

const cases = [
  'Hello world',
  'THE QUICK BROWN FOX',
  'jumps over the lazy dog',
  'Oops, I did it again!',
  'Portland pizza 2026',
  'sOmE MiXeD cAsE',
  'point of view: you\nare reading captions',
];

let total = 0;
for (const truth of cases) {
  const img = renderCaption(truth);
  const t = Date.now();
  const { text } = readImageData(atlas, img, { threshold: 200 });
  const e = cer(truth, text);
  total += e;
  const flag = e === 0 ? '  ok  ' : e < 0.15 ? ' near ' : ' MISS ';
  console.log(`[${flag}] cer=${e.toFixed(3)} ${Date.now() - t}ms`);
  console.log(`   want: ${JSON.stringify(truth)}`);
  console.log(`   got : ${JSON.stringify(text)}\n`);
}
console.log(`mean CER: ${(total / cases.length).toFixed(4)}`);

// Scale invariance: same string, different sizes
console.log('\n--- scale sweep ---');
for (const px of [24, 32, 44, 60, 80]) {
  const { text } = readImageData(atlas, renderCaption('Reading at any size', { px }));
  console.log(`${String(px).padStart(3)}px  cer=${cer('Reading at any size', text).toFixed(3)}  ${JSON.stringify(text)}`);
}

// Noise robustness
console.log('\n--- noise sweep ---');
for (const n of [0, 200, 800, 2000]) {
  const { text } = readImageData(atlas, renderCaption('Noisy background test', { noise: n }));
  console.log(`${String(n).padStart(4)} specks  cer=${cer('Noisy background test', text).toFixed(3)}  ${JSON.stringify(text)}`);
}

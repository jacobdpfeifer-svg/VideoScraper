import { createCanvas } from 'canvas';
import { buildAtlas, readImageData } from './ocr.js';
import { resolve } from './lexicon.js';
globalThis.document = { createElement: () => createCanvas(256, 256) };

// A tiny hand-written lexicon stands in for the ~40KB list you'd ship.
const LEX = new Set(('hello world lazy dog jumps over the quick brown fox portland pizza point of view you are reading captions oops did it again some mixed case size at any noisy background test large small light dark').split(' '));

const atlas = buildAtlas({ family: '"DejaVu Sans"', weight: 700 });

function render(text, px = 44) {
  const cv = createCanvas(900, 200); const ctx = cv.getContext('2d');
  ctx.fillStyle = '#1b2a3f'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.font = `700 ${px}px "DejaVu Sans"`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.lineWidth = px * 0.14; ctx.strokeStyle = '#000'; ctx.lineJoin = 'round';
  ctx.strokeText(text, 450, 100); ctx.fillStyle = '#fff'; ctx.fillText(text, 450, 100);
  return ctx.getImageData(0, 0, cv.width, cv.height);
}

for (const truth of ['Hello world', 'jumps over the lazy dog', 'Portland pizza 2026']) {
  const raw = readImageData(atlas, render(truth)).text;
  const fixed = resolve(raw, LEX);
  console.log(`want : ${JSON.stringify(truth)}`);
  console.log(`raw  : ${JSON.stringify(raw)}`);
  console.log(`lex  : ${JSON.stringify(fixed)}   ${fixed === truth ? '<- exact' : '<- still off'}\n`);
}

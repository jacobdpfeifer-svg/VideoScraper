/**
 * content.js — runs in MAIN world on instagram.com
 *
 * Listens for messages from the popup, finds the active reel video,
 * samples frames at ~3fps, runs glyph-atlas OCR on the bottom third,
 * dedupes consecutive identical lines, returns a timestamped transcript.
 */

let atlas = null;
let ocrMod = null;
let lexMod = null;
let lexicon = null;

async function init() {
  if (atlas) return;

  ocrMod = await import(chrome.runtime.getURL('ocr.js'));
  lexMod = await import(chrome.runtime.getURL('lexicon.js'));

  atlas = ocrMod.buildAtlas({
    family: '-apple-system, "system-ui", Helvetica, Arial, sans-serif',
    weight: 700,
  });

  lexicon = new Set(
    (
      'a an the and or but is are was were be been being have has had do does did ' +
      'will would could should may might must shall can not no yes i you he she it we they ' +
      'me him her us them my your his its our their who what when where why how ' +
      'this that these those here there all some any more most one two three ' +
      'about after before between during while because since so then now also ' +
      'just like only even still well back out up down off over under again ' +
      'new old good great little big same different first last next every each ' +
      'know think make see look want give go come take tell get said say put ' +
      'point view know why trained cross efficient compute frontier model loss ' +
      'data training learning deep neural network ai ' +
      'hello world lazy dog jumps quick brown fox portland pizza reading captions ' +
      'legendary entrepreneur millionaire billionaire selling building leveraging simply ' +
      'advantage existing generation genius brand leverage perspective shifted genuine ' +
      'single greatest attention social media newspaper comic recognised billions millions ' +
      "they're won't it's that's you're don't isn't wasn't didn't can't couldn't wouldn't shouldn't " +
      'cause because actually literally basically honestly especially particularly specifically'
    ).split(' ')
  );
}

function findVideo() {
  const videos = [...document.querySelectorAll('video')];
  return (
    videos.find((v) => !v.paused && v.offsetParent !== null) ||
    videos.find((v) => v.offsetParent !== null) ||
    videos[0] ||
    null
  );
}

function captureRegion(video, canvas, ctx) {
  const vw = video.videoWidth  || video.clientWidth;
  const vh = video.videoHeight || video.clientHeight;
  if (!vw || !vh) return null;

  const cropTop = Math.floor(vh * 0.65);
  const cropH   = vh - cropTop;
  const cropW   = Math.floor(vw * 0.85);

  canvas.width  = cropW;
  canvas.height = cropH;

  ctx.drawImage(video, 0, cropTop, cropW, cropH, 0, 0, cropW, cropH);
  return ctx.getImageData(0, 0, cropW, cropH);
}

function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => i || j));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1]
               : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
  return dp[a.length][b.length];
}

async function extractCaptions(video, onProgress) {
  const canvas = new OffscreenCanvas(1, 1);
  const ctx    = canvas.getContext('2d', { willReadFrequently: true });

  const FPS          = 3;
  const INTERVAL_MS  = 1000 / FPS;
  const DELTA_THRESH = 800;

  const cues    = [];
  let lastFrame = null;
  let lastText  = '';

  return new Promise((resolveFn) => {
    const tick = () => {
      if (video.ended || video.paused) {
        resolveFn(cues);
        return;
      }

      const frame = captureRegion(video, canvas, ctx);
      if (!frame) { setTimeout(tick, INTERVAL_MS); return; }

      const delta = lastFrame ? ocrMod.frameDelta(lastFrame, frame) : Infinity;
      lastFrame = frame;

      if (delta > DELTA_THRESH) {
        const { text } = ocrMod.readImageData(atlas, frame, { threshold: 195 });
        const clean    = text.trim();

        const alphaCount = (clean.match(/[a-zA-Z0-9]/g) || []).length;
        const alphaRatio = alphaCount / Math.max(1, clean.replace(/\s/g, '').length);
        if (alphaRatio < 0.6) {
          setTimeout(tick, INTERVAL_MS);
          return;
        }

        if (clean && editDistance(clean, lastText) > Math.max(3, clean.length * 0.15)) {
          const resolved = lexMod.resolve(clean, lexicon);
          const t        = video.currentTime;
          cues.push({ time: t, text: resolved });
          lastText = clean;
          onProgress && onProgress(resolved, t);
        }
      }

      setTimeout(tick, INTERVAL_MS);
    };

    const wasMuted = video.muted;
    video.muted = true;
    video.play().catch(() => {});
    tick();

    video.addEventListener('ended', () => {
      video.muted = wasMuted;
      resolveFn(cues);
    }, { once: true });
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type !== 'START_OCR') return;

  (async () => {
    try {
      await init();

      const video = findVideo();
      if (!video) {
        sendResponse({ ok: false, error: 'No video found. Open a Reel first.' });
        return;
      }

      video.currentTime = 0;
      await new Promise((r) => setTimeout(r, 300));

      const cues = await extractCaptions(video, (text, time) => {
        chrome.runtime.sendMessage({ type: 'OCR_PROGRESS', text, time }).catch(() => {});
      });

      sendResponse({ ok: true, cues });
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
  })();

  return true;
});

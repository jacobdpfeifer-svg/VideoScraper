const startBtn = document.getElementById('startBtn');
const status   = document.getElementById('status');
const output   = document.getElementById('output');
const copyBtn  = document.getElementById('copyBtn');

let allCues = [];

function fmt(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function addCue(text, time) {
  const div = document.createElement('div');
  div.className = 'cue';
  div.innerHTML = `<span class="ts">${fmt(time)}</span><span class="txt">${text}</span>`;
  output.appendChild(div);
  output.scrollTop = output.scrollHeight;
}

function setStatus(msg, cls = '') {
  status.textContent = msg;
  status.className = cls;
}

// Listen for streaming progress updates from the content script
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== 'OCR_PROGRESS') return;
  addCue(msg.text, msg.time);
  allCues.push({ time: msg.time, text: msg.text });
  output.classList.add('visible');
  setStatus(`Reading… (${allCues.length} lines so far)`, 'running');
});

startBtn.addEventListener('click', async () => {
  allCues = [];
  output.innerHTML = '';
  output.classList.remove('visible');
  copyBtn.classList.remove('visible');
  startBtn.disabled = true;
  setStatus('Starting…', 'running');

  // Get the active Instagram tab
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab?.url?.includes('instagram.com')) {
    setStatus('Navigate to an Instagram Reel first.', 'error');
    startBtn.disabled = false;
    return;
  }

  // Make sure the content script is injected (handles cases where the
  // extension was just installed and the tab wasn't reloaded yet)
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content.js'],
    });
  } catch (_) {
    // Already injected — that's fine
  }

  chrome.tabs.sendMessage(tab.id, { type: 'START_OCR' }, (response) => {
    startBtn.disabled = false;

    if (chrome.runtime.lastError) {
      setStatus('Could not reach the page. Try reloading Instagram.', 'error');
      return;
    }

    if (!response?.ok) {
      setStatus(response?.error || 'Something went wrong.', 'error');
      return;
    }

    // Final cues from the completed run (may overlap with progress events)
    if (response.cues?.length) {
      // Avoid double-rendering if progress events already added them
      if (allCues.length === 0) {
        output.innerHTML = '';
        for (const c of response.cues) addCue(c.text, c.time);
        allCues = response.cues;
      }
    }

    if (allCues.length === 0) {
      setStatus('No captions detected. The reel may have no burned-in text.', '');
    } else {
      setStatus(`Done — ${allCues.length} caption${allCues.length > 1 ? 's' : ''} found.`, 'done');
      output.classList.add('visible');
      copyBtn.classList.add('visible');
    }
  });
});

copyBtn.addEventListener('click', () => {
  const txt = allCues.map((c) => `[${fmt(c.time)}] ${c.text}`).join('\n');
  navigator.clipboard.writeText(txt).then(() => {
    copyBtn.textContent = 'Copied!';
    setTimeout(() => { copyBtn.textContent = 'Copy as plain text'; }, 1500);
  });
});

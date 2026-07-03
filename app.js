// UI glue: editable accessible board, screenshot parsing, and solving.

const STATES = ['absent', 'green', 'yellow']; // click/Space cycles in this order
const MARK = { green: '✓', yellow: '○', absent: '✕' };
const STATE_DESC = { green: 'correct spot', yellow: 'present, wrong spot', absent: 'not in word' };
const STORAGE_KEY = 'wordle-solver-board-v1';
const HARD_KEY = 'wordle-solver-hard-v1';
const ENTROPY_MAX = 800; // use entropy ranking at or below this many candidates
const PROBE_MAX = 60;    // include non-answer probe words at or below this many

// The NYT hand-picks daily answers and sometimes uses words outside the classic
// curated answer list (MAVEN, for example). So we filter against VALID, the full
// legal word set (answers plus allowed guesses), guaranteeing the real answer is
// always reachable. The curated answer list is kept only as a likelihood prior,
// to float the more probable words to the top of the list.
const ANSWERS_SET = new Set(ANSWERS);
function likelyFirst(words) {
  const known = [], rest = [];
  for (const w of words) (ANSWERS_SET.has(w) ? known : rest).push(w);
  return known.concat(rest);
}

const els = {
  drop: document.getElementById('drop'),
  file: document.getElementById('file'),
  preview: document.getElementById('preview'),
  removePreview: document.getElementById('removePreview'),
  status: document.getElementById('status'),
  statusText: document.getElementById('statusText'),
  spinner: document.getElementById('spinner'),
  boardHint: document.getElementById('boardHint'),
  grid: document.getElementById('grid'),
  addRow: document.getElementById('addRow'),
  clearGrid: document.getElementById('clearGrid'),
  solve: document.getElementById('solve'),
  hardMode: document.getElementById('hardMode'),
  count: document.getElementById('count'),
  best: document.getElementById('best'),
  empty: document.getElementById('empty'),
  words: document.getElementById('words'),
  allWords: document.getElementById('allWords'),
  allWordsLabel: document.getElementById('allWordsLabel'),
  announce: document.getElementById('announce'),
  startCount: document.getElementById('startCount'),
};

function setStatus(msg, isErr) {
  els.statusText.textContent = msg || '';
  els.status.classList.toggle('err', !!isErr);
  // Errors are visual-only otherwise; mirror them to the live region so
  // screen-reader users hear what went wrong. (Progress messages stay silent
  // to avoid chatter; OCR start/finish are announced explicitly below.)
  if (isErr && msg) announce(msg);
}
function setBusy(on, msg) {
  els.spinner.hidden = !on;
  if (msg !== undefined) setStatus(msg);
}
function announce(text) { els.announce.textContent = text; }

// ---- Board rendering -------------------------------------------------------

function tileLabel(t) {
  // May be called before the tile is attached (during makeTile); fall back gracefully.
  const parent = t.parentElement;
  const row = parent ? [...els.grid.children].indexOf(parent) + 1 : 0;
  const pos = parent ? [...parent.children].indexOf(t) + 1 : 0;
  const where = parent ? `Row ${row}, position ${pos}` : 'Tile';
  const letter = t.dataset.letter ? t.dataset.letter.toUpperCase() : '';
  if (!letter) return `${where}, empty. Type a letter.`;
  return `${where}: ${letter}, ${STATE_DESC[t.dataset.state] || 'not in word'}. Click to change color.`;
}

function refreshTile(t) {
  const has = !!t.dataset.letter;
  if (!has) t.dataset.state = 'absent';
  t.classList.toggle('green', has && t.dataset.state === 'green');
  t.classList.toggle('yellow', has && t.dataset.state === 'yellow');
  t.classList.toggle('absent', has && t.dataset.state === 'absent');
  t.classList.toggle('is-empty', !has);
  t.querySelector('.lt').textContent = t.dataset.letter ? t.dataset.letter.toUpperCase() : '';
  t.querySelector('.mk').textContent = has ? (MARK[t.dataset.state] || '') : '';
  t.setAttribute('aria-label', tileLabel(t));
}

function setLetter(t, ch) {
  t.dataset.letter = (ch || '').toLowerCase();
  refreshTile(t);
  onBoardChange();
}

function cycleState(t) {
  if (!t.dataset.letter) return;
  const i = STATES.indexOf(t.dataset.state || 'absent');
  t.dataset.state = STATES[(i + 1) % STATES.length];
  refreshTile(t);
  announce(`${t.dataset.letter.toUpperCase()}: ${STATE_DESC[t.dataset.state]}`);
  onBoardChange();
}

function makeTile(letter, state) {
  const t = document.createElement('div');
  t.className = 'tile';
  t.tabIndex = 0;
  t.setAttribute('role', 'button');
  t.setAttribute('aria-roledescription', 'letter tile');
  t.setAttribute('aria-describedby', 'tileHelp');
  t.dataset.letter = (letter || '').toLowerCase();
  t.dataset.state = state || 'absent';
  t.innerHTML = '<span class="lt"></span><span class="mk" aria-hidden="true"></span>';
  refreshTile(t);

  // Click cycles the tile's color, the familiar tap-to-color gesture. To fix a
  // misread letter, focus the tile (click, Tab, or arrow keys) and type over it;
  // typing replaces the letter without changing the color.
  t.addEventListener('click', () => {
    t.focus();
    if (t.dataset.letter) cycleState(t);
  });

  t.addEventListener('keydown', (e) => {
    if (/^[a-zA-Z]$/.test(e.key)) {
      e.preventDefault();
      setLetter(t, e.key);
      announce(tileLabel(t));
      focusNext(t);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      if (t.dataset.letter) { setLetter(t, ''); }
      else { const p = focusPrev(t); if (p) setLetter(p, ''); }
    } else if (e.key === 'Delete') {
      e.preventDefault(); setLetter(t, '');
    } else if (e.key === 'ArrowRight') {
      e.preventDefault(); focusNext(t);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault(); focusPrev(t);
    } else if (e.key === ' ') {
      e.preventDefault(); cycleState(t); // Space cycles color
    } else if (e.key === 'Enter') {
      e.preventDefault(); solve({ explicit: true }); // Enter solves
    }
  });
  return t;
}

function allTiles() { return Array.from(els.grid.querySelectorAll('.tile')); }
function relabelAllTiles() { allTiles().forEach((t) => t.setAttribute('aria-label', tileLabel(t))); }
function focusNext(t) {
  const all = allTiles(); const i = all.indexOf(t);
  if (i >= 0 && i < all.length - 1) { all[i + 1].focus({ preventScroll: true }); return all[i + 1]; }
  return null;
}
function focusPrev(t) {
  const all = allTiles(); const i = all.indexOf(t);
  if (i > 0) { all[i - 1].focus({ preventScroll: true }); return all[i - 1]; }
  return null;
}
function focusFirstTile() {
  const all = allTiles();
  const t = all.find((x) => !x.dataset.letter) || all[0];
  if (t) t.focus({ preventScroll: true });
}

function addRow(letters, states) {
  const row = document.createElement('div');
  row.className = 'row';
  for (let i = 0; i < 5; i++) {
    row.appendChild(makeTile((letters && letters[i]) || '', (states && states[i]) || 'absent'));
  }
  const rm = document.createElement('button');
  rm.type = 'button';
  rm.className = 'row-remove';
  rm.setAttribute('aria-label', 'Remove this row');
  rm.title = 'Remove this row';
  rm.innerHTML = '&times;';
  rm.addEventListener('click', () => removeRow(row));
  row.appendChild(rm);
  els.grid.appendChild(row);
  // Now attached: refresh aria-labels so row/position numbers are correct.
  relabelAllTiles();
  return row;
}

function removeRow(row) {
  const rows = els.grid.querySelectorAll('.row');
  if (rows.length <= 1) {
    // Never leave zero rows; clear the last one in place instead of deleting it.
    row.querySelectorAll('.tile').forEach((t) => {
      t.dataset.letter = ''; t.dataset.state = 'absent'; refreshTile(t);
    });
    announce('Row cleared.');
  } else {
    row.remove();
    announce('Row removed.');
  }
  relabelAllTiles();
  onBoardChange();
  focusFirstTile();
}

function renderBoard(rows) {
  els.grid.innerHTML = '';
  if (!rows || !rows.length) { addRow(); return; }
  for (const r of rows) addRow(r.letters, r.states);
}

function readBoard() {
  const rows = [];
  for (const rowEl of els.grid.querySelectorAll('.row')) {
    const tiles = Array.from(rowEl.querySelectorAll('.tile'));
    const letters = tiles.map((t) => t.dataset.letter || '');
    const states = tiles.map((t) => t.dataset.state || 'absent');
    if (letters.some((l) => l)) rows.push({ letters, states });
  }
  return rows;
}

function boardHasLetters() { return allTiles().some((t) => t.dataset.letter); }
function updateBoardHint() { if (els.boardHint) els.boardHint.hidden = boardHasLetters(); }

// ---- Persistence -----------------------------------------------------------

function saveBoard() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(readBoard())); } catch (e) { /* quota / private mode */ }
}
function loadBoard() {
  try {
    const s = localStorage.getItem(STORAGE_KEY);
    if (!s) return null;
    const r = JSON.parse(s);
    return Array.isArray(r) && r.length ? r : null;
  } catch (e) { return null; }
}

// Any user edit: refresh hint, persist, and re-solve (debounced).
let _solveTimer = null;
function onBoardChange() {
  updateBoardHint();
  saveBoard();
  clearTimeout(_solveTimer);
  _solveTimer = setTimeout(() => solve(), 180);
}

// ---- Results panel ---------------------------------------------------------

function showEmptyState() {
  els.empty.hidden = false;
  els.words.innerHTML = '';
  els.count.textContent = '';
  els.best.className = 'best';
  els.best.innerHTML = '';
  els.allWords.hidden = true;
}

function renderResults(candidates, result, conflictMsg) {
  els.empty.hidden = true;
  els.words.innerHTML = '';
  els.allWords.hidden = true;

  if (!candidates.length) {
    els.count.textContent = '0 possible';
    els.best.className = 'best best-note';
    els.best.textContent = conflictMsg || 'No matches. Double-check the tile colors.';
    announce(conflictMsg || 'No matching words. Check the tile colors.');
    return;
  }

  els.count.textContent = candidates.length.toLocaleString() + ' possible';
  const { best, listWords } = result;

  // Single answer: the whole point of the app; celebrate it, skip the list.
  if (candidates.length === 1) {
    els.best.className = 'best best-card best-solved';
    els.best.innerHTML =
      '<p class="best-kicker">The answer is</p>' +
      '<p class="best-word"><b class="solved">' + listWords[0] + '</b></p>';
    announce('Solved. The answer is ' + listWords[0] + '.');
    return;
  }

  // Hero: the recommended next guess with a plain-language reason. Instead of a
  // raw "bits" figure (a lone number with no baseline), we say how far this
  // guess is expected to narrow the set; concrete and interpretable.
  const isProbe = best.isAnswer === false;
  const n = candidates.length;
  const hasEstimate = typeof best.remaining === 'number';
  let why;
  if (n === 2) {
    why = 'Two words left, a coin flip. Guess either one to find out.';
  } else if (!hasEstimate) {
    why = 'Covers the most common letters, to rule out as many words as it can.';
  } else {
    const leaves = Math.max(1, Math.round(best.remaining));
    why = isProbe
      ? 'Not one of the possible answers, but it cuts the ' + n.toLocaleString() +
        ' left to about ' + leaves + ' on average, the biggest reduction.'
      : 'Narrows the ' + n.toLocaleString() + ' possible words down to about ' +
        leaves + ' on average.';
  }
  els.best.className = 'best best-card';
  els.best.innerHTML =
    '<p class="best-kicker">Play next</p>' +
    '<p class="best-word"><b>' + best.word + '</b>' +
      (isProbe ? '<span class="best-tag">probe</span>' : '') + '</p>' +
    '<p class="best-why">' + why + '</p>';
  announce(n.toLocaleString() + ' possible words. Best guess ' + best.word + '.');

  // Full list, tucked behind a disclosure (auto-open when the set is short).
  // Words in the classic curated answer list are the far more likely picks, so
  // they lead (already ordered) and stay bold; the rest are valid guesses but
  // rarely real answers, so they render muted rather than being hidden.
  const likelyCount = listWords.reduce((k, w) => k + (ANSWERS_SET.has(w) ? 1 : 0), 0);
  const limit = Math.min(listWords.length, 300);
  for (let i = 0; i < limit; i++) {
    const li = document.createElement('li');
    li.textContent = listWords[i];
    if (!ANSWERS_SET.has(listWords[i])) li.classList.add('rare');
    if (listWords[i] === best.word && !isProbe) li.classList.add('top');
    els.words.appendChild(li);
  }
  if (listWords.length > limit) {
    const li = document.createElement('li');
    li.className = 'more';
    li.textContent = '+' + (listWords.length - limit) + ' more';
    els.words.appendChild(li);
  }
  els.allWordsLabel.textContent =
    likelyCount && likelyCount < listWords.length
      ? 'See all ' + listWords.length.toLocaleString() + ' matches, ' +
        likelyCount.toLocaleString() + ' likely'
      : 'See all ' + listWords.length.toLocaleString() + ' possible answers';
  els.allWords.hidden = false;
  els.allWords.open = listWords.length <= 8;
}

// ---- Solving ---------------------------------------------------------------

function solve(opts) {
  const explicit = opts && opts.explicit;
  const rows = readBoard();
  const fullyTyped = rows.filter((r) => r.letters.every((l) => /[a-z]/.test(l)));
  if (!fullyTyped.length) {
    if (explicit) setStatus('Enter at least one full guess row first.', true);
    showEmptyState();
    return;
  }
  setStatus('');
  const candidates = WordleSolver.filterCandidates(fullyTyped, VALID);
  if (!candidates.length) {
    renderResults(candidates, null, WordleSolver.explainConflict(fullyTyped));
    return;
  }

  let best, listWords;
  const n = candidates.length;
  // In hard mode the suggested guess must reuse every revealed hint, so we
  // limit the probe words to legal ones. The answer list is unaffected: every
  // possible answer already satisfies the hints.
  const hard = els.hardMode && els.hardMode.checked
    ? WordleSolver.rowConstraints(fullyTyped) : null;
  if (n <= ENTROPY_MAX) {
    const scored = WordleSolver.rankByEntropy(candidates, { probes: n <= PROBE_MAX, hard });
    best = scored[0]; // may be a non-answer probe
    listWords = likelyFirst(scored.filter((s) => s.isAnswer).map((s) => s.word));
  } else {
    const ranked = WordleSolver.rankCandidates(candidates);
    // Prefer a classic answer as the suggested guess when one ranks near the
    // top, so early-game advice stays on common words rather than obscure ones.
    const known = ranked.find((r) => ANSWERS_SET.has(r.word));
    best = { word: (known || ranked[0]).word, isAnswer: true };
    listWords = likelyFirst(ranked.map((r) => r.word));
  }
  renderResults(candidates, { best, listWords });
}

// ---- Screenshot handling ---------------------------------------------------

function showPreview(src) {
  let img = els.preview.querySelector('img');
  if (!img) {
    img = document.createElement('img');
    img.alt = 'The screenshot the board was read from';
    els.preview.insertBefore(img, els.preview.firstChild);
  }
  img.src = src;
  els.preview.hidden = false;
}
function clearPreview() {
  const img = els.preview.querySelector('img');
  if (img) img.remove();
  els.preview.hidden = true;
}

let _readingImage = false;
async function handleImage(src) {
  if (!window.WordleVision) { setStatus('Vision module not loaded.', true); return; }
  // A screenshot read is async and shares one OCR worker; ignore a second
  // image dropped/pasted while the first is still in flight rather than
  // interleaving two reads into the same board.
  if (_readingImage) { setStatus('Still reading the previous screenshot…'); return; }
  _readingImage = true;
  showPreview(src);
  els.solve.disabled = true;
  setBusy(true, 'Loading image…');
  announce('Reading your screenshot, please wait.');
  try {
    const { rows } = await WordleVision.parseScreenshot(src, (m) => setStatus(m));
    if (!rows.length) {
      setStatus('Could not find a Wordle grid. You can enter it manually below.', true);
    } else {
      renderBoard(rows);
      updateBoardHint();
      saveBoard();
      const msg = 'Read ' + rows.length + ' row(s). Click any tile to fix its color.';
      setStatus(msg);
      announce(msg);
      solve();
    }
  } catch (e) {
    console.error(e);
    setStatus('Failed to read image: ' + e.message, true);
  } finally {
    _readingImage = false;
    setBusy(false);
    els.solve.disabled = false;
  }
}

function fileToDataURL(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}

async function onFiles(files) {
  // getAsFile() and empty drags can yield null/undefined entries.
  const file = Array.from(files || []).find((f) => f && f.type && f.type.startsWith('image/'));
  if (!file) { setStatus('That was not an image.', true); return; }
  try {
    handleImage(await fileToDataURL(file));
  } catch (e) {
    setStatus('Could not open that file.', true);
  }
}

// ---- Wiring ----------------------------------------------------------------

els.drop.tabIndex = 0;
els.drop.setAttribute('role', 'button');
els.drop.addEventListener('click', () => els.file.click());
els.drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.file.click(); }
});
els.file.addEventListener('change', (e) => onFiles(e.target.files));
['dragenter', 'dragover'].forEach((ev) =>
  els.drop.addEventListener(ev, (e) => { e.preventDefault(); els.drop.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) =>
  els.drop.addEventListener(ev, (e) => { e.preventDefault(); els.drop.classList.remove('drag'); }));
els.drop.addEventListener('drop', (e) => onFiles(e.dataTransfer.files));
window.addEventListener('paste', (e) => {
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;
  for (const it of items) {
    if (it.type.startsWith('image/')) {
      const file = it.getAsFile();
      if (file) onFiles([file]); // getAsFile() can return null
      break;
    }
  }
});
els.removePreview.addEventListener('click', clearPreview);

els.addRow.addEventListener('click', () => {
  const row = addRow();
  updateBoardHint();
  saveBoard();
  const first = row.querySelector('.tile');
  if (first) first.focus({ preventScroll: true });
});
els.clearGrid.addEventListener('click', () => {
  renderBoard(null);
  showEmptyState();
  setStatus('');
  clearPreview();
  updateBoardHint();
  saveBoard();
  announce('Board cleared.');
  focusFirstTile();
});
els.solve.addEventListener('click', () => solve({ explicit: true }));
if (els.hardMode) {
  els.hardMode.addEventListener('change', () => {
    try { localStorage.setItem(HARD_KEY, els.hardMode.checked ? '1' : '0'); } catch (e) { /* private mode */ }
    solve();
  });
}

// Init
if (els.startCount) els.startCount.textContent = VALID.length.toLocaleString();
try { if (els.hardMode && localStorage.getItem(HARD_KEY) === '1') els.hardMode.checked = true; } catch (e) { /* private mode */ }
const _saved = loadBoard();
renderBoard(_saved);
updateBoardHint();
if (_saved) solve(); else showEmptyState();
focusFirstTile();

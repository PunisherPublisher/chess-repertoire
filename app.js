import { Chess } from './lib/chess.js';
import { firebaseConfig } from './firebase-config.js';

// ---------- Settings ----------
const STORE_KEY = 'chessrep.v1';
const TOKEN_KEY = 'chessrep.token';
const EXPLORER_URL = 'https://explorer.lichess.ovh/lichess';
const EXPLORER_KEY = 'chessrep.explorer';
// Lichess groups games into rating buckets: 1600 means 1600–1799, 2500 means 2500 and up.
const BUCKETS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];
const NO_LIMIT = 9999;
const explorerOpts = { ratingMin: 1600, ratingMax: 2000, minShare: 0, engineLines: 3, searchDepth: 2, minGames: 100 };

function loadExplorerOpts() {
  try {
    const o = JSON.parse(localStorage.getItem(EXPLORER_KEY) || 'null');
    if (o) {
      if (BUCKETS.includes(o.ratingMin)) explorerOpts.ratingMin = o.ratingMin;
      if (BUCKETS.includes(o.ratingMax) || o.ratingMax === NO_LIMIT) explorerOpts.ratingMax = o.ratingMax;
      if (o.minShare >= 0 && o.minShare <= 50) explorerOpts.minShare = o.minShare;
      if (Number.isInteger(o.engineLines) && o.engineLines >= 0 && o.engineLines <= 5) explorerOpts.engineLines = o.engineLines;
      if ([1, 2, 3].includes(o.searchDepth)) explorerOpts.searchDepth = o.searchDepth;
      if (Number.isInteger(o.minGames) && o.minGames >= 1) explorerOpts.minGames = o.minGames;
    }
  } catch {}
  if (explorerOpts.ratingMax <= explorerOpts.ratingMin) explorerOpts.ratingMax = NO_LIMIT;
}
function saveExplorerOpts() { try { localStorage.setItem(EXPLORER_KEY, JSON.stringify(explorerOpts)); } catch {} }

function explorerParams() {
  const ratings = BUCKETS.filter((b) => b >= explorerOpts.ratingMin && b < explorerOpts.ratingMax);
  return `variant=standard&speeds=blitz,rapid,classical&ratings=${ratings.join(',')}&moves=40&topGames=0&recentGames=0`;
}

function ratingLabel() {
  const { ratingMin: lo, ratingMax: hi } = explorerOpts;
  if (lo === 0 && hi === NO_LIMIT) return 'all ratings';
  if (hi === NO_LIMIT) return `${lo}+`;
  if (lo === 0) return `under ${hi}`;
  return `${lo}–${hi}`;
}
const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟︎' };
const FILES = 'abcdefgh';

// ---------- State ----------
// A tree node is { san, children: [node] }. The root has no san.
const state = {
  side: 'white',
  trees: { white: { children: [] }, black: { children: [] } },
  paths: { white: [], black: [] },
  drafts: { white: null, black: null },
  flipped: false,
  selected: null,
};

const $ = (id) => document.getElementById(id);
const tree = () => state.trees[state.side];
const path = () => (practice.on ? practice.session?.path ?? [] : state.paths[state.side]);
const myColor = () => (state.side === 'white' ? 'w' : 'b');

function validTree(node, isRoot = true) {
  if (!node || !Array.isArray(node.children)) return false;
  if (!isRoot && typeof node.san !== 'string') return false;
  return node.children.every((c) => validTree(c, false));
}

function load() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (data) {
      for (const s of ['white', 'black']) {
        if (validTree(data[s])) state.trees[s] = data[s]; // the app always opens at the start position
      }
      if (data.side === 'white' || data.side === 'black') state.side = data.side;
    }
  } catch { /* start empty */ }
}

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      white: state.trees.white, black: state.trees.black, paths: state.paths, side: state.side,
    }));
  } catch { /* storage blocked */ }
  noteLocalChange('repertoire');
}

function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } }
function setToken(t) { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch {} }

// Keep only the part of a path that exists in the tree.
function trimPath(root, p) {
  const out = [];
  let node = root;
  for (const san of p) {
    const next = node.children.find((c) => c.san === san);
    if (!next) break;
    out.push(san);
    node = next;
  }
  return out;
}

// The saved tree node for a path, or null if the path goes through unsaved moves.
function nodeAt(p) {
  let node = tree();
  for (const san of p) {
    node = node.children.find((c) => c.san === san);
    if (!node) return null;
  }
  return node;
}

// ---------- Unsaved moves ----------
// The draft is the line you are exploring. Its first part may already be saved;
// moves past savedLen(draft) are new and only go into the tree when you click Save.
const draft = () => state.drafts[state.side];
const savedLen = (p) => trimPath(tree(), p).length;
function commonLen(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}
function unsavedCount() {
  const d = draft();
  return d ? d.length - savedLen(d) : 0;
}
function applyPath(newP) {
  const d = draft();
  const insideDraft = d && commonLen(d, newP) === newP.length;
  if (!insideDraft) state.drafts[state.side] = savedLen(newP) < newP.length ? newP.slice() : null;
  state.paths[state.side] = newP;
}

function positionAt(p) {
  const chess = new Chess();
  let last = null;
  for (const san of p) last = chess.move(san);
  return { chess, last };
}

function countMoves(node) {
  return 1 + node.children.reduce((n, c) => n + countMoves(c), 0);
}

function countLines(node) {
  return node.children.length ? node.children.reduce((n, c) => n + countLines(c), 0) : 1;
}

function moveLabel(ply, san) {
  const n = Math.floor(ply / 2) + 1;
  return ply % 2 === 0 ? `${n}. ${san}` : `${n}... ${san}`;
}

// ---------- Confirm bar ----------
let confirmAction = null;
let cancelAction = null;
let confirmTag = '';
// opts.noLabel / opts.onNo: a second choice instead of plain Cancel; opts.tag names the question.
function askConfirm(text, yesLabel, onYes, opts = {}) {
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = yesLabel;
  $('confirm-no').textContent = opts.noLabel || 'Cancel';
  confirmAction = onYes;
  cancelAction = opts.onNo || null;
  confirmTag = opts.tag || '';
  $('confirm').hidden = false;
  $('confirm-yes').focus();
}
function closeConfirm() { $('confirm').hidden = true; confirmAction = null; cancelAction = null; confirmTag = ''; }
const asking = (tag) => !$('confirm').hidden && confirmTag === tag;

// ---------- Editing the tree ----------
// Playing a move only moves along the line; new moves stay unsaved until Save.
function playMove(san) { goTo([...path(), san]); }

function saveDraft() {
  const d = draft();
  if (!d) return;
  const k = savedLen(d);
  if (k >= d.length) { state.drafts[state.side] = null; return refresh(); }
  let node = nodeAt(d.slice(0, k));
  for (let i = k; i < d.length; i++) {
    const n = { san: d[i], children: [] };
    node.children.push(n);
    node = n;
  }
  state.drafts[state.side] = null;
  save();
  refresh();
}

function deleteCurrent() {
  const p = path();
  if (!p.length) return;
  // An unsaved move: just drop it and everything after it.
  if (savedLen(p) < p.length) {
    const rest = p.slice(0, -1);
    state.drafts[state.side] = savedLen(rest) < rest.length ? rest : null;
    state.paths[state.side] = rest;
    return refresh();
  }
  const parent = nodeAt(p.slice(0, -1));
  const node = nodeAt(p);
  const n = countMoves(node);
  const label = moveLabel(p.length - 1, node.san);
  const doDelete = () => {
    parent.children = parent.children.filter((c) => c !== node);
    const d = draft();
    if (d && commonLen(d, p) === p.length) state.drafts[state.side] = null;
    p.pop();
    save();
    refresh();
  };
  if (n === 1) return doDelete();
  askConfirm(`Delete ${label} and the ${n - 1} moves after it?`, 'Delete', doDelete);
}

// ---------- Navigation ----------
function goTo(p) {
  state.selected = null;
  closeConfirm();
  applyPath(p); // leaving an unsaved line simply drops it
  save();
  refresh();
}
// The next move: along the unsaved line if you are on it, otherwise the first saved move.
function nextMove(p) {
  const d = draft();
  if (d && d.length > p.length && commonLen(d, p) === p.length) return d[p.length];
  return nodeAt(p)?.children[0]?.san ?? null;
}
function back() { if (path().length) goTo(path().slice(0, -1)); }
function forward() { const m = nextMove(path()); if (m) goTo([...path(), m]); }
function toStart() { goTo([]); }
function toEnd() {
  const p = path().slice();
  for (let m = nextMove(p); m; m = nextMove(p)) p.push(m);
  goTo(p);
}

// ---------- Board ----------
const boardEl = $('board');
let drag = null;

function orientationWhite() { return (state.side === 'white') !== state.flipped; }

function renderBoard() {
  const { chess, last } = positionAt(path());
  moveSound(path(), last);
  const targets = state.selected ? chess.moves({ square: state.selected, verbose: true }) : [];
  const targetMap = new Map(targets.map((m) => [m.to, m]));
  const white = orientationWhite();
  let checkSq = null;
  if (chess.inCheck()) {
    for (const row of chess.board()) for (const pc of row) {
      if (pc && pc.type === 'k' && pc.color === chess.turn()) checkSq = pc.square;
    }
  }

  boardEl.innerHTML = '';
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const file = white ? f : 7 - f;
      const rank = white ? 7 - r : r;
      const sq = FILES[file] + (rank + 1);
      const el = document.createElement('div');
      el.className = 'sq ' + ((file + rank) % 2 ? 'light' : 'dark');
      el.dataset.sq = sq;
      if (last && (last.from === sq || last.to === sq)) el.classList.add('last');
      if (state.selected === sq) el.classList.add('sel');
      if (checkSq === sq) el.classList.add('check');
      const t = targetMap.get(sq);
      if (t) { el.classList.add('target'); if (t.captured) el.classList.add('capture'); }

      const pc = chess.get(sq);
      if (pc) {
        const p = document.createElement('span');
        p.className = `piece ${pc.color}`;
        p.textContent = GLYPH[pc.type];
        if (drag?.moved && drag.from === sq) p.classList.add('dragging');
        el.append(p);
      }
      if (r === 7) el.insertAdjacentHTML('beforeend', `<span class="coord file">${FILES[file]}</span>`);
      if (f === 0) el.insertAdjacentHTML('beforeend', `<span class="coord rank">${rank + 1}</span>`);
      boardEl.append(el);
    }
  }
  drawArrows();
}

// When the opponent is to move: blue arrows for replies you have saved,
// red arrows for replies you have not covered yet. Thicker = played more often.
// Uses the same "hide moves under %" limit as the explorer.
// In Practice mode: only a green arrow for the right move after a wrong answer.
const SVG_NS = 'http://www.w3.org/2000/svg';
function drawArrows() {
  boardEl.querySelector('.arrows')?.remove();
  const p = path();
  const { chess } = positionAt(p);
  if (chess.isGameOver()) return;
  const arrows = []; // { san, cls, width, title }, drawn in order

  if (practice.on) {
    for (const san of practice.session?.hint ?? []) {
      arrows.push({ san, cls: 'hint', width: 0.16, title: `Your repertoire move: ${san}` });
    }
  } else if (chess.turn() !== myColor()) {
    const data = cache.get(cacheKey(chess.fen()));
    if (data && data.moves.length) {
      const total = data.white + data.draws + data.black;
      const covered = new Set((nodeAt(p)?.children ?? []).map((c) => c.san));
      // Draw the most played last so it sits on top.
      data.moves
        .map((m) => ({ san: m.san, share: total ? (m.white + m.draws + m.black) / total : 0 }))
        .filter((m) => covered.has(m.san) || m.share * 100 >= explorerOpts.minShare)
        .sort((a, b) => a.share - b.share)
        .forEach((m) => {
          const cls = covered.has(m.san) ? 'cov' : 'gap';
          arrows.push({
            san: m.san, cls, width: 0.07 + Math.sqrt(m.share) * 0.2,
            title: `${m.san} · ${Math.round(m.share * 100)}% · ${cls === 'cov' ? 'in your repertoire' : 'not covered'}`,
          });
        });
    }
  }
  if (!arrows.length) return;

  const white = orientationWhite();
  const center = (sq) => {
    const f = FILES.indexOf(sq[0]);
    const r = Number(sq[1]) - 1;
    return white ? [f + 0.5, 7 - r + 0.5] : [7 - f + 0.5, r + 0.5];
  };

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'arrows');
  svg.setAttribute('viewBox', '0 0 8 8');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<defs>' + ['cov', 'gap', 'hint'].map((c) =>
    `<marker id="head-${c}" viewBox="0 0 10 10" refX="4" refY="5" markerWidth="3" markerHeight="3" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="${c}"/></marker>`).join('') + '</defs>';

  for (const a of arrows) {
    let mv;
    try { mv = new Chess(chess.fen()).move(a.san); } catch { continue; }
    const [x1, y1] = center(mv.from);
    const [x2, y2] = center(mv.to);
    // Stop short of the target centre so the head lands inside the square.
    const len = Math.hypot(x2 - x1, y2 - y1);
    const k = (len - 0.32) / len;
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', x1);
    line.setAttribute('y1', y1);
    line.setAttribute('x2', x1 + (x2 - x1) * k);
    line.setAttribute('y2', y1 + (y2 - y1) * k);
    line.setAttribute('class', a.cls);
    line.setAttribute('stroke-width', a.width.toFixed(3));
    line.setAttribute('marker-end', `url(#head-${a.cls})`);
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = a.title;
    line.append(title);
    svg.append(line);
  }
  boardEl.append(svg);
}

function tryMoveTo(sq) {
  const { chess } = positionAt(path());
  const from = state.selected;
  state.selected = null;
  if (from) {
    const legal = chess.moves({ square: from, verbose: true }).find((m) => m.to === sq);
    if (legal) {
      const res = chess.move({ from, to: sq, promotion: 'q' });
      if (practice.on) practiceAnswer(res.san);
      else playMove(res.san);
      return;
    }
  }
  renderBoard();
}

function squareFromPoint(x, y) {
  const el = document.elementFromPoint(x, y);
  return el?.closest?.('.sq')?.dataset.sq || null;
}

boardEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const sq = e.target.closest('.sq')?.dataset.sq;
  if (!sq) return;
  const { chess } = positionAt(path());
  const pc = chess.get(sq);
  if (pc && pc.color === chess.turn()) {
    drag = { from: sq, wasSelected: state.selected === sq, x: e.clientX, y: e.clientY, moved: false, ghost: null, glyph: GLYPH[pc.type], color: pc.color };
    state.selected = sq;
    renderBoard();
    boardEl.setPointerCapture(e.pointerId);
    e.preventDefault();
  } else {
    tryMoveTo(sq);
  }
});

boardEl.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) {
    drag.moved = true;
    const g = document.createElement('span');
    g.className = `piece ${drag.color} ghost-piece`;
    g.textContent = drag.glyph;
    g.style.fontSize = getComputedStyle(boardEl.querySelector('.piece')).fontSize;
    document.body.append(g);
    drag.ghost = g;
    renderBoard();
  }
  if (drag.ghost) { drag.ghost.style.left = e.clientX + 'px'; drag.ghost.style.top = e.clientY + 'px'; }
});

function endDrag(e, cancelled) {
  if (!drag) return;
  const d = drag;
  drag = null;
  d.ghost?.remove();
  if (cancelled) { renderBoard(); return; }
  const target = squareFromPoint(e.clientX, e.clientY);
  if (d.moved) {
    if (target && target !== d.from) tryMoveTo(target);
    else renderBoard();
  } else if (d.wasSelected) {
    state.selected = null;
    renderBoard();
  }
}
boardEl.addEventListener('pointerup', (e) => endDrag(e, false));
boardEl.addEventListener('pointercancel', (e) => endDrag(e, true));

// ---------- Explorer ----------
// All Lichess requests go through one queue: one at a time, results cached per
// filter + position. The explorer panel jumps the queue; chance lookups wait their turn.
const cache = new Map();
const inflight = new Map();
const failed = new Set();
const queue = [];
let pumping = false;
let pausedUntil = 0;
let authFailed = false;
let chanceTimer = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cacheKey = (fen) => explorerParams() + '|' + fen;

// Every answer from Lichess is also saved on this PC (IndexedDB), so positions you have
// looked at before work offline and load instantly. Saved answers older than a month
// are fetched again when you look at them while online.
const IDB_NAME = 'chessrep';
const IDB_STORE = 'explorer';
const REFRESH_AFTER = 30 * 864e5;
const savedAt = new Map(); // cache key -> when Lichess sent it
let idb = null;

function openIdb() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function loadSavedExplorer() {
  idb = await openIdb();
  if (!idb) return;
  await new Promise((resolve) => {
    try {
      const req = idb.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve();
        if (c.value?.data && !cache.has(c.key)) {
          cache.set(c.key, c.value.data);
          savedAt.set(c.key, c.value.t || 0);
        }
        c.continue();
      };
      req.onerror = () => resolve();
    } catch { resolve(); }
  });
}

function storeExplorer(key, data) {
  const t = Date.now();
  savedAt.set(key, t);
  try { idb?.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).put({ data, t }, key); } catch {}
}

const isOld = (key) => navigator.onLine && Date.now() - (savedAt.get(key) ?? Date.now()) > REFRESH_AFTER;

function loadExplorer(fen, priority = false, fresh = false) {
  const key = cacheKey(fen);
  if (cache.has(key) && !fresh) return Promise.resolve(cache.get(key));
  return enqueue({ key, kind: 'explorer', url: `${EXPLORER_URL}?${explorerParams()}&fen=${encodeURIComponent(fen)}` }, priority);
}

// One request per position at a time; a priority request jumps the queue.
function enqueue(job, priority) {
  const known = inflight.get(job.key);
  if (known) {
    if (priority && queue.includes(known)) { queue.splice(queue.indexOf(known), 1); queue.unshift(known); }
    return known.promise;
  }
  job.promise = new Promise((res, rej) => { job.resolve = res; job.reject = rej; });
  inflight.set(job.key, job);
  priority ? queue.unshift(job) : queue.push(job);
  pump();
  return job.promise;
}

let evalArrived = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  while (queue.length) {
    const wait = pausedUntil - Date.now();
    if (wait > 0) await sleep(wait);
    const job = queue.shift();
    const isEval = job.kind === 'eval';
    const token = getToken();
    let retry = false;
    try {
      const res = await fetch(isEval ? evalUrl(job) : job.url,
        { headers: token && !isEval ? { Authorization: `Bearer ${token}` } : {} });
      if (isEval && res.status === 404 && job.multiPv > 1) {
        job.multiPv = 1; // no 5-line evaluation saved: ask for the best line only
        queue.unshift(job);
        retry = true;
      } else if (res.ok || (isEval && res.status === 404)) {
        const data = isEval ? slimEval(res.ok ? await res.json() : null) : await res.json();
        cache.set(job.key, data);
        storeExplorer(job.key, data);
        job.resolve(data);
        if (isEval) evalArrived = true;
        clearTimeout(chanceTimer);
        chanceTimer = setTimeout(dataArrived, 120);
      } else {
        if (res.status === 429) pausedUntil = Date.now() + 60000;
        if (!isEval && (res.status === 401 || res.status === 403)) authFailed = true;
        else if (res.status !== 429) failed.add(job.key);
        job.reject(Object.assign(new Error('http'), { status: res.status }));
      }
    } catch (e) {
      job.reject(e);
    }
    if (!retry) inflight.delete(job.key);
    await sleep(100);
  }
  pumping = false;
}

// New Lichess data: redraw what uses it (tree rows, and the explorer when evaluations came in).
function dataArrived() {
  if (map.on) { renderMap(); evalArrived = false; return; }
  renderTree();
  if (evalArrived && !practice.on) {
    const data = cache.get(cacheKey(positionAt(path()).chess.fen()));
    if (data) renderExplorer(data);
  }
  evalArrived = false;
}

function requestExplorer() {
  const fen = positionAt(path()).chess.fen();
  const key = cacheKey(fen);
  if (cache.has(key)) {
    renderExplorer(cache.get(key));
    // A month-old saved answer: show it, and quietly get the current numbers.
    if (isOld(key) && !inflight.has(key)) {
      loadExplorer(fen, true, true).then(
        (data) => { if (cacheKey(positionAt(path()).chess.fen()) === key) renderExplorer(data); },
        () => {},
      );
    }
    return;
  }
  $('explorer').innerHTML = '<p class="ex-msg">Loading moves…</p>';
  renderLineBar();
  loadExplorer(fen, true).then(
    (data) => { if (cacheKey(positionAt(path()).chess.fen()) === key) renderExplorer(data); },
    (err) => { if (cacheKey(positionAt(path()).chess.fen()) === key) showExplorerError(err.status); },
  );
}

function showExplorerError(status) {
  let msg;
  if (status === 401 || status === 403) {
    msg = getToken()
      ? 'Lichess did not accept your login. Log in with Lichess again.'
      : 'The Lichess explorer needs you to log in with your Lichess account (free).';
  } else if (status === 429) {
    msg = 'Lichess is limiting requests. Wait a minute, then retry.';
  } else if (status) {
    msg = `Lichess returned an error (${status}).`;
  } else {
    msg = 'Could not reach Lichess. Check your internet connection. Positions you have looked at before still work offline.';
  }
  $('explorer').innerHTML = '';
  const p = document.createElement('div');
  p.className = 'ex-msg';
  p.textContent = msg;
  const btns = document.createElement('div');
  btns.className = 'row-btns';
  if (status === 401 || status === 403) {
    const add = document.createElement('button');
    add.className = 'primary';
    add.textContent = 'Log in with Lichess';
    add.addEventListener('click', lichessLogin);
    btns.append(add);
  }
  const retry = document.createElement('button');
  retry.textContent = 'Retry';
  retry.addEventListener('click', () => { authFailed = false; failed.clear(); requestExplorer(); });
  btns.append(retry);
  p.append(btns);
  $('explorer').append(p);
}

// ---------- Chance of reaching a position ----------
// Your moves count as 100%; each opponent move counts as its share of Lichess games
// from the position before it. Returns null while some of that data is still loading.
function shareOf(data, san) {
  const total = data.white + data.draws + data.black;
  const m = data.moves.find((x) => x.san === san);
  return total && m ? (m.white + m.draws + m.black) / total : 0;
}

function wantData(fen) {
  const key = cacheKey(fen);
  if (authFailed || failed.has(key) || cache.has(key)) return;
  loadExplorer(fen).catch(() => {});
}

function reachChance(p) {
  const chess = new Chess();
  let chance = 1;
  let pending = false;
  for (const san of p) {
    if (chess.turn() !== myColor()) {
      const data = cache.get(cacheKey(chess.fen()));
      if (data) chance *= shareOf(data, san);
      else { pending = true; wantData(chess.fen()); }
    }
    chess.move(san);
  }
  return pending ? null : chance;
}

function fmtChance(c) {
  if (c === null) return '…';
  const v = c * 100;
  if (v === 0) return '0%';
  if (v < 0.1) return '<0.1%';
  return (v < 10 ? v.toFixed(1) : Math.round(v)) + '%';
}

// ---------- Your games (Lichess player explorer) ----------
// Below the Lichess database: how often *you* reached the current position in your own
// Lichess games (with the colour of this repertoire), how those games ended, and what was
// played next. The first time, Lichess has to go through all your games, which can take a
// minute: the answer streams in (one JSON line per update) and the pane fills as it comes.
// Answers are kept until the page is closed (your stats change as you play).
const PLAYER_URL = 'https://explorer.lichess.ovh/player';
const ME_KEY = 'chessrep.me';
const meOpts = { speed: 'all', period: 'all' };
const meCache = new Map(); // params|fen -> { data, done }
let meCtrl = null;         // the running request (only one at a time)
let meName = '';           // Lichess username behind a pasted token

function loadMeOpts() {
  try {
    const o = JSON.parse(localStorage.getItem(ME_KEY) || 'null');
    if (['all', 'bullet', 'blitz', 'rapid', 'classical'].includes(o?.speed)) meOpts.speed = o.speed;
    if (['all', '12', '3'].includes(o?.period)) meOpts.period = o.period;
  } catch {}
}
function saveMeOpts() { try { localStorage.setItem(ME_KEY, JSON.stringify(meOpts)); } catch {} }

function meParams(name) {
  const speeds = meOpts.speed === 'all' ? 'bullet,blitz,rapid,classical' : meOpts.speed;
  let since = '';
  if (meOpts.period !== 'all') {
    const d = new Date();
    d.setMonth(d.getMonth() - Number(meOpts.period));
    since = `&since=${d.toISOString().slice(0, 7)}`;
  }
  return `player=${encodeURIComponent(name)}&color=${state.side}&variant=standard&speeds=${speeds}`
    + `&modes=rated,casual&recentGames=0&moves=30${since}`;
}

// Username: from "Log in with Lichess", or asked from Lichess for a pasted token.
async function myLichessName() {
  if (lichessUser()) return lichessUser();
  if (meName) return meName;
  try {
    const res = await fetch(`${LICHESS}/api/account`, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (res.ok) meName = (await res.json()).username || '';
  } catch {}
  return meName;
}

function showMeMessage(text, withLogin = false) {
  const el = $('me');
  el.innerHTML = '';
  const p = document.createElement('div');
  p.className = 'ex-msg';
  p.textContent = text;
  if (withLogin) {
    const b = document.createElement('button');
    b.className = 'primary';
    b.textContent = 'Log in with Lichess';
    b.addEventListener('click', lichessLogin);
    const row = document.createElement('div');
    row.className = 'row-btns';
    row.append(b);
    p.append(row);
  }
  el.append(p);
}

async function requestMe() {
  if (!getToken()) {
    $('me-who').textContent = '';
    return showMeMessage('Log in with Lichess to see how you did from each position in your own games.', true);
  }
  const name = await myLichessName();
  if (!name) return showMeMessage('Could not get your Lichess name. Check your connection or log in with Lichess again.', true);
  if (practice.on || map.on) return;
  $('me-who').textContent = `${name} · as ${state.side}`;
  const fen = positionAt(path()).chess.fen();
  const params = meParams(name);
  const key = params + '|' + fen;
  const isCurrent = () => !practice.on && !map.on && key === meParams(name) + '|' + positionAt(path()).chess.fen();
  const hit = meCache.get(key);
  if (hit) {
    renderMe(hit.data, hit.done, fen);
    if (hit.done || meCtrl?.key === key) return;
  } else if (meCtrl?.key !== key) {
    $('me').innerHTML = '<p class="ex-msg">Loading your games…</p>';
  }
  if (meCtrl?.key === key) return;
  meCtrl?.abort();
  const ctrl = new AbortController();
  ctrl.key = key;
  meCtrl = ctrl;
  try {
    const res = await fetch(`${PLAYER_URL}?${params}&fen=${encodeURIComponent(fen)}`,
      { headers: { Authorization: `Bearer ${getToken()}` }, signal: ctrl.signal });
    if (!res.ok) throw Object.assign(new Error('http'), { status: res.status });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const take = (line) => {
      if (!line.trim()) return;
      const data = JSON.parse(line);
      meCache.set(key, { data, done: false });
      if (isCurrent()) renderMe(data, false, fen);
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { take(buf.slice(0, i)); buf = buf.slice(i + 1); }
    }
    take(buf);
    const last = meCache.get(key);
    if (last) { last.done = true; if (isCurrent()) renderMe(last.data, true, fen); }
  } catch (e) {
    if (e.name === 'AbortError') return;
    if (!isCurrent()) return;
    if (e.status === 401 || e.status === 403) showMeMessage('Lichess did not accept your login. Log in with Lichess again.', true);
    else if (e.status === 429) showMeMessage('Lichess is limiting requests. Wait a minute, then move to another position.');
    else showMeMessage(e.status ? `Lichess returned an error (${e.status}).` : 'Could not reach Lichess. Check your internet connection.');
  } finally {
    if (meCtrl === ctrl) meCtrl = null;
  }
}

// Win / draw / loss bar from your side.
function meBar(win, draw, loss) {
  const t = win + draw + loss;
  const w = pct(win, t), d = pct(draw, t), l = Math.max(0, 100 - w - d);
  const bar = document.createElement('span');
  bar.className = 'bar me-bar';
  bar.title = `${win} won · ${draw} drawn · ${loss} lost`;
  bar.innerHTML = `<span class="win" style="width:${w}%">${w >= 12 ? w + '%' : ''}</span>`
    + `<span class="d" style="width:${d}%">${d >= 12 ? d + '%' : ''}</span>`
    + `<span class="loss" style="width:${l}%">${l >= 12 ? l + '%' : ''}</span>`;
  return bar;
}
const myResult = (x) => (state.side === 'white'
  ? [x.white, x.draws, x.black]
  : [x.black, x.draws, x.white]);

function renderMe(data, done, fen) {
  const el = $('me');
  el.innerHTML = '';
  const [win, draw, loss] = myResult(data);
  const total = win + draw + loss;
  const filters = `${meOpts.speed === 'all' ? 'all speeds' : meOpts.speed}, ${$('me-period').selectedOptions[0].textContent.toLowerCase()}`;
  if (!total) {
    el.innerHTML = `<p class="ex-msg">${done
      ? `You have not had this position in your games as ${state.side} (${filters}).`
      : 'Lichess is looking through your games… The numbers fill in as it works.'}</p>`;
    return;
  }
  const sum = document.createElement('div');
  sum.className = 'me-summary';
  const big = document.createElement('div');
  big.className = 'me-big';
  big.textContent = `You reached this position in ${fmt(total)} game${total === 1 ? '' : 's'}`;
  sum.append(big, meBar(win, draw, loss));

  // Repertoire check: on your move, did you play what you saved?
  const node = nodeAt(path());
  const games = (m) => m.white + m.draws + m.black;
  const nextTotal = data.moves.reduce((s, m) => s + games(m), 0);
  if (fen.split(' ')[1] === myColor() && node?.children.length && nextTotal) {
    const rep = node.children.map((c) => c.san);
    const inRep = data.moves.filter((m) => rep.includes(m.san)).reduce((s, m) => s + games(m), 0);
    const others = data.moves.filter((m) => !rep.includes(m.san)).sort((a, b) => games(b) - games(a));
    const yours = rep.length === 1 ? `your repertoire move (${rep[0]})` : `a repertoire move (${rep.join(', ')})`;
    const check = document.createElement('div');
    check.className = 'me-check' + (inRep < nextTotal ? ' off' : '');
    check.textContent = inRep === nextTotal
      ? `You always played ${yours} here (${fmt(nextTotal)} game${nextTotal === 1 ? '' : 's'}).`
      : `You played ${yours} in ${fmt(inRep)} of ${fmt(nextTotal)} games; `
        + others.slice(0, 3).map((m) => `${m.san} ${fmt(games(m))} time${games(m) === 1 ? '' : 's'}`).join(', ') + '.';
    sum.append(check);
  }
  el.append(sum);

  if (data.moves.length) {
    const inTree = new Set((node?.children ?? []).map((c) => c.san));
    el.insertAdjacentHTML('beforeend', '<div class="ex-head"><span>Move</span><span>Games</span><span>Share</span><span>Your results</span></div>');
    for (const m of data.moves) {
      const t = games(m);
      const row = document.createElement('button');
      row.className = 'ex-row' + (inTree.has(m.san) ? ' in-tree' : '');
      row.title = `Play ${m.san}`;
      row.innerHTML = `<span class="ex-san"></span><span class="ex-num">${fmt(t)}</span><span class="ex-pct">${pct(t, nextTotal)}%</span>`;
      row.querySelector('.ex-san').textContent = m.san;
      row.append(meBar(...myResult(m)));
      row.addEventListener('click', () => playMove(m.san));
      el.append(row);
    }
  }
  el.insertAdjacentHTML('beforeend', `<p class="ex-total">${done ? '' : 'Still going through your games… '}Your games as ${state.side} (${filters}).</p>`);
}

// ---------- Engine evaluations (Lichess cloud) ----------
// Lichess keeps Stockfish evaluations of millions of positions, which covers nearly every
// opening position, usually at high depth. They are fetched like explorer data: through
// the same queue, saved on this PC, fetched again after a month. A position Lichess has no
// evaluation for shows "–". Scores are from White's side, like on Lichess (+ = White better).
const EVAL_URL = 'https://lichess.org/api/cloud-eval';
const MATE = 10000;
const MIN_EVAL_SHARE = 1; // explorer moves played less than this (%) are only evaluated when cheap
const evalKey = (fen) => 'eval|' + fen.split(' ').slice(0, 4).join(' ');
const evalUrl = (job) => `${EVAL_URL}?fen=${encodeURIComponent(job.fen)}&multiPv=${job.multiPv}`;

// Keep only what the app uses: depth, and the first move + score of each line.
function slimEval(e) {
  return {
    depth: e?.depth || 0,
    pvs: (e?.pvs || []).map((p) => ({ u: p.moves.split(' ')[0], cp: p.cp, mate: p.mate })),
  };
}

function wantEval(fen) {
  const key = evalKey(fen);
  if (cache.has(key) || failed.has(key) || inflight.has(key)) return;
  enqueue({ key, kind: 'eval', fen, multiPv: 5 }, false).catch(() => {});
}

// Score of a line in centipawns from White's side; mates count as ±(MATE - moves to mate).
const pvScore = (pv) => (pv.mate != null ? Math.sign(pv.mate) * (MATE - Math.abs(pv.mate)) : pv.cp);

function fmtScore(s) {
  if (Math.abs(s) > MATE - 1000) return (s > 0 ? '#' : '#-') + (MATE - Math.abs(s));
  const v = Math.abs(s / 100).toFixed(1);
  return v === '0.0' ? '0.0' : (s > 0 ? '+' : '−') + v;
}

// The UCI spellings of a move: Lichess writes castling as king-takes-rook (e1h1).
function uciOf(m) {
  const u = m.from + m.to + (m.promotion || '');
  if (m.flags.includes('k')) return [u, m.from + 'h' + m.from[1]];
  if (m.flags.includes('q')) return [u, m.from + 'a' + m.from[1]];
  return [u];
}

// Score after playing `san` in `fen` (White's side). undefined = still loading, null = unknown.
// askChild = false: only use what is already known (no request for the position after the move).
// The evaluation of the position before the move is asked for first: its best lines often
// already include the move, which saves a request.
function moveScore(fen, san, askChild = true) {
  let parent = cache.get(evalKey(fen));
  if (!parent) {
    if (!failed.has(evalKey(fen))) { wantEval(fen); return undefined; }
    parent = { pvs: [] };
  }
  const chess = new Chess(fen);
  let m;
  try { m = chess.move(san); } catch { return null; }
  const ucis = uciOf(m);
  const pv = parent.pvs.find((p) => ucis.includes(p.u));
  if (pv) return pvScore(pv);
  if (chess.isCheckmate()) return chess.turn() === 'w' ? -MATE : MATE;
  if (chess.isDraw()) return 0;
  const child = cache.get(evalKey(chess.fen()));
  if (!child) {
    if (!askChild) return null;
    wantEval(chess.fen());
    return failed.has(evalKey(chess.fen())) ? null : undefined;
  }
  return child.pvs.length ? pvScore(child.pvs[0]) : null;
}

// How much a move gives away, judged like Lichess does: by the drop in winning chances
// (-1 = lost, 1 = won) compared with the engine's best move.
const winChance = (s) => 2 / (1 + Math.exp(-0.00368208 * Math.max(-1000, Math.min(1000, s)))) - 1;
const JUDGEMENTS = [
  { drop: 0.3, mark: '??', cls: 'blunder', name: 'Blunder' },
  { drop: 0.2, mark: '?', cls: 'mistake', name: 'Mistake' },
  { drop: 0.1, mark: '?!', cls: 'inaccuracy', name: 'Inaccuracy' },
];

function judgeMove(fen, san) {
  const parent = cache.get(evalKey(fen));
  const s = moveScore(fen, san);
  if (!parent?.pvs.length || s == null) return null;
  const pov = fen.split(' ')[1] === 'w' ? 1 : -1;
  const best = parent.pvs[0];
  const drop = winChance(pov * pvScore(best)) - winChance(pov * s);
  const j = JUDGEMENTS.find((x) => drop >= x.drop);
  if (!j) return null;
  let bestSan = best.u;
  try { bestSan = new Chess(fen).move({ from: best.u.slice(0, 2), to: best.u.slice(2, 4), promotion: best.u[4] }).san; } catch {}
  return { ...j, text: `${j.name}: ${san} is ${fmtScore(s)}, the engine prefers ${bestSan} (${fmtScore(pvScore(best))}). Lichess cloud evaluation, depth ${parent.depth}.` };
}

// The engine's best moves here (up to 5, as many as Lichess has saved), above the explorer table.
// Moves hardly anyone plays are tagged "rare": possible surprise weapons.
function renderEngineLines(ex, fen, data, total) {
  const n = explorerOpts.engineLines;
  if (!n) return;
  const box = document.createElement('div');
  box.className = 'engine-lines';
  box.append(Object.assign(document.createElement('span'), { className: 'el-label', textContent: 'Engine' }));
  const here = cache.get(evalKey(fen));
  if (!here) {
    if (failed.has(evalKey(fen))) return;
    wantEval(fen);
    box.append(Object.assign(document.createElement('span'), { className: 'el-note', textContent: 'loading…' }));
  } else if (!here.pvs.length) {
    box.append(Object.assign(document.createElement('span'), { className: 'el-note', textContent: 'no evaluation for this position' }));
  } else {
    here.pvs.slice(0, n).forEach((pv, i) => {
      let san;
      try { san = new Chess(fen).move({ from: pv.u.slice(0, 2), to: pv.u.slice(2, 4), promotion: pv.u[4] }).san; } catch {}
      if (!san) { // castling written king-takes-rook (e1h1)
        try { san = new Chess(fen).move(pv.u[2] === 'h' ? 'O-O' : 'O-O-O').san; } catch { return; }
      }
      const m = data.moves.find((x) => x.san === san);
      const share = m && total ? (m.white + m.draws + m.black) / total : 0;
      const b = document.createElement('button');
      b.className = 'el-move' + (i === 0 ? ' best' : '');
      b.title = `Play ${san}. ${share ? `Played in ${fmtChance(share)} of games.` : 'Not played in these games.'}`;
      b.innerHTML = '<span class="el-rank"></span><span class="el-san"></span><span class="el-score"></span>';
      b.querySelector('.el-rank').textContent = `${i + 1}.`;
      b.querySelector('.el-san').textContent = san;
      b.querySelector('.el-score').textContent = fmtScore(pvScore(pv));
      if (share < MIN_EVAL_SHARE / 100) b.append(Object.assign(document.createElement('span'), { className: 'el-rare', textContent: 'rare' }));
      b.addEventListener('click', () => playMove(san));
      box.append(b);
    });
    if (here.pvs.length < n) {
      box.append(Object.assign(document.createElement('span'), { className: 'el-note', title: 'Lichess has saved fewer engine lines for this position.', textContent: `(${here.pvs.length} saved)` }));
    }
  }
  ex.append(box);
}

function markEl(j) {
  const el = document.createElement('span');
  el.className = 'judge ' + j.cls;
  el.textContent = j.mark;
  el.title = j.text;
  return el;
}

// ---------- Opening names ----------
// Lichess names a position only when it is a known opening position, so the
// current position takes the name of the latest named position on the way to it.
function openingAt(p) {
  const chess = new Chess();
  const fens = [chess.fen()];
  for (const san of p) { chess.move(san); fens.push(chess.fen()); }
  for (let i = fens.length - 1; i >= 0; i--) {
    const o = cache.get(cacheKey(fens[i]))?.opening;
    if (o) return o;
  }
  return null;
}

function renderPositionName() {
  const el = $('pos-name');
  const o = openingAt(path());
  el.innerHTML = '';
  if (!o) return;
  el.insertAdjacentHTML('beforeend', '<span class="eco"></span> <span class="name"></span>');
  el.querySelector('.eco').textContent = o.eco;
  el.querySelector('.name').textContent = o.name;
  el.title = `${o.eco} ${o.name}`;
}

// Name of the position at the end of a tree row, if Lichess has one for it.
function rowNameEl(p, currentName) {
  const fen = positionAt(p).chess.fen();
  const data = cache.get(cacheKey(fen));
  if (!data) { wantData(fen); return null; }
  const name = data.opening?.name;
  if (!name || name === currentName) return null;
  const el = document.createElement('span');
  el.className = 'oname';
  // Show only the part after the shared family name, e.g. "Exchange Variation".
  const short = currentName && name.startsWith(currentName.split(':')[0])
    ? name.split(':').slice(1).join(':').trim() || name
    : name;
  el.textContent = short;
  el.title = `${data.opening.eco} ${name}`;
  return el;
}

function chanceEl(p) {
  const el = document.createElement('span');
  el.className = 'chance';
  const c = reachChance(p);
  if (c === null && authFailed) el.hidden = true;
  el.textContent = fmtChance(c);
  el.title = `Chance of reaching this position when you play your repertoire moves (Lichess ${ratingLabel()}).`;
  return el;
}

const fmt = (n) => n.toLocaleString('en-US');
const pct = (n, t) => (t ? Math.round((n / t) * 100) : 0);

function renderExplorer(data) {
  drawArrows();
  const ex = $('explorer');
  ex.innerHTML = '';
  const total = data.white + data.draws + data.black;
  if (!data.moves.length) {
    ex.innerHTML = `<p class="ex-msg">No games from this position (${ratingLabel()}).</p>`;
    return;
  }
  const node = nodeAt(path());
  const inTree = new Set((node?.children ?? []).map((c) => c.san));
  // Moves already in your tree always show, even under the share limit.
  const shown = data.moves.filter((m) => inTree.has(m.san)
    || ((m.white + m.draws + m.black) / total) * 100 >= explorerOpts.minShare);
  const hidden = data.moves.length - shown.length;

  const fen = positionAt(path()).chess.fen();
  const myTurn = fen.split(' ')[1] === myColor();
  const bestU = cache.get(evalKey(fen))?.pvs[0]?.u;
  renderEngineLines(ex, fen, data, total);
  renderLineBar();
  const run = lineRuns.get(searchKey(fen));
  ex.classList.toggle('with-best', !!run);
  const bestHead = run ? `<span title="Your score (wins + half the draws) when you follow up with your best moves${run.myTurn ? '' : ' after this reply'}">Best</span>` : '';
  ex.insertAdjacentHTML('beforeend', `<div class="ex-head"><span>Move</span><span>Games</span><span>Share</span><span title="Engine evaluation after the move (Lichess cloud, + = White better)">Eval</span>${bestHead}<span>White / Draw / Black</span></div>`);
  for (const m of shown) {
    const t = m.white + m.draws + m.black;
    // Evaluation: rare moves only when Lichess's best lines already include them.
    const asked = inTree.has(m.san) || (t / total) * 100 >= MIN_EVAL_SHARE;
    const s = moveScore(fen, m.san, asked);
    const w = pct(m.white, t), d = pct(m.draws, t), b = Math.max(0, 100 - w - d);
    const row = document.createElement('button');
    row.className = 'ex-row' + (inTree.has(m.san) ? ' in-tree' : '');
    row.title = `Play ${m.san}`;
    row.innerHTML = `
      <span class="ex-san"></span>
      <span class="ex-num">${fmt(t)}</span>
      <span class="ex-pct">${pct(t, total)}%</span>
      <span class="ex-eval"></span>${run ? '<span class="ex-best"></span>' : ''}
      <span class="bar">
        <span class="w" style="width:${w}%">${w >= 12 ? w + '%' : ''}</span>
        <span class="d" style="width:${d}%">${d >= 12 ? d + '%' : ''}</span>
        <span class="b" style="width:${b}%">${b >= 12 ? b + '%' : ''}</span>
      </span>`;
    row.querySelector('.ex-san').textContent = m.san;
    const ev = row.querySelector('.ex-eval');
    ev.textContent = s === undefined ? '…' : s === null ? (asked ? '–' : '') : fmtScore(s);
    if (s === null && asked) ev.title = 'Lichess has no evaluation for this position';
    if (s != null) {
      let u = null;
      try { u = uciOf(new Chess(fen).move(m.san)); } catch {}
      if (u && u.includes(bestU)) { ev.classList.add('best'); ev.title = 'The engine’s best move'; }
      const j = myTurn && judgeMove(fen, m.san);
      if (j) ev.append(markEl(j));
    }
    if (run) {
      const cell = row.querySelector('.ex-best');
      const res = run.results.get(m.san);
      if (res) {
        cell.textContent = Math.round(res.v * 100) + '%';
        if (res.raw != null && res.v - res.raw >= 0.01) cell.classList.add('up');
        cell.title = lineTip(res, fen, m.san);
      } else if (t < explorerOpts.minGames) {
        cell.textContent = '–';
        cell.title = `Fewer than ${explorerOpts.minGames} games`;
      } else cell.textContent = run.done ? '–' : '…';
    }
    row.addEventListener('click', () => playMove(m.san));
    ex.append(row);
  }
  const hiddenNote = hidden ? ` · ${hidden} move${hidden === 1 ? '' : 's'} under ${explorerOpts.minShare}% hidden` : '';
  ex.insertAdjacentHTML('beforeend', `<p class="ex-total">${fmt(total)} games from this position (${ratingLabel()})${hiddenNote}</p>`);
  const here = cache.get(evalKey(fen));
  if (here?.pvs.length) {
    ex.insertAdjacentHTML('beforeend', `<p class="ex-total">Engine: ${fmtScore(pvScore(here.pvs[0]))} (Lichess cloud evaluation, depth ${here.depth})</p>`);
  }
}

// ---------- Good lines (best score with your best follow-ups) ----------
// A move's normal score averages every game after it, including the ones where that side
// went wrong later. Here a move is scored the way you would play it: on your turns your best
// move counts, on the opponent's turns their replies are averaged by how often Lichess
// players choose them (the most common ones, until 90% of their games are covered).
// Score = (wins + half the draws) / games, from your side. Moves with fewer than
// minGames games are not considered for you, and small samples are pulled toward the
// position's own score (SMOOTH virtual games), so a lucky 12-game move can't win.
const SMOOTH = 50;
const REPLY_COVER = 0.9;
const MY_CANDIDATES = 4;
const lineRuns = new Map(); // search key -> run
let lineRun = null;          // the running search, if any

const games = (x) => x.white + x.draws + x.black;
function myScore(x) {
  const t = games(x);
  return t ? ((myColor() === 'w' ? x.white : x.black) + x.draws / 2) / t : null;
}
const smoothScore = (m, prior) => (myScore(m) * games(m) + prior * SMOOTH) / (games(m) + SMOOTH);
const searchKey = (fen) => `${cacheKey(fen)}|${state.side}|${explorerOpts.searchDepth}|${explorerOpts.minGames}`;
// "3. Nc3" / "2... e6" for a move played in a position.
function numbered(fen, san) {
  const [, turn, , , , n] = fen.split(' ');
  return turn === 'w' ? `${n}. ${san}` : `${n}... ${san}`;
}

// Explorer data for the search: waits out Lichess's rate limit instead of giving up.
async function searchData(fen, run) {
  const key = cacheKey(fen);
  if (cache.has(key)) return cache.get(key);
  for (let tries = 0; tries < 4; tries++) {
    if (run.stopped) throw new Error('stopped');
    run.waiting++;
    renderLineBar();
    try {
      run.keys.add(key);
      return await loadExplorer(fen);
    } catch (e) {
      if (e.status !== 429 || run.stopped) return null;
    } finally {
      run.waiting--;
      run.loaded++;
      renderLineBar();
    }
  }
  return null;
}

// Your turn: the best of your candidate moves. Returns { v, san, then } or null (no data).
async function bestMine(fen, depth, run) {
  const memo = `m|${fen}|${depth}`;
  if (!run.memo.has(memo)) run.memo.set(memo, (async () => {
    const data = await searchData(fen, run);
    if (!data || !games(data)) return null;
    const prior = myScore(data);
    const cands = data.moves.filter((m) => games(m) >= explorerOpts.minGames)
      .sort((a, b) => games(b) - games(a)).slice(0, MY_CANDIDATES);
    if (!cands.length) return { v: prior, san: null };
    const scored = await Promise.all(cands.map((m) => myMoveValue(fen, m, prior, depth, run)));
    return scored.reduce((a, b) => (b.v > a.v ? b : a));
  })());
  return run.memo.get(memo);
}

// The value of one of your moves: its own score on your last move, else the opponent's
// replies weighed by how often they come.
async function myMoveValue(fen, m, prior, depth, run) {
  const own = smoothScore(m, prior);
  if (depth <= 1) return { v: own, san: m.san, raw: myScore(m) };
  const chess = new Chess(fen);
  chess.move(m.san);
  const r = await theirReplies(chess.fen(), depth - 1, own, run);
  return { v: r ? r.v : own, san: m.san, raw: myScore(m), replies: r?.replies };
}

// Opponent's turn: their common replies, each followed by your best answer.
async function theirReplies(fen, depth, fallback, run) {
  const data = await searchData(fen, run);
  if (!data || !games(data)) return null;
  const total = games(data);
  const prior = myScore(data);
  const picked = [];
  let covered = 0;
  for (const r of [...data.moves].sort((a, b) => games(b) - games(a))) {
    if (covered >= REPLY_COVER * total) break;
    picked.push(r);
    covered += games(r);
  }
  if (!picked.length) return { v: fallback, replies: [] };
  const replies = await Promise.all(picked.map(async (r) => {
    const chess = new Chess(fen);
    chess.move(r.san);
    const best = await bestMine(chess.fen(), depth, run);
    return { san: r.san, fen, share: games(r) / total, v: best ? best.v : smoothScore(r, prior), best };
  }));
  const w = replies.reduce((s, r) => s + r.share, 0);
  return { v: replies.reduce((s, r) => s + r.v * r.share, 0) / w, replies };
}

// Runs the search from the current position: every explorer move with enough games gets a
// best score, filled in as each one finishes.
async function findGoodLines() {
  if (lineRun) return;
  const fen = positionAt(path()).chess.fen();
  const data = cache.get(cacheKey(fen));
  if (!data) return;
  const run = {
    key: searchKey(fen), fen, results: new Map(), memo: new Map(), keys: new Set(),
    waiting: 0, loaded: 0, stopped: false, done: false, myTurn: fen.split(' ')[1] === myColor(),
  };
  lineRun = run;
  lineRuns.set(run.key, run);
  renderLineBar();
  const prior = myScore(data);
  const depth = explorerOpts.searchDepth;
  const moves = data.moves.filter((m) => games(m) >= explorerOpts.minGames);
  try {
    await Promise.all(moves.map(async (m) => {
      let res;
      if (run.myTurn) res = await myMoveValue(fen, m, prior, depth, run);
      else {
        const chess = new Chess(fen);
        chess.move(m.san);
        const best = await bestMine(chess.fen(), depth, run);
        res = { v: best ? best.v : smoothScore(m, prior), raw: myScore(m), best };
      }
      run.results.set(m.san, res);
      if (cacheKey(positionAt(path()).chess.fen()) === cacheKey(fen)) renderExplorer(data);
    }));
    run.done = true;
  } catch { /* stopped */ }
  lineRun = null;
  renderLineBar();
  if (cacheKey(positionAt(path()).chess.fen()) === cacheKey(fen)) renderExplorer(data);
}

function stopGoodLines() {
  const run = lineRun;
  if (!run) return;
  run.stopped = true;
  for (let i = queue.length - 1; i >= 0; i--) {
    const job = queue[i];
    if (run.keys.has(job.key)) {
      queue.splice(i, 1);
      inflight.delete(job.key);
      job.reject(Object.assign(new Error('stopped'), { status: 0 }));
    }
  }
  lineRuns.delete(run.key);
}

function renderLineBar() {
  const fen = positionAt(path()).chess.fen();
  const run = lineRuns.get(searchKey(fen));
  const btn = $('lines-find');
  const st = $('lines-status');
  const busyHere = lineRun && lineRun === run;
  btn.textContent = busyHere ? 'Stop' : run?.done ? 'Search again' : 'Find good lines';
  btn.disabled = (!!lineRun && !busyHere) || (!busyHere && !cache.has(cacheKey(fen)));
  btn.title = lineRun && !busyHere ? 'A search is running for another position' : '';
  if (busyHere) {
    st.textContent = `Searching… ${run.loaded} position${run.loaded === 1 ? '' : 's'} loaded`
      + (run.waiting ? `, ${run.waiting} waiting for Lichess` : '');
  } else if (lineRun) st.textContent = 'Searching another position…';
  else if (run?.done) st.textContent = 'Best column: score with your best follow-ups.';
  else st.textContent = '';
}

// The text behind a Best value: which replies were counted and your best answer to each.
function lineTip(res, fen, san) {
  const pctS = (v) => Math.round(v * 100) + '%';
  const out = [`Best ${pctS(res.v)} (normal ${res.raw == null ? '–' : pctS(res.raw)}), with your best follow-ups.`];
  const replyLines = (replies, indent) => {
    for (const r of replies ?? []) {
      const after = new Chess(r.fen);
      after.move(r.san);
      const ans = r.best?.san ? ' → ' + numbered(after.fen(), r.best.san) : '';
      out.push(`${indent}If ${numbered(r.fen, r.san)} (${Math.round(r.share * 100)}%)${ans}: ${pctS(r.v)}`);
      if (r.best?.replies && indent.length < 4) replyLines(r.best.replies, indent + '   ');
    }
  };
  if (res.replies) replyLines(res.replies, '');
  else if (res.best?.san) {
    const c = new Chess(fen);
    c.move(san);
    out.push(`Your best answer: ${numbered(c.fen(), res.best.san)}`);
    replyLines(res.best.replies, '');
  }
  return out.join('\n');
}

// ---------- Transpositions ----------
// The same position reached by different move orders in your tree. byKey: position ->
// every saved path that reaches it; byPath: path -> position. Rebuilt when the tree changes.
let transMemo = { key: '', value: null };
function transIndex() {
  const memoKey = state.side + JSON.stringify(tree());
  if (transMemo.key === memoKey) return transMemo.value;
  const byKey = new Map();
  const byPath = new Map();
  const walk = (node, chess, p) => {
    for (const c of node.children) {
      const next = new Chess(chess.fen());
      try { next.move(c.san); } catch { continue; }
      const cp = [...p, c.san];
      const k = posKey(next.fen());
      byPath.set(cp.join(' '), k);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(cp);
      walk(c, next, cp);
    }
  };
  walk(tree(), new Chess(), []);
  transMemo = { key: memoKey, value: { byKey, byPath } };
  return transMemo.value;
}

// Other saved move orders that reach the same position as `p` ([] if none).
function transpositionsOf(p) {
  if (!p.length) return [];
  const { byKey, byPath } = transIndex();
  const k = byPath.get(p.join(' '));
  return k ? byKey.get(k).filter((o) => !samePath(o, p)) : [];
}

// "1. Nf3 d5 2. d4 Nf6"
function lineText(p) {
  return p.map((san, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${san}` : san)).join(' ');
}

function transMarkEl(others) {
  const el = document.createElement('span');
  el.className = 'tp';
  el.textContent = '⇄';
  el.title = 'Same position also reached by:\n' + others.map(lineText).join('\n');
  return el;
}

// Below the move list: the other move orders to this position, and moves you saved
// there but not here (with a button to copy them, so both move orders get the same answer).
function renderTranspo() {
  const box = $('transpo');
  box.replaceChildren();
  const p = path();
  const here = nodeAt(p);
  const others = here ? transpositionsOf(p) : [];
  box.hidden = !others.length;
  if (!others.length) return;
  const head = document.createElement('div');
  head.append(Object.assign(document.createElement('span'), { className: 'tp', textContent: '⇄ ' }), 'Same position as: ');
  others.forEach((o, i) => {
    const b = document.createElement('button');
    b.className = 'tp-link';
    b.textContent = lineText(o);
    b.title = 'Go to this move order';
    b.addEventListener('click', () => goTo(o));
    if (i) head.append(' · ');
    head.append(b);
  });
  box.append(head);

  const mine = new Set(here.children.map((c) => c.san));
  const missing = new Map(); // san -> subtree from the other move order
  for (const o of others) {
    for (const c of nodeAt(o)?.children ?? []) {
      if (!mine.has(c.san)) missing.set(c.san, missing.has(c.san) ? mergeNodes(missing.get(c.san), c) : c);
    }
  }
  if (missing.size) {
    const ply = p.length;
    const row = document.createElement('div');
    row.className = 'tp-missing';
    row.append(`Saved there but not here: ${[...missing.keys()].map((san) => moveLabel(ply, san)).join(', ')} `);
    const copy = document.createElement('button');
    copy.className = 'ghost small';
    copy.textContent = 'Copy here';
    copy.title = 'Add these moves, with everything you saved after them, to this move order';
    copy.addEventListener('click', () => {
      here.children.push(...[...missing.values()].map((n) => JSON.parse(JSON.stringify(n))));
      save();
      refresh();
    });
    row.append(copy);
    box.append(row);
  }
}

// ---------- Tree view ----------
function samePath(a, b) { return a.length === b.length && a.every((s, i) => s === b[i]); }

function moveEl(san, p, ply, withNumber) {
  const el = document.createElement('span');
  el.className = 'mv';
  const mine = (ply % 2 === 0) === (state.side === 'white');
  if (mine) el.classList.add('mine');
  if (samePath(p, path())) el.classList.add('cur');
  if (withNumber) {
    const n = Math.floor(ply / 2) + 1;
    el.insertAdjacentHTML('beforeend', `<span class="num">${ply % 2 === 0 ? n + '.' : n + '...'}</span>`);
  }
  el.append(san);
  const others = transpositionsOf(p);
  if (others.length) el.append(transMarkEl(others));
  // Your moves get ?! / ? / ?? when the engine finds them clearly worse than its best move.
  if (mine) {
    const j = judgeMove(positionAt(p.slice(0, -1)).chess.fen(), san);
    if (j) el.append(markEl(j));
  }
  el.title = 'Go to this position';
  el.addEventListener('click', () => goTo(p));
  return el;
}

// Breadcrumb: the moves that lead to the current position. Unsaved moves are dashed;
// unsaved moves after the current position (when you stepped back) are faded.
function renderCrumbs() {
  const el = $('crumbs');
  el.innerHTML = '';
  const p = path();
  const d = draft();
  const line = d && commonLen(d, p) === p.length ? d : p;
  const saved = savedLen(line);
  const crumb = (label, target, cls) => {
    const b = document.createElement('button');
    b.className = 'crumb ' + cls;
    b.textContent = label;
    if (cls.includes('cur')) b.setAttribute('aria-current', 'step');
    b.addEventListener('click', () => goTo(target));
    return b;
  };
  el.append(crumb('Start', [], p.length ? '' : 'cur'));
  line.forEach((san, i) => {
    const cls = [i === p.length - 1 ? 'cur' : '', i >= saved ? 'unsaved' : '', i >= p.length ? 'ahead' : ''].join(' ');
    el.insertAdjacentHTML('beforeend', '<span class="sep" aria-hidden="true">›</span>');
    el.append(crumb(moveLabel(i, san), line.slice(0, i + 1), cls));
  });

  // Chance of the current position, and how much of the opponent's replies you cover here.
  const reach = document.createElement('span');
  reach.className = 'reach';
  const c = chanceEl(p);
  if (!c.hidden) {
    reach.append(c, ' of games');
    const { chess } = positionAt(p);
    const node = nodeAt(p);
    const data = cache.get(cacheKey(chess.fen()));
    if (node && data && chess.turn() !== myColor() && !chess.isGameOver()) {
      const covered = node.children.reduce((s, ch) => s + shareOf(data, ch.san), 0);
      const cov = document.createElement('span');
      cov.className = 'cover';
      cov.textContent = ` · replies cover ${fmtChance(covered)}`;
      cov.title = 'Share of opponent moves here that your repertoire answers.';
      reach.append(cov);
    }
    el.append(reach);
  }
}

const TREE_DEPTH = 3; // half-moves shown ahead of the current position
let treeBaseName = null; // opening name of the current position, set by renderTree

// One row = a run of moves with no branching, starting at `node`, cut off TREE_DEPTH moves ahead.
function branchItem(node, prefix, depthLeft) {
  const li = document.createElement('li');
  const row = document.createElement('div');
  row.className = 'row';
  let cur = node;
  let p = [...prefix, node.san];
  row.append(moveEl(cur.san, p, prefix.length, true));
  depthLeft--;
  while (cur.children.length === 1 && depthLeft > 0) {
    cur = cur.children[0];
    const ply = p.length;
    p = [...p, cur.san];
    row.append(moveEl(cur.san, p, ply, ply % 2 === 0));
    depthLeft--;
  }
  const nameEl = rowNameEl(p, treeBaseName);
  if (nameEl) row.append(nameEl);
  li.append(row);
  if (cur.children.length > 1 && depthLeft > 0) {
    li.append(branchList(cur, p, depthLeft));
  } else if (cur.children.length) {
    const lines = countLines(cur);
    const more = document.createElement('button');
    more.className = 'more';
    more.textContent = `+${lines}`;
    more.title = `${lines} more line${lines === 1 ? '' : 's'} after this. Click to go there.`;
    const target = p;
    more.addEventListener('click', () => goTo(target));
    row.append(more);
  }
  row.append(chanceEl(p));
  return li;
}

function branchList(node, prefix, depthLeft) {
  const ul = document.createElement('ul');
  ul.className = 'br';
  for (const c of node.children) ul.append(branchItem(c, prefix, depthLeft));
  return ul;
}

function renderTree() {
  const el = $('tree');
  el.innerHTML = '';
  const root = tree();
  const p = path();
  const here = nodeAt(p);
  $('tree-title').textContent = state.side === 'white' ? 'White repertoire' : 'Black repertoire';
  renderCrumbs();
  renderTranspo();
  renderPositionName();
  treeBaseName = openingAt(p)?.name ?? null;

  if (!root.children.length) {
    $('tree-stats').textContent = '';
    el.innerHTML = `<p class="empty">No moves yet. Play a move on the board or click one in the explorer to start your ${state.side} repertoire.</p>`;
    return;
  }
  const total = countLines(root);
  if (!here) {
    $('tree-stats').textContent = `${total} line${total === 1 ? '' : 's'} saved`;
    el.innerHTML = '<p class="empty">This position is not in your repertoire yet. Click Save under the board to add the new moves.</p>';
    return;
  }
  const fromHere = here.children.length ? countLines(here) : 0;
  $('tree-stats').textContent = p.length
    ? `${fromHere} of ${total} line${total === 1 ? '' : 's'} from here`
    : `${total} line${total === 1 ? '' : 's'} · ${countMoves(root) - 1} moves`;

  if (!here.children.length) {
    el.innerHTML = '<p class="empty">Your line ends here. Play a move to extend it.</p>';
    return;
  }
  const list = branchList(here, p, TREE_DEPTH);
  if (here.children.length === 1) list.classList.add('single');
  el.append(list);
}

// ---------- Practice (spaced repetition) ----------
// A card is a position where it is your move and your repertoire has an answer.
// Positions are identified by their FEN, so a transposition is one card.
// Each correct answer on a due card moves it one step up the ladder; a wrong answer
// sends it back to the first step (tomorrow). Cards are practised by playing lines
// from the start: the app plays the opponent, you play your moves.
const PRACTICE_KEY = 'chessrep.practice';
const LADDER = [1, 3, 7, 16, 35, 75, 150, 300]; // days until the next review
const NEW_PER_DAY = 10;
const OPPONENT_DELAY = 450; // ms before the app plays the opponent's move

// cards[side][posKey] = { step, due (day number), reps, lapses, ans (your moves when learned) }
const progress = { cards: { white: {}, black: {} }, daily: { day: 0, white: 0, black: 0 } };
const posKey = (fen) => fen.split(' ').slice(0, 4).join(' ');
const today = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 864e5);

function loadProgress() {
  try {
    const p = JSON.parse(localStorage.getItem(PRACTICE_KEY) || 'null');
    if (p?.cards?.white && p?.cards?.black) progress.cards = p.cards;
    if (p?.daily) progress.daily = { ...progress.daily, ...p.daily };
  } catch {}
}
function saveProgress() {
  try { localStorage.setItem(PRACTICE_KEY, JSON.stringify(progress)); } catch {}
  noteLocalChange('practice');
}
function newLeftToday() {
  if (progress.daily.day !== today()) progress.daily = { day: today(), white: 0, black: 0 };
  return Math.max(0, NEW_PER_DAY - (progress.daily[state.side] || 0));
}

// Every card position under `start` (a saved path), in tree order (earlier positions first).
// ans = all your moves in that position, across transpositions.
let indexMemo = { key: '', root: null, value: null };
function cardIndex(start = []) {
  // The whole-tree index is needed on every redraw (practice counter), so keep it
  // until the tree changes.
  const memoKey = start.length ? null : state.side + JSON.stringify(tree());
  if (memoKey && indexMemo.key === memoKey && indexMemo.root === tree()) return indexMemo.value;
  const value = buildCardIndex(start);
  if (memoKey) indexMemo = { key: memoKey, root: tree(), value };
  return value;
}

function buildCardIndex(start) {
  const index = new Map(); // posKey -> { ans:Set, depth }
  const nodeKeys = new Map(); // tree node -> Set of card keys in its subtree (itself included)
  const walk = (node, fen, depth) => {
    const keys = new Set();
    if (fen.split(' ')[1] === myColor() && node.children.length) {
      const k = posKey(fen);
      const e = index.get(k) ?? { ans: new Set(), depth };
      for (const c of node.children) e.ans.add(c.san);
      index.set(k, e);
      keys.add(k);
    }
    for (const c of node.children) {
      const next = new Chess(fen);
      try { next.move(c.san); } catch { continue; }
      for (const k of walk(c, next.fen(), depth + 1)) keys.add(k);
    }
    nodeKeys.set(node, keys);
    return keys;
  };
  const root = nodeAt(start);
  if (root) walk(root, positionAt(start).chess.fen(), start.length);
  for (const e of index.values()) e.ans = [...e.ans].sort().join(' ');
  return { index, nodeKeys };
}

// Removes practice records the tree no longer uses: positions that are gone from the
// repertoire, and records learned with an answer that has since changed (those count as
// new anyway). Runs when the app opens and whenever the saved moves change.
function pruneCards() {
  const keepSide = state.side;
  let removed = 0;
  try {
    for (const side of ['white', 'black']) {
      state.side = side; // buildCardIndex works on the current colour
      const { index } = buildCardIndex([]);
      const cards = progress.cards[side];
      for (const [k, c] of Object.entries(cards)) {
        if (index.get(k)?.ans !== c.ans) { delete cards[k]; removed++; }
      }
    }
  } finally {
    state.side = keepSide;
  }
  if (removed) saveProgress();
  return removed;
}

// A card whose answer changed since you learned it counts as new again.
function cardFor(key, ans) {
  const c = progress.cards[state.side][key];
  return c && c.ans === ans ? c : null;
}

function practiceCounts() {
  const { index } = cardIndex();
  const t = today();
  let due = 0;
  let fresh = 0;
  let next = Infinity;
  for (const [k, e] of index) {
    const c = cardFor(k, e.ans);
    if (!c) fresh++;
    else if (c.due <= t) due++;
    else next = Math.min(next, c.due);
  }
  return { due, fresh, newToday: Math.min(fresh, newLeftToday()), next, total: index.size };
}

function grade(key, ans, ok) {
  const t = today();
  const cards = progress.cards[state.side];
  const c = cardFor(key, ans);
  if (!c) {
    cards[key] = { step: 0, due: t + LADDER[0], reps: ok ? 1 : 0, lapses: ok ? 0 : 1, ans };
    newLeftToday();
    progress.daily[state.side] = (progress.daily[state.side] || 0) + 1;
  } else if (!ok) {
    Object.assign(c, { step: 0, due: t + LADDER[0], lapses: c.lapses + 1 });
  } else if (c.due <= t) {
    c.step = Math.min(c.step + 1, LADDER.length - 1);
    c.due = t + LADDER[c.step];
    c.reps++;
  } // correct on a card that is not due yet: no change
  saveProgress();
}

const practice = {
  on: false,       // Practice mode
  session: null,   // the running (or just finished) session
};

// opts.start: saved path the lines start from; opts.all: ignore the schedule (branch practice).
function startPractice(opts = {}) {
  const start = opts.start ?? [];
  const { index, nodeKeys } = cardIndex(start);
  const t = today();
  const targets = new Set();
  let newLeft = newLeftToday();
  const byDepth = [...index].sort((a, b) => a[1].depth - b[1].depth);
  for (const [k, e] of byDepth) {
    const c = cardFor(k, e.ans);
    if (opts.all || (c && c.due <= t)) targets.add(k);
    else if (!c && newLeft > 0) { targets.add(k); newLeft--; }
  }
  practice.session = {
    start, index, nodeKeys,
    total: targets.size,
    pending: targets,         // still to answer correctly this session
    graded: new Set(),        // first answer already recorded
    path: start.slice(),
    right: 0, wrong: 0,
    mistakes: [],             // { label, answer, path }
    failedHere: false,        // wrong answer in the current position
    hint: null,               // correct moves shown after a wrong answer
    note: '',
    busy: false,              // opponent moving / next line coming
    done: !targets.size,
    branch: !!opts.all,
  };
  state.selected = null;
  refresh();
  if (targets.size) practiceStep();
}

function stopPractice() {
  const s = practice.session;
  if (s) { s.done = true; s.stopped = true; s.busy = false; clearTimeout(s.timer); }
  refresh();
}

const subtreePending = (s, node) => [...(s.nodeKeys.get(node) ?? [])].some((k) => s.pending.has(k));

function practiceStep() {
  const s = practice.session;
  if (!s || s.done) return;
  if (!s.pending.size) { s.done = true; return refresh(); }
  const node = nodeAt(s.path);
  if (!node || !subtreePending(s, node)) return nextLine();
  const { chess } = positionAt(s.path);
  if (chess.turn() === myColor()) { s.busy = false; return refresh(); } // your turn: wait
  const options = node.children.filter((c) => subtreePending(s, c));
  const pick = options[Math.floor(Math.random() * options.length)];
  s.busy = true;
  refresh();
  s.timer = setTimeout(() => {
    if (practice.session !== s || s.done) return;
    s.path.push(pick.san);
    s.busy = false;
    practiceStep();
  }, OPPONENT_DELAY);
}

function nextLine() {
  const s = practice.session;
  if (!s.pending.size) { s.done = true; return refresh(); }
  s.busy = true;
  s.note = 'Line done. Next line…';
  refresh();
  s.timer = setTimeout(() => {
    if (practice.session !== s || s.done) return;
    s.path = s.start.slice();
    s.note = '';
    s.busy = false;
    practiceStep();
  }, 900);
}

// You played `san` on the practice board.
function practiceAnswer(san) {
  const s = practice.session;
  if (!s || s.done || s.busy) return renderBoard();
  const node = nodeAt(s.path);
  const { chess } = positionAt(s.path);
  if (!node || chess.turn() !== myColor()) return renderBoard();
  const key = posKey(chess.fen());
  const ans = s.index.get(key)?.ans ?? node.children.map((c) => c.san).sort().join(' ');
  const answers = node.children.map((c) => c.san);

  if (!answers.includes(san)) {
    if (!s.failedHere) {
      if (!s.graded.has(key)) { grade(key, ans, false); s.graded.add(key); }
      s.wrong++;
      s.mistakes.push({ label: moveLabel(s.path.length, san), answer: answers.join(' or '), path: s.path.slice() });
      s.pending.add(key); // comes back later in the session
    }
    s.failedHere = true;
    s.hint = answers;
    s.note = `${san} is not in your repertoire. Play ${answers.join(' or ')}.`;
    playSound('wrong');
    return refresh();
  }

  if (!s.failedHere) {
    if (!s.graded.has(key)) { grade(key, ans, true); s.graded.add(key); }
    // Moves you replay on the way to other cards (like 1.e4 every line) count once.
    if (s.pending.delete(key)) s.right++;
  }
  const others = answers.filter((a) => a !== san);
  s.note = others.length ? `Correct. Also in your repertoire: ${others.join(', ')}.` : '';
  s.failedHere = false;
  s.hint = null;
  s.path.push(san);
  practiceStep();
  refresh();
}

function endSession() {
  if (practice.session) clearTimeout(practice.session.timer);
  practice.session = null;
}

function setPracticeMode(on) {
  if (practice.on === on) return;
  endSession();
  practice.on = on;
  state.selected = null;
  closeConfirm();
  refresh();
}

const fmtDay = (d) => {
  const diff = d - today();
  if (diff <= 0) return 'today';
  if (diff === 1) return 'tomorrow';
  const date = new Date((d * 864e5) + new Date().getTimezoneOffset() * 60000);
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
};

function renderPracticeButton() {
  const { due, newToday } = practiceCounts();
  const n = due + newToday;
  $('mode-build').setAttribute('aria-pressed', String(!practice.on && !map.on));
  $('mode-practice').setAttribute('aria-pressed', String(practice.on && !map.on));
  $('mode-map').setAttribute('aria-pressed', String(map.on));
  $('practice-count').textContent = n ? String(n) : '';
  $('practice-count').hidden = !n;
  $('mode-practice').title = n ? `${due} due, ${newToday} new today` : 'Nothing due today';
}

function renderPracticePanel() {
  const body = $('pr-body');
  body.innerHTML = '';
  $('pr-side').textContent = state.side === 'white' ? 'White repertoire' : 'Black repertoire';
  const s = practice.session;
  const add = (html) => body.insertAdjacentHTML('beforeend', html);
  const button = (label, cls, fn) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = cls;
    b.addEventListener('click', fn);
    body.append(b);
    return b;
  };

  if (!s) {
    const c = practiceCounts();
    if (!c.total) {
      add('<p class="pr-msg">No moves to practise yet. Build your repertoire first, then come back here.</p>');
      return;
    }
    add(`<div class="pr-stats">
      <div><strong>${c.due}</strong><span>due</span></div>
      <div><strong>${c.newToday}</strong><span>new today</span></div>
      <div><strong>${c.total}</strong><span>positions</span></div>
    </div>`);
    if (c.due + c.newToday) {
      add('<p class="pr-msg">The app plays the opponent, you play your moves.</p>');
      button('Start practice', 'primary', () => startPractice());
    } else {
      const next = Number.isFinite(c.next) ? `Next review: ${fmtDay(c.next)}.` : '';
      add(`<p class="pr-msg">Nothing due right now. ${next}${c.fresh ? ` ${c.fresh} new positions wait for tomorrow's batch.` : ''}</p>`);
    }
    button('Practise everything', 'ghost', () => startPractice({ all: true }));
    return;
  }

  if (!s.done) {
    const left = s.pending.size;
    add(`<div class="pr-stats">
      <div><strong>${left}</strong><span>left</span></div>
      <div><strong class="ok">${s.right}</strong><span>right</span></div>
      <div><strong class="bad">${s.wrong}</strong><span>wrong</span></div>
    </div>`);
    add(`<div class="pr-progress"><span style="width:${s.total ? Math.round(((s.total - Math.min(left, s.total)) / s.total) * 100) : 0}%"></span></div>`);
    if (s.branch) add(`<p class="pr-msg">Practising ${s.start.length ? 'from ' + moveLabel(s.start.length - 1, s.start[s.start.length - 1]) : 'everything'}, ignoring the schedule.</p>`);
    button('Stop', 'ghost', stopPractice);
  } else {
    const c = practiceCounts();
    const next = Number.isFinite(c.next) ? fmtDay(c.next) : null;
    add(`<p class="pr-done">${s.stopped ? 'Stopped.' : 'Session complete.'}</p>`);
    add(`<div class="pr-stats">
      <div><strong class="ok">${s.right}</strong><span>right</span></div>
      <div><strong class="bad">${s.wrong}</strong><span>wrong</span></div>
    </div>`);
    if (next) add(`<p class="pr-msg">Next review: ${next}.</p>`);
    button('Done', 'primary', () => { practice.session = null; refresh(); });
  }

  if (s.mistakes.length) {
    add('<h3 class="pr-h">Mistakes</h3>');
    const ul = document.createElement('ul');
    ul.className = 'pr-mistakes';
    for (const m of s.mistakes) {
      const li = document.createElement('li');
      li.textContent = `${m.label}, should be ${m.answer}`;
      ul.append(li);
    }
    body.append(ul);
  }
}

function practiceStatusText() {
  const s = practice.session;
  if (!s) return 'Practice mode: start a session on the left.';
  if (s.done) return s.stopped ? 'Practice stopped.' : '<strong>Session complete.</strong>';
  if (s.note) return s.note;
  if (s.busy) return 'Opponent to move…';
  return '<strong>Your move.</strong>';
}


// ---------- Sound ----------
// Made in the browser with Web Audio (no sound files).
const SOUND_KEY = 'chessrep.sound';
let soundOn = true;
let actx = null;
function loadSound() { try { soundOn = localStorage.getItem(SOUND_KEY) !== '0'; } catch {} }

function audio() {
  if (!actx) { try { actx = new AudioContext(); } catch { return null; } }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}

// A wooden knock: a very short tap makes a few resonances of the wood ring briefly
// (like a piece put down on a board), plus a low thud from the board itself.
const WOOD = [[460, 22, 1], [790, 18, 0.55], [1290, 14, 0.3], [2150, 10, 0.12]]; // Hz, Q, level
const KNOCK_LEVEL = 9; // the resonances let little of the tap through; this brings it to a normal volume

function knock({ pitch = 1, gain = 1, at = 0, thud = true } = {}) {
  const ac = audio();
  if (!ac) return;
  const t = ac.currentTime + at;
  pitch *= 0.96 + Math.random() * 0.08; // no two moves sound exactly alike
  const n = Math.max(1, Math.floor(ac.sampleRate * 0.004));
  const buf = ac.createBuffer(1, n, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 2;
  const src = ac.createBufferSource();
  src.buffer = buf;
  const out = ac.createGain();
  out.gain.value = gain;
  out.connect(ac.destination);
  for (const [f, q, level] of WOOD) {
    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = f * pitch;
    bp.Q.value = q;
    const g = ac.createGain();
    g.gain.value = level * KNOCK_LEVEL;
    src.connect(bp).connect(g).connect(out);
  }
  src.start(t);
  if (thud) {
    const o = ac.createOscillator();
    o.frequency.setValueAtTime(110 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(70 * pitch, t + 0.06);
    const og = ac.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.exponentialRampToValueAtTime(0.35, t + 0.003);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.075);
    o.connect(og).connect(out);
    o.start(t);
    o.stop(t + 0.09);
  }
}

function tone(freq, at, len, gain = 0.12) {
  const ac = audio();
  if (!ac) return;
  const t = ac.currentTime + at;
  const o = ac.createOscillator();
  o.type = 'triangle';
  o.frequency.value = freq;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(ac.destination);
  o.start(t);
  o.stop(t + len + 0.02);
}

// Sound files in sounds/ are used when present: move.mp3, and optionally capture.mp3
// and check.mp3. Without capture/check files the move sound is reused (a bit lower and
// louder for captures, repeated higher for checks); without any file the generated knock plays.
const SOUND_FILES = { move: 'sounds/move.mp3', capture: 'sounds/capture.mp3', check: 'sounds/check.mp3' };
const buffers = {}; // kind -> decoded sound, or null when the file is missing
let soundFilesLoading = null;
function loadSoundFiles() {
  if (soundFilesLoading) return soundFilesLoading;
  const ac = audio();
  if (!ac) return Promise.resolve();
  soundFilesLoading = Promise.all(Object.entries(SOUND_FILES).map(async ([kind, url]) => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      buffers[kind] = await ac.decodeAudioData(await res.arrayBuffer());
    } catch { buffers[kind] = null; }
  }));
  return soundFilesLoading;
}

function playBuffer(buf, { rate = 1, gain = 1, at = 0 } = {}) {
  const ac = audio();
  if (!ac) return;
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rate;
  const g = ac.createGain();
  g.gain.value = gain;
  src.connect(g).connect(ac.destination);
  src.start(ac.currentTime + at);
}

function playSound(kind, captured = false) {
  if (!soundOn) return;
  loadSoundFiles();
  if (kind === 'wrong') { tone(220, 0, 0.16); tone(175, 0.13, 0.22); return; }
  const { move, capture, check } = buffers;
  if (kind === 'check') {
    if (check) return playBuffer(check);
    playSound(captured ? 'capture' : 'move');
    if (move) playBuffer(move, { rate: 1.35, gain: 0.5, at: 0.11 });
    else knock({ pitch: 1.9, gain: 0.45, at: 0.1, thud: false });
    return;
  }
  if (kind === 'capture') {
    if (capture) return playBuffer(capture);
    if (move) return playBuffer(move, { rate: 0.88, gain: 1.35 });
    knock({ pitch: 0.85, gain: 1.25 });                         // heavier knock…
    knock({ pitch: 1.1, gain: 0.55, at: 0.045, thud: false }); // …and the taken piece
    return;
  }
  if (move) playBuffer(move);
  else knock();
}

// One sound for the move that lands on the board. Stepping back, jumping back to an
// earlier position, or switching colour/mode makes no sound.
let shown = null; // { where, path } of the last drawn position
function moveSound(p, last) {
  const where = `${state.side}|${practice.on}`;
  const prev = shown;
  shown = { where, path: p.slice() };
  if (!prev || prev.where !== where || !last) return;
  const isPrefix = p.length <= prev.path.length && p.every((m, i) => m === prev.path[i]);
  if (isPrefix) return;
  if (/[+#]/.test(last.san)) playSound('check', !!last.captured);
  else playSound(last.captured ? 'capture' : 'move');
}

function renderSoundButton() {
  const b = $('btn-sound');
  b.textContent = soundOn ? '🔊︎' : '🔇︎';
  b.title = soundOn ? 'Sound on (click to mute)' : 'Sound off (click to turn on)';
  b.setAttribute('aria-pressed', String(soundOn));
}

// ---------- Turn hint, buttons ----------
function renderStatus() {
  const { chess } = positionAt(path());
  const node = nodeAt(path());
  const toMove = chess.turn() === 'w' ? 'White' : 'Black';
  let text;
  if (practice.on) text = practiceStatusText();
  else if (chess.isGameOver()) text = `<strong>Game over</strong> in this line.`;
  else if (chess.turn() === myColor()) {
    const mine = (node?.children ?? []).map((c) => c.san);
    text = mine.length
      ? `<strong>${toMove} to move.</strong> Your move${mine.length === 1 ? '' : 's'} here: ${mine.join(', ')}.`
      : `<strong>${toMove} to move.</strong> Pick your move for this position.`;
  } else {
    text = `<strong>${toMove} to move.</strong> Add every reply you want to prepare for.`;
  }
  $('turn').innerHTML = text;

  const unsaved = practice.on ? 0 : unsavedCount();
  $('draft-bar').hidden = !unsaved;
  $('draft-count').textContent = `${unsaved} new move${unsaved === 1 ? '' : 's'}`;

  const atStart = practice.on || !path().length;
  const atEnd = practice.on || !nextMove(path());
  $('nav-start').disabled = atStart;
  $('nav-back').disabled = atStart;
  $('nav-fwd').disabled = atEnd;
  $('nav-end').disabled = atEnd;
  $('btn-delete').disabled = atStart;

}

function refresh() {
  for (const side of ['white', 'black']) $('tab-' + side).setAttribute('aria-selected', String(state.side === side));
  document.querySelector('main.layout').hidden = map.on;
  $('map-view').hidden = !map.on;
  if (map.on) {
    $('pos-name').hidden = true;
    renderPracticeButton();
    return renderMap();
  }
  $('practice-panel').hidden = !practice.on;
  document.querySelector('.tree-panel').hidden = practice.on;
  document.querySelector('.ex-col').hidden = practice.on;
  $('pos-name').hidden = practice.on;
  renderBoard();
  renderStatus();
  renderPracticeButton();
  if (practice.on) return renderPracticePanel();
  renderTree();
  renderBranchButton();
  requestExplorer();
  requestMe();
}

// "Practise this branch": drill everything below the position you are looking at.
function renderBranchButton() {
  const p = trimPath(tree(), path());
  const node = nodeAt(p);
  const has = p.length > 0 && node && cardIndex(p).index.size > 0;
  $('btn-branch').hidden = !has;
}

// ---------- Map: diagram of the whole repertoire ----------
// Every saved move as a box, lines branching left to right. Your moves are green and get
// the engine's ?! / ? / ?? marks; each line end shows its chance of being reached.
// Drag to pan, scroll to zoom, click a box to open that position in Build, click the
// circle on a box to fold or unfold what follows.
const MAP = { row: 30, h: 22, gap: 26, charW: 7.3, pad: 12 };
const map = {
  on: false,
  folded: { white: new Set(), black: new Set() }, // paths (joined by spaces) folded shut
  view: { white: null, black: null },             // { x, y, k } per colour
  drag: null,
  moved: false,
  deadOpen: true,  // the Dead ends panel beside the map
  deadKind: 'all', // all | answer | end
  deadLimit: 20,
  focus: '',       // path (joined by spaces) picked in the Dead ends panel
};
let mapTimer = 0;

function setMapMode(on) {
  if (map.on === on) return;
  if (on) { endSession(); practice.on = false; closeConfirm(); state.selected = null; }
  map.on = on;
  refresh();
}

const mapKey = (p) => p.join(' ');
const mapLabel = (p) => (p.length ? moveLabel(p.length - 1, p[p.length - 1]) : 'Start');

// Places the boxes: each line end gets its own row, a branch sits midway between its first
// and last line. Columns are as wide as the longest label (monospace font).
function layoutMap(order) {
  const root = tree();
  const folded = map.folded[state.side];
  const items = [];
  let rows = 0;
  let maxDepth = 0;
  let maxLen = 5;
  const walk = (node, p, parent) => {
    const label = mapLabel(p);
    const mine = p.length > 0 && (p.length % 2 === 1) === (state.side === 'white');
    const shut = p.length > 0 && node.children.length > 0 && folded.has(mapKey(p));
    const item = { node, p, parent, label, mine, shut, depth: p.length };
    items.push(item);
    maxDepth = Math.max(maxDepth, p.length);
    maxLen = Math.max(maxLen, label.length + (mine ? 3 : 1) + 1);
    if (!node.children.length || shut) item.row = rows++;
    else {
      const kids = (order.get(node) ?? node.children).map((c) => walk(c, [...p, c.san], item));
      item.row = (kids[0].row + kids[kids.length - 1].row) / 2;
    }
    return item;
  };
  walk(root, [], null);
  const boxW = Math.ceil(maxLen * MAP.charW) + 2 * MAP.pad;
  const col = boxW + MAP.gap + 14; // room for the fold circle
  for (const it of items) { it.x = it.depth * col; it.y = it.row * MAP.row; }
  return { items, rows, boxW, width: (maxDepth + 1) * col + 90, height: Math.max(1, rows) * MAP.row };
}

function svgEl(tag, attrs = {}, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}

// How often each saved position is reached (your moves 100%, opponent moves by their Lichess
// share with the Build settings; null = Lichess data still loading), each node's children
// sorted from most to least common, and the dead ends: saved lines that stop.
function mapChances() {
  const me = myColor();
  const chance = new Map(); // node -> chance
  const order = new Map();  // node -> children, most common first
  const ends = [];          // { p, chance, kind: 'answer' (your move missing) | 'end' (line stops after your move) }
  const chess = new Chess();
  const walk = (node, p, c) => {
    chance.set(node, c);
    if (!node.children.length) {
      if (p.length) ends.push({ p, chance: c, kind: chess.turn() === me ? 'answer' : 'end' });
      return;
    }
    const theirs = chess.turn() !== me;
    const fen = chess.fen();
    const data = theirs ? cache.get(cacheKey(fen)) : null;
    if (theirs && !data) wantData(fen);
    const kids = node.children.map((k, i) => ({
      k, i, c: !theirs ? c : c === null || !data ? null : c * shareOf(data, k.san),
    }));
    kids.sort((a, b) => (b.c ?? -1) - (a.c ?? -1) || a.i - b.i); // unknown last, else saved order
    order.set(node, kids.map((x) => x.k));
    for (const x of kids) { chess.move(x.k.san); walk(x.k, [...p, x.k.san], x.c); chess.undo(); }
  };
  walk(tree(), [], 1);
  // A line that stops where the same position continues in another line is not a dead end.
  const { byPath, byKey } = transIndex();
  const live = ends.filter((e) => !(byKey.get(byPath.get(mapKey(e.p))) ?? [])
    .some((o) => !samePath(o, e.p) && nodeAt(o)?.children.length));
  live.sort((a, b) => (b.chance ?? -1) - (a.chance ?? -1));
  return { chance, order, ends: live };
}

const DEAD_KINDS = { answer: 'No answer', end: 'Line ends' };
function renderDeadEnds(ends) {
  const panel = $('dead-panel');
  panel.hidden = !map.deadOpen;
  $('map-dead').setAttribute('aria-pressed', String(map.deadOpen));
  if (!map.deadOpen) return;
  for (const b of panel.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed', String(b.dataset.kind === map.deadKind));
  const shown = ends.filter((e) => map.deadKind === 'all' || e.kind === map.deadKind);
  $('dead-count').textContent = shown.length ? `(${shown.length})` : '';
  const list = $('dead-list');
  list.replaceChildren();
  if (!shown.length) {
    const li = document.createElement('li');
    li.className = 'dead-none';
    li.textContent = ends.length ? 'None of this kind.' : 'No dead ends: every line continues.';
    list.append(li);
  }
  for (const e of shown.slice(0, map.deadLimit)) {
    const li = document.createElement('li');
    const row = document.createElement('button');
    row.className = 'dead-row' + (map.focus === mapKey(e.p) ? ' on' : '');
    row.title = 'Show on the map';
    row.dataset.path = mapKey(e.p);
    const line = document.createElement('span');
    line.className = 'dead-line';
    line.textContent = lineText(e.p);
    const meta = document.createElement('span');
    meta.className = 'dead-meta';
    const tag = document.createElement('span');
    tag.className = 'dead-tag ' + e.kind;
    tag.textContent = DEAD_KINDS[e.kind];
    const pctEl = document.createElement('span');
    pctEl.className = 'dead-pct';
    pctEl.textContent = fmtChance(e.chance);
    meta.append(tag, pctEl);
    row.append(line, meta);
    const open = document.createElement('button');
    open.className = 'ghost small dead-open';
    open.textContent = 'Open';
    open.title = 'Open this position in Build to add moves';
    open.dataset.open = mapKey(e.p);
    li.append(row, open);
    list.append(li);
  }
  const more = $('dead-more');
  more.hidden = shown.length <= map.deadLimit;
  more.textContent = `Show more (${shown.length - map.deadLimit})`;
}

// Unfolds the way to a position, centres the map on it and outlines it.
function focusMapPath(p) {
  const folded = map.folded[state.side];
  for (let i = 1; i < p.length; i++) folded.delete(mapKey(p.slice(0, i)));
  map.focus = mapKey(p);
  renderMap();
  const it = mapLayout.items.find((x) => samePath(x.p, p));
  const svg = $('map-svg').getBoundingClientRect();
  if (!it || !svg.width) return;
  const v = map.view[state.side];
  v.k = Math.max(v.k, 0.9);
  v.x = svg.width / 2 - (it.x + mapLayout.boxW / 2) * v.k;
  v.y = svg.height / 2 - (it.y + MAP.h / 2) * v.k;
  applyMapView();
}

let mapLayout = null;
function renderMap() {
  clearTimeout(mapTimer);
  const root = tree();
  $('map-title').textContent = state.side === 'white' ? 'White repertoire' : 'Black repertoire';
  const lines = root.children.length ? countLines(root) : 0;
  $('map-stats').textContent = lines ? `${lines} line${lines === 1 ? '' : 's'} · ${countMoves(root) - 1} moves` : 'No moves yet';
  const g = $('map-g');
  g.replaceChildren();
  const MC = mapChances();
  const L = (mapLayout = layoutMap(MC.order));
  const cur = state.paths[state.side];
  const H = MAP.h;
  const { byPath, byKey } = transIndex();
  // How often each position is reached (your moves 100%, opponent moves by Lichess share).
  for (const it of L.items) it.chance = MC.chance.get(it.node) ?? null;
  renderDeadEnds(MC.ends);

  for (const it of L.items) { // lines first, so boxes sit on top
    if (!it.parent) continue;
    const x1 = it.parent.x + L.boxW, y1 = it.parent.y + H / 2;
    const x2 = it.x, y2 = it.y + H / 2, mx = (x1 + x2) / 2;
    // Thicker = reached more often; still loading = medium.
    const c = it.chance;
    const w = c === null ? 2.5 : 1.2 + 8 * Math.pow(c, 0.6);
    g.append(svgEl('path', {
      class: 'edge' + (c !== null && c < 0.01 ? ' rare' : ''),
      d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`,
      style: `stroke-width:${w.toFixed(1)}px`, // inline, so it wins over the stylesheet
    }));
  }

  for (const it of L.items) {
    const rare = it.chance !== null && it.chance < 0.01;
    const node = svgEl('g', {
      class: 'node' + (it.mine ? ' mine' : '') + (it.depth ? '' : ' root') + (samePath(it.p, cur) ? ' cur' : '') + (rare ? ' rare' : '') + (map.focus === mapKey(it.p) ? ' focus' : ''),
      transform: `translate(${it.x},${it.y})`,
    });
    node.append(svgEl('rect', { width: L.boxW, height: H, rx: 5 }));
    const t = svgEl('text', { x: MAP.pad, y: H / 2 }, it.label);
    const tips = [];
    if (it.depth) tips.push(`Reached in ${fmtChance(it.chance)} of games`);
    const pk = it.depth ? byPath.get(mapKey(it.p)) : null;
    const others = pk ? byKey.get(pk).filter((o) => !samePath(o, it.p)) : [];
    if (others.length) {
      t.append(svgEl('tspan', { class: 'tp-t', dx: 3 }, '⇄'));
      tips.push('Same position also reached by:\n' + others.map(lineText).join('\n'));
      node.dataset.pos = pk;
    }
    if (it.mine) {
      const j = judgeMove(positionAt(it.p.slice(0, -1)).chess.fen(), it.p[it.p.length - 1]);
      if (j) {
        t.append(svgEl('tspan', { class: 'judge-t ' + j.cls, dx: 3 }, j.mark));
        tips.push(j.text);
      }
    }
    if (tips.length) node.append(svgEl('title', {}, tips.join('\n\n')));
    node.append(t);
    node.dataset.path = mapKey(it.p);
    g.append(node);

    const end = it.x + L.boxW;
    if (it.shut) {
      const n = countLines(it.node);
      const more = svgEl('g', { class: 'fold more', transform: `translate(${end + 8},${it.y + 2})`, 'data-fold': mapKey(it.p) });
      const label = `+${n} line${n === 1 ? '' : 's'}`;
      more.append(svgEl('rect', { width: label.length * 6.5 + 14, height: H - 4, rx: 9 }), svgEl('text', { x: 7, y: (H - 4) / 2 }, label));
      more.append(svgEl('title', {}, 'Unfold'));
      g.append(more);
    } else if (it.node.children.length && it.depth) {
      const f = svgEl('g', { class: 'fold', transform: `translate(${end + 9},${it.y + H / 2})`, 'data-fold': mapKey(it.p) });
      f.append(svgEl('circle', { r: 7 }), svgEl('text', { y: 0.5 }, '−'), svgEl('title', {}, 'Fold this branch'));
      g.append(f);
    } else if (!it.node.children.length && it.depth) {
      g.append(svgEl('text', { class: 'chance-t', x: end + 8, y: it.y + H / 2 }, fmtChance(it.chance)));
    }
  }

  if (!map.view[state.side]) fitMap(true);
  else applyMapView();
}

function applyMapView() {
  const v = map.view[state.side];
  $('map-g').setAttribute('transform', `translate(${v.x},${v.y}) scale(${v.k})`);
}

// Whole diagram in view. On first open of a big repertoire: normal size, start at the left.
function fitMap(first = false) {
  const svg = $('map-svg').getBoundingClientRect();
  const L = mapLayout;
  if (!L || !svg.width) return;
  const m = 20;
  let k = Math.min((svg.width - 2 * m) / L.width, (svg.height - 2 * m) / L.height, 1.4);
  if (first && k < 0.7) {
    k = 1;
    const curIt = L.items.find((it) => samePath(it.p, state.paths[state.side])) || L.items[0];
    map.view[state.side] = { k, x: m, y: svg.height / 2 - (curIt.y + MAP.h / 2) * k };
  } else {
    map.view[state.side] = { k, x: (svg.width - L.width * k) / 2, y: (svg.height - L.height * k) / 2 };
  }
  applyMapView();
}

function setFolds(fn) {
  const set = map.folded[state.side];
  set.clear();
  const walk = (node, p) => {
    if (p.length && node.children.length && fn(p)) { set.add(mapKey(p)); return; }
    for (const c of node.children) walk(c, [...p, c.san]);
  };
  walk(tree(), []);
  renderMap();
  fitMap(true);
}

// Panning and zooming.
const mapSvg = $('map-svg');
mapSvg.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const v = map.view[state.side];
  map.drag = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, id: e.pointerId };
  map.moved = false;
});
mapSvg.addEventListener('pointermove', (e) => {
  const d = map.drag;
  if (!d || d.id !== e.pointerId) return;
  const dx = e.clientX - d.x, dy = e.clientY - d.y;
  if (!map.moved && Math.hypot(dx, dy) < 4) return;
  if (!map.moved) { map.moved = true; mapSvg.setPointerCapture(e.pointerId); mapSvg.classList.add('dragging'); }
  const v = map.view[state.side];
  v.x = d.vx + dx;
  v.y = d.vy + dy;
  applyMapView();
});
const endMapDrag = () => { map.drag = null; mapSvg.classList.remove('dragging'); };
mapSvg.addEventListener('pointerup', endMapDrag);
mapSvg.addEventListener('pointercancel', endMapDrag);
mapSvg.addEventListener('wheel', (e) => {
  e.preventDefault();
  const v = map.view[state.side];
  if (!v) return;
  const r = mapSvg.getBoundingClientRect();
  const px = e.clientX - r.left, py = e.clientY - r.top;
  const k = Math.min(3, Math.max(0.15, v.k * Math.exp(-e.deltaY * 0.0015)));
  v.x = px - ((px - v.x) * k) / v.k;
  v.y = py - ((py - v.y) * k) / v.k;
  v.k = k;
  applyMapView();
}, { passive: false });
// Hovering a transposed position lights up the same position elsewhere in the diagram.
mapSvg.addEventListener('mouseover', (e) => {
  const pos = e.target.closest('.node')?.dataset.pos;
  for (const n of mapSvg.querySelectorAll('.node.twin')) n.classList.remove('twin');
  if (!pos) return;
  for (const n of mapSvg.querySelectorAll('.node[data-pos]')) if (n.dataset.pos === pos) n.classList.add('twin');
});
mapSvg.addEventListener('mouseleave', () => {
  for (const n of mapSvg.querySelectorAll('.node.twin')) n.classList.remove('twin');
});
mapSvg.addEventListener('click', (e) => {
  if (map.moved) { map.moved = false; return; } // end of a drag, not a click
  const fold = e.target.closest('[data-fold]');
  if (fold) {
    const set = map.folded[state.side];
    const key = fold.dataset.fold;
    if (set.has(key)) set.delete(key); else set.add(key);
    renderMap();
    return;
  }
  const node = e.target.closest('.node');
  if (!node) return;
  const p = node.dataset.path ? node.dataset.path.split(' ') : [];
  map.on = false;
  goTo(p);
});

// Dead ends panel.
$('map-dead').addEventListener('click', () => { map.deadOpen = !map.deadOpen; renderMap(); });
$('dead-close').addEventListener('click', () => { map.deadOpen = false; renderMap(); });
$('dead-more').addEventListener('click', () => { map.deadLimit += 20; renderMap(); });
$('dead-panel').addEventListener('click', (e) => {
  const kind = e.target.closest('[data-kind]')?.dataset.kind;
  if (kind) { map.deadKind = kind; map.deadLimit = 20; renderMap(); return; }
  const open = e.target.closest('[data-open]');
  if (open) { map.on = false; goTo(open.dataset.open.split(' ')); return; }
  const row = e.target.closest('.dead-row');
  if (row) focusMapPath(row.dataset.path.split(' '));
});

// ---------- Export / import ----------
function exportFile() {
  const blob = new Blob([JSON.stringify({ app: 'ChessRepertoire', version: 1, white: state.trees.white, black: state.trees.black, practice: progress.cards }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `repertoire-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function importFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    let data;
    try { data = JSON.parse(reader.result); } catch { data = null; }
    if (!data || !validTree(data.white) || !validTree(data.black)) {
      askConfirm(`${file.name} is not a repertoire file exported from this app.`, 'OK', () => {});
      return;
    }
    askConfirm(`Replace both repertoires with the ones in ${file.name}? Your current moves will be lost unless you export them first.`, 'Replace', () => {
      state.trees.white = data.white;
      state.trees.black = data.black;
      state.paths = { white: [], black: [] };
      state.drafts = { white: null, black: null };
      if (data.practice?.white && data.practice?.black) {
        progress.cards = { white: data.practice.white, black: data.practice.black };
        saveProgress();
      }
      save();
      refresh();
    });
  };
  reader.readAsText(file);
}

// ---------- Lichess login ----------
// "Log in with Lichess" (OAuth with PKCE, no server needed): Lichess sends the browser
// back here with a one-time code, which the app swaps for a token. The token is kept
// only in this browser, the same as a pasted personal token.
const LICHESS = 'https://lichess.org';
const LI_CLIENT = 'chess-repertoire';
const LI_USER_KEY = 'chessrep.lichessUser';
const OAUTH_KEY = 'chessrep.oauth';
const redirectUri = () => location.origin + location.pathname;
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function lichessUser() { try { return localStorage.getItem(LI_USER_KEY) || ''; } catch { return ''; } }

function tokenChanged() {
  meName = '';
  meCache.clear();
  meCtrl?.abort();
  cache.clear();
  failed.clear();
  authFailed = false;
  renderAccount();
  refresh();
}

async function lichessLogin() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const st = b64url(crypto.getRandomValues(new Uint8Array(16)));
  localStorage.setItem(OAUTH_KEY, JSON.stringify({ verifier, state: st }));
  location.href = `${LICHESS}/oauth?${new URLSearchParams({
    response_type: 'code', client_id: LI_CLIENT, redirect_uri: redirectUri(),
    code_challenge_method: 'S256', code_challenge: challenge, state: st,
  })}`;
}

// Back from Lichess with ?code=...&state=... (or ?error=... when you cancelled).
async function finishLichessLogin() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return;
  history.replaceState(null, '', location.pathname + location.hash);
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(OAUTH_KEY) || 'null'); localStorage.removeItem(OAUTH_KEY); } catch {}
  if (q.has('error') || !saved || saved.state !== q.get('state')) return; // cancelled, or not started here
  try {
    const res = await fetch(`${LICHESS}/api/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code', code: q.get('code'), code_verifier: saved.verifier,
        redirect_uri: redirectUri(), client_id: LI_CLIENT,
      }),
    });
    if (!res.ok) throw new Error(`Lichess answered ${res.status}`);
    const token = (await res.json()).access_token;
    if (!token) throw new Error('no token');
    setToken(token);
    localStorage.removeItem(LI_USER_KEY);
    const acc = await fetch(`${LICHESS}/api/account`, { headers: { Authorization: `Bearer ${token}` } });
    if (acc.ok) localStorage.setItem(LI_USER_KEY, (await acc.json()).username || 'Lichess');
  } catch {
    askConfirm('Logging in with Lichess did not work. Try again with the button in the explorer or in Account.', 'OK', () => {});
  }
}

function lichessLogout() {
  const token = getToken();
  if (token && lichessUser()) {
    fetch(`${LICHESS}/api/token`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  }
  setToken('');
  try { localStorage.removeItem(LI_USER_KEY); } catch {}
  tokenChanged();
}

// ---------- Saving online (Google sign-in) ----------
// Signed in, your repertoire and practice progress are also kept in your account (two
// documents, "repertoire" and "practice"), so every browser where you sign in has them.
// This browser's copy stays the working copy: changes are saved here first and sent
// online a moment later, or once the internet is back. Changes made in another browser
// are fetched when the app opens, comes back to the front, or gets its connection back.
// If both sides changed, they are combined: no saved move or practice result is lost.
// The Lichess login and the app's settings stay per browser.
const SYNC_KEY = 'chessrep.sync';
const DOCS = ['repertoire', 'practice'];
const freshDocs = () => ({ repertoire: { t: 0, dirty: false }, practice: { t: 0, dirty: false } });
// uid: signed-in account; docs[name].t: version online this browser last saw (0 = never);
// docs[name].dirty: changed here since then.
const sync = { uid: '', name: '', email: '', docs: freshDocs() };
let cloud = null;         // cloud.js once loaded
let user = null;          // the signed-in Firebase user
let syncStatus = 'off';   // off | busy | ok | offline | error
let syncError = '';
let syncTimer = 0;
let syncing = null;
let syncAgain = false;
const lastJson = { repertoire: '', practice: '' };

function loadSync() {
  try {
    const s = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null');
    if (s?.uid) Object.assign(sync, s, { docs: { ...freshDocs(), ...s.docs } });
  } catch {}
}
function storeSync() { try { localStorage.setItem(SYNC_KEY, JSON.stringify(sync)); } catch {} }

const docJson = {
  repertoire: () => JSON.stringify({ white: state.trees.white, black: state.trees.black }),
  practice: () => JSON.stringify({ cards: progress.cards, daily: progress.daily }),
};
function validDoc(name, d) {
  return name === 'repertoire'
    ? validTree(d?.white) && validTree(d?.black)
    : !!(d?.cards?.white && d?.cards?.black && d?.daily);
}
function emptyDoc(name, d) {
  return name === 'repertoire'
    ? !d.white.children.length && !d.black.children.length
    : !Object.keys(d.cards.white).length && !Object.keys(d.cards.black).length;
}

// Called by save() / saveProgress(): only a real change of the content counts.
function noteLocalChange(name) {
  const json = docJson[name]();
  if (json === lastJson[name]) return;
  lastJson[name] = json;
  if (name === 'repertoire') pruneCards();
  if (!sync.uid) return;
  sync.docs[name].dirty = true;
  storeSync();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 2000);
}

function applyDoc(name, d) {
  if (name === 'repertoire') {
    for (const s of ['white', 'black']) {
      state.trees[s] = d[s];
      state.paths[s] = trimPath(d[s], state.paths[s]);
    }
  } else {
    progress.cards = d.cards;
    progress.daily = { ...progress.daily, ...d.daily };
  }
  lastJson[name] = docJson[name]();
  if (name === 'repertoire') save(); else saveProgress();
  refresh();
}

// Union of two trees: every move saved in either one.
function mergeNodes(a, b) {
  const out = { ...a, children: a.children.slice() };
  for (const bc of b.children) {
    const i = out.children.findIndex((c) => c.san === bc.san);
    if (i < 0) out.children.push(bc); else out.children[i] = mergeNodes(out.children[i], bc);
  }
  return out;
}
function mergeDoc(name, a, b) {
  if (name === 'repertoire') return { white: mergeNodes(a.white, b.white), black: mergeNodes(a.black, b.black) };
  // Practice: per position, keep the card that was practised more (then the later due day).
  const worked = (c) => (c.reps || 0) + (c.lapses || 0);
  const cards = {};
  for (const s of ['white', 'black']) {
    cards[s] = { ...b.cards[s] };
    for (const [k, c] of Object.entries(a.cards[s])) {
      const o = cards[s][k];
      if (!o || worked(c) > worked(o) || (worked(c) === worked(o) && c.due > o.due)) cards[s][k] = c;
    }
  }
  const x = a.daily, y = b.daily;
  const daily = x.day !== y.day ? (x.day > y.day ? x : y)
    : { day: x.day, white: Math.max(x.white || 0, y.white || 0), black: Math.max(x.black || 0, y.black || 0) };
  return { cards, daily };
}

async function upload(name) {
  const json = docJson[name]();
  const t = Date.now();
  await cloud.writeDoc(user.uid, name, { json, t });
  sync.docs[name].t = t;
  if (docJson[name]() === json) sync.docs[name].dirty = false;
  storeSync();
}

async function syncDoc(name) {
  const st = sync.docs[name];
  const remote = await cloud.readDoc(user.uid, name); // { json, t } or null
  let theirs = null;
  try { theirs = remote && JSON.parse(remote.json); } catch {}
  if (!theirs || !validDoc(name, theirs)) { await upload(name); return; } // nothing online yet
  if (remote.t === st.t) { if (st.dirty) await upload(name); return; }   // nothing new online

  // Changed online since this browser last looked (or the first time here).
  if (remote.json === docJson[name]()) { st.t = remote.t; st.dirty = false; storeSync(); return; }
  const mine = JSON.parse(docJson[name]());
  const takeTheirs = () => { applyDoc(name, theirs); st.t = remote.t; st.dirty = false; storeSync(); };
  const combine = async () => { applyDoc(name, mergeDoc(name, mine, theirs)); st.t = remote.t; await upload(name); };

  // First time here and the account has nothing worth keeping yet: send ours without asking.
  if (!st.t && emptyDoc(name, theirs)) { await combine(); return; }
  if (emptyDoc(name, mine) || (st.t && !st.dirty)) { takeTheirs(); return; }
  if (!st.t && name === 'repertoire') {
    // First sign-in in this browser, and it has a different repertoire: ask.
    if (asking('merge')) return;
    askConfirm('Your account already has a repertoire saved online, and this browser has a different one.',
      'Use the online one', takeTheirs,
      { noLabel: 'Combine both', onNo: () => { combine().then(() => setSyncStatus('ok'), syncFailed); }, tag: 'merge' });
    return;
  }
  await combine();
}

function setSyncStatus(s, err) {
  syncStatus = s;
  syncError = err ? String(err.code || err.message || err) : '';
  renderAccount();
}
function syncFailed(e) {
  setSyncStatus(!navigator.onLine || e?.code === 'unavailable' ? 'offline' : 'error', e);
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => (cloud ? syncNow() : startCloud()), 60000); // try again in a minute
}

async function syncNow() {
  clearTimeout(syncTimer);
  if (!user || !cloud) return;
  if (syncing) { syncAgain = true; return; }
  setSyncStatus('busy');
  syncing = (async () => {
    try {
      for (const name of DOCS) await syncDoc(name);
      setSyncStatus('ok');
    } catch (e) { syncFailed(e); }
  })();
  await syncing;
  syncing = null;
  if (syncAgain) { syncAgain = false; syncNow(); }
}

// Loads Firebase and follows the sign-in state. Returns false when it could not load (offline).
let cloudStarting = null;
function startCloud() {
  if (!firebaseConfig) return Promise.resolve(false);
  cloudStarting ??= (async () => {
    try {
      const m = await import('./cloud.js');
      await m.init(firebaseConfig);
      cloud = m;
    } catch (e) {
      cloudStarting = null;
      if (sync.uid) syncFailed(e);
      return false;
    }
    cloud.watchUser((u) => {
      user = u;
      if (u) {
        if (sync.uid !== u.uid) Object.assign(sync, { uid: u.uid, docs: freshDocs() });
        sync.name = u.displayName || u.email || 'Google account';
        sync.email = u.email || '';
        storeSync();
        syncNow();
      } else if (sync.uid) {
        sync.uid = '';
        storeSync();
        setSyncStatus('off');
      }
      renderAccount();
    });
    return true;
  })();
  return cloudStarting;
}

async function googleSignIn() {
  $('acct-msg').hidden = true;
  try {
    if (!(await startCloud())) throw new Error('Could not reach Google. Check your internet connection.');
    await cloud.signIn();
    $('account').close(); // show the app (and any question about combining) right away
  } catch (e) {
    if (e?.code === 'auth/popup-closed-by-user' || e?.code === 'auth/cancelled-popup-request') return;
    $('acct-msg').textContent = e?.code === 'auth/popup-blocked'
      ? 'The browser blocked the sign-in window. Allow pop-ups for this site and try again.'
      : `Signing in did not work: ${e?.code || e?.message || e}`;
    $('acct-msg').hidden = false;
  }
}

async function googleSignOut() {
  try { await cloud?.signOut(); } catch {}
  user = null;
  sync.uid = '';
  storeSync();
  setSyncStatus('off');
}

function syncText() {
  if (syncStatus === 'busy') return 'Saving online…';
  if (syncStatus === 'ok') return 'Everything is saved online.';
  if (syncStatus === 'offline') return 'Offline: changes are kept in this browser and saved online when you are back online.';
  if (syncStatus === 'error') return `Could not save online (${syncError}). Changes are kept in this browser; the app tries again later.`;
  return 'Connecting…';
}

function renderAccount() {
  const btn = $('btn-account');
  btn.textContent = sync.uid ? (sync.name.split(' ')[0] || 'Account') : (firebaseConfig ? 'Sign in' : 'Account');
  btn.dataset.sync = sync.uid ? syncStatus : '';
  btn.title = sync.uid ? `${sync.name}: ${syncText()}` : 'Sign in, Lichess login';
  if ($('account').open) renderAccountDialog();
}

function renderAccountDialog() {
  const el = (tag, text, cls) => { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; return e; };
  const button = (text, cls, fn) => { const b = el('button', text, cls); b.type = 'button'; b.addEventListener('click', fn); return b; };

  const g = $('acct-google');
  g.replaceChildren();
  if (!firebaseConfig) {
    g.append(el('p', 'Saving online is not set up in this copy of the app yet. Use Export and Import to move your repertoire.', 'note'));
  } else if (sync.uid) {
    g.append(el('p', `Signed in as ${sync.name}${sync.email && sync.email !== sync.name ? ` (${sync.email})` : ''}.`),
      el('p', syncText(), 'sync-line'),
      button('Sign out', 'ghost', googleSignOut),
      el('p', 'Signing out keeps this browser’s copy.', 'note'));
  } else {
    g.append(el('p', 'Sign in to keep your repertoire and practice progress in your account and continue in any browser.'),
      button('Sign in with Google', 'primary', googleSignIn));
  }

  const l = $('acct-lichess');
  l.replaceChildren();
  if (lichessUser()) {
    l.append(el('p', `Logged in as ${lichessUser()}.`), button('Log out of Lichess', 'ghost', lichessLogout));
  } else if (getToken()) {
    l.append(el('p', 'Using a personal Lichess token.'),
      button('Log in with Lichess instead', 'primary', lichessLogin), ' ',
      button('Remove token', 'ghost', lichessLogout));
  } else {
    l.append(el('p', 'The explorer statistics come from Lichess, which needs you to log in (free account).'),
      button('Log in with Lichess', 'primary', lichessLogin));
  }
  $('li-manual').hidden = !!lichessUser();
}

// ---------- Wiring ----------
$('tab-white').addEventListener('click', () => { state.side = 'white'; state.selected = null; endSession(); closeConfirm(); save(); refresh(); });
$('tab-black').addEventListener('click', () => { state.side = 'black'; state.selected = null; endSession(); closeConfirm(); save(); refresh(); });
$('nav-start').addEventListener('click', toStart);
$('nav-back').addEventListener('click', back);
$('nav-fwd').addEventListener('click', forward);
$('nav-end').addEventListener('click', toEnd);
$('nav-flip').addEventListener('click', () => { state.flipped = !state.flipped; renderBoard(); });

// Copies the FEN of the position on the board, or the PGN of the moves that led there
// (unsaved moves included).
const copyTimers = {};
const copyFen = () => copyText($('nav-fen'), positionAt(path()).chess.fen(), 'Copy FEN');
function copyPgn() {
  const p = path();
  const head = `[Event "${state.side === 'white' ? 'White' : 'Black'} repertoire"]\n[Site "Chess Repertoire"]\n[Result "*"]\n\n`;
  copyText($('nav-pgn'), head + (p.length ? lineText(p) + ' ' : '') + '*\n', 'Copy PGN');
}
async function copyText(btn, text, label) {
  let ok = true;
  try { await navigator.clipboard.writeText(text); }
  catch { // older browsers / no permission: copy through a hidden text field
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  btn.textContent = ok ? 'Copied ✓' : 'Copy failed';
  btn.classList.toggle('done', ok);
  clearTimeout(copyTimers[btn.id]);
  copyTimers[btn.id] = setTimeout(() => { btn.textContent = label; btn.classList.remove('done'); }, 1500);
}
$('nav-fen').addEventListener('click', copyFen);
$('nav-pgn').addEventListener('click', copyPgn);
$('btn-delete').addEventListener('click', deleteCurrent);
$('btn-save').addEventListener('click', saveDraft);
$('btn-sound').addEventListener('click', () => {
  soundOn = !soundOn;
  try { localStorage.setItem(SOUND_KEY, soundOn ? '1' : '0'); } catch {}
  renderSoundButton();
  if (soundOn) playSound('move');
});
$('mode-build').addEventListener('click', () => { setMapMode(false); setPracticeMode(false); });
$('mode-practice').addEventListener('click', () => { setMapMode(false); setPracticeMode(true); });
$('mode-map').addEventListener('click', () => setMapMode(true));
$('map-close').addEventListener('click', () => setMapMode(false));
$('map-fit').addEventListener('click', () => fitMap());
$('map-unfold').addEventListener('click', () => setFolds(() => false));
$('map-fold').addEventListener('click', () => setFolds((p) => p.length >= 4));
addEventListener('resize', () => { if (map.on) applyMapView(); });
$('btn-branch').addEventListener('click', () => {
  const start = trimPath(tree(), path());
  setPracticeMode(true);
  startPractice({ start, all: true });
});

// Scroll wheel over the board: up steps back, down steps forward.
let lastWheel = 0;
boardEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (practice.on || !$('confirm').hidden || !e.deltaY) return;
  const now = performance.now();
  if (now - lastWheel < 90) return;
  lastWheel = now;
  if (e.deltaY < 0) back(); else forward();
}, { passive: false });
$('btn-export').addEventListener('click', exportFile);
$('file-import').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) importFile(f); e.target.value = ''; });
$('confirm-yes').addEventListener('click', () => { const fn = confirmAction; closeConfirm(); fn?.(); });
$('confirm-no').addEventListener('click', () => { const fn = cancelAction; closeConfirm(); fn?.(); });
$('btn-account').addEventListener('click', () => {
  $('token').value = lichessUser() ? '' : getToken();
  $('li-manual').open = false;
  $('acct-msg').hidden = true;
  renderAccountDialog();
  $('account').showModal();
  if (firebaseConfig && !cloud) startCloud(); // load sign-in in advance, so the popup opens at once
});
$('token-save').addEventListener('click', () => {
  setToken($('token').value.trim());
  try { localStorage.removeItem(LI_USER_KEY); } catch {}
  $('li-manual').open = false;
  tokenChanged();
});

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select, dialog')) return;
  if (map.on) {
    if (e.key === 'Escape' && $('confirm').hidden) setMapMode(false);
    return;
  }
  if (practice.on) {
    if (e.key === 'Escape') { state.selected = null; renderBoard(); }
    return;
  }
  if (e.key === 'Enter' && $('confirm').hidden && unsavedCount() && !e.target.closest('button')) { saveDraft(); e.preventDefault(); }
  else if (e.key === 'ArrowLeft') { back(); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { forward(); e.preventDefault(); }
  else if (e.key === 'Home') { toStart(); e.preventDefault(); }
  else if (e.key === 'End') { toEnd(); e.preventDefault(); }
  else if (e.key === 'Escape') { closeConfirm(); state.selected = null; renderBoard(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !getSelection().toString()) { copyFen(); e.preventDefault(); }
});

// Explorer filters
function fillRatingSelects() {
  const minSel = $('rating-min');
  const maxSel = $('rating-max');
  minSel.innerHTML = '';
  maxSel.innerHTML = '';
  for (const b of BUCKETS) minSel.add(new Option(b === 0 ? 'Any' : String(b), b));
  for (const b of [...BUCKETS.slice(1), NO_LIMIT]) {
    const opt = new Option(b === NO_LIMIT ? 'Any' : String(b), b);
    opt.disabled = b <= explorerOpts.ratingMin;
    maxSel.add(opt);
  }
  minSel.value = explorerOpts.ratingMin;
  maxSel.value = explorerOpts.ratingMax;
}
$('rating-min').addEventListener('change', (e) => {
  explorerOpts.ratingMin = Number(e.target.value);
  if (explorerOpts.ratingMax <= explorerOpts.ratingMin) {
    explorerOpts.ratingMax = BUCKETS.find((b) => b > explorerOpts.ratingMin) ?? NO_LIMIT;
  }
  fillRatingSelects();
  saveExplorerOpts();
  refresh();
});
$('rating-max').addEventListener('change', (e) => {
  explorerOpts.ratingMax = Number(e.target.value);
  saveExplorerOpts();
  refresh();
});
for (const id of ['me-speed', 'me-period']) {
  $(id).addEventListener('change', (e) => {
    meOpts[id === 'me-speed' ? 'speed' : 'period'] = e.target.value;
    saveMeOpts();
    requestMe();
  });
}
$('engine-lines').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  if (!Number.isInteger(v) || v < 0 || v > 5) return;
  explorerOpts.engineLines = v;
  saveExplorerOpts();
  requestExplorer();
});
$('lines-find').addEventListener('click', () => (lineRun ? stopGoodLines() : findGoodLines()));
$('lines-depth').addEventListener('change', (e) => {
  explorerOpts.searchDepth = Number(e.target.value);
  saveExplorerOpts();
  requestExplorer();
});
$('lines-min').addEventListener('change', (e) => {
  const v = Math.round(Number(e.target.value));
  if (!Number.isFinite(v) || v < 1) { e.target.value = explorerOpts.minGames; return; }
  explorerOpts.minGames = v;
  saveExplorerOpts();
  requestExplorer();
});
$('min-share').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  if (!Number.isFinite(v) || v < 0 || v > 50) return;
  explorerOpts.minShare = v;
  saveExplorerOpts();
  requestExplorer();
});

load();
loadProgress();
for (const name of DOCS) lastJson[name] = docJson[name]();
loadSync();
pruneCards();
await finishLichessLogin();
renderAccount();
loadSound();
renderSoundButton();
// Browsers only allow sound after a click or key press: load the sound files then,
// so they are ready by the time the first move lands.
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { if (soundOn) loadSoundFiles(); }, { once: true });
loadExplorerOpts();
fillRatingSelects();
$('min-share').value = explorerOpts.minShare;
$('engine-lines').value = explorerOpts.engineLines;
$('lines-depth').value = explorerOpts.searchDepth;
$('lines-min').value = explorerOpts.minGames;
loadMeOpts();
$('me-speed').value = meOpts.speed;
$('me-period').value = meOpts.period;
await loadSavedExplorer();
refresh();

// Signed in before: load Firebase and fetch changes made in other browsers.
if (sync.uid) { setSyncStatus(navigator.onLine ? 'busy' : 'offline'); startCloud(); }
addEventListener('online', () => { if (sync.uid) { if (cloud) syncNow(); else startCloud(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });

// On your PC: tell the local server (serve.py) this window is open, so it can switch
// itself off a few seconds after the last app window closes. Not needed when hosted online.
const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
if (isLocal) {
  const pageId = Math.random().toString(36).slice(2);
  const checkIn = () => fetch(`ping?id=${pageId}`, { cache: 'no-store' }).catch(() => {});
  checkIn();
  setInterval(checkIn, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkIn(); });
  addEventListener('pageshow', (e) => { if (e.persisted) checkIn(); });
  addEventListener('pagehide', () => navigator.sendBeacon(`bye?id=${pageId}`));
}

// Installable app + opens without internet after the first visit (see sw.js).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || isLocal)) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

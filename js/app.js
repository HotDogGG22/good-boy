import { dayNumber, newCard, schedule, preview, markKnown, formatIvl, MASTERED_IVL, AGAIN, HARD, GOOD, EASY } from './srs.js';
import { MODES, MODE_LABELS, Session, chooseMode, checkAnswer, distractors, pickNew, shuffle, termRegex } from './session.js';
import { emptyLog, streak, accuracy, activity, forecast, counts, weakest, adaptNewPerDay } from './stats.js';
import { load, save, hydrate, reset as resetStore } from './store.js';

const APP_VERSION = '1.1.1';
const DECKS = { daily: 'Daily life', academic: 'Academic', speaking: 'Speaking', finance: 'Finance', politics: 'Politics', scythe: 'Scythe' };
const PRAISE = ['Good boy! 🐶', 'Pawsome!', 'Nailed it!', 'Woof, correct!', 'Smart pup!', 'Yes! 🎉'];
const OOPS = ['Ruff… not quite', 'Not this time', 'Oops!'];
const ACCENTS = { 'en-AU': '🇦🇺 AU', 'en-GB': '🇬🇧 UK', 'en-US': '🇺🇸 US' };

let state = load();
let words = [];
let byId = new Map();
let wordsLoaded = false;
let tab = 'today';
let session = null;
let reloadPending = false;
let libQuery = '';
let libFilter = 'all';
let libDeck = 'all';

const $ = (sel, el = document) => el.querySelector(sel);
const view = $('#view');
const layer = $('#layer');

// ---------- helpers ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const today = () => dayNumber();
const pick = arr => arr[Math.floor(Math.random() * arr.length)];

function log(d = today()) {
  if (!state.logs[d]) state.logs[d] = emptyLog();
  return state.logs[d];
}

function persist() {
  if (!save(state)) toast('Couldn’t save your progress (storage full?)');
}

function dayLabel(d, opts) {
  return new Date(d * 86400000).toLocaleDateString('en-AU', { timeZone: 'UTC', ...opts });
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

function toast(msg) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

// ---------- speech ----------

let voices = [];
function loadVoices() { voices = window.speechSynthesis ? speechSynthesis.getVoices() : []; }
if (window.speechSynthesis) {
  loadVoices();
  speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
}

function pickVoice(lang) {
  const match = voices.filter(v => v.lang.replace('_', '-').toLowerCase().startsWith(lang.toLowerCase()));
  return match.find(v => /premium|enhanced|natural/i.test(v.name)) || match.find(v => v.default) || match[0]
    || voices.find(v => v.lang.toLowerCase().startsWith('en'));
}

function speak(text, slow = false) {
  if (!window.speechSynthesis) { toast('Audio isn’t available on this device'); return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice(state.settings.accent);
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = state.settings.accent;
  u.rate = slow ? 0.6 : state.settings.rate;
  speechSynthesis.speak(u);
}

const speakBtn = (text, label = '🔊') => `<button class="btn icon speak" data-speak="${esc(text)}" aria-label="Play pronunciation">${label}</button>`;

// ---------- words ----------

function setWords(data) {
  words = (data?.words || []).filter(w => w && w.id && w.term && w.def);
  byId = new Map(words.map(w => [w.id, w]));
  wordsLoaded = words.length > 0;
  if (data?.version) state.meta.wordsVersion = data.version;
}

async function fetchWords() {
  try {
    const r = await fetch('words.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(String(r.status));
    const data = await r.json();
    const changed = data.version !== state.meta.wordsVersion || !wordsLoaded;
    setWords(data);
    try { localStorage.setItem('goodboy.words', JSON.stringify(data)); } catch {}
    return changed;
  } catch {
    return false;
  }
}

function dueIds() {
  const t = today();
  const due = shuffle(Object.values(state.cards).filter(c => c.due <= t && byId.has(c.id)));
  return due.sort((a, b) => a.due - b.due).map(c => c.id);
}

function newRemaining() {
  return Math.max(0, state.settings.newPerDay - (state.logs[today()]?.new || 0));
}

function freshIds(n, exclude = []) {
  if (n <= 0) return [];
  const skip = new Set(exclude);
  const queued = (state.meta.priority || []).filter(id => byId.has(id) && !state.cards[id] && !skip.has(id));
  const rest = pickNew(words, state.cards, state.settings.decks, n + skip.size + queued.length).filter(id => !skip.has(id));
  return [...new Set([...queued, ...rest])].slice(0, n);
}

function todayProgress() {
  const l = state.logs[today()] || emptyLog();
  const done = l.new + l.reviews;
  const due = dueIds().length;
  const fresh = freshIds(newRemaining()).length;
  const left = due + fresh;
  const pct = done + left ? Math.round((done / (done + left)) * 100) : (done ? 100 : 0);
  return { done, due, fresh, left, pct };
}

function checkGoal() {
  const t = today();
  const l = log(t);
  if (l.met) return;
  const { left, done } = todayProgress();
  if (left === 0 && done > 0) {
    l.met = true;
    state.meta.bestStreak = Math.max(state.meta.bestStreak || 0, streak(state.logs, t));
  }
}

function startDay() {
  const t = today();
  if (state.meta.lastOpenDay === t) return;
  state.meta.lastOpenDay = t;
  const next = adaptNewPerDay(state, t);
  if (next != null) {
    state.settings.newPerDay = next;
    state.meta.lastAdjustDay = t;
  }
  persist();
}

// ---------- shared word card ----------

function highlight(sentence, term) {
  const re = termRegex(term);
  const m = re && sentence.match(re);
  if (!m) return esc(sentence);
  return `${esc(sentence.slice(0, m.index))}<mark>${esc(m[0])}</mark>${esc(sentence.slice(m.index + m[0].length))}`;
}

function zhHTML(w, force) {
  if (!w.zh) return '';
  if (force || state.settings.zh === 'show') return `<div class="zh shown" lang="zh-Hans">${esc(w.zh)}</div>`;
  return `<button class="zh" data-zh="${esc(w.zh)}">点按显示中文 · Tap for Chinese</button>`;
}

function wordHTML(w, { term = true } = {}) {
  const ex = (w.examples || []).map(e => `<li>${highlight(e, w.term)}</li>`).join('');
  const deck = w.tags?.[0];
  return `<div class="word">
    ${term ? `<div class="head"><div class="term grow">${esc(w.term)}</div>${speakBtn(w.term)}</div>` : ''}
    <div class="meta">
      <span>${esc(w.pos || w.kind || '')}</span>
      ${w.formality ? `<span class="formality ${esc(w.formality)}">${esc(w.formality)}</span>` : ''}
      ${deck ? `<span class="tag">${esc(DECKS[deck] || deck)}</span>` : ''}
    </div>
    <p class="def">${esc(w.def)}</p>
    ${zhHTML(w)}
    ${ex ? `<ul>${ex}</ul>` : ''}
    ${w.syn?.length ? `<p class="rel"><b>Similar:</b> ${w.syn.map(esc).join(', ')}</p>` : ''}
    ${w.ant?.length ? `<p class="rel"><b>Opposite:</b> ${w.ant.map(esc).join(', ')}</p>` : ''}
    ${w.note ? `<p class="note">💡 ${esc(w.note)}</p>` : ''}
  </div>`;
}

// ---------- tabs ----------

function render() {
  document.querySelectorAll('.tab').forEach(b => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  if (tab === 'today') view.innerHTML = renderToday();
  else if (tab === 'words') view.innerHTML = renderWords();
  else if (tab === 'stats') view.innerHTML = renderStats();
  else view.innerHTML = renderSettings();
}

function ring(pct) {
  const r = 46, c = 2 * Math.PI * r;
  return `<div class="ring" role="img" aria-label="Today’s goal ${pct}% done">
    <svg viewBox="0 0 112 112"><circle class="track" cx="56" cy="56" r="${r}" fill="none" stroke-width="12"/>
    <circle class="val" cx="56" cy="56" r="${r}" fill="none" stroke-width="12" stroke-linecap="round"
      stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - pct / 100)).toFixed(1)}"/></svg>
    <div class="center"><div><div class="pct">${pct}%</div><div class="lbl">today</div></div></div>
  </div>`;
}

function isStandalone() {
  return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
}

function renderToday() {
  const t = today();
  const st = streak(state.logs, t);
  const p = todayProgress();
  const pendingSentences = state.sentences.filter(s => !s.sent).length;
  const pendingWords = state.inbox.filter(s => !s.sent).length;
  const learnedToday = Object.values(state.cards).filter(c => c.seen === t && c.status !== 'known' && byId.has(c.id));

  let action;
  if (!wordsLoaded) {
    action = `<p class="muted center">Couldn’t load your words. Connect to the internet once and reopen the app.</p>`;
  } else if (p.left) {
    action = `<button class="btn primary block" data-act="start">${p.done ? 'Keep going' : 'Start today’s words'}</button>`;
  } else {
    action = `<div class="center"><p style="font-weight:800;font-size:20px">All done for today. Good boy! 🐶</p>
      <p class="muted small" style="margin-top:4px">Come back tomorrow, or do a little extra:</p></div>
      <div class="btn-row" style="margin-top:14px">
        <button class="btn small" data-act="extra">+5 new words</button>
        <button class="btn small" data-act="practice">Practise weak words</button>
      </div>`;
  }

  return `
  <header class="top">
    <img class="logo" src="icons/logo.svg" alt="">
    <div><h1>Good Boy</h1><div class="sub">${greeting()}</div></div>
    <div class="spacer"></div>
    <span class="streak-chip" aria-label="${st} day streak">🔥 ${st}</span>
  </header>
  ${!isStandalone() && !state.meta.hideInstall ? `
  <section class="card soft banner">
    <span class="e">📲</span>
    <div class="grow"><b>Install on your iPhone</b><p class="small muted">In Safari, tap Share <b>⬆︎</b> then <b>Add to Home Screen</b>. It then opens like an app and works offline.</p></div>
    <button class="btn ghost small" data-act="hide-install" aria-label="Dismiss">✕</button>
  </section>` : ''}
  <section class="card">
    <div class="hero">
      ${ring(p.pct)}
      <div class="hero-stats">
        <div><span class="n">${p.due}</span><span class="t">reviews due</span></div>
        <div><span class="n">${p.fresh}</span><span class="t">new words left</span></div>
        <div class="small muted">Goal: ${state.settings.newPerDay} new words a day${state.settings.autoNew ? ' (auto)' : ''}</div>
      </div>
    </div>
    <div style="margin-top:16px">${action}</div>
  </section>
  ${learnedToday.length ? `
  <h2 class="section-title">Today’s new words</h2>
  <div class="chips" style="flex-wrap:wrap">${learnedToday.map(c => `<button class="chip" data-word="${esc(c.id)}">${esc(byId.get(c.id).term)}</button>`).join('')}</div>` : ''}
  ${pendingSentences ? `
  <section class="card row">
    <span style="font-size:26px">✍️</span>
    <div class="grow"><b>${pendingSentences} sentence${pendingSentences > 1 ? 's' : ''} for Claude</b><p class="small muted">Copy them and paste into our Telegram chat. I’ll check them.</p></div>
    <button class="btn small" data-act="sentences">View</button>
  </section>` : ''}
  ${pendingWords ? `
  <section class="card row">
    <span style="font-size:26px">📥</span>
    <div class="grow"><b>${pendingWords} word${pendingWords > 1 ? 's' : ''} waiting for Claude</b><p class="small muted">Send them to me and I’ll add full cards.</p></div>
    <button class="btn small" data-act="inbox">View</button>
  </section>` : ''}`;
}

function statusOf(id) {
  const c = state.cards[id];
  if (!c) return 'new';
  if (c.status === 'known') return 'known';
  return c.ivl >= MASTERED_IVL ? 'mastered' : 'learning';
}

function wordListHTML() {
  const q = libQuery.trim().toLowerCase();
  const list = words.filter(w => {
    if (libDeck !== 'all' && w.tags?.[0] !== libDeck) return false;
    if (libFilter !== 'all' && statusOf(w.id) !== libFilter) return false;
    if (q && !(w.term.toLowerCase().includes(q) || w.def.toLowerCase().includes(q) || (w.zh || '').includes(q))) return false;
    return true;
  });
  if (!list.length) return `<p class="muted center" style="padding:24px">No words match.</p>`;
  return list.map(w => `
    <button class="item" data-word="${esc(w.id)}">
      <i class="dot ${statusOf(w.id)}" aria-label="${statusOf(w.id)}"></i>
      <div class="grow"><div class="t">${esc(w.term)}</div><div class="d">${esc(w.def)}</div></div>
    </button>`).join('');
}

function renderWords() {
  const filters = [['all', 'All'], ['learning', 'Learning'], ['mastered', 'Mastered'], ['known', 'Known'], ['new', 'Not started']];
  return `
  <header class="top"><h1>Words</h1><div class="spacer"></div><button class="btn small" data-act="add-word">＋ Add a word</button></header>
  <input class="search" type="search" placeholder="Search ${words.length} words and phrases" value="${esc(libQuery)}" data-input="lib-search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
  <div class="chips">${filters.map(([k, l]) => `<button class="chip" aria-pressed="${libFilter === k}" data-filter="${k}">${l}</button>`).join('')}</div>
  <div class="chips">${[['all', 'All decks'], ...Object.entries(DECKS)].map(([k, l]) => `<button class="chip" aria-pressed="${libDeck === k}" data-deck="${k}">${l}</button>`).join('')}</div>
  <div class="legend"><span><i class="dot learning"></i>Learning</span><span><i class="dot mastered"></i>Mastered</span><span><i class="dot known"></i>Already known</span><span><i class="dot"></i>Not started</span></div>
  <div class="list" data-list>${wordListHTML()}</div>
  <p class="small muted center" style="margin-top:14px">💬 Send me words on Telegram any time. I’ll add them here quietly.</p>`;
}

// Single-series bar chart: thin bars with rounded data-ends, selective labels, tap for values.
function barChart(data, { fmtAxis, fmtTip, title }) {
  const W = 340, H = 150, top = 20, bottom = 22, n = data.length;
  const max = Math.max(1, ...data.map(d => d.value));
  const step = W / n;
  const bw = Math.min(26, step - 6);
  const ph = H - top - bottom;
  const maxI = data.reduce((bi, d, i) => (d.value > data[bi].value ? i : bi), 0);
  let marks = '', hits = '', axis = '', labels = '';
  data.forEach((d, i) => {
    const x = i * step + (step - bw) / 2;
    const h = d.value ? Math.max(3, (d.value / max) * ph) : 0;
    const y = top + ph - h;
    if (h) {
      const r = Math.min(4, bw / 2, h);
      marks += `<path class="bar" d="M${x},${top + ph} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${top + ph} Z"/>`;
    }
    if (n <= 7 || i % 2 === (n - 1) % 2) axis += `<text class="axis" x="${x + bw / 2}" y="${H - 5}" text-anchor="middle">${esc(fmtAxis(d, i))}</text>`;
    if (d.value && (i === maxI || i === n - 1)) labels += `<text class="vlabel" x="${x + bw / 2}" y="${y - 6}" text-anchor="middle">${d.value}</text>`;
    hits += `<rect class="hit" x="${i * step}" y="0" width="${step}" height="${H}" data-tip="${esc(fmtTip(d, i))}" data-x="${x + bw / 2}" data-y="${y}"/>`;
  });
  const rows = data.map((d, i) => `<tr><td>${esc(fmtTip(d, i).split(' · ')[0])}</td><td>${d.value}</td></tr>`).join('');
  return `<div class="chart" data-w="${W}">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
      <line class="base" x1="0" x2="${W}" y1="${top + ph + 0.5}" y2="${top + ph + 0.5}"/>
      ${marks}${labels}${axis}${hits}
    </svg>
    <details class="table"><summary>Show as table</summary><table><tbody>${rows}</tbody></table></details>
  </div>`;
}

function renderStats() {
  const t = today();
  const st = streak(state.logs, t);
  const acc = accuracy(state.logs, t, 7);
  const n = counts(state.cards);
  const act = activity(state.logs, t, 14);
  const fc = forecast(state.cards, t, 7);
  const weak = weakest(state.cards, 8).filter(c => byId.has(c.id));
  const decks = Object.entries(DECKS).map(([k, label]) => {
    const all = words.filter(w => w.tags?.[0] === k);
    const seen = all.filter(w => state.cards[w.id]).length;
    return { k, label, total: all.length, seen };
  }).filter(d => d.total);
  const mins = Math.round(act.slice(-7).reduce((s, d) => s + (state.logs[d.day]?.ms || 0), 0) / 60000);

  return `
  <header class="top"><h1>Stats</h1></header>
  <div class="tiles">
    <div class="tile"><div class="n">🔥 ${st}</div><div class="t">Day streak · best ${Math.max(st, state.meta.bestStreak || 0)}</div></div>
    <div class="tile"><div class="n">${acc == null ? '–' : Math.round(acc * 100) + '%'}</div><div class="t">Accuracy, last 7 days</div></div>
    <div class="tile"><div class="n">${n.learning}</div><div class="t">Learning</div></div>
    <div class="tile"><div class="n">${n.mastered}</div><div class="t">Mastered${n.known ? ` · ${n.known} already known` : ''}</div></div>
  </div>
  <section class="card">
    <div class="row between"><b>Cards studied</b><span class="small muted">last 14 days · ${mins} min this week</span></div>
    ${barChart(act, { title: 'Cards studied per day, last 14 days', fmtAxis: d => dayLabel(d.day, { day: 'numeric' }), fmtTip: d => `${dayLabel(d.day, { weekday: 'short', day: 'numeric', month: 'short' })} · ${d.value} cards` })}
  </section>
  <section class="card">
    <div class="row between"><b>Reviews coming up</b><span class="small muted">next 7 days</span></div>
    ${barChart(fc, { title: 'Reviews due per day, next 7 days', fmtAxis: (d, i) => (i === 0 ? 'Today' : dayLabel(d.day, { weekday: 'short' })), fmtTip: (d, i) => `${i === 0 ? 'Today' : dayLabel(d.day, { weekday: 'short', day: 'numeric', month: 'short' })} · ${d.value} due` })}
  </section>
  <section class="card">
    <b>New words per day: ${state.settings.newPerDay}</b>
    <p class="small muted" style="margin-top:4px">${state.settings.autoNew ? 'Auto mode: when you remember 90%+ of reviews it goes up; if you’re struggling or reviews pile up, it slows down.' : 'Fixed. Turn on Auto in Settings to let it adapt to your memory.'}</p>
  </section>
  ${weak.length ? `
  <h2 class="section-title">Words you find hardest</h2>
  <div class="list">${weak.map(c => `<button class="item" data-word="${esc(c.id)}"><div class="grow"><div class="t">${esc(byId.get(c.id).term)}</div><div class="d">Forgotten ${c.lapses}× · next review ${c.due <= t ? 'today' : 'in ' + formatIvl(c.due - t)}</div></div></button>`).join('')}</div>` : ''}
  <h2 class="section-title">Decks</h2>
  <section class="card">${decks.map(d => `
    <div class="setting"><div class="l"><b>${esc(d.label)}</b><div class="h">${d.seen} of ${d.total} started</div></div>
    <div class="progress" style="max-width:120px" role="img" aria-label="${d.seen} of ${d.total}"><i style="width:${Math.round((d.seen / d.total) * 100)}%"></i></div></div>`).join('')}
  </section>`;
}

function sw(key, checked, label, help = '') {
  return `<label class="setting"><div class="l"><div>${label}</div>${help ? `<div class="h">${help}</div>` : ''}</div>
    <span class="switch"><input type="checkbox" data-set="${key}" ${checked ? 'checked' : ''}><span></span></span></label>`;
}

function seg(key, value, options) {
  return `<div class="seg" role="group">${Object.entries(options).map(([v, l]) => `<button data-seg="${key}" data-val="${v}" aria-pressed="${value === v}">${l}</button>`).join('')}</div>`;
}

function renderSettings() {
  const s = state.settings;
  return `
  <header class="top"><h1>Settings</h1></header>
  <h2 class="section-title">Daily goal</h2>
  <section class="card">
    ${sw('autoNew', s.autoNew, 'Adapt to my memory', 'Adjusts new words per day based on how well you remember')}
    <div class="setting"><div class="l">New words per day</div>
      <div class="stepper"><button class="btn icon small" data-act="new-dec" aria-label="Fewer">−</button><b>${s.newPerDay}</b><button class="btn icon small" data-act="new-inc" aria-label="More">＋</button></div></div>
  </section>
  <h2 class="section-title">Cards</h2>
  <section class="card">
    <div class="setting"><div class="l">Chinese meaning</div>${seg('zh', s.zh, { tap: 'Tap to reveal', show: 'Always show' })}</div>
    ${sw('autoSpeak', s.autoSpeak, 'Auto-play pronunciation', 'On new words and listening questions')}
    <div class="setting"><div class="l">Accent</div>${seg('accent', s.accent, ACCENTS)}</div>
    <div class="setting"><div class="l">Speaking speed</div><input type="range" min="0.6" max="1.2" step="0.05" value="${s.rate}" data-range="rate" aria-label="Speaking speed"><button class="btn icon small" data-speak="articulate">🔊</button></div>
  </section>
  <h2 class="section-title">Practice modes</h2>
  <section class="card">${MODES.map(m => sw(`mode:${m}`, s.modes[m], MODE_LABELS[m])).join('')}</section>
  <h2 class="section-title">Decks for new words</h2>
  <section class="card">${Object.entries(DECKS).map(([k, l]) => sw(`deck:${k}`, s.decks[k] !== false, l)).join('')}</section>
  <h2 class="section-title">Appearance</h2>
  <section class="card"><div class="setting"><div class="l">Theme</div>${seg('theme', s.theme, { auto: 'Auto', light: 'Light', dark: 'Dark' })}</div></section>
  <h2 class="section-title">Reminders & sync</h2>
  <section class="card">
    <div class="setting"><div class="l"><div>Telegram reminder</div><div class="h">Claude messages you at 2:00 pm daily</div></div><span class="tag">On</span></div>
    <div class="setting"><div class="l"><div>iPhone notifications</div><div class="h">Coming in the next update</div></div><span class="tag">Soon</span></div>
    <div class="setting"><div class="l"><div>Cloud sync</div><div class="h">Coming soon. For now, progress lives on this phone, so export a backup now and then.</div></div><span class="tag">Soon</span></div>
  </section>
  <h2 class="section-title">Backup</h2>
  <section class="card">
    <div class="btn-row"><button class="btn small" data-act="export">Export backup</button><button class="btn small" data-act="import">Import backup</button></div>
    <input type="file" accept="application/json,.json" data-input="import-file" hidden>
  </section>
  <section class="card">
    <button class="btn ghost block" data-act="reset" style="color:var(--bad)">Reset all progress</button>
  </section>
  <p class="small muted center">Good Boy ${APP_VERSION} · ${words.length} words${state.meta.wordsVersion ? ` · updated ${esc(state.meta.wordsVersion.slice(0, 10))}` : ''}</p>`;
}

// ---------- sheets ----------

function openSheet(html) {
  closeSheet();
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="backdrop" data-act="close-sheet"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  document.body.appendChild(wrap);
  return wrap;
}

function closeSheet() {
  document.querySelectorAll('.sheet-wrap').forEach(s => s.remove());
}

function showWord(id) {
  const w = byId.get(id);
  if (!w) return;
  const c = state.cards[id];
  const t = today();
  let status;
  if (!c) status = 'Not started yet';
  else if (c.status === 'known') status = 'Marked as already known';
  else status = `${c.ivl >= MASTERED_IVL ? 'Mastered' : 'Learning'} · next review ${c.due <= t ? 'today' : 'in ' + formatIvl(c.due - t)}${c.lapses ? ` · forgotten ${c.lapses}×` : ''}`;
  const queued = (state.meta.priority || []).includes(id);
  openSheet(`${wordHTML(w)}
    <p class="small muted" style="margin:14px 0">${esc(status)}</p>
    <div class="btn-row">
      ${!c ? `<button class="btn small" data-act="learn-next" data-id="${esc(id)}" ${queued ? 'disabled' : ''}>${queued ? 'Queued next' : 'Learn this next'}</button>` : ''}
      ${c && c.status !== 'known' ? `<button class="btn small" data-act="mark-known" data-id="${esc(id)}">I know this</button>` : ''}
      ${c ? `<button class="btn small" data-act="reset-word" data-id="${esc(id)}">Reset</button>` : ''}
    </div>`);
}

function sentencesText(list) {
  return `🐶 Good Boy: please check my sentences:\n\n${list.map((s, i) => `${i + 1}. ${s.term}\n${s.text}`).join('\n\n')}`;
}

function showSentences() {
  const list = state.sentences.filter(s => !s.sent);
  openSheet(`<h2>Sentences for Claude</h2>
    ${list.length ? `<div class="list" style="margin-bottom:14px">${list.map(s => `<div class="item" style="display:block"><div class="t">${esc(s.term)}</div><div>${esc(s.text)}</div></div>`).join('')}</div>
    <button class="btn primary block" data-act="copy-sentences">Copy all for Telegram</button>
    <p class="small muted center" style="margin-top:8px">Paste into our Telegram chat and I’ll check them.</p>` : '<p class="muted">Nothing waiting. 🐶</p>'}`);
}

function showInbox() {
  const list = state.inbox.filter(s => !s.sent);
  openSheet(`<h2>Words waiting for Claude</h2>
    ${list.length ? `<div class="list" style="margin-bottom:14px">${list.map(s => `<div class="item" style="display:block"><div class="t">${esc(s.term)}</div>${s.context ? `<div class="d">${esc(s.context)}</div>` : ''}</div>`).join('')}</div>
    <button class="btn primary block" data-act="copy-inbox">Copy all for Telegram</button>` : '<p class="muted">Nothing waiting. 🐶</p>'}`);
}

function showAddWord() {
  openSheet(`<h2>Add a word</h2>
    <p class="small muted" style="margin-bottom:12px">Saw a word you want to learn? Save it here and send it to me. I’ll add a full card with meaning, Chinese, examples and audio.</p>
    <input type="text" data-input="add-term" placeholder="Word or phrase" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="next">
    <textarea data-input="add-context" placeholder="Where did you see it? (optional, e.g. the sentence from Scythe)" style="margin-top:10px"></textarea>
    <button class="btn primary block" data-act="save-word" style="margin-top:12px">Save</button>`);
}

// ---------- study session ----------

function startSession(kind) {
  if (!wordsLoaded) return;
  let reviews = [], fresh = [], practice = false;
  if (kind === 'practice') {
    practice = true;
    reviews = weakest(state.cards, 10).map(c => c.id).filter(id => byId.has(id));
    if (reviews.length < 5) {
      const learned = shuffle(Object.values(state.cards).filter(c => c.status !== 'known' && byId.has(c.id)).map(c => c.id));
      reviews = [...new Set([...reviews, ...learned])].slice(0, 10);
    }
  } else {
    reviews = dueIds();
    fresh = kind === 'extra' ? freshIds(5) : freshIds(newRemaining());
  }
  if (!reviews.length && !fresh.length) {
    toast(practice ? 'Learn a few words first 🐶' : 'Nothing left to study right now 🐶');
    return;
  }
  session = { s: new Session({ reviews, fresh, practice }), item: null, mode: null, startedAt: Date.now(), history: [] };
  const el = document.createElement('div');
  el.className = 'session';
  el.innerHTML = `<div class="bar">
      <button class="btn icon" data-act="quit" aria-label="Close">✕</button>
      <button class="btn icon" data-act="undo" aria-label="Go back one card" disabled>↩︎</button>
      <div class="progress" role="progressbar" aria-label="Session progress"><i style="width:0%"></i></div>
      <span class="small muted" data-count></span>
    </div>
    <div class="body" data-body></div>
    <div class="foot" data-foot></div>`;
  layer.appendChild(el);
  document.body.style.overflow = 'hidden';
  nextItem();
}

const sBody = () => $('[data-body]', layer);
const sFoot = () => $('[data-foot]', layer);

function updateBar() {
  const { s } = session;
  $('.progress i', layer).style.width = `${Math.round(s.progress * 100)}%`;
  $('[data-count]', layer).textContent = `${s.done}/${s.total}`;
  updateUndo();
}

function nextItem() {
  const { s } = session;
  updateBar();
  const item = s.next();
  if (!item) return finishSession();
  session.item = item;
  session.answered = false;
  session.sentencesBefore = state.sentences.length;
  const w = byId.get(item.id);
  if (!w) {
    s.complete(item, GOOD);
    return nextItem();
  }
  sBody().scrollTop = 0;
  if (item.type === 'intro') return renderIntro(w);
  const card = state.cards[item.id];
  const mode = chooseMode(w, card, state.settings.modes, { retry: item.retry, lastMode: s.lastMode, sentenceCount: s.sentenceCount });
  s.lastMode = mode;
  if (mode === 'sentence') s.sentenceCount++;
  session.mode = mode;
  RENDER[mode](w, card);
}

function renderIntro(w) {
  sBody().innerHTML = `<span class="intro-badge">NEW ${w.kind === 'word' ? 'WORD' : 'PHRASE'}</span>${wordHTML(w)}`;
  sFoot().innerHTML = `<div class="btn-row"><button class="btn" data-act="intro-known">I already know it</button><button class="btn primary" data-act="intro-ok">Got it →</button></div>`;
  if (state.settings.autoSpeak) speak(w.term);
}

// Snapshot everything an answer can change, so the back button can reverse it.
function pushHistory() {
  const { s, item, mode } = session;
  const t = today();
  session.history.push({
    item: { ...item },
    mode,
    day: t,
    card: state.cards[item.id] ? JSON.parse(JSON.stringify(state.cards[item.id])) : null,
    log: state.logs[t] ? { ...state.logs[t] } : null,
    s: JSON.parse(JSON.stringify(s)),
    sentences: session.sentencesBefore ?? state.sentences.length,
    priority: [...(state.meta.priority || [])],
    best: state.meta.bestStreak,
  });
  if (session.history.length > 50) session.history.shift();
}

function updateUndo() {
  const btn = $('[data-act="undo"]', layer);
  if (btn) btn.disabled = !session.history.length;
}

function undo() {
  const h = session?.history.pop();
  if (!h) return;
  if (h.card) state.cards[h.item.id] = h.card;
  else delete state.cards[h.item.id];
  if (h.log) state.logs[h.day] = h.log;
  else delete state.logs[h.day];
  state.sentences.length = Math.min(state.sentences.length, h.sentences);
  state.meta.priority = h.priority;
  state.meta.bestStreak = h.best;
  Object.assign(session.s, h.s);
  persist();
  document.querySelectorAll('.paws').forEach(p => p.remove());
  session.item = h.item;
  session.mode = h.mode;
  session.answered = false;
  session.sentencesBefore = h.sentences;
  updateBar();
  const w = byId.get(h.item.id);
  sBody().scrollTop = 0;
  if (h.item.type === 'intro') renderIntro(w);
  else RENDER[h.mode](w, state.cards[h.item.id]);
}

function introDone(known) {
  pushHistory();
  const { s, item } = session;
  const t = today();
  const card = newCard(item.id, t);
  if (known) {
    state.cards[item.id] = markKnown(card, t);
    s.skipQuiz(item.id);
    const extra = freshIds(1, [...s.fresh, ...s.pending.map(p => p.id), item.id]);
    if (extra.length && !s.practice) {
      s.fresh.push(extra[0]);
      s.total += 2;
    }
  } else {
    state.cards[item.id] = card;
    log(t).new++;
  }
  state.meta.priority = (state.meta.priority || []).filter(id => id !== item.id);
  s.complete(item);
  checkGoal();
  persist();
  nextItem();
}

function gradeButtons(card) {
  const ivls = preview(card || newCard('x', today()), today());
  const names = [['again', 'Again'], ['hard', 'Hard'], ['good', 'Good'], ['easy', 'Easy']];
  return `<p class="small muted center" style="margin-bottom:8px">How well did you know it?</p><div class="grades">${names.map(([cls, label], g) =>
    `<button class="btn ${cls}" data-grade="${g}">${label}<small>${session.s.practice ? '&nbsp;' : formatIvl(ivls[g])}</small></button>`).join('')}</div>`;
}

const RENDER = {
  flashcard(w, card) {
    sBody().innerHTML = `<div class="prompt-label">Do you know this?</div>
      <div class="big-term">${esc(w.term)}</div><div class="center">${speakBtn(w.term)}</div>
      <div data-reveal hidden style="margin-top:22px">${wordHTML(w, { term: false })}</div>`;
    sFoot().innerHTML = `<button class="btn primary block" data-act="reveal">Show answer</button>`;
    session.onReveal = () => { sFoot().innerHTML = gradeButtons(card); };
  },

  reverse(w, card) {
    sBody().innerHTML = `<div class="prompt-label">What’s the English?</div>
      <div class="big-zh" lang="zh-Hans">${esc(w.zh)}</div>
      <p class="center small muted">${esc(w.pos || '')}${w.formality ? ` · ${esc(w.formality)}` : ''} · ${w.term.trim().split(/\s+/).length} word${w.term.trim().split(/\s+/).length > 1 ? 's' : ''}</p>
      <div data-reveal hidden style="margin-top:22px">${wordHTML(w)}</div>`;
    sFoot().innerHTML = `<button class="btn primary block" data-act="reveal">Show answer</button>`;
    session.onReveal = () => {
      sFoot().innerHTML = gradeButtons(card);
      if (state.settings.autoSpeak) speak(w.term);
    };
  },

  mcq(w) {
    const forward = Math.random() < 0.5;
    const opts = shuffle([w, ...distractors(w, words, 3)]);
    session.correctId = w.id;
    sBody().innerHTML = forward
      ? `<div class="prompt-label">Pick the meaning</div><div class="big-term">${esc(w.term)}</div><div class="center">${speakBtn(w.term)}</div>
         <div class="options">${opts.map(o => `<button class="option" data-opt="${esc(o.id)}">${esc(o.def)}</button>`).join('')}</div>`
      : `<div class="prompt-label">Which word fits?</div><p class="prompt-def">${esc(w.def)}</p>
         <div class="options">${opts.map(o => `<button class="option" data-opt="${esc(o.id)}"><b>${esc(o.term)}</b></button>`).join('')}</div>`;
    sFoot().innerHTML = '';
  },

  typing(w) {
    session.target = w.term;
    sBody().innerHTML = `<div class="prompt-label">Type the word or phrase</div>
      <p class="prompt-def">${esc(w.def)}</p>
      <p class="hint">${hintFor(w.term)}</p>
      ${typedInput()}`;
    sFoot().innerHTML = '';
    focusAnswer();
  },

  listen(w) {
    session.target = w.term;
    sBody().innerHTML = `<div class="prompt-label">Listen and type what you hear</div>
      <button class="listen-btn" data-speak="${esc(w.term)}" aria-label="Play again">🔊</button>
      <div class="center" style="margin-bottom:14px"><button class="btn small" data-speak="${esc(w.term)}" data-slow="1">🐢 Slower</button></div>
      <p class="hint center">${w.term.trim().split(/\s+/).length > 1 ? `${w.term.trim().split(/\s+/).length} words` : `${w.term.length} letters`}</p>
      ${typedInput()}`;
    sFoot().innerHTML = '';
    if (state.settings.autoSpeak) speak(w.term);
    focusAnswer();
  },

  cloze(w) {
    session.target = w.cloze.answer;
    const [before, after] = w.cloze.text.split('___');
    sBody().innerHTML = `<div class="prompt-label">Fill in the blank</div>
      <p class="cloze-text">${esc(before)}<span class="blank"></span>${esc(after ?? '')}</p>
      <p class="hint">${hintFor(w.cloze.answer)} · <span class="muted">${esc(w.def)}</span></p>
      ${typedInput()}`;
    sFoot().innerHTML = '';
    focusAnswer();
  },

  sentence(w, card) {
    sBody().innerHTML = `<div class="prompt-label">Use it in your own sentence</div>
      <div class="head row"><div class="big-term grow" style="text-align:left;margin:8px 0">${esc(w.term)}</div>${speakBtn(w.term)}</div>
      <p class="prompt-def">${esc(w.def)}</p>
      ${zhHTML(w)}
      <textarea class="answer" data-input="sentence" placeholder="Write a sentence about your life, uni, the news…" style="margin-top:12px;font-size:18px"></textarea>
      <div class="btn-row" style="margin-top:12px"><button class="btn" data-act="sentence-skip">Skip</button><button class="btn primary" data-act="sentence-save">Save</button></div>
      <div data-reveal hidden style="margin-top:18px"></div>`;
    sFoot().innerHTML = '';
    session.onSentence = text => {
      state.sentences.push({ id: w.id, term: w.term, text, day: today(), sent: false });
      persist();
      const reveal = $('[data-reveal]', layer);
      reveal.hidden = false;
      reveal.innerHTML = `<div class="feedback right"><div class="h">Saved! ✍️</div><div class="a">I’ll check it when you send it to me on Telegram. Compare with these examples:</div></div>
        <ul style="padding-left:20px;display:grid;gap:6px">${(w.examples || []).map(e => `<li>${highlight(e, w.term)}</li>`).join('')}</ul>`;
      sFoot().innerHTML = gradeButtons(card);
    };
  },
};

function hintFor(text) {
  const parts = text.trim().split(/\s+/);
  const shape = parts.map(p => p[0] + ' _'.repeat(Math.max(0, p.length - 1))).join('   ');
  return `${esc(shape)} <span class="muted">(${parts.length > 1 ? `${parts.length} words` : `${text.length} letters`})</span>`;
}

function typedInput() {
  return `<input class="answer" type="text" data-input="answer" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" placeholder="Type here">
    <div class="btn-row" style="margin-top:12px"><button class="btn" data-act="dont-know">I don’t know</button><button class="btn primary" data-act="check">Check</button></div>
    <div data-reveal hidden style="margin-top:16px"></div>`;
}

function focusAnswer() {
  const input = $('[data-input="answer"]', layer);
  if (input) setTimeout(() => input.focus({ preventScroll: true }), 30);
}

function checkTyped(giveUp = false) {
  if (session.answered) return;
  const input = $('[data-input="answer"]', layer);
  const value = input?.value || '';
  if (!giveUp && !value.trim()) { input?.focus(); return; }
  session.answered = true;
  input?.blur();
  const result = giveUp ? 'wrong' : checkAnswer(value, session.target);
  const w = byId.get(session.item.id);
  const grade = result === 'right' ? GOOD : result === 'close' ? HARD : AGAIN;
  showFeedback(result, w, grade, value);
}

function showFeedback(result, w, grade, typed = '') {
  session.pendingGrade = grade;
  const head = result === 'right' ? pick(PRAISE) : result === 'close' ? 'So close! Watch the spelling' : pick(OOPS);
  const answerLine = session.mode === 'cloze'
    ? `<div class="a">${highlight(w.cloze.text.replace('___', w.cloze.answer), w.cloze.answer)}</div>`
    : `<div class="a"><b>${esc(w.term)}</b>${typed && result !== 'right' ? ` <span class="muted">(you wrote “${esc(typed)}”)</span>` : ''}</div>`;
  const reveal = $('[data-reveal]', layer) || sBody();
  if (reveal.hasAttribute('data-reveal')) reveal.hidden = false;
  reveal.innerHTML = `<div class="feedback ${result}" role="status"><div class="h">${result === 'right' ? '✓ ' : result === 'close' ? '≈ ' : '✗ '}${esc(head)}</div>${answerLine}</div>
    ${result === 'right' ? '' : wordHTML(w)}`;
  const typedMode = ['typing', 'listen', 'cloze'].includes(session.mode);
  if (result === 'right' && typedMode) speak(w.term);
  const extra = result === 'right' ? `<button class="btn" data-grade="${EASY}">Too easy</button>`
    : typedMode ? `<button class="btn" data-grade="${GOOD}">I was right</button>` : '';
  sFoot().innerHTML = `<div class="btn-row">${extra}<button class="btn primary" data-grade="${grade}">Continue →</button></div>`;
  reveal.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function chooseOption(btn) {
  if (session.answered) return;
  session.answered = true;
  const w = byId.get(session.item.id);
  const right = btn.dataset.opt === session.correctId;
  layer.querySelectorAll('.option').forEach(o => {
    o.disabled = true;
    if (o.dataset.opt === session.correctId) o.classList.add('correct');
  });
  if (!right) btn.classList.add('incorrect');
  const holder = document.createElement('div');
  holder.setAttribute('data-reveal', '');
  holder.style.marginTop = '16px';
  sBody().appendChild(holder);
  showFeedback(right ? 'right' : 'wrong', w, right ? GOOD : AGAIN);
}

function applyGrade(grade) {
  pushHistory();
  const { s, item } = session;
  const t = today();
  if (!s.practice && !item.retry) {
    const card = state.cards[item.id] || newCard(item.id, t);
    state.cards[item.id] = schedule(card, grade, t, session.mode);
    const l = log(t);
    if (!item.isNew) {
      l.reviews++;
      if (grade === AGAIN) l.rWrong++; else l.rRight++;
    }
    if (grade === AGAIN) l.wrong++; else l.right++;
  }
  s.complete(item, grade);
  checkGoal();
  persist();
  nextItem();
}

function finishSession() {
  const { s, startedAt } = session;
  log().ms += Date.now() - startedAt;
  checkGoal();
  persist();
  const total = s.right + s.wrong;
  const acc = total ? Math.round((s.right / total) * 100) : 100;
  const st = streak(state.logs, today());
  $('.progress i', layer).style.width = '100%';
  sBody().innerHTML = `<div class="done">
      <img class="logo" src="icons/logo.svg" alt="">
      <h2>Good boy! 🐾</h2>
      <p class="muted">${s.practice ? 'Practice done. Your schedule wasn’t changed.' : todayProgress().left ? 'Session done. Progress saved.' : 'Today’s goal complete!'}</p>
      <div class="tiles">
        <div class="tile"><div class="n">${s.done}</div><div class="t">Cards</div></div>
        <div class="tile"><div class="n">${acc}%</div><div class="t">Correct first try</div></div>
        <div class="tile"><div class="n">${s.learned.length}</div><div class="t">New words learned</div></div>
        <div class="tile"><div class="n">🔥 ${st}</div><div class="t">Day streak</div></div>
      </div>
    </div>`;
  sFoot().innerHTML = `<button class="btn primary block" data-act="quit">Done</button>`;
  paws();
}

function closeSession() {
  if (session && session.s.done && !$('.done', layer)) {
    log().ms += Date.now() - session.startedAt;
    persist();
  }
  if (window.speechSynthesis) speechSynthesis.cancel();
  document.querySelectorAll('.paws').forEach(p => p.remove());
  session = null;
  layer.innerHTML = '';
  document.body.style.overflow = '';
  if (reloadPending) { location.reload(); return; }
  render();
}

function paws() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.createElement('div');
  el.className = 'paws';
  el.innerHTML = Array.from({ length: 22 }, () =>
    `<span style="left:${Math.random() * 100}%;animation-duration:${2 + Math.random() * 2}s;animation-delay:${Math.random() * 0.6}s">${pick(['🐾', '🐾', '🦴', '✨'])}</span>`).join('');
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

// ---------- backup ----------

async function exportBackup() {
  const name = `good-boy-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([JSON.stringify(state)], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Good Boy backup' }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data.cards !== 'object') throw new Error('not a backup');
    if (!confirm('Replace your current progress with this backup?')) return;
    state = hydrate(data);
    persist();
    applyTheme();
    render();
    toast('Backup restored 🐶');
  } catch {
    toast('That file isn’t a Good Boy backup');
  }
}

// ---------- theme ----------

function applyTheme() {
  const t = state.settings.theme;
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

// ---------- events ----------

document.addEventListener('click', async e => {
  const el = e.target.closest('button, [data-act], .hit');
  if (!el) return;

  if (el.classList.contains('zh') && el.dataset.zh) {
    el.textContent = el.dataset.zh;
    el.classList.add('shown');
    delete el.dataset.zh;
    return;
  }
  if (el.dataset.speak) return speak(el.dataset.speak, el.dataset.slow === '1');
  if (el.dataset.tab) {
    tab = el.dataset.tab;
    window.scrollTo(0, 0);
    return render();
  }
  if (el.dataset.word) return showWord(el.dataset.word);
  if (el.dataset.filter) { libFilter = el.dataset.filter; return render(); }
  if (el.dataset.deck) { libDeck = el.dataset.deck; return render(); }
  if (el.dataset.opt) return chooseOption(el);
  if (el.dataset.grade != null && session) return applyGrade(Number(el.dataset.grade));
  if (el.dataset.seg) {
    state.settings[el.dataset.seg] = el.dataset.val;
    persist();
    if (el.dataset.seg === 'theme') applyTheme();
    if (el.dataset.seg === 'accent') speak('articulate');
    return render();
  }

  switch (el.dataset.act) {
    case 'start': return startSession('today');
    case 'extra': return startSession('extra');
    case 'practice': return startSession('practice');
    case 'quit': return closeSession();
    case 'undo': return undo();
    case 'intro-ok': return introDone(false);
    case 'intro-known': return introDone(true);
    case 'reveal': {
      const r = $('[data-reveal]', layer);
      if (r) r.hidden = false;
      session.onReveal?.();
      return;
    }
    case 'check': return checkTyped(false);
    case 'dont-know': return checkTyped(true);
    case 'sentence-save': {
      const ta = $('[data-input="sentence"]', layer);
      const text = ta.value.trim();
      if (text.length < 4) { ta.focus(); return toast('Write a sentence first ✍️'); }
      ta.disabled = true;
      el.parentElement.remove();
      return session.onSentence(text);
    }
    case 'sentence-skip': {
      session.s.sentenceCount--;
      session.mode = 'flashcard';
      return RENDER.flashcard(byId.get(session.item.id), state.cards[session.item.id]);
    }
    case 'hide-install':
      state.meta.hideInstall = true;
      persist();
      return render();
    case 'sentences': return showSentences();
    case 'inbox': return showInbox();
    case 'close-sheet': return closeSheet();
    case 'copy-sentences': {
      const list = state.sentences.filter(s => !s.sent);
      if (await copyText(sentencesText(list))) {
        list.forEach(s => { s.sent = true; });
        persist();
        closeSheet();
        render();
        toast('Copied! Paste it into Telegram 🐶');
      }
      return;
    }
    case 'copy-inbox': {
      const list = state.inbox.filter(s => !s.sent);
      const text = `🐶 Good Boy: please add these words:\n\n${list.map(s => `• ${s.term}${s.context ? ` (${s.context})` : ''}`).join('\n')}`;
      if (await copyText(text)) {
        list.forEach(s => { s.sent = true; });
        persist();
        closeSheet();
        render();
        toast('Copied! Paste it into Telegram 🐶');
      }
      return;
    }
    case 'add-word': return showAddWord();
    case 'save-word': {
      const term = $('[data-input="add-term"]').value.trim();
      const context = $('[data-input="add-context"]').value.trim();
      if (!term) return toast('Type a word first');
      state.inbox.push({ term, context, day: today(), sent: false });
      persist();
      closeSheet();
      render();
      return toast('Saved. Send it to me from the Today tab 🐶');
    }
    case 'learn-next': {
      state.meta.priority = [...new Set([el.dataset.id, ...(state.meta.priority || [])])];
      persist();
      closeSheet();
      return toast('It’ll be your next new word');
    }
    case 'mark-known': {
      state.cards[el.dataset.id] = markKnown(state.cards[el.dataset.id], today());
      persist();
      closeSheet();
      return render();
    }
    case 'reset-word': {
      delete state.cards[el.dataset.id];
      persist();
      closeSheet();
      return render();
    }
    case 'new-inc':
    case 'new-dec': {
      const d = el.dataset.act === 'new-inc' ? 1 : -1;
      state.settings.newPerDay = Math.min(40, Math.max(1, state.settings.newPerDay + d));
      persist();
      return render();
    }
    case 'export': return exportBackup();
    case 'import': return $('[data-input="import-file"]').click();
    case 'reset': {
      if (!confirm('Delete all progress? This can’t be undone. (Export a backup first if unsure.)')) return;
      const settings = state.settings;
      state = resetStore();
      state.settings = settings;
      persist();
      return render();
    }
  }
});

document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.set) {
    const [group, key] = el.dataset.set.split(':');
    if (key) {
      const target = group === 'mode' ? state.settings.modes : state.settings.decks;
      target[key] = el.checked;
      if (group === 'mode' && !MODES.some(m => state.settings.modes[m])) {
        state.settings.modes.flashcard = true;
        toast('At least one practice mode stays on');
        render();
      }
    } else {
      state.settings[group] = el.checked;
    }
    persist();
    if (el.dataset.set === 'autoNew' && tab === 'stats') render();
    return;
  }
  if (el.dataset.range === 'rate') {
    state.settings.rate = Number(el.value);
    persist();
    speak('articulate');
  }
  if (el.dataset.input === 'import-file' && el.files?.[0]) importBackup(el.files[0]);
});

document.addEventListener('input', e => {
  if (e.target.dataset.input === 'lib-search') {
    libQuery = e.target.value;
    $('[data-list]').innerHTML = wordListHTML();
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.dataset?.input === 'answer') {
    e.preventDefault();
    if (session?.answered) {
      $('[data-grade].primary', layer)?.click();
    } else {
      checkTyped(false);
    }
  }
});

// Chart tooltips: tap or hover a column to see its value.
function showTip(hit) {
  const chart = hit.closest('.chart');
  let tip = $('.tip', chart);
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'tip';
    chart.appendChild(tip);
  }
  const scale = chart.clientWidth / Number(chart.dataset.w);
  tip.textContent = hit.dataset.tip;
  tip.style.left = `${Math.min(chart.clientWidth - 60, Math.max(60, Number(hit.dataset.x) * scale))}px`;
  tip.style.top = `${Math.max(0, Number(hit.dataset.y) * scale - 8)}px`;
  clearTimeout(showTip.timer);
  showTip.timer = setTimeout(() => tip.remove(), 2500);
}
document.addEventListener('pointerover', e => { if (e.target.classList?.contains('hit')) showTip(e.target); });
document.addEventListener('pointerdown', e => { if (e.target.classList?.contains('hit')) showTip(e.target); });

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  startDay();
  if (!session) render();
});

// ---------- startup ----------

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had) return;
    if (session) reloadPending = true;
    else location.reload();
  });
}

async function init() {
  applyTheme();
  try {
    const cached = JSON.parse(localStorage.getItem('goodboy.words') || 'null');
    if (cached) setWords(cached);
  } catch {}
  startDay();
  render();
  if (await fetchWords() && !session) render();
  registerSW();
  try { navigator.storage?.persist?.(); } catch {}
}

init();

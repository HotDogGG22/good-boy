import { dayNumber, newCard, schedule, preview, markKnown, formatIvl, MASTERED_IVL, AGAIN, HARD, GOOD, EASY } from './srs.js';
import { MODES, MODE_LABELS, Session, chooseMode, checkAnswer, distractors, pickNew, shuffle, termRegex } from './session.js';
import { emptyLog, streak, accuracy, activity, forecast, counts, weakest, adaptNewPerDay } from './stats.js';
import { load, save, hydrate, reset as resetStore } from './store.js';
import * as cloud from './cloud.js';
import { isoDay, newId, mergeState } from './sync.js';
import { EMOJIS, GOALS, weekStart, addDays, liveStreak, leaderboard, standings, sanitizeWord, inviteText } from './social.js';

const APP_VERSION = '1.2.0';
const DECKS = {
  personal: 'Just for you', friends: 'From friends',
  daily: 'Daily life', academic: 'Academic', speaking: 'Speaking', finance: 'Finance', politics: 'Politics', scythe: 'Scythe',
};
const INVITE_KEY = 'goodboy.invite';
const PRAISE = ['Good boy! 🐶', 'Pawsome!', 'Nailed it!', 'Woof, correct!', 'Smart pup!', 'Yes! 🎉'];
const OOPS = ['Ruff… not quite', 'Not this time', 'Oops!'];
const ACCENTS = { 'en-AU': '🇦🇺 AU', 'en-GB': '🇬🇧 UK', 'en-US': '🇺🇸 US' };

let state = load();
let baseWords = [];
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

// The shared word list, plus words just for this person (from Claude or friends) first in line.
function setWords(data) {
  if (data?.words) baseWords = data.words.filter(w => w && w.id && w.term && w.def);
  const baseIds = new Set(baseWords.map(w => w.id));
  const extra = Object.values(state.extra || {})
    .filter(w => w && w.id && w.term && w.def && !baseIds.has(w.id))
    .sort((a, b) => (a.at || 0) - (b.at || 0));
  words = [...extra, ...baseWords];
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
    ${w.from ? `<p class="from">${esc(w.fromEmoji || '🐾')} Sent by ${esc(w.from)}${w.fromNote ? `: “${esc(w.fromNote)}”` : ''}</p>` : ''}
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
  else if (tab === 'friends') view.innerHTML = renderFriends();
  else if (tab === 'stats') view.innerHTML = renderStats();
  else view.innerHTML = renderSettings();
}

// Decks that actually have words, so empty personal/friends decks stay out of the way.
const decksInUse = () => Object.entries(DECKS).filter(([k]) => words.some(w => w.tags?.[0] === k));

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
  const coach = state.meta.coach;
  const viaCloud = coach && signedIn();
  const pendingSentences = coach && !viaCloud ? state.sentences.filter(s => !s.sent && !s.synced).length : 0;
  const pendingWords = coach && !viaCloud ? state.inbox.filter(s => !s.sent && !s.synced).length : 0;
  const unread = viaCloud ? state.sentences.filter(s => s.feedback && !s.seen).length : 0;
  const waiting = viaCloud ? state.sentences.filter(s => s.synced && !s.feedback).length : 0;
  const requested = viaCloud ? state.inbox.filter(r => r.synced && !r.done).length : 0;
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
  </section>` : ''}
  ${unread ? `
  <section class="card row news">
    <span style="font-size:26px">✍️</span>
    <div class="grow"><b>Claude checked ${unread} sentence${unread > 1 ? 's' : ''}</b><p class="small muted">Tap to read the feedback.</p></div>
    <button class="btn small" data-act="sentences">Read</button>
  </section>` : waiting ? `
  <section class="card row">
    <span style="font-size:26px">⏳</span>
    <div class="grow"><b>${waiting} sentence${waiting > 1 ? 's' : ''} with Claude</b><p class="small muted">Feedback arrives on Telegram and here.</p></div>
    <button class="btn small" data-act="sentences">View</button>
  </section>` : ''}
  ${requested ? `
  <section class="card row">
    <span style="font-size:26px">📥</span>
    <div class="grow"><b>${requested} word${requested > 1 ? 's' : ''} with Claude</b><p class="small muted">Full cards will appear in your new words.</p></div>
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
  <header class="top"><h1>Words</h1><div class="spacer"></div>${state.meta.coach ? '<button class="btn small" data-act="add-word">＋ Add a word</button>' : ''}</header>
  <input class="search" type="search" placeholder="Search ${words.length} words and phrases" value="${esc(libQuery)}" data-input="lib-search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
  <div class="chips">${filters.map(([k, l]) => `<button class="chip" aria-pressed="${libFilter === k}" data-filter="${k}">${l}</button>`).join('')}</div>
  <div class="chips">${[['all', 'All decks'], ...decksInUse()].map(([k, l]) => `<button class="chip" aria-pressed="${libDeck === k}" data-deck="${k}">${l}</button>`).join('')}</div>
  <div class="legend"><span><i class="dot learning"></i>Learning</span><span><i class="dot mastered"></i>Mastered</span><span><i class="dot known"></i>Already known</span><span><i class="dot"></i>Not started</span></div>
  <div class="list" data-list>${wordListHTML()}</div>
  ${state.meta.coach ? '<p class="small muted center" style="margin-top:14px">💬 Send me words on Telegram any time. I’ll add them here quietly.</p>' : ''}`;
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
  <section class="card">${decksInUse().map(([k, l]) => sw(`deck:${k}`, s.decks[k] !== false, l)).join('')}</section>
  <h2 class="section-title">Appearance</h2>
  <section class="card"><div class="setting"><div class="l">Theme</div>${seg('theme', s.theme, { auto: 'Auto', light: 'Light', dark: 'Dark' })}</div></section>
  ${cloud.enabled ? `<h2 class="section-title">Account</h2>
  <section class="card">${accountHTML()}</section>` : ''}
  <h2 class="section-title">Reminders</h2>
  <section class="card">
    ${state.meta.coach ? '<div class="setting"><div class="l"><div>Telegram reminder</div><div class="h">Claude messages you at 2:00 pm daily</div></div><span class="tag">On</span></div>' : ''}
    <div class="setting"><div class="l"><div>iPhone notifications</div><div class="h">Coming in a later update</div></div><span class="tag">Soon</span></div>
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
  const canSend = signedIn() && social.friendIds.length > 0;
  openSheet(`${wordHTML(w)}
    <p class="small muted" style="margin:14px 0">${esc(status)}</p>
    <div class="btn-row">
      ${!c ? `<button class="btn small" data-act="learn-next" data-id="${esc(id)}" ${queued ? 'disabled' : ''}>${queued ? 'Queued next' : 'Learn this next'}</button>` : ''}
      ${c && c.status !== 'known' ? `<button class="btn small" data-act="mark-known" data-id="${esc(id)}">I know this</button>` : ''}
      ${c ? `<button class="btn small" data-act="reset-word" data-id="${esc(id)}">Reset</button>` : ''}
    </div>
    ${canSend ? `<button class="btn block" data-act="send-word" data-id="${esc(id)}" style="margin-top:10px">🐶 Send to a friend</button>` : ''}`);
}

function sentencesText(list) {
  return `🐶 Good Boy: please check my sentences:\n\n${list.map((s, i) => `${i + 1}. ${s.term}\n${s.text}`).join('\n\n')}`;
}

function showSentences() {
  if (signedIn() && state.meta.coach) {
    const recent = state.sentences.filter(s => s.synced || s.feedback).slice(-30).reverse();
    openSheet(`<h2>Your sentences</h2>
      ${recent.length ? `<div class="list">${recent.map(s => `<div class="item sentence-item">
        <div class="t">${esc(s.term)}</div><div>${esc(s.text)}</div>
        ${s.feedback ? `<div class="fb${s.seen ? '' : ' new'}"><b>Claude:</b> ${esc(s.feedback)}</div>` : '<div class="small muted">⏳ Waiting for Claude (needs the PC to be on)</div>'}
      </div>`).join('')}</div>` : '<p class="muted">No sentences yet. You’ll write some during practice. ✍️</p>'}`);
    let changed = false;
    for (const s of state.sentences) if (s.feedback && !s.seen) { s.seen = true; changed = true; }
    if (changed) { persist(); if (tab === 'today' && !session) render(); }
    return;
  }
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
    <p class="small muted" style="margin-bottom:12px">${signedIn()
      ? 'Saw a word you want to learn? Send it to Claude and a full card (meaning, Chinese, examples, audio) appears in your new words, usually within a few minutes while the PC is on.'
      : 'Saw a word you want to learn? Save it here and send it to me. I’ll add a full card with meaning, Chinese, examples and audio.'}</p>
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
      <textarea class="answer" data-input="sentence" maxlength="500" placeholder="Write a sentence about your life, uni, the news…" style="margin-top:12px;font-size:18px"></textarea>
      <div class="btn-row" style="margin-top:12px"><button class="btn" data-act="sentence-skip">Skip</button><button class="btn primary" data-act="sentence-save">Save</button></div>
      <div data-reveal hidden style="margin-top:18px"></div>`;
    sFoot().innerHTML = '';
    session.onSentence = text => {
      state.sentences.push({ cid: newId(), id: w.id, term: w.term, text, day: today(), sent: false, synced: false });
      persist();
      const viaCloud = signedIn() && state.meta.coach;
      const message = viaCloud ? 'Sent to Claude. Feedback comes on Telegram (and here) in a minute or two while the PC is on. Meanwhile, compare with these examples:'
        : state.meta.coach ? 'I’ll check it when you send it to me on Telegram. Compare with these examples:'
        : 'Compare with these examples:';
      const reveal = $('[data-reveal]', layer);
      reveal.hidden = false;
      reveal.innerHTML = `<div class="feedback right"><div class="h">Saved! ✍️</div><div class="a">${message}</div></div>
        <ul style="padding-left:20px;display:grid;gap:6px">${(w.examples || []).map(e => `<li>${highlight(e, w.term)}</li>`).join('')}</ul>`;
      sFoot().innerHTML = gradeButtons(card);
      if (viaCloud) pushQueue().then(sent => sent && pollReplies()).catch(() => {});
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
  if (signedIn()) sync();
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

// ---------- cloud sync ----------

const signedIn = () => Boolean(cloud.currentUser());
const uid = () => cloud.currentUser()?.id;
const todayIso = () => isoDay(today());
const isoToDay = iso => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);
const appUrl = () => new URL('.', location.href).href;
const emptySocial = () => ({ me: null, people: [], friendIds: [], daily: [], challenges: [], members: [], loadedAt: 0, loading: null, error: '' });

let syncing = null;
let syncAgain = false;
let lastSync = 0;
let pollTimer = null;
let pollUntil = 0;
let social = emptySocial();
const draft = { emoji: '🐶', goal: 'new_words:30', days: 7, friends: new Set() };

// Re-render after background work, unless the person is studying or typing.
function safeRender() {
  if (session) return;
  const a = document.activeElement;
  if (a && view.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) return;
  render();
}

function profileStats() {
  const t = today();
  const st = streak(state.logs, t);
  const n = counts(state.cards);
  return {
    streak: st,
    streak_day: st ? isoDay(state.logs[t]?.met ? t : t - 1) : null,
    best_streak: Math.max(st, state.meta.bestStreak || 0),
    learned: n.learning + n.mastered,
    mastered: n.mastered,
  };
}

// This phone's daily counts in the shape friends see (cards = new words + reviews, as in Stats).
function localDaily(id, from = today() - 13) {
  const rows = [];
  for (let d = from; d <= today(); d++) {
    const l = state.logs[d];
    if (!l || !(l.new || l.reviews || l.met)) continue;
    rows.push({ user_id: id, day: isoDay(d), new_words: Math.min(1000, l.new || 0), cards: Math.min(20000, (l.new || 0) + (l.reviews || 0)), goal_met: Boolean(l.met) });
  }
  return rows;
}

// Sends new sentences and word requests to Claude (only for the account Claude coaches).
async function pushQueue() {
  if (!signedIn() || !state.meta.coach) return false;
  const id = uid();
  let sent = false;
  for (const s of state.sentences) if (!s.cid && !s.sent) s.cid = newId();
  for (const r of state.inbox) if (!r.cid && !r.sent) r.cid = newId();
  const sentences = state.sentences.filter(s => s.cid && !s.synced && !s.sent);
  if (sentences.length) {
    await cloud.db.insert('sentences', sentences.map(s => ({
      user_id: id, client_id: s.cid, word_id: String(s.id).slice(0, 120), term: String(s.term).slice(0, 120), text: String(s.text).slice(0, 500),
    })), { onConflict: 'user_id,client_id', ignore: true });
    sentences.forEach(s => { s.synced = true; });
    sent = true;
  }
  const requests = state.inbox.filter(r => r.cid && !r.synced && !r.sent);
  if (requests.length) {
    await cloud.db.insert('word_requests', requests.map(r => ({
      user_id: id, client_id: r.cid, term: String(r.term).slice(0, 80), context: String(r.context || '').slice(0, 500) || null,
    })), { onConflict: 'user_id,client_id', ignore: true });
    requests.forEach(r => { r.synced = true; });
    sent = true;
  }
  if (sent) persist();
  return sent;
}

// Claude's feedback on sentences, and word requests Claude has turned into cards.
async function pullReplies() {
  const news = [];
  // gte, not gt: replies saved in the same instant must not be skipped (repeats are ignored below).
  const since = (key, col) => (state.meta[key] ? `&${col}=gte.${encodeURIComponent(state.meta[key])}` : '');
  const checked = await cloud.db.select('sentences', `select=client_id,feedback,checked_at&status=eq.checked&order=checked_at.asc&limit=50${since('feedbackAt', 'checked_at')}`);
  for (const r of checked || []) {
    const s = state.sentences.find(x => x.cid === r.client_id);
    if (s && !s.feedback && r.feedback) {
      Object.assign(s, { feedback: String(r.feedback).slice(0, 2000), checkedAt: r.checked_at, seen: false });
      news.push('sentence');
    }
    state.meta.feedbackAt = r.checked_at;
  }
  const done = await cloud.db.select('word_requests', `select=client_id,reply,done_at&status=eq.done&order=done_at.asc&limit=50${since('requestsAt', 'done_at')}`);
  for (const r of done || []) {
    const item = state.inbox.find(x => x.cid === r.client_id);
    if (item && !item.done) {
      Object.assign(item, { done: true, reply: String(r.reply || '').slice(0, 500), doneAt: r.done_at });
      news.push('word');
    }
    state.meta.requestsAt = r.done_at;
  }
  return news;
}

// Adds a word from Claude or a friend. Words already in the shared list just move to the front.
function addExtra(word, src, more = {}) {
  let w = word;
  const base = byId.get(w.id);
  if (base && !state.extra[w.id]) {
    if (base.term.toLowerCase() === w.term.toLowerCase()) {
      if (!state.cards[w.id]) state.meta.priority = [w.id, ...(state.meta.priority || []).filter(id => id !== w.id)];
      return;
    }
    w = { ...w, id: `${w.id}-${src}-${Date.now().toString(36)}` };
  }
  const deck = src === 'personal' ? 'personal' : 'friends';
  state.extra[w.id] = { ...w, ...more, tags: [deck, ...(w.tags || []).filter(t => t !== 'personal' && t !== 'friends')], src, at: Date.now() };
}

async function peopleById(ids) {
  const map = new Map(social.people.map(p => [p.id, p]));
  const missing = [...new Set(ids)].filter(id => !map.has(id));
  if (missing.length) {
    const rows = await cloud.db.select('profiles', `select=id,name,emoji&id=in.(${missing.join(',')})`).catch(() => []);
    for (const p of rows || []) map.set(p.id, p);
  }
  return map;
}

async function pullWords() {
  const added = [];
  const personal = await cloud.db.select('personal_words', `select=id,word&id=gt.${Number(state.meta.personalMax) || 0}&order=id.asc&limit=100`);
  for (const r of personal || []) {
    state.meta.personalMax = Math.max(Number(state.meta.personalMax) || 0, Number(r.id));
    const w = sanitizeWord(r.word);
    if (!w) continue;
    addExtra(w, 'personal');
    added.push({ term: w.term });
  }
  const shared = await cloud.db.select('shared_words', `select=id,word,note,from_user&to_user=eq.${uid()}&received=is.false&order=id.asc&limit=20`);
  if (shared?.length) {
    const senders = await peopleById(shared.map(r => r.from_user));
    for (const r of shared) {
      const w = sanitizeWord(r.word);
      if (!w) continue;
      const p = senders.get(r.from_user) || { name: 'A friend', emoji: '🐾' };
      addExtra(w, 'friend', { from: String(p.name).slice(0, 30), fromEmoji: String(p.emoji || '🐾').slice(0, 8), fromNote: typeof r.note === 'string' ? r.note.slice(0, 200) : '' });
      added.push({ term: w.term, from: p });
    }
    await cloud.db.update('shared_words', `id=in.(${shared.map(r => Number(r.id)).join(',')})`, { received: true });
  }
  if (added.length) setWords();
  return added;
}

function notifyNews(replies, added) {
  const fromFriend = added.find(a => a.from);
  const fromClaude = added.filter(a => !a.from);
  const sentences = replies.filter(r => r === 'sentence').length;
  if (fromFriend) toast(`${fromFriend.from.emoji || '🐾'} ${fromFriend.from.name} sent you “${fromFriend.term}”`);
  else if (sentences) toast(`✍️ Claude checked ${sentences > 1 ? `${sentences} sentences` : 'your sentence'}`);
  else if (fromClaude.length) toast(`📚 New from Claude: “${fromClaude[0].term}”${fromClaude.length > 1 ? ` and ${fromClaude.length - 1} more` : ''}`);
  else if (replies.includes('word')) toast('📚 Claude added your word');
}

// Backs up progress, shares today's counts with friends, and collects anything new.
// Returns true when everything went through.
function sync({ quiet = true } = {}) {
  if (!signedIn()) return Promise.resolve(false);
  if (syncing) {
    syncAgain = true;
    return syncing;
  }
  syncing = (async () => {
    const id = uid();
    let changed = false;
    try {
      if (!session) {
        const rows = await cloud.db.select('progress', `select=data&user_id=eq.${id}`);
        const remote = rows?.[0]?.data;
        if (remote?.meta?.syncRev && remote.meta.syncRev !== state.meta.syncRev) {
          state = hydrate(mergeState(state, remote));
          setWords();
          changed = true;
        }
      }
      state.meta.uid = id;
      const me = (await cloud.db.select('profiles', `select=*&id=eq.${id}`))?.[0];
      if (me) {
        social.me = { ...social.me, ...me };
        if (me.coached && !state.meta.coach) { state.meta.coach = true; changed = true; }
        await cloud.db.update('profiles', `id=eq.${id}`, profileStats());
        const rows = localDaily(id);
        if (rows.length) await cloud.db.insert('daily', rows, { onConflict: 'user_id,day', merge: true });
      }
      await pushQueue();
      const replies = state.meta.coach ? await pullReplies() : [];
      const added = await pullWords();
      // Back up last, so the cloud copy includes everything collected above.
      state.meta.syncRev = newId();
      persist();
      await cloud.db.insert('progress', [{ user_id: id, data: state, updated_at: new Date().toISOString() }], { onConflict: 'user_id', merge: true });
      state.meta.syncedAt = Date.now();
      lastSync = Date.now();
      persist();
      notifyNews(replies, added);
      if (changed || replies.length || added.length || tab === 'settings') safeRender();
      return true;
    } catch (e) {
      if (!quiet) toast(e.message);
      if (!signedIn()) safeRender();
      return false;
    }
  })().finally(() => {
    syncing = null;
    if (syncAgain) {
      syncAgain = false;
      sync();
    }
  });
  return syncing;
}

// After sending something to Claude, check for the reply every 20 seconds for a few minutes.
function pollReplies() {
  pollUntil = Date.now() + 6 * 60 * 1000;
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    if (Date.now() > pollUntil || !signedIn()) {
      clearInterval(pollTimer);
      pollTimer = null;
      return;
    }
    if (document.hidden) return;
    try {
      const replies = await pullReplies();
      const added = replies.includes('word') ? await pullWords() : [];
      if (replies.length || added.length) {
        persist();
        notifyNews(replies, added);
        safeRender();
      }
    } catch {}
  }, 20000);
}

// ---------- friends ----------

function loadSocial(force = false) {
  if (!signedIn()) return Promise.resolve();
  if (social.loading) return social.loading;
  if (!force && social.loadedAt && Date.now() - social.loadedAt < 30000) return Promise.resolve();
  social.loading = (async () => {
    try {
      const id = uid();
      const [people, friends, challenges] = await Promise.all([
        cloud.db.select('profiles', 'select=id,name,emoji,invite_code,coached,streak,streak_day,best_streak,learned,mastered'),
        cloud.db.select('friendships', 'select=friend_id&order=created_at.asc'),
        cloud.db.select('challenges', 'select=id,title,metric,target,starts_on,ends_on&order=id.desc&limit=20'),
      ]);
      const from = [weekStart(todayIso()), ...challenges.map(c => c.starts_on)].sort()[0];
      const [members, daily] = await Promise.all([
        challenges.length ? cloud.db.select('challenge_members', `select=challenge_id,user_id&challenge_id=in.(${challenges.map(c => Number(c.id)).join(',')})`) : [],
        cloud.db.select('daily', `select=user_id,day,new_words,cards,goal_met&day=gte.${from}&limit=5000`),
      ]);
      social = { ...social, people, friendIds: friends.map(f => f.friend_id), challenges, members, daily, from, me: people.find(p => p.id === id) || null, loadedAt: Date.now(), error: '' };
      if (social.me?.coached && !state.meta.coach) {
        state.meta.coach = true;
        persist();
      }
    } catch (e) {
      social.error = e.message;
    } finally {
      social.loading = null;
    }
    if (tab === 'friends') safeRender();
  })();
  return social.loading;
}

const pendingInvite = () => { try { return localStorage.getItem(INVITE_KEY) || ''; } catch { return ''; } };
const clearInvite = () => { try { localStorage.removeItem(INVITE_KEY); } catch {} };

function readInvite() {
  const code = new URLSearchParams(location.search).get('invite');
  if (!code) return;
  try { localStorage.setItem(INVITE_KEY, code.trim().toUpperCase().slice(0, 8)); } catch {}
  history.replaceState(null, '', location.pathname);
  tab = 'friends';
}

function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

function accountHTML() {
  const u = cloud.currentUser();
  if (!u) {
    return `<div class="setting"><div class="l"><div>Cloud backup & friends</div><div class="h">Back up your progress and study with friends</div></div>
      <button class="btn small" data-act="auth" data-mode="signin">Sign in</button></div>`;
  }
  return `<div class="setting"><div class="l"><div>${esc(u.email)}</div><div class="h">${state.meta.syncedAt ? `Backed up ${ago(state.meta.syncedAt)}` : 'Not backed up yet'}</div></div>
      <button class="btn small" data-act="sync-now">Sync now</button></div>
    <div class="btn-row" style="margin-top:12px"><button class="btn small" data-act="sign-out">Sign out</button><button class="btn small danger" data-act="delete-account">Delete account</button></div>`;
}

function profileFields(name = '', emoji = '🐶') {
  draft.emoji = emoji;
  return `<label class="field"><span>Your name</span><input type="text" data-input="profile-name" maxlength="30" autocomplete="nickname" placeholder="What friends will see" value="${esc(name)}"></label>
    <div class="emoji-pick" role="group" aria-label="Pick an emoji">${EMOJIS.map(e => `<button type="button" class="emoji" data-emoji="${e}" aria-pressed="${e === emoji}" aria-label="${e}">${e}</button>`).join('')}</div>`;
}

function renderFriends() {
  const head = `<header class="top"><h1>Friends</h1><div class="spacer"></div>${signedIn() ? '<button class="btn icon" data-act="social-refresh" aria-label="Refresh">↻</button>' : ''}</header>`;
  if (!cloud.enabled) {
    return `${head}<section class="card center"><div class="hero-emoji">🐶🤝🐱</div><p class="muted">Studying with friends is almost ready. Check back soon!</p></section>`;
  }
  if (!signedIn()) {
    return `${head}<section class="card soft center">
      <div class="hero-emoji">🐶🤝🐱</div>
      <h2 style="margin-bottom:6px">Study with friends</h2>
      <p class="muted" style="margin-bottom:16px">Add friends with a code, see who studied most this week, race each other in challenges and send each other words.</p>
      <button class="btn primary block" data-act="auth" data-mode="signup">Create an account</button>
      <button class="btn ghost block" data-act="auth" data-mode="signin" style="margin-top:6px">I already have an account</button>
      <p class="small muted" style="margin-top:10px">Your progress is backed up too, so a new phone picks up where you left off.</p>
    </section>`;
  }
  if (!social.loadedAt) {
    return `${head}<section class="card center">${social.error
      ? `<p class="muted" style="margin-bottom:12px">${esc(social.error)}</p><button class="btn small" data-act="social-refresh">Try again</button>`
      : '<p class="muted">Loading your friends…</p>'}</section>`;
  }
  const me = social.me;
  if (!me) {
    return `${head}<section class="card"><h2 style="margin-bottom:6px">Set up your profile</h2>
      <p class="small muted" style="margin-bottom:12px">Pick a name and an emoji. This is what friends see.</p>
      ${profileFields('', draft.emoji)}<button class="btn primary block" data-act="create-profile" style="margin-top:14px">Save</button></section>`;
  }
  const t = todayIso();
  const from = [weekStart(t), ...social.challenges.map(c => c.starts_on)].sort()[0];
  const daily = [...social.daily.filter(r => r.user_id !== me.id), ...localDaily(me.id, isoToDay(from))];
  const meRow = { ...me, ...profileStats() };
  const people = social.people.map(p => (p.id === me.id ? meRow : p));
  const friends = social.friendIds.map(id => people.find(p => p.id === id)).filter(Boolean);
  const invite = pendingInvite();
  return `${head}
  <section class="card">
    <div class="row">
      <span class="avatar">${esc(me.emoji)}</span>
      <div class="grow"><b>${esc(me.name)}</b><div class="small muted">🔥 ${liveStreak(meRow, t)} day streak · ${meRow.learned} words learned</div></div>
      <button class="btn small" data-act="edit-profile">Edit</button>
    </div>
    <div class="code-box">
      <div class="grow"><div class="small muted">Your friend code</div><div class="code">${esc(me.invite_code)}</div></div>
      <button class="btn small" data-act="share-code">Invite</button>
    </div>
  </section>
  ${invite && invite !== me.invite_code ? `<section class="card row news"><span style="font-size:26px">💌</span>
    <div class="grow"><b>Add friend ${esc(invite)}?</b><p class="small muted">From the invite link you opened.</p></div>
    <button class="btn small" data-act="accept-invite">Add</button><button class="btn icon ghost" data-act="dismiss-invite" aria-label="Dismiss">✕</button></section>` : ''}
  <section class="card add-friend">
    <input type="text" data-input="friend-code" maxlength="8" placeholder="Friend’s code" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go" aria-label="Friend’s code">
    <button class="btn small" data-act="add-friend">Add friend</button>
  </section>
  <h2 class="section-title">This week</h2>
  ${leaderboardHTML(leaderboard([meRow, ...friends], daily, weekStart(t), t), me.id, t)}
  <div class="row between section-row"><h2 class="section-title">Challenges</h2>${friends.length ? '<button class="btn ghost small" data-act="new-challenge">＋ New</button>' : ''}</div>
  ${challengesHTML(people, daily, me.id, t, friends.length)}
  <h2 class="section-title">Friends</h2>
  ${friendsHTML(friends, daily, t)}`;
}

function leaderboardHTML(board, meId, t) {
  if (board.length < 2) {
    return '<section class="card"><p class="muted small">Add a friend to see who studies most each week. The board resets every Monday.</p></section>';
  }
  const medal = r => (r.cards ? ['🥇', '🥈', '🥉'][r.rank - 1] : '') || `<span class="num">${r.rank}</span>`;
  return `<div class="list">${board.map(r => `
    <button class="item lb${r.id === meId ? ' me' : ''}" ${r.id === meId ? 'data-act="edit-profile"' : `data-friend="${esc(r.id)}"`}>
      <span class="rank">${medal(r)}</span>
      <span class="avatar sm">${esc(r.emoji)}</span>
      <div class="grow"><div class="t">${r.id === meId ? 'You' : esc(r.name)}</div><div class="d">${r.newWords} new word${r.newWords === 1 ? '' : 's'} · 🔥 ${liveStreak(r, t)}</div></div>
      <div class="pts"><b>${r.cards}</b><span>cards</span></div>
    </button>`).join('')}</div>
    <p class="small muted" style="margin:8px 4px 0">Cards studied since Monday (new words + reviews).</p>`;
}

function challengesHTML(people, daily, meId, t, friendCount) {
  const visible = social.challenges.filter(c => c.ends_on >= addDays(t, -7));
  if (!visible.length) {
    return `<section class="card"><p class="muted small">${friendCount ? 'Race a friend: the first to learn 30 new words wins.' : 'Once you’ve added a friend, you can race each other here.'}</p>
      ${friendCount ? '<button class="btn small" data-act="new-challenge" style="margin-top:12px">Start a challenge</button>' : ''}</section>`;
  }
  return visible.map(c => {
    const ids = social.members.filter(m => m.challenge_id === c.id).map(m => m.user_id);
    const s = standings(c, ids, people, daily, t);
    const unit = c.metric === 'cards' ? 'cards' : 'new words';
    const winnerNames = s.rows.filter(r => s.winners.includes(r.id)).map(r => (r.id === meId ? 'You' : esc(r.name)));
    const status = s.decided ? `🏆 ${winnerNames.join(' & ')} won${s.winners.length > 1 ? ' (a tie)' : ''}!`
      : s.ended ? 'Ended with no points'
      : `First to ${c.target} ${unit} wins · ${s.daysLeft} day${s.daysLeft === 1 ? '' : 's'} left`;
    return `<section class="card challenge">
      <b>${c.metric === 'cards' ? '💪' : '🏁'} ${esc(c.title)}</b>
      <p class="small muted" style="margin:2px 0 10px">${status}</p>
      ${s.rows.map(r => `<div class="ch-row">
        <span class="avatar sm">${esc(r.emoji)}</span>
        <div class="grow">
          <div class="row between small"><span>${r.id === meId ? 'You' : esc(r.name)}${s.winners.includes(r.id) ? ' 🏆' : r.finishedOn ? ' ✅' : ''}</span><span class="muted">${r.value}/${c.target}</span></div>
          <div class="progress thin" role="img" aria-label="${r.value} of ${c.target}"><i style="width:${Math.round(r.pct * 100)}%"></i></div>
        </div></div>`).join('')}
      <div style="text-align:right;margin-top:6px"><button class="btn ghost small" data-act="leave-challenge" data-id="${Number(c.id)}">${s.decided || s.ended ? 'Remove' : 'Leave'}</button></div>
    </section>`;
  }).join('');
}

function friendsHTML(friends, daily, t) {
  if (!friends.length) return '<section class="card"><p class="muted small">No friends yet. Tap <b>Invite</b> to send your code, or type a friend’s code above.</p></section>';
  return `<div class="list">${friends.map(f => {
    const d = daily.find(r => r.user_id === f.id && r.day === t);
    const now = d?.goal_met ? '✅ done today' : d?.cards ? `${d.cards} cards today` : 'not yet today';
    return `<button class="item" data-friend="${esc(f.id)}">
      <span class="avatar sm">${esc(f.emoji)}</span>
      <div class="grow"><div class="t">${esc(f.name)}</div><div class="d">🔥 ${liveStreak(f, t)} · ${Number(f.learned) || 0} words · ${now}</div></div>
      <span class="chev" aria-hidden="true">›</span>
    </button>`;
  }).join('')}</div>`;
}

function showAuth(mode) {
  const signup = mode === 'signup';
  openSheet(`<form data-form="auth" data-mode="${signup ? 'signup' : 'signin'}" novalidate>
    <h2>${signup ? 'Create your account' : 'Welcome back'}</h2>
    ${signup ? profileFields('', draft.emoji) : ''}
    <label class="field"><span>Email</span><input type="email" data-input="auth-email" autocomplete="email" autocapitalize="off" autocorrect="off" spellcheck="false" inputmode="email"></label>
    <label class="field"><span>Password${signup ? ' (8+ characters)' : ''}</span><input type="password" data-input="auth-password" autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
    <p class="form-error" data-auth-error role="alert" hidden></p>
    <button class="btn primary block" type="submit" data-auth-submit>${signup ? 'Create account' : 'Sign in'}</button>
    <button class="btn ghost block" type="button" data-act="auth" data-mode="${signup ? 'signin' : 'signup'}" style="margin-top:6px">${signup ? 'I already have an account' : 'Create a new account'}</button>
    ${signup ? '<p class="small muted" style="margin-top:10px">Friends only see your name, emoji, streak and how much you study. Your words, answers and sentences stay private.</p>' : ''}
  </form>`);
}

function authMessage(e) {
  const m = String(e?.message || '');
  if (/already (been )?registered|already exists/i.test(m)) return 'That email already has an account. Tap “I already have an account”.';
  if (/invalid login credentials/i.test(m)) return 'Wrong email or password.';
  if (/password/i.test(m) && /(characters|weak|short|length)/i.test(m)) return 'Choose a longer password (at least 8 characters).';
  if (/rate limit|too many/i.test(m)) return 'Too many tries. Wait a minute, then try again.';
  return m || 'Something went wrong. Please try again.';
}

async function submitAuth(form) {
  const signup = form.dataset.mode === 'signup';
  const email = $('[data-input="auth-email"]', form).value.trim();
  const password = $('[data-input="auth-password"]', form).value;
  const name = signup ? $('[data-input="profile-name"]', form).value.trim() : '';
  const err = $('[data-auth-error]', form);
  const btn = $('[data-auth-submit]', form);
  const fail = msg => {
    err.textContent = msg;
    err.hidden = false;
    btn.disabled = false;
  };
  if (signup && !name) return fail('Add your name so friends know it’s you.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Check your email address.');
  if (password.length < 8) return fail('Use at least 8 characters for your password.');
  btn.disabled = true;
  err.hidden = true;
  try {
    const user = signup ? await cloud.signUp(email, password) : await cloud.signIn(email, password);
    if (signup) await cloud.db.insert('profiles', [{ id: user.id, name, emoji: draft.emoji }]).catch(() => {});
    await afterSignIn(user);
  } catch (e) {
    fail(authMessage(e));
  }
}

async function afterSignIn(user) {
  if (state.meta.uid && state.meta.uid !== user.id) {
    if (!confirm('This phone has progress from a different account. Switch to yours? (The other account’s progress is safe in its cloud backup.)')) {
      await cloud.signOut();
      closeSheet();
      render();
      return;
    }
    const { settings } = state;
    state = resetStore();
    state.settings = settings;
    setWords();
  }
  social = emptySocial();
  closeSheet();
  tab = 'friends';
  render();
  toast('Signed in 🐶');
  await sync({ quiet: false });
  await acceptPendingInvite();
  await loadSocial(true);
}

function showEditProfile() {
  if (!social.me) return;
  openSheet(`<h2>Your profile</h2>${profileFields(social.me.name, social.me.emoji)}
    <button class="btn primary block" data-act="save-profile" style="margin-top:14px">Save</button>`);
}

async function saveProfile(create) {
  const name = $('[data-input="profile-name"]')?.value.trim();
  if (!name) return toast('Add your name first');
  try {
    if (create) await cloud.db.insert('profiles', [{ id: uid(), name, emoji: draft.emoji }]);
    else await cloud.db.update('profiles', `id=eq.${uid()}`, { name, emoji: draft.emoji });
    closeSheet();
    toast('Saved 🐶');
    await loadSocial(true);
    if (create) sync();
  } catch (e) {
    toast(e.message);
  }
}

async function shareCode() {
  const code = social.me?.invite_code;
  if (!code) return;
  const text = inviteText(code, `${appUrl()}?invite=${encodeURIComponent(code)}`);
  if (navigator.share) {
    try {
      await navigator.share({ text });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  if (await copyText(text)) toast('Invite copied. Paste it to a friend 🐶');
}

async function addFriend(raw) {
  const code = String(raw || '').trim().toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!/^[0-9A-F]{8}$/.test(code)) return toast('Friend codes are 8 letters and numbers, like 3FA94C0B');
  try {
    const f = await cloud.db.rpc('add_friend', { code });
    const input = $('[data-input="friend-code"]');
    if (input) input.value = '';
    toast(`${f?.emoji || '🐶'} ${f?.name || 'Your friend'} is now your friend!`);
    await loadSocial(true);
  } catch (e) {
    toast(e.message);
  }
}

async function acceptPendingInvite() {
  const code = pendingInvite();
  if (!code || !signedIn()) return;
  clearInvite();
  if (code !== social.me?.invite_code) await addFriend(code);
}

function showFriend(id) {
  const f = social.people.find(p => p.id === id);
  if (!f) return;
  const t = todayIso();
  const week = leaderboard([f], social.daily, weekStart(t), t)[0];
  const isFriend = social.friendIds.includes(id);
  openSheet(`<div class="center">
      <div class="avatar xl">${esc(f.emoji)}</div>
      <h2 style="margin:8px 0 4px">${esc(f.name)}</h2>
      <p class="muted">🔥 ${liveStreak(f, t)} day streak · best ${Number(f.best_streak) || 0}</p>
    </div>
    <div class="tiles" style="margin-top:16px">
      <div class="tile"><div class="n">${Number(f.learned) || 0}</div><div class="t">Words learned</div></div>
      <div class="tile"><div class="n">${Number(f.mastered) || 0}</div><div class="t">Mastered</div></div>
      <div class="tile"><div class="n">${week.cards}</div><div class="t">Cards this week</div></div>
      <div class="tile"><div class="n">${week.newWords}</div><div class="t">New words this week</div></div>
    </div>
    ${isFriend ? `<button class="btn primary block" data-act="new-challenge" data-id="${esc(id)}">Challenge ${esc(f.name)}</button>
    <button class="btn ghost block" data-act="remove-friend" data-id="${esc(id)}" style="margin-top:8px;color:var(--bad)">Remove friend</button>` : ''}`);
}

async function removeFriend(id) {
  const f = social.people.find(p => p.id === id);
  if (!confirm(`Remove ${f?.name || 'this friend'}? You can add each other again with your codes.`)) return;
  try {
    await cloud.db.rpc('remove_friend', { other: id });
    closeSheet();
    toast('Friend removed');
    await loadSocial(true);
  } catch (e) {
    toast(e.message);
  }
}

function showNewChallenge(preselect) {
  const friends = social.friendIds.map(id => social.people.find(p => p.id === id)).filter(Boolean);
  if (!friends.length) return toast('Add a friend first');
  draft.goal = GOALS[draft.goal] ? draft.goal : 'new_words:30';
  draft.friends = new Set(preselect ? [preselect] : friends.length === 1 ? [friends[0].id] : []);
  openSheet(`<h2>New challenge</h2>
    <p class="field-label">Goal</p>
    <div class="choices">${Object.entries(GOALS).map(([k, g]) => `<button type="button" class="choice" data-goal="${k}" aria-pressed="${k === draft.goal}"><span aria-hidden="true">${g.icon}</span><b>${g.label}</b></button>`).join('')}</div>
    <p class="small muted" style="margin-top:8px">🏁 First to learn that many new words wins. 💪 Every card you study counts, reviews too.</p>
    <p class="field-label">How long</p>
    <div class="seg" role="group">${[3, 7, 14].map(d => `<button type="button" data-days="${d}" aria-pressed="${d === draft.days}">${d} days</button>`).join('')}</div>
    <p class="field-label">Who’s in</p>
    <div class="list">${friends.map(f => `<label class="item"><span class="avatar sm">${esc(f.emoji)}</span><span class="grow t">${esc(f.name)}</span>
      <input type="checkbox" class="check" data-pick="${esc(f.id)}" ${draft.friends.has(f.id) ? 'checked' : ''}></label>`).join('')}</div>
    <button class="btn primary block" data-act="create-challenge" style="margin-top:16px">Start challenge</button>`);
}

async function createChallenge(btn) {
  const g = GOALS[draft.goal];
  if (!draft.friends.size) return toast('Pick at least one friend');
  btn.disabled = true;
  try {
    await cloud.db.rpc('create_challenge', {
      p_title: g.title, p_metric: g.metric, p_target: g.target, p_days: draft.days, p_friends: [...draft.friends], p_today: todayIso(),
    });
    closeSheet();
    toast('Challenge on! 🏁');
    await loadSocial(true);
  } catch (e) {
    btn.disabled = false;
    toast(e.message);
  }
}

async function leaveChallenge(id) {
  const c = social.challenges.find(x => Number(x.id) === Number(id));
  if (c && c.ends_on >= todayIso() && !confirm('Leave this challenge? It disappears for you, and your friends won’t see your progress in it.')) return;
  try {
    await cloud.db.rpc('leave_challenge', { cid: Number(id) });
    await loadSocial(true);
  } catch (e) {
    toast(e.message);
  }
}

function showSendWord(id) {
  const w = byId.get(id);
  const friends = social.friendIds.map(f => social.people.find(p => p.id === f)).filter(Boolean);
  if (!w || !friends.length) return;
  openSheet(`<h2>Send “${esc(w.term)}”</h2>
    <p class="small muted" style="margin-bottom:12px">It’ll show up first in their new words, with your note.</p>
    <input type="text" data-input="send-note" maxlength="200" placeholder="Add a note (optional)" autocomplete="off">
    <div class="list" style="margin-top:12px">${friends.map(f => `<button class="item" data-act="send-word-to" data-id="${esc(id)}" data-to="${esc(f.id)}">
      <span class="avatar sm">${esc(f.emoji)}</span><span class="grow t">${esc(f.name)}</span><span class="chev">Send</span></button>`).join('')}</div>`);
}

async function sendWordTo(wordId, to, btn) {
  const clean = sanitizeWord(byId.get(wordId));
  const f = social.people.find(p => p.id === to);
  if (!clean) return;
  if (clean.tags) clean.tags = clean.tags.filter(t => t !== 'friends' && t !== 'personal');
  btn.disabled = true;
  try {
    const note = $('[data-input="send-note"]')?.value.trim().slice(0, 200) || null;
    await cloud.db.insert('shared_words', [{ from_user: uid(), to_user: to, word: clean, note }]);
    closeSheet();
    toast(`Sent to ${f?.name || 'your friend'} 🐶`);
  } catch (e) {
    btn.disabled = false;
    toast(e.message);
  }
}

async function signOutNow() {
  await sync();
  await cloud.signOut();
  social = emptySocial();
  render();
  toast('Signed out. Your progress stays on this phone.');
}

async function deleteAccountNow() {
  if (!confirm('Delete your Good Boy account? Your cloud backup, friends and challenges are removed for good. Progress on this phone stays.')) return;
  try {
    await cloud.deleteAccount();
    state.meta.uid = '';
    state.meta.syncRev = '';
    persist();
    social = emptySocial();
    render();
    toast('Account deleted');
  } catch (e) {
    toast(e.message);
  }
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
    const { uid: linked, syncRev } = state.meta;
    state = hydrate(data);
    // Keep the cloud link, so the next sync replaces the cloud copy instead of merging it back in.
    Object.assign(state.meta, { uid: linked, syncRev });
    persist();
    if (signedIn()) sync();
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
    render();
    if (tab === 'friends') loadSocial();
    return;
  }
  if (el.dataset.word) return showWord(el.dataset.word);
  if (el.dataset.friend) return showFriend(el.dataset.friend);
  if (el.dataset.emoji || el.dataset.goal || el.dataset.days) {
    if (el.dataset.emoji) draft.emoji = el.dataset.emoji;
    if (el.dataset.goal) draft.goal = el.dataset.goal;
    if (el.dataset.days) draft.days = Number(el.dataset.days);
    el.parentElement.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === el)));
    return;
  }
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
      state.inbox.push({ cid: newId(), term: term.slice(0, 80), context: context.slice(0, 500), day: today(), sent: false, synced: false });
      persist();
      closeSheet();
      render();
      if (signedIn() && state.meta.coach) {
        return pushQueue()
          .then(() => { toast('Sent to Claude 🐶 The card will appear in your new words.'); pollReplies(); safeRender(); })
          .catch(() => toast('Saved. It goes to Claude when you’re back online.'));
      }
      return toast('Saved. Send it to me from the Today tab 🐶');
    }
    case 'auth': return showAuth(el.dataset.mode);
    case 'social-refresh':
      social.error = '';
      render();
      return sync().then(() => loadSocial(true));
    case 'edit-profile': return showEditProfile();
    case 'save-profile': return saveProfile(false);
    case 'create-profile': return saveProfile(true);
    case 'share-code': return shareCode();
    case 'add-friend': return addFriend($('[data-input="friend-code"]')?.value);
    case 'accept-invite': return acceptPendingInvite();
    case 'dismiss-invite': clearInvite(); return render();
    case 'remove-friend': return removeFriend(el.dataset.id);
    case 'new-challenge': return showNewChallenge(el.dataset.id);
    case 'create-challenge': return createChallenge(el);
    case 'leave-challenge': return leaveChallenge(el.dataset.id);
    case 'send-word': return showSendWord(el.dataset.id);
    case 'send-word-to': return sendWordTo(el.dataset.id, el.dataset.to, el);
    case 'sync-now':
      toast('Syncing…');
      return sync({ quiet: false }).then(ok => ok && toast('Backed up ✓'));
    case 'sign-out': return signOutNow();
    case 'delete-account': return deleteAccountNow();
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
      const { settings, meta } = state;
      state = resetStore();
      state.settings = settings;
      Object.assign(state.meta, { uid: meta.uid, syncRev: meta.syncRev, coach: meta.coach });
      persist();
      setWords();
      if (signedIn()) sync();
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
  if (el.dataset.pick) {
    if (el.checked) draft.friends.add(el.dataset.pick);
    else draft.friends.delete(el.dataset.pick);
  }
});

document.addEventListener('submit', e => {
  if (e.target.dataset?.form !== 'auth') return;
  e.preventDefault();
  submitAuth(e.target);
});

document.addEventListener('input', e => {
  if (e.target.dataset.input === 'lib-search') {
    libQuery = e.target.value;
    $('[data-list]').innerHTML = wordListHTML();
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.dataset?.input === 'friend-code') {
    e.preventDefault();
    addFriend(e.target.value);
    return;
  }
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
  if (document.hidden) {
    if (signedIn()) sync();
    return;
  }
  startDay();
  if (!session) render();
  if (signedIn() && Date.now() - lastSync > 60000) sync().then(() => tab === 'friends' && loadSocial(true));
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
  readInvite();
  try {
    const cached = JSON.parse(localStorage.getItem('goodboy.words') || 'null');
    if (cached) setWords(cached);
  } catch {}
  startDay();
  render();
  if (await fetchWords() && !session) render();
  registerSW();
  try { navigator.storage?.persist?.(); } catch {}
  if (signedIn()) {
    await sync();
    await acceptPendingInvite();
    loadSocial();
  }
}

init();

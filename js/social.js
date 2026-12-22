// Pure helpers for the Friends tab: weeks, streaks, the leaderboard, challenge standings,
// and cleaning up words that arrive from friends. No DOM, so it's testable in Node.

export const EMOJIS = ['🐶', '🐱', '🦊', '🐼', '🐨', '🐯', '🦁', '🐸', '🐵', '🐧', '🦉', '🐙', '🐰', '🐻', '🦄', '🐳'];

export const GOALS = {
  'new_words:30': { metric: 'new_words', target: 30, icon: '🏁', label: '30 new words', title: 'Race to 30 new words' },
  'new_words:70': { metric: 'new_words', target: 70, icon: '🏁', label: '70 new words', title: 'Race to 70 new words' },
  'cards:300': { metric: 'cards', target: 300, icon: '💪', label: '300 cards', title: 'Race to 300 cards' },
  'cards:700': { metric: 'cards', target: 700, icon: '💪', label: '700 cards', title: 'Race to 700 cards' },
};

const KINDS = ['word', 'phrase', 'idiom', 'phrasal verb', 'collocation'];
const FORMALITY = ['casual', 'neutral', 'formal'];

export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

// Monday of the week that contains an ISO date.
export function weekStart(iso) {
  const dow = (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(iso, -dow);
}

// streak_day is the last day the goal was met, so a streak is alive only through the next day.
export function liveStreak(p, todayIso) {
  if (!p?.streak || !p.streak_day) return 0;
  return p.streak_day >= addDays(todayIso, -1) ? p.streak : 0;
}

function totals(daily, from, to) {
  const sums = new Map();
  for (const r of daily) {
    if (r.day < from || r.day > to) continue;
    const s = sums.get(r.user_id) || { cards: 0, newWords: 0 };
    s.cards += r.cards || 0;
    s.newWords += r.new_words || 0;
    sums.set(r.user_id, s);
  }
  return sums;
}

// Everyone ranked by cards studied in [from, to], then new words; ties share a rank.
export function leaderboard(people, daily, from, to) {
  const sums = totals(daily, from, to);
  const rows = people
    .map(p => ({ ...p, cards: 0, newWords: 0, ...sums.get(p.id) }))
    .sort((a, b) => b.cards - a.cards || b.newWords - a.newWords || String(a.name).localeCompare(String(b.name)));
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    r.rank = prev && prev.cards === r.cards && prev.newWords === r.newWords ? prev.rank : i + 1;
  });
  return rows;
}

// Race standings: the first to reach the target wins (same day: the higher total).
// If nobody gets there before the end, the highest total wins.
export function standings(ch, memberIds, people, daily, todayIso) {
  const key = ch.metric === 'cards' ? 'cards' : 'new_words';
  const rows = memberIds.map(id => {
    const p = people.find(x => x.id === id) || { id, name: 'Someone', emoji: '🐾' };
    const days = daily
      .filter(r => r.user_id === id && r.day >= ch.starts_on && r.day <= ch.ends_on)
      .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    let value = 0, finishedOn = null;
    for (const r of days) {
      value += r[key] || 0;
      if (!finishedOn && value >= ch.target) finishedOn = r.day;
    }
    return { ...p, value, finishedOn, pct: Math.min(1, value / ch.target) };
  });
  rows.sort((a, b) => {
    if (a.finishedOn && b.finishedOn && a.finishedOn !== b.finishedOn) return a.finishedOn < b.finishedOn ? -1 : 1;
    if (Boolean(a.finishedOn) !== Boolean(b.finishedOn)) return a.finishedOn ? -1 : 1;
    return b.value - a.value || String(a.name).localeCompare(String(b.name));
  });
  const ended = todayIso > ch.ends_on;
  const top = rows[0];
  const decided = Boolean(top && top.value > 0 && (top.finishedOn || ended));
  const winners = decided ? rows.filter(r => r.finishedOn === top.finishedOn && r.value === top.value).map(r => r.id) : [];
  return {
    rows,
    ended,
    decided,
    winners,
    daysLeft: ended ? 0 : daysBetween(todayIso, ch.ends_on) + 1,
    started: todayIso >= ch.starts_on,
  };
}

const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const list = (v, max, len) => (Array.isArray(v) ? v.map(x => text(x, len)).filter(Boolean).slice(0, max) : []);

export const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

// Words from friends or the server: keep known fields only, with sane types and lengths.
export function sanitizeWord(w) {
  if (!w || typeof w !== 'object') return null;
  const term = text(w.term, 80);
  const def = text(w.def, 400);
  if (!term || !def) return null;
  const out = {
    id: slug(text(w.id, 80)) || slug(term) || `w-${Date.now()}`,
    term,
    kind: KINDS.includes(w.kind) ? w.kind : term.includes(' ') ? 'phrase' : 'word',
    def,
  };
  const pos = text(w.pos, 40);
  if (pos) out.pos = pos;
  const zh = text(w.zh, 120);
  if (zh) out.zh = zh;
  const examples = list(w.examples, 4, 300);
  if (examples.length) out.examples = examples;
  if (w.cloze && typeof w.cloze === 'object') {
    const ct = text(w.cloze.text, 300), ca = text(w.cloze.answer, 80);
    if (ca && (ct.match(/___/g) || []).length === 1) out.cloze = { text: ct, answer: ca };
  }
  for (const k of ['syn', 'ant']) {
    const v = list(w[k], 6, 60);
    if (v.length) out[k] = v;
  }
  if (FORMALITY.includes(w.formality)) out.formality = w.formality;
  const tags = list(w.tags, 4, 30).map(slug).filter(Boolean);
  if (tags.length) out.tags = tags;
  if ([1, 2, 3].includes(w.level)) out.level = w.level;
  const note = text(w.note, 300);
  if (note) out.note = note;
  return out;
}

export function inviteText(code, url) {
  return `Study English words with me on Good Boy 🐶\n\n1. Open ${url} in Safari on your iPhone\n2. Tap Share, then Add to Home Screen\n3. Open it, go to Friends, create an account and add my code: ${code}`;
}

// Pure study-session logic: queueing, practice-mode choice, answer checking.
// No DOM here, so it can be tested in Node.

export const MODES = ['flashcard', 'mcq', 'typing', 'listen', 'cloze', 'sentence', 'reverse'];

export const MODE_LABELS = {
  flashcard: 'Flashcards',
  mcq: 'Multiple choice',
  typing: 'Type the word',
  listen: 'Listen & spell',
  cloze: 'Fill in the blank',
  sentence: 'Write your own sentence',
  reverse: 'Chinese → English',
};

// Every stage mixes recognition and recall; recall gets heavier as a word matures.
// Retries after a wrong answer stay easy so the correct answer sinks in.
const FIRST = { mcq: 2, cloze: 2, typing: 1, reverse: 1, flashcard: 1, sentence: 1 };
const LEARNING = { typing: 2, cloze: 2, listen: 2, mcq: 1, reverse: 1, sentence: 1, flashcard: 1 };
const MATURE = { typing: 3, cloze: 3, listen: 2, reverse: 2, sentence: 1, mcq: 1, flashcard: 1 };
const RETRY = { mcq: 2, flashcard: 1, reverse: 1 };
const PLACEHOLDER = /\b(someone|something|somebody|one's|oneself)\b/i;

export function shuffle(arr, rand = Math.random) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Short enough to type or spell from audio without frustration.
export function typeable(text) {
  return !!text && text.trim().split(/\s+/).length <= 3 && !PLACEHOLDER.test(text);
}

export function chooseMode(word, card, enabled, ctx = {}, rand = Math.random) {
  const weights = ctx.retry ? RETRY : !card || card.reps === 0 ? FIRST : card.ivl < 7 ? LEARNING : MATURE;
  let pool = Object.keys(weights).filter(m => enabled[m] && fits(m, word, ctx));
  if (pool.length > 1 && ctx.lastMode) pool = pool.filter(m => m !== ctx.lastMode);
  if (!pool.length) pool = MODES.filter(m => enabled[m] && fits(m, word, ctx));
  if (!pool.length) return 'flashcard';
  const total = pool.reduce((s, m) => s + (weights[m] || 1), 0);
  let r = rand() * total;
  for (const m of pool) {
    r -= weights[m] || 1;
    if (r < 0) return m;
  }
  return pool[pool.length - 1];
}

function fits(mode, word, ctx) {
  if (mode === 'typing' || mode === 'listen') return typeable(word.term);
  if (mode === 'cloze') return !!(word.cloze && word.cloze.text.includes('___') && typeable(word.cloze.answer));
  if (mode === 'reverse') return !!word.zh;
  if (mode === 'sentence') return (ctx.sentenceCount || 0) < 2;
  return true;
}

export function norm(s) {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[-\u2010-\u2015]/g, ' ')
    .replace(/[^a-z0-9' ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function lev(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

// 'right' | 'close' (a small typo) | 'wrong'
export function checkAnswer(input, target) {
  const a = norm(input), b = norm(target);
  if (!a) return 'wrong';
  if (a === b || a.replace(/z/g, 's') === b.replace(/z/g, 's')) return 'right';
  const tol = b.length >= 10 ? 2 : b.length >= 5 ? 1 : 0;
  return lev(a, b) <= tol ? 'close' : 'wrong';
}

// Wrong options for multiple choice: same deck and part of speech first, so they're plausible.
export function distractors(word, words, n = 3, rand = Math.random) {
  const pool = shuffle(words.filter(w => w.id !== word.id && w.def !== word.def && w.term !== word.term), rand);
  const tag = word.tags?.[0];
  const rank = w => (w.pos === word.pos ? 0 : 2) + (w.tags?.[0] === tag ? 0 : 1);
  return pool.sort((x, y) => rank(x) - rank(y)).slice(0, n);
}

export function pickNew(words, cards, decks, n) {
  const out = [];
  for (const w of words) {
    if (out.length >= n) break;
    if (cards[w.id]) continue;
    if (decks && decks[w.tags?.[0]] === false) continue;
    out.push(w.id);
  }
  return out;
}

// Matches the term inside an example sentence, allowing simple inflections (priced in, mitigated).
export function termRegex(term) {
  const parts = String(term).trim().split(/\s+/).map(w => {
    if (PLACEHOLDER.test(w)) return "[\\w'’-]+";
    const base = w.toLowerCase().replace(/[^a-z'’-]/g, '');
    if (!base) return null;
    const stem = base.length > 4 ? base.slice(0, -1) : base;
    return stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "[\\w'’-]*";
  });
  if (parts.some(p => p === null)) return null;
  return new RegExp(`\\b${parts.join('\\s+')}`, 'i');
}

// A study session: due reviews plus new words (each new word is introduced, then quizzed a few cards later).
export class Session {
  constructor({ reviews = [], fresh = [], practice = false } = {}) {
    this.reviews = [...reviews];
    this.fresh = [...fresh];
    this.pending = [];
    this.retries = {};
    this.step = 0;
    this.practice = practice;
    this.total = this.reviews.length + this.fresh.length * 2;
    this.done = 0;
    this.right = 0;
    this.wrong = 0;
    this.lastMode = null;
    this.sentenceCount = 0;
    this.learned = [];
  }

  next() {
    const s = this.step++;
    const ready = this.pending.findIndex(p => p.at <= s);
    if (ready >= 0) return { type: 'quiz', ...this.pending.splice(ready, 1)[0] };
    if (this.fresh.length && (s % 3 === 0 || !this.reviews.length)) {
      const id = this.fresh.shift();
      this.pending.push({ id, at: s + 3, isNew: true, retry: false });
      return { type: 'intro', id };
    }
    if (this.reviews.length) return { type: 'quiz', id: this.reviews.shift(), isNew: false, retry: false };
    if (this.pending.length) {
      this.pending.sort((a, b) => a.at - b.at);
      return { type: 'quiz', ...this.pending.shift() };
    }
    return null;
  }

  // grade: 0..3 for quizzes, undefined for intros
  complete(item, grade) {
    this.done++;
    if (item.type !== 'quiz') return;
    if (!item.retry) {
      if (grade === 0) this.wrong++;
      else this.right++;
      if (item.isNew) this.learned.push(item.id);
    }
    const tries = this.retries[item.id] || 0;
    if (grade === 0 && tries < 2) {
      this.retries[item.id] = tries + 1;
      this.pending.push({ id: item.id, at: this.step + 3, isNew: item.isNew, retry: true });
      this.total++;
    }
  }

  // "I already know this" on an intro card: drop its follow-up quiz.
  skipQuiz(id) {
    const before = this.pending.length;
    this.pending = this.pending.filter(p => p.id !== id);
    this.total -= before - this.pending.length;
  }

  get progress() {
    return Math.min(1, this.done / Math.max(1, this.total));
  }
}

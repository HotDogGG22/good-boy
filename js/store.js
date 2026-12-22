// All progress lives in one localStorage entry on the phone.
const KEY = 'goodboy.v1';

export const DEFAULT_SETTINGS = {
  newPerDay: 10,
  autoNew: true,
  zh: 'tap',
  autoSpeak: true,
  modes: { flashcard: true, mcq: true, typing: true, listen: true, cloze: true, sentence: true, reverse: true },
  decks: { personal: true, friends: true, daily: true, academic: true, speaking: true, finance: true, politics: true, scythe: true },
  accent: 'en-AU',
  rate: 0.95,
  theme: 'auto',
};

function fresh() {
  return {
    v: 1,
    cards: {},
    logs: {},
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    sentences: [],
    inbox: [],
    extra: {},
    meta: { created: Date.now(), bestStreak: 0, lastAdjustDay: 0, lastOpenDay: 0, wordsVersion: '', coach: false },
  };
}

export function hydrate(data) {
  const base = fresh();
  if (!data || typeof data !== 'object') return base;
  const s = data.settings || {};
  return {
    ...base,
    ...data,
    cards: data.cards || {},
    logs: data.logs || {},
    sentences: Array.isArray(data.sentences) ? data.sentences : [],
    inbox: Array.isArray(data.inbox) ? data.inbox : [],
    extra: data.extra && typeof data.extra === 'object' ? data.extra : {},
    settings: { ...base.settings, ...s, modes: { ...base.settings.modes, ...s.modes }, decks: { ...base.settings.decks, ...s.decks } },
    meta: {
      ...base.meta,
      ...data.meta,
      // Progress saved before accounts existed came from the owner's own phone, coached by Claude.
      coach: data.meta?.coach ?? (Object.keys(data.cards || {}).length > 0 || (data.sentences || []).length > 0),
    },
  };
}

export function load() {
  try {
    return hydrate(JSON.parse(localStorage.getItem(KEY)));
  } catch {
    return fresh();
  }
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function reset() {
  try { localStorage.removeItem(KEY); } catch {}
  return fresh();
}

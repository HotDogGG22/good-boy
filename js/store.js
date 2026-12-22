// All progress lives in one localStorage entry on the phone.
const KEY = 'goodboy.v1';

export const DEFAULT_SETTINGS = {
  newPerDay: 10,
  autoNew: true,
  zh: 'tap',
  autoSpeak: true,
  modes: { flashcard: true, mcq: true, typing: true, listen: true, cloze: true, sentence: true, reverse: true },
  decks: { daily: true, academic: true, speaking: true, finance: true, politics: true, scythe: true },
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
    meta: { created: Date.now(), bestStreak: 0, lastAdjustDay: 0, lastOpenDay: 0, wordsVersion: '' },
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
    sentences: data.sentences || [],
    inbox: data.inbox || [],
    settings: { ...base.settings, ...s, modes: { ...base.settings.modes, ...s.modes }, decks: { ...base.settings.decks, ...s.decks } },
    meta: { ...base.meta, ...data.meta },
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

// Pure helpers for cloud sync: date keys, ids, and merging two copies of progress
// (for example this phone and a backup made on another phone). No DOM, so it's testable in Node.

export const isoDay = day => new Date(day * 86400000).toISOString().slice(0, 10);

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// The copy reviewed more recently wins, then the one with more history.
function newerCard(a, b) {
  const la = a.last ?? -1, lb = b.last ?? -1;
  if (la !== lb) return la > lb ? a : b;
  return (b.hist?.length || 0) > (a.hist?.length || 0) ? b : a;
}

function mergeLog(a, b) {
  const out = { ...b, ...a };
  for (const k of Object.keys(out)) {
    if (typeof a[k] === 'number' || typeof b[k] === 'number') out[k] = Math.max(a[k] || 0, b[k] || 0);
  }
  out.met = Boolean(a.met || b.met);
  return out;
}

function mergeNote(a, b) {
  const out = { ...b, ...a };
  for (const k of ['feedback', 'checkedAt', 'reply', 'doneAt']) out[k] = a[k] || b[k];
  for (const k of ['sent', 'synced', 'seen', 'done']) out[k] = Boolean(a[k] || b[k]);
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

function unionBy(list, key, merge) {
  const map = new Map();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const k = key(item);
    map.set(k, map.has(k) ? merge(map.get(k), item) : item);
  }
  return [...map.values()];
}

export function mergeState(local, remote) {
  if (!remote || typeof remote !== 'object') return local;
  const cards = { ...(remote.cards || {}) };
  for (const [id, c] of Object.entries(local.cards || {})) cards[id] = cards[id] ? newerCard(c, cards[id]) : c;

  const logs = { ...(remote.logs || {}) };
  for (const [d, l] of Object.entries(local.logs || {})) logs[d] = logs[d] ? mergeLog(l, logs[d]) : l;

  const lm = local.meta || {}, rm = remote.meta || {};
  const freshPhone = !Object.keys(local.cards || {}).length;
  return {
    ...remote,
    ...local,
    cards,
    logs,
    sentences: unionBy([...(local.sentences || []), ...(remote.sentences || [])], s => s.cid || `${s.id}|${s.text}`, mergeNote),
    inbox: unionBy([...(local.inbox || []), ...(remote.inbox || [])], s => s.cid || `${s.term}|${s.day}`, mergeNote),
    extra: { ...(remote.extra || {}), ...(local.extra || {}) },
    settings: freshPhone && remote.settings ? remote.settings : local.settings,
    meta: {
      ...rm,
      ...lm,
      created: Math.min(lm.created || Date.now(), rm.created || Date.now()),
      bestStreak: Math.max(lm.bestStreak || 0, rm.bestStreak || 0),
      lastAdjustDay: Math.max(lm.lastAdjustDay || 0, rm.lastAdjustDay || 0),
      priority: [...new Set([...(lm.priority || []), ...(rm.priority || [])])].filter(id => !cards[id]),
      coach: Boolean(lm.coach || rm.coach),
      personalMax: Math.max(lm.personalMax || 0, rm.personalMax || 0),
    },
  };
}

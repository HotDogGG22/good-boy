// Pure progress statistics over the saved state.
import { MASTERED_IVL } from './srs.js';

export function emptyLog() {
  return { new: 0, reviews: 0, right: 0, wrong: 0, rRight: 0, rWrong: 0, ms: 0, met: false };
}

// Consecutive days with the daily goal met. Today only breaks the streak once it's over.
export function streak(logs, today) {
  let d = logs[today]?.met ? today : today - 1;
  let n = 0;
  while (logs[d]?.met) { n++; d--; }
  return n;
}

export function accuracy(logs, today, days = 7) {
  let right = 0, wrong = 0;
  for (let d = today - days + 1; d <= today; d++) {
    right += logs[d]?.right || 0;
    wrong += logs[d]?.wrong || 0;
  }
  return right + wrong ? right / (right + wrong) : null;
}

export function activity(logs, today, days = 14) {
  const out = [];
  for (let d = today - days + 1; d <= today; d++) {
    const l = logs[d];
    out.push({ day: d, value: l ? (l.new || 0) + (l.reviews || 0) : 0 });
  }
  return out;
}

export function forecast(cards, today, days = 7) {
  const out = Array.from({ length: days }, (_, i) => ({ day: today + i, value: 0 }));
  for (const c of Object.values(cards)) {
    const i = Math.max(0, c.due - today);
    if (i < days) out[i].value++;
  }
  return out;
}

export function counts(cards) {
  const n = { learning: 0, mastered: 0, known: 0 };
  for (const c of Object.values(cards)) {
    if (c.status === 'known') n.known++;
    else if (c.ivl >= MASTERED_IVL) n.mastered++;
    else n.learning++;
  }
  return n;
}

export function weakest(cards, n = 8) {
  return Object.values(cards)
    .filter(c => c.status !== 'known' && (c.lapses > 0 || c.ease < 2.3))
    .sort((a, b) => b.lapses - a.lapses || a.ease - b.ease)
    .slice(0, n);
}

// Nudges the daily new-word count toward what the learner can actually retain.
export function adaptNewPerDay(state, today) {
  const { settings, logs, cards, meta } = state;
  if (!settings.autoNew) return null;
  if (meta.lastAdjustDay && today - meta.lastAdjustDay < 3) return null;
  let right = 0, wrong = 0;
  for (let d = today - 7; d < today; d++) {
    right += logs[d]?.rRight || 0;
    wrong += logs[d]?.rWrong || 0;
  }
  if (right + wrong < 30) return null;
  const acc = right / (right + wrong);
  const backlog = Object.values(cards).filter(c => c.due <= today).length;
  const cur = settings.newPerDay;
  if (acc >= 0.9 && backlog <= cur * 3 && cur < 25) return cur + 1;
  if ((acc < 0.75 || backlog > 60) && cur > 5) return cur - 1;
  return null;
}

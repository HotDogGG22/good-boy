// Spaced repetition (an SM-2 variant, close to Anki's) on whole local days.

export const AGAIN = 0, HARD = 1, GOOD = 2, EASY = 3;
export const MASTERED_IVL = 21;

// Local calendar days since 1970-01-01, so "due today" follows the phone's clock.
export function dayNumber(d = new Date()) {
  return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000);
}

export function newCard(id, today) {
  return { id, status: 'learning', reps: 0, lapses: 0, ease: 2.5, ivl: 0, due: today, seen: today, last: null, hist: [] };
}

function nextInterval(card, grade, today) {
  const prev = card.ivl || 0;
  const late = card.due != null ? Math.max(0, today - card.due) : 0;
  const ease = card.ease;
  if (grade === AGAIN) return { ivl: 1, ease: Math.max(1.3, ease - 0.2) };
  if (grade === HARD) {
    return { ivl: card.reps === 0 ? 1 : Math.max(prev + 1, Math.round(prev * 1.2)), ease: Math.max(1.3, ease - 0.15) };
  }
  if (grade === GOOD) {
    const ivl = card.reps === 0 ? 1 : card.reps === 1 ? 3 : Math.max(prev + 1, Math.round((prev + late / 2) * ease));
    return { ivl, ease };
  }
  const ivl = card.reps === 0 ? 3 : card.reps === 1 ? 6 : Math.max(prev + 2, Math.round((prev + late) * ease * 1.3));
  return { ivl, ease: Math.min(3.2, ease + 0.15) };
}

function fuzz(ivl) {
  return ivl < 4 ? ivl : Math.round(ivl * (0.95 + Math.random() * 0.1));
}

export function schedule(card, grade, today, mode) {
  const { ivl: raw, ease } = nextInterval(card, grade, today);
  const ivl = Math.min(365, fuzz(raw));
  const c = { ...card, ease, ivl, due: today + ivl, last: today, hist: [...(card.hist || []), [today, grade, mode]].slice(-30) };
  if (grade === AGAIN) {
    if (card.reps > 0) c.lapses = (card.lapses || 0) + 1;
    c.reps = 0;
  } else {
    c.reps = (card.reps || 0) + 1;
  }
  c.status = ivl >= MASTERED_IVL ? 'mastered' : 'learning';
  return c;
}

// Interval each grade button would give, for the button labels.
export function preview(card, today) {
  return [AGAIN, HARD, GOOD, EASY].map(g => Math.min(365, nextInterval(card, g, today).ivl));
}

export function markKnown(card, today) {
  return { ...card, status: 'known', reps: 3, ease: 2.8, ivl: 90, due: today + 90, last: today };
}

export function formatIvl(days) {
  if (days < 1) return 'today';
  if (days === 1) return '1 day';
  if (days < 14) return `${days} days`;
  if (days < 60) return `${Math.round(days / 7)} wks`;
  if (days < 365) return `${Math.round(days / 30)} mo`;
  return '1 yr';
}

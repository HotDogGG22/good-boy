import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeState, isoDay } from '../js/sync.js';
import { weekStart, addDays, liveStreak, leaderboard, standings, sanitizeWord, slug } from '../js/social.js';
import { hydrate } from '../js/store.js';

test('dates: ISO day keys and Monday week starts', () => {
  assert.equal(isoDay(0), '1970-01-01');
  assert.equal(weekStart('2026-12-22'), '2026-12-21'); // Tuesday → Monday
  assert.equal(weekStart('2026-12-21'), '2026-12-21');
  assert.equal(weekStart('2026-12-27'), '2026-12-21'); // Sunday → same week
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('a streak shows only while it is still alive', () => {
  const p = { streak: 5, streak_day: '2026-12-21' };
  assert.equal(liveStreak(p, '2026-12-21'), 5);
  assert.equal(liveStreak(p, '2026-12-22'), 5); // today not done yet
  assert.equal(liveStreak(p, '2026-12-23'), 0); // missed a day
  assert.equal(liveStreak({ streak: 0 }, '2026-12-22'), 0);
});

test('merging two copies keeps the newest card, the bigger counts and every sentence', () => {
  const local = hydrate({
    cards: { a: { id: 'a', last: 10, hist: [1, 2] }, b: { id: 'b', last: 5, hist: [1] } },
    logs: { 10: { new: 3, reviews: 5, right: 4, wrong: 1, rRight: 3, rWrong: 1, ms: 1000, met: false } },
    sentences: [{ cid: 'x', id: 'a', term: 'a', text: 'one' }],
    settings: { newPerDay: 12 },
    meta: { bestStreak: 2, priority: ['c', 'b'], coach: true },
  });
  const remote = {
    cards: { a: { id: 'a', last: 8, hist: [1] }, b: { id: 'b', last: 9, hist: [1, 2, 3] }, c: { id: 'c', last: 3, hist: [] } },
    logs: { 10: { new: 1, reviews: 9, met: true }, 9: { new: 2, reviews: 2, met: true } },
    sentences: [{ cid: 'x', id: 'a', term: 'a', text: 'one', feedback: 'Great!', synced: true }, { cid: 'y', id: 'b', term: 'b', text: 'two' }],
    settings: { newPerDay: 20 },
    meta: { bestStreak: 6, priority: ['d'] },
  };
  const m = mergeState(local, remote);
  assert.equal(m.cards.a.last, 10);
  assert.equal(m.cards.b.last, 9);
  assert.ok(m.cards.c);
  assert.deepEqual([m.logs[10].new, m.logs[10].reviews, m.logs[10].met], [3, 9, true]);
  assert.ok(m.logs[9]);
  assert.equal(m.sentences.length, 2);
  assert.equal(m.sentences.find(s => s.cid === 'x').feedback, 'Great!');
  assert.equal(m.sentences.find(s => s.cid === 'x').synced, true);
  assert.equal(m.settings.newPerDay, 12, 'this phone keeps its settings');
  assert.equal(m.meta.bestStreak, 6);
  assert.deepEqual(m.meta.priority, ['d'], 'started words leave the queue');
  assert.equal(m.meta.coach, true);
});

test('a brand-new phone takes the cloud copy’s settings', () => {
  const m = mergeState(hydrate(null), { cards: { a: { id: 'a', last: 1 } }, settings: { newPerDay: 18 } });
  assert.equal(m.settings.newPerDay, 18);
  assert.ok(m.cards.a);
});

test('old progress (from before accounts) belongs to the coached owner; new installs don’t', () => {
  assert.equal(hydrate({ cards: { a: {} }, meta: {} }).meta.coach, true);
  assert.equal(hydrate({ cards: {}, meta: {} }).meta.coach, false);
  assert.equal(hydrate(null).meta.coach, false);
  assert.equal(hydrate({ cards: { a: {} }, meta: { coach: false } }).meta.coach, false);
});

test('weekly leaderboard ranks by cards, then new words, with shared ranks for ties', () => {
  const people = [{ id: 'me', name: 'Me' }, { id: 'f1', name: 'Amy' }, { id: 'f2', name: 'Bo' }];
  const daily = [
    { user_id: 'me', day: '2026-12-21', cards: 30, new_words: 5 },
    { user_id: 'me', day: '2026-12-22', cards: 10, new_words: 5 },
    { user_id: 'f1', day: '2026-12-22', cards: 40, new_words: 10 },
    { user_id: 'f2', day: '2026-12-20', cards: 99, new_words: 9 }, // last week: doesn't count
  ];
  const board = leaderboard(people, daily, '2026-12-21', '2026-12-22');
  assert.deepEqual(board.map(r => [r.id, r.cards, r.newWords, r.rank]), [['f1', 40, 10, 1], ['me', 40, 10, 1], ['f2', 0, 0, 3]]);
});

test('challenge: first to the target wins; otherwise the highest total when it ends', () => {
  const ch = { metric: 'new_words', target: 10, starts_on: '2026-12-20', ends_on: '2026-12-26' };
  const people = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  const daily = [
    { user_id: 'a', day: '2026-12-20', new_words: 6, cards: 20 },
    { user_id: 'b', day: '2026-12-20', new_words: 9, cards: 30 },
    { user_id: 'a', day: '2026-12-21', new_words: 6, cards: 20 }, // A reaches 12 on the 21st
    { user_id: 'b', day: '2026-12-22', new_words: 9, cards: 30 }, // B reaches 18, but later
    { user_id: 'b', day: '2026-12-19', new_words: 50, cards: 1 }, // before the start
  ];
  const s = standings(ch, ['a', 'b'], people, daily, '2026-12-23');
  assert.deepEqual(s.rows.map(r => [r.id, r.value, r.finishedOn]), [['a', 12, '2026-12-21'], ['b', 18, '2026-12-22']]);
  assert.deepEqual(s.winners, ['a']);
  assert.equal(s.daysLeft, 4);

  const slow = standings({ ...ch, target: 100 }, ['a', 'b'], people, daily, '2026-12-23');
  assert.equal(slow.decided, false, 'nobody has won yet');
  const over = standings({ ...ch, target: 100 }, ['a', 'b'], people, daily, '2026-12-27');
  assert.deepEqual([over.ended, over.winners], [true, ['b']]);

  const cards = standings({ ...ch, metric: 'cards', target: 50 }, ['a', 'b'], people, daily, '2026-12-23');
  assert.deepEqual(cards.winners, ['b']);
});

test('words from friends are cleaned: known fields, plain strings, sane lengths', () => {
  const w = sanitizeWord({
    id: 'Bad ID!!', term: '  aloof ', def: 'cold and distant', zh: '冷漠', kind: 'hacker',
    examples: ['She was aloof.', 42, '<img src=x onerror=alert(1)>'], cloze: { text: 'She was ___.', answer: 'aloof' },
    tags: ['daily'], formality: 'casual', evil: 'x', from: 'someone', level: 9,
  });
  assert.equal(w.id, 'bad-id');
  assert.equal(w.term, 'aloof');
  assert.equal(w.kind, 'word');
  assert.deepEqual(w.examples, ['She was aloof.', '<img src=x onerror=alert(1)>']); // kept as text; the app escapes it
  assert.equal(w.evil, undefined);
  assert.equal(w.from, undefined);
  assert.equal(w.level, undefined);
  assert.equal(sanitizeWord({ term: 'x' }), null);
  assert.equal(sanitizeWord(null), null);
  assert.equal(sanitizeWord({ term: 'a b', def: 'd', cloze: { text: 'no blank', answer: 'a b' } }).cloze, undefined);
  assert.equal(slug('Play It By Ear'), 'play-it-by-ear');
});

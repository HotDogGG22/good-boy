import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newCard, schedule, markKnown, preview, AGAIN, HARD, GOOD, EASY } from '../js/srs.js';
import { Session, chooseMode, checkAnswer, termRegex, pickNew, distractors, typeable } from '../js/session.js';
import { streak, adaptNewPerDay, emptyLog } from '../js/stats.js';

const T = 20000;

test('intervals grow with good answers and reset on again', () => {
  let c = newCard('x', T);
  c = schedule(c, GOOD, T, 'mcq');
  assert.equal(c.ivl, 1);
  assert.equal(c.due, T + 1);
  c = schedule(c, GOOD, T + 1, 'typing');
  assert.equal(c.ivl, 3);
  c = schedule(c, GOOD, T + 4, 'typing');
  assert.ok(c.ivl >= 7 && c.ivl <= 8, `ivl ${c.ivl}`);
  const lapsed = schedule(c, AGAIN, T + 12, 'cloze');
  assert.equal(lapsed.ivl, 1);
  assert.equal(lapsed.reps, 0);
  assert.equal(lapsed.lapses, 1);
  assert.ok(lapsed.ease < c.ease);
});

test('grade buttons preview increasing intervals', () => {
  let c = newCard('x', T);
  c = schedule(c, GOOD, T, 'mcq');
  c = schedule(c, GOOD, T + 1, 'mcq');
  const [a, h, g, e] = preview(c, T + 4);
  assert.ok(a < h && h < g && g < e, `${a} ${h} ${g} ${e}`);
});

test('known words come back much later', () => {
  const c = markKnown(newCard('x', T), T);
  assert.equal(c.status, 'known');
  assert.equal(c.due, T + 90);
});

test('answer checking is forgiving about case, accents, hyphens and small typos', () => {
  assert.equal(checkAnswer('  Price In ', 'price in'), 'right');
  assert.equal(checkAnswer('detente', 'détente'), 'right');
  assert.equal(checkAnswer('self deprecating', 'self-deprecating'), 'right');
  assert.equal(checkAnswer('organize', 'organise'), 'right');
  assert.equal(checkAnswer('exacerbte', 'exacerbate'), 'close');
  assert.equal(checkAnswer('worsen', 'exacerbate'), 'wrong');
  assert.equal(checkAnswer('', 'aloof'), 'wrong');
});

test('term highlighting handles inflections', () => {
  assert.match('The rate cut was already priced in.', termRegex('price in'));
  assert.match('It mitigated the damage.', termRegex('mitigate'));
  assert.equal(termRegex('price in').exec('pricing in the news')[0], 'pricing in');
});

test('session introduces new words then quizzes them a few cards later', () => {
  const s = new Session({ reviews: ['r1', 'r2', 'r3', 'r4'], fresh: ['n1'] });
  const seen = [];
  let item;
  while ((item = s.next())) {
    seen.push(`${item.type}:${item.id}`);
    s.complete(item, item.type === 'quiz' ? GOOD : undefined);
  }
  assert.deepEqual(seen, ['intro:n1', 'quiz:r1', 'quiz:r2', 'quiz:n1', 'quiz:r3', 'quiz:r4']);
  assert.equal(s.done, s.total);
  assert.deepEqual(s.learned, ['n1']);
});

test('wrong answers come back for a retry, at most twice', () => {
  const s = new Session({ reviews: ['a'] });
  let item, count = 0;
  while ((item = s.next())) {
    count++;
    s.complete(item, AGAIN);
  }
  assert.equal(count, 3);
  assert.equal(s.done, s.total);
  assert.equal(s.wrong, 1);
});

test('"already know it" removes the follow-up quiz', () => {
  const s = new Session({ fresh: ['n1'] });
  const intro = s.next();
  s.skipQuiz(intro.id);
  s.complete(intro);
  assert.equal(s.next(), null);
  assert.equal(s.done, s.total);
});

test('mode choice respects settings and word shape', () => {
  const all = { flashcard: true, mcq: true, typing: true, listen: true, cloze: true, sentence: true, reverse: true };
  const long = { term: 'give someone the benefit of the doubt', zh: '姑且相信', cloze: { text: 'I ___.', answer: 'gave him the benefit of the doubt' } };
  const mature = { reps: 4, ivl: 20 };
  for (let i = 0; i < 200; i++) {
    const m = chooseMode(long, mature, all, {});
    assert.ok(!['typing', 'listen', 'cloze'].includes(m), m);
  }
  const onlyTyping = { ...Object.fromEntries(Object.keys(all).map(k => [k, false])), typing: true };
  assert.equal(chooseMode({ term: 'aloof', zh: '冷漠' }, mature, onlyTyping, {}), 'typing');
  assert.equal(typeable('price in'), true);
  assert.equal(typeable('give someone a hand'), false);
});

test('recall modes (typing, fill-in, own sentence) appear from the first quiz; retries stay easy', () => {
  const all = { flashcard: true, mcq: true, typing: true, listen: true, cloze: true, sentence: true, reverse: true };
  const word = { term: 'aloof', zh: '冷漠', cloze: { text: 'She seemed ___ at first.', answer: 'aloof' } };
  const fresh = new Set(), retry = new Set();
  for (let i = 0; i < 400; i++) {
    fresh.add(chooseMode(word, { reps: 0, ivl: 0 }, all, {}));
    retry.add(chooseMode(word, { reps: 0, ivl: 0 }, all, { retry: true }));
  }
  for (const m of ['typing', 'cloze', 'sentence', 'mcq']) assert.ok(fresh.has(m), `first quiz never used ${m}`);
  assert.ok(!fresh.has('listen'));
  assert.deepEqual([...retry].sort(), ['flashcard', 'mcq', 'reverse']);
  assert.ok(chooseMode(word, { reps: 1, ivl: 1 }, { ...Object.fromEntries(Object.keys(all).map(k => [k, false])), listen: true }, {}) === 'listen');
});

test('new words respect deck toggles and skip started words', () => {
  const words = [{ id: 'a', tags: ['finance'] }, { id: 'b', tags: ['daily'] }, { id: 'c', tags: ['finance'] }];
  assert.deepEqual(pickNew(words, { a: {} }, { finance: true, daily: false }, 5), ['c']);
});

test('distractors prefer the same part of speech', () => {
  const w = { id: 'w', term: 'aloof', def: 'cold', pos: 'adjective', tags: ['daily'] };
  const pool = [w, { id: 'n', term: 'n', def: 'x', pos: 'noun', tags: ['daily'] }, { id: 'a', term: 'a', def: 'y', pos: 'adjective', tags: ['daily'] }];
  assert.equal(distractors(w, pool, 1)[0].id, 'a');
});

test('streak counts consecutive goal days and survives an unfinished today', () => {
  const logs = { [T - 2]: { met: true }, [T - 1]: { met: true }, [T]: { met: false } };
  assert.equal(streak(logs, T), 2);
  logs[T].met = true;
  assert.equal(streak(logs, T), 3);
  assert.equal(streak({ [T - 2]: { met: true } }, T), 0);
});

test('daily new-word count adapts to accuracy and backlog', () => {
  const logs = {};
  for (let d = T - 7; d < T; d++) logs[d] = { ...emptyLog(), rRight: 9, rWrong: 0 };
  const base = { settings: { autoNew: true, newPerDay: 10 }, logs, cards: {}, meta: {} };
  assert.equal(adaptNewPerDay(base, T), 11);
  for (let d = T - 7; d < T; d++) logs[d] = { ...emptyLog(), rRight: 5, rWrong: 4 };
  assert.equal(adaptNewPerDay(base, T), 9);
  assert.equal(adaptNewPerDay({ ...base, settings: { autoNew: false, newPerDay: 10 } }, T), null);
});

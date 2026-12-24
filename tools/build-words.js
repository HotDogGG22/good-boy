// Merges data/*.json decks into words.json: validates entries, drops duplicates,
// and interleaves decks so each day's new words are a mix of topics.
// Entries with "priority" (e.g. words from our chats) are introduced first.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DECKS = ['daily', 'academic', 'speaking', 'finance', 'politics', 'scythe'];
const KINDS = ['word', 'phrase', 'idiom', 'phrasal verb', 'collocation'];
const FORMALITY = ['casual', 'neutral', 'formal'];
const FIELDS = ['id', 'term', 'kind', 'pos', 'def', 'zh', 'examples', 'cloze', 'syn', 'ant', 'formality', 'tags', 'level', 'note', 'added'];

const norm = s => s.toLowerCase().replace(/[^a-z]+/g, ' ').trim();

function hash(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function problems(e) {
  const p = [];
  if (!e.id || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(e.id)) p.push('bad id');
  if (!e.term || e.term.includes('/')) p.push('bad term');
  if (!KINDS.includes(e.kind)) p.push(`kind "${e.kind}"`);
  if (!e.def) p.push('no def');
  if (!e.zh) p.push('no zh');
  if (!Array.isArray(e.examples) || !e.examples.length) p.push('no examples');
  if (!e.cloze?.answer || (e.cloze?.text.match(/___/g) || []).length !== 1) p.push('bad cloze');
  if (!FORMALITY.includes(e.formality)) p.push(`formality "${e.formality}"`);
  if (!DECKS.includes(e.tags?.[0])) p.push(`deck "${e.tags?.[0]}"`);
  return p;
}

const seenIds = new Set();
const seenTerms = new Set();
const byDeck = Object.fromEntries(DECKS.map(d => [d, []]));
const priority = [];
let dropped = 0;

for (const file of readdirSync(join(root, 'data')).filter(f => f.endsWith('.json')).sort()) {
  const entries = JSON.parse(readFileSync(join(root, 'data', file), 'utf8'));
  for (const e of entries) {
    const p = problems(e);
    if (p.length) {
      console.warn(`  skip ${file}: ${e.term ?? e.id} (${p.join(', ')})`);
      dropped++;
      continue;
    }
    if (seenIds.has(e.id) || seenTerms.has(norm(e.term))) {
      console.warn(`  duplicate ${file}: ${e.term}`);
      dropped++;
      continue;
    }
    seenIds.add(e.id);
    seenTerms.add(norm(e.term));
    const clean = Object.fromEntries(FIELDS.filter(f => e[f] != null && e[f] !== '').map(f => [f, e[f]]));
    (e.priority ? priority : byDeck[e.tags[0]]).push(clean);
  }
}

// Shuffle each deck deterministically, put easier words first (level 1 → 3, still mixed
// within each level), then interleave the decks in proportion to their size.
const queues = DECKS.map(d => {
  const rand = rng(hash(d));
  const list = [...byDeck[d]];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  list.sort((a, b) => (a.level ?? 2) - (b.level ?? 2));
  return { d, list, size: list.length, taken: 0 };
}).filter(q => q.size);

const ordered = [...priority];
while (queues.some(q => q.taken < q.size)) {
  const q = queues.filter(x => x.taken < x.size).sort((a, b) => a.taken / a.size - b.taken / b.size)[0];
  ordered.push(q.list[q.taken++]);
}

const out = { version: new Date().toISOString(), count: ordered.length, words: ordered };
writeFileSync(join(root, 'words.json'), JSON.stringify(out));
console.log(`words.json: ${ordered.length} entries (${dropped} skipped)`);
for (const d of DECKS) console.log(`  ${d}: ${byDeck[d].length}`);
if (priority.length) console.log(`  priority: ${priority.length}`);

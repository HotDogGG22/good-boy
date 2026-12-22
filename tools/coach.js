// Claude's side of Good Boy, run on the PC. Secrets live in .env (never committed).
//
//   node tools/coach.js setup [project]   connect the Supabase project: schema, auth settings, keys
//   node tools/coach.js sql <file>        run a SQL file on the database (needs the access token)
//   node tools/coach.js coach [email]     mark the account Claude coaches (the owner's)
//   node tools/coach.js wait              wait for new sentences / word requests, print them, exit
//   node tools/coach.js list              print what's waiting, without waiting
//   node tools/coach.js reply <file>      save feedback: [{ "type": "sentence"|"word", "id": 1, "text": "..." }]
//   node tools/coach.js add-word <file>   add cards just for the coached account (same format as data/*.json)
//   node tools/coach.js status            today's progress for the coached account (for reminders)
//   node tools/coach.js users             list accounts (emails partly hidden)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_PATH = join(root, '.env');
const APP_URL = 'https://hotdoggg22.github.io/good-boy/';
const KINDS = ['word', 'phrase', 'idiom', 'phrasal verb', 'collocation'];
const FORMALITY = ['casual', 'neutral', 'formal'];

function readEnv() {
  if (!existsSync(ENV_PATH)) return {};
  const env = {};
  for (const line of readFileSync(ENV_PATH, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

function saveEnv(updates) {
  const lines = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/) : [];
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const seen = new Set();
  const out = lines.map(line => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && m[1] in updates) {
      seen.add(m[1]);
      return `${m[1]}=${updates[m[1]]}`;
    }
    return line;
  });
  for (const [k, v] of Object.entries(updates)) if (!seen.has(k)) out.push(`${k}=${v}`);
  writeFileSync(ENV_PATH, `${out.join('\n')}\n`);
}

const env = readEnv();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mask = email => String(email || '').replace(/^(.{2}).*(@.*)$/, '$1…$2');

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function call(url, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    const msg = data && typeof data === 'object' ? data.message || data.msg || data.error_description || data.error || JSON.stringify(data) : String(data);
    throw new ApiError(`${method} ${url.replace(/^https:\/\/[^/]+/, '')}: ${res.status} ${msg}`, res.status);
  }
  return data;
}

// Supabase Management API (project setup, SQL). Uses the personal access token.
function mgmt(path, opts = {}) {
  if (!env.SUPABASE_ACCESS_TOKEN) fail('Missing SUPABASE_ACCESS_TOKEN in .env');
  return call(`https://api.supabase.com/v1${path}`, { ...opts, headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}` } });
}

// The project's own API with the secret key: bypasses row-level security, so it stays on this PC.
function api(path, { prefer, ...opts } = {}) {
  const key = env.SUPABASE_SECRET_KEY;
  if (!env.SUPABASE_URL || !key) fail('Not set up yet: run "node tools/coach.js setup" first');
  const headers = { apikey: key };
  if (key.split('.').length === 3) headers.Authorization = `Bearer ${key}`;
  if (prefer) headers.Prefer = prefer;
  return call(env.SUPABASE_URL + path, { ...opts, headers });
}

async function setup(name) {
  const projects = await mgmt('/projects');
  const project = projects.find(p => p.name === (name || 'good-boy')) || (!name && projects.length === 1 ? projects[0] : null);
  if (!project) fail(`Couldn't pick a project. Found: ${projects.map(p => p.name).join(', ') || 'none yet'}`);
  const ref = project.ref || project.id;
  console.log(`Project: ${project.name} (${ref}) in ${project.region}, ${project.status}`);
  if (!/ACTIVE_HEALTHY/.test(project.status)) fail('The project is still starting up. Wait a minute and run setup again.');

  const keys = await mgmt(`/projects/${ref}/api-keys?reveal=true`);
  const pub = keys.find(k => k.type === 'publishable') || keys.find(k => k.name === 'anon');
  const sec = keys.find(k => k.type === 'secret') || keys.find(k => k.name === 'service_role');
  if (!pub?.api_key || !sec?.api_key || /·|\*/.test(sec.api_key)) fail('Could not read the API keys');
  // The repo is public: only ever write the browser (anon / publishable) key into it.
  const role = k => { try { return JSON.parse(Buffer.from(k.split('.')[1], 'base64url').toString()).role; } catch { return ''; } };
  const isPublic = k => k.startsWith('sb_publishable_') || (k.split('.').length === 3 && role(k) === 'anon');
  if (!isPublic(pub.api_key) || isPublic(sec.api_key)) fail('The keys look wrong (public vs secret): stopping before writing anything');
  console.log(`Keys: browser ${pub.type === 'legacy' ? 'anon' : pub.type} key, server ${sec.type === 'legacy' ? 'service_role' : sec.type} key`);

  await mgmt(`/projects/${ref}/database/query`, { method: 'POST', body: { query: readFileSync(join(root, 'supabase', 'schema.sql'), 'utf8') } });
  console.log('Database: tables, privacy rules and functions are in place');

  await mgmt(`/projects/${ref}/config/auth`, {
    method: 'PATCH',
    body: { site_url: APP_URL, uri_allow_list: APP_URL, mailer_autoconfirm: true, password_min_length: 8, disable_signup: false, external_anonymous_users_enabled: false },
  });
  console.log('Sign-in: email + password (8+ characters), no confirmation emails');

  const url = `https://${ref}.supabase.co`;
  writeFileSync(join(root, 'js', 'config.js'), `// Written by tools/coach.js setup. The key is the public "publishable" key: safe in the
// browser, because row-level security decides what each signed-in person can read and write.
export const SUPABASE_URL = '${url}';
export const SUPABASE_KEY = '${pub.api_key}';
`);
  saveEnv({ SUPABASE_URL: url, SUPABASE_SECRET_KEY: sec.api_key, SUPABASE_PROJECT_REF: ref });
  console.log('Saved: js/config.js (public key, goes online) and .env (secret key, stays on this PC)');

  // Self-check, the way the app and this tool will use the project.
  const secret = { apikey: sec.api_key, ...(sec.api_key.split('.').length === 3 ? { Authorization: `Bearer ${sec.api_key}` } : {}) };
  for (let i = 0; ; i++) {
    try {
      await call(`${url}/rest/v1/profiles?select=id&limit=1`, { headers: secret });
      break;
    } catch (e) {
      if (i >= 6) fail(`Check failed: the server key can't read the tables (${e.message}). Is the Data API turned on for the public schema?`);
      await sleep(3000);
    }
  }
  await call(`${url}/auth/v1/admin/users?per_page=1`, { headers: secret });
  try {
    await call(`${url}/rest/v1/profiles?select=id&limit=1`, { headers: { apikey: pub.api_key } });
    fail('Check failed: signed-out visitors can read profiles');
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
  }
  // Auth settings take a few seconds to apply after the change above.
  for (let i = 0; ; i++) {
    const auth = await call(`${url}/auth/v1/settings`, { headers: { apikey: pub.api_key } });
    if (auth?.external?.email && auth.mailer_autoconfirm && !auth.disable_signup) break;
    if (i >= 12) fail(`Check failed: sign-up settings ${JSON.stringify({ email: auth?.external?.email, mailer_autoconfirm: auth?.mailer_autoconfirm, disable_signup: auth?.disable_signup })}`);
    await sleep(5000);
  }
  console.log('Checks passed: server key works, signed-out visitors are blocked, sign-up needs no email');
}

async function sql(file) {
  const ref = env.SUPABASE_PROJECT_REF;
  if (!ref) fail('Not set up yet: run "node tools/coach.js setup" first');
  try {
    const rows = await mgmt(`/projects/${ref}/database/query`, { method: 'POST', body: { query: readFileSync(file, 'utf8') } });
    console.log(JSON.stringify(rows, null, 1));
  } catch (e) {
    console.log(e.message);
    process.exitCode = /RLS TEST: \d+ passed, 0 failed/.test(e.message) ? 0 : 1;
  }
}

// Temporary accounts made by the live test; never coached, deleted after the test.
const TEST_EMAIL = /^goodboy-test-/;

async function listUsers({ tests = false } = {}) {
  const data = await api('/auth/v1/admin/users?per_page=1000');
  return (data?.users || []).filter(u => tests || !TEST_EMAIL.test(u.email || ''));
}

async function coachedProfiles() {
  return api('/rest/v1/profiles?select=id,name&coached=is.true');
}

async function coach(email) {
  const users = await listUsers();
  const user = email ? users.find(u => u.email?.toLowerCase() === email.toLowerCase()) : users.length === 1 ? users[0] : null;
  if (!user) fail(`Which account? ${users.map(u => mask(u.email)).join(', ') || 'No accounts yet.'}`);
  await api(`/rest/v1/profiles?id=eq.${user.id}`, { method: 'PATCH', body: { coached: true }, prefer: 'return=minimal' });
  const [p] = await api(`/rest/v1/profiles?select=name,coached&id=eq.${user.id}`);
  if (!p?.coached) fail('That account has no profile yet: open the Friends tab in the app first.');
  console.log(`Coaching ${p.name} (${mask(user.email)})`);
}

async function pending() {
  const people = await coachedProfiles();
  if (!people.length) return [];
  const ids = people.map(p => p.id).join(',');
  const [sentences, requests] = await Promise.all([
    api(`/rest/v1/sentences?select=id,term,text,created_at&status=eq.new&user_id=in.(${ids})&order=id.asc&limit=20`),
    api(`/rest/v1/word_requests?select=id,term,context,created_at&status=eq.new&user_id=in.(${ids})&order=id.asc&limit=20`),
  ]);
  return [...sentences.map(s => ({ type: 'sentence', ...s })), ...requests.map(r => ({ type: 'word', ...r }))];
}

// Polls every 20 s and exits as soon as something is waiting, printing one JSON line per item.
async function wait() {
  let failingSince = 0;
  for (;;) {
    try {
      const items = await pending();
      failingSince = 0;
      if (items.length) {
        for (const item of items) console.log(JSON.stringify(item));
        return;
      }
    } catch (e) {
      if (e.status === 401 || e.status === 403) fail(`WATCHER STOPPED: ${e.message}`);
      failingSince ||= Date.now();
      if (Date.now() - failingSince > 30 * 60000) fail(`WATCHER STOPPED after 30 min of errors: ${e.message}`);
    }
    await sleep(20000);
  }
}

async function reply(file) {
  const items = JSON.parse(readFileSync(file, 'utf8'));
  for (const it of items) {
    const text = String(it.text || '').trim();
    const now = new Date().toISOString();
    if (it.type === 'sentence') {
      if (!text) fail(`Sentence ${it.id}: feedback is empty`);
      await api(`/rest/v1/sentences?id=eq.${Number(it.id)}`, { method: 'PATCH', body: { status: 'checked', feedback: text, checked_at: now }, prefer: 'return=minimal' });
    } else if (it.type === 'word') {
      await api(`/rest/v1/word_requests?id=eq.${Number(it.id)}`, { method: 'PATCH', body: { status: 'done', reply: text || null, done_at: now }, prefer: 'return=minimal' });
    } else fail(`Unknown type: ${it.type}`);
  }
  console.log(`Saved ${items.length} repl${items.length === 1 ? 'y' : 'ies'}`);
}

function problems(e) {
  const p = [];
  if (!e.id || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(e.id)) p.push('bad id');
  if (!e.term) p.push('no term');
  if (!KINDS.includes(e.kind)) p.push(`kind "${e.kind}"`);
  if (!e.def) p.push('no def');
  if (!e.zh) p.push('no zh');
  if (!Array.isArray(e.examples) || !e.examples.length) p.push('no examples');
  if (!e.cloze?.answer || (e.cloze?.text?.match(/___/g) || []).length !== 1) p.push('bad cloze');
  if (!FORMALITY.includes(e.formality)) p.push(`formality "${e.formality}"`);
  return p;
}

async function addWords(file) {
  const entries = JSON.parse(readFileSync(file, 'utf8'));
  const [owner] = await coachedProfiles();
  if (!owner) fail('No coached account yet: run "node tools/coach.js coach" first');
  const fields = ['id', 'term', 'kind', 'pos', 'def', 'zh', 'examples', 'cloze', 'syn', 'ant', 'formality', 'tags', 'level', 'note', 'added'];
  const rows = entries.map(e => {
    const p = problems(e);
    if (p.length) fail(`${e.term || e.id}: ${p.join(', ')}`);
    return { user_id: owner.id, word: Object.fromEntries(fields.filter(f => e[f] != null && e[f] !== '').map(f => [f, e[f]])) };
  });
  await api('/rest/v1/personal_words?on_conflict=user_id,word_id', { method: 'POST', body: rows, prefer: 'resolution=merge-duplicates,return=minimal' });
  console.log(`Added ${rows.length} card${rows.length === 1 ? '' : 's'} for ${owner.name}: ${entries.map(e => e.term).join(', ')}`);
}

const localIso = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const dayNumber = (d = new Date()) => Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000);

async function status() {
  const [owner] = await coachedProfiles();
  if (!owner) fail('No coached account yet');
  const day = localIso();
  const yesterday = localIso(new Date(Date.now() - 86400000));
  const [[p], [d], [prog]] = await Promise.all([
    api(`/rest/v1/profiles?select=streak,streak_day&id=eq.${owner.id}`),
    api(`/rest/v1/daily?select=new_words,cards,goal_met&user_id=eq.${owner.id}&day=eq.${day}`),
    api(`/rest/v1/progress?select=data,updated_at&user_id=eq.${owner.id}`),
  ]);
  const cards = Object.values(prog?.data?.cards || {});
  const t = dayNumber();
  console.log(JSON.stringify({
    name: owner.name,
    today: day,
    goalMet: Boolean(d?.goal_met),
    cardsToday: d?.cards || 0,
    newWordsToday: d?.new_words || 0,
    streak: p?.streak_day >= yesterday ? p.streak : 0,
    reviewsDue: cards.filter(c => c.due <= t).length,
    lastSynced: prog?.updated_at || null,
  }));
}

async function users() {
  const list = await listUsers();
  const profiles = await api('/rest/v1/profiles?select=id,name,emoji,coached');
  const byId = new Map(profiles.map(p => [p.id, p]));
  for (const u of list) {
    const p = byId.get(u.id);
    console.log(`${mask(u.email)}  ${p ? `${p.emoji} ${p.name}${p.coached ? '  (coached)' : ''}` : '(no profile)'}  since ${u.created_at?.slice(0, 10)}`);
  }
  if (!list.length) console.log('No accounts yet');
}

const [cmd, arg] = process.argv.slice(2);
const commands = { setup: () => setup(arg), sql: () => sql(arg), coach: () => coach(arg), wait, list: async () => console.log(JSON.stringify(await pending(), null, 1)), reply: () => reply(arg), 'add-word': () => addWords(arg), status, users };
if (!commands[cmd]) fail(`Usage: node tools/coach.js ${Object.keys(commands).join('|')}`);
commands[cmd]().catch(e => fail(e.message));

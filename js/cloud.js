// A small Supabase client: email + password accounts, table reads and writes, and RPC calls.
// Plain fetch keeps the app light, and everything still works offline when signed out.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const AUTH_KEY = 'goodboy.auth';
const legacyKey = SUPABASE_KEY.split('.').length === 3; // old-style anon JWT keys also go in Authorization

export const enabled = Boolean(SUPABASE_URL && SUPABASE_KEY);

export class CloudError extends Error {
  constructor(message, status = 0, code = '') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let auth = readAuth();
let refreshing = null;

function readAuth() {
  try {
    const a = JSON.parse(localStorage.getItem(AUTH_KEY));
    return a?.refresh_token && a?.user?.id ? a : null;
  } catch {
    return null;
  }
}

function writeAuth(a) {
  auth = a;
  try {
    if (a) localStorage.setItem(AUTH_KEY, JSON.stringify(a));
    else localStorage.removeItem(AUTH_KEY);
  } catch {}
}

export const currentUser = () => (enabled && auth?.user) || null;

async function request(path, { method = 'GET', body, headers = {}, token } = {}) {
  const h = { apikey: SUPABASE_KEY, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  else if (legacyKey) h.Authorization = `Bearer ${SUPABASE_KEY}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(SUPABASE_URL + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new CloudError('Can’t reach the server. Check your internet connection.', 0, 'offline');
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && typeof data === 'object' && (data.msg || data.message || data.error_description || data.error))
      || `Something went wrong (${res.status})`;
    throw new CloudError(msg, res.status, (data && (data.error_code || data.code)) || '');
  }
  return data;
}

function keep(data) {
  if (!data?.access_token || !data?.user?.id) throw new CloudError('Unexpected reply from the server');
  writeAuth({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at || Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
    user: { id: data.user.id, email: data.user.email || '' },
  });
  return auth.user;
}

export async function signUp(email, password) {
  const data = await request('/auth/v1/signup', { method: 'POST', body: { email, password } });
  if (!data?.access_token) throw new CloudError('Check your email to confirm your account, then sign in.');
  return keep(data);
}

export async function signIn(email, password) {
  return keep(await request('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } }));
}

export async function signOut() {
  const token = auth?.access_token;
  writeAuth(null);
  if (token) request('/auth/v1/logout', { method: 'POST', token }).catch(() => {});
}

// A valid access token, refreshed (once, shared between callers) shortly before it expires.
async function accessToken(force = false) {
  if (!auth) throw new CloudError('Please sign in again', 401, 'signed_out');
  if (!force && auth.expires_at - 60 > Date.now() / 1000) return auth.access_token;
  if (!refreshing) {
    const rt = auth.refresh_token;
    refreshing = request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: rt } })
      .then(data => keep(data) && auth.access_token)
      .catch(e => {
        // A rejected refresh token ends the session; being offline doesn't.
        if ([400, 401, 403].includes(e.status) && auth?.refresh_token === rt) writeAuth(null);
        throw e;
      })
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function rest(path, opts = {}, retried = false) {
  const token = await accessToken();
  try {
    return await request(`/rest/v1/${path}`, { ...opts, token });
  } catch (e) {
    if (e.status === 401 && !retried && auth) {
      await accessToken(true);
      return rest(path, opts, true);
    }
    throw e;
  }
}

export const db = {
  select: (table, query = '') => rest(`${table}?${query}`),
  insert(table, rows, { onConflict, merge = false, ignore = false, returning = false } = {}) {
    const prefer = [returning ? 'return=representation' : 'return=minimal'];
    if (merge) prefer.push('resolution=merge-duplicates');
    if (ignore) prefer.push('resolution=ignore-duplicates');
    return rest(`${table}${onConflict ? `?on_conflict=${onConflict}` : ''}`, { method: 'POST', body: rows, headers: { Prefer: prefer.join(',') } });
  },
  update: (table, query, patch) => rest(`${table}?${query}`, { method: 'PATCH', body: patch, headers: { Prefer: 'return=minimal' } }),
  rpc: (fn, args = {}, headers = {}) => rest(`rpc/${fn}`, { method: 'POST', body: args, headers }),
};

export async function deleteAccount() {
  await db.rpc('delete_my_account');
  writeAuth(null);
}

/*
 * Time Laps share server (Cloudflare Worker + KV).
 *
 *   POST   /api/shares        create a share   -> { id, writeKey }
 *   PUT    /api/shares/:id    update its data  (Authorization: Bearer <writeKey>)
 *   DELETE /api/shares/:id    turn it off      (Authorization: Bearer <writeKey>)
 *   GET    /api/shares/:id    read its data    (public: anyone with the id)
 *   GET    /s/:id             viewer page      (public: anyone with the link)
 *
 * The id is 128 random bits, so links can't be guessed. Only the phone that created
 * a share holds its writeKey; KV stores just a SHA-256 hash of it. "Regenerate link"
 * on the phone = DELETE the old share + POST a new one, so the old link dies instantly.
 * Shares that aren't updated for 30 days expire on their own.
 */

const MAX_BODY = 64 * 1024;
const TTL_SECONDS = 60 * 60 * 24 * 30;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    try {
      if (url.pathname === '/api/shares') {
        if (req.method === 'POST') return await createShare(req, env, cors);
        throw new HttpError(405, 'method not allowed');
      }
      const api = url.pathname.match(/^\/api\/shares\/([^/]+)$/);
      if (api) {
        const id = api[1];
        if (!ID_RE.test(id)) throw new HttpError(404, 'not found');
        if (req.method === 'GET') return await readShare(id, env, cors);
        if (req.method === 'PUT') return await updateShare(id, req, env, cors);
        if (req.method === 'DELETE') return await deleteShare(id, req, env, cors);
        throw new HttpError(405, 'method not allowed');
      }
      const view = url.pathname.match(/^\/s\/([A-Za-z0-9_-]+)$/);
      if (view && req.method === 'GET') return await viewerPage(url, env);
      if (url.pathname === '/') {
        return new Response('Time Laps share server is running.\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
      throw new HttpError(404, 'not found');
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status, cors);
      console.error(e);
      return json({ error: 'server error' }, 500, cors);
    }
  },
};

/* ---------- Handlers ---------- */

async function createShare(req, env, cors) {
  requireAllowedOrigin(req, env);
  const data = validate(await readJson(req));
  const id = randomId(16);
  const writeKey = randomId(32);
  await put(env, id, { keyHash: await sha256(writeKey), data, updated: Date.now() });
  return json({ id, writeKey }, 201, cors);
}

async function readShare(id, env, cors) {
  const rec = await env.SHARES.get(`share:${id}`, 'json');
  if (!rec) throw new HttpError(404, 'not found');
  return json({ data: rec.data, updated: rec.updated }, 200, cors);
}

async function updateShare(id, req, env, cors) {
  requireAllowedOrigin(req, env);
  const rec = await authorize(id, req, env);
  rec.data = validate(await readJson(req));
  rec.updated = Date.now();
  await put(env, id, rec);
  return json({ ok: true, updated: rec.updated }, 200, cors);
}

async function deleteShare(id, req, env, cors) {
  requireAllowedOrigin(req, env);
  await authorize(id, req, env);
  await env.SHARES.delete(`share:${id}`);
  return json({ ok: true }, 200, cors);
}

async function viewerPage(url, env) {
  // The page itself is static; it reads the id from its URL and fetches /api/shares/:id.
  let res = await env.ASSETS.fetch(new Request(new URL('/view.html', url)));
  if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
    res = await env.ASSETS.fetch(new Request(new URL(res.headers.get('location'), url)));
  }
  const headers = new Headers(res.headers);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('content-security-policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  headers.set('x-robots-tag', 'noindex, nofollow');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('cache-control', 'no-cache');
  return new Response(res.body, { status: res.ok ? 200 : res.status, headers });
}

/* ---------- Helpers ---------- */

function corsHeaders(req, env) {
  const origin = req.headers.get('origin');
  if (!origin || !allowedOrigins(env).includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

const allowedOrigins = env => (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);

/** Writes only come from the Time Laps app's own site (keeps random websites from using this server). */
function requireAllowedOrigin(req, env) {
  const origin = req.headers.get('origin');
  if (!origin || !allowedOrigins(env).includes(origin)) throw new HttpError(403, 'origin not allowed');
}

async function authorize(id, req, env) {
  const rec = await env.SHARES.get(`share:${id}`, 'json');
  if (!rec) throw new HttpError(404, 'not found');
  const m = (req.headers.get('authorization') || '').match(/^Bearer (.+)$/);
  if (!m || !timingSafeEqual(await sha256(m[1]), rec.keyHash)) throw new HttpError(403, 'forbidden');
  return rec;
}

async function readJson(req) {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'too large');
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'invalid json'); }
}

const isInt = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;

/** Accept only timeline-shaped data, rebuilt field by field so nothing extra is stored. */
function validate(d) {
  if (!d || d.v !== 1 || !isInt(d.z, -900, 900) || !Array.isArray(d.cats) || !Array.isArray(d.events)) {
    throw new HttpError(400, 'invalid data');
  }
  if (d.cats.length > 10 || d.events.length > 500) throw new HttpError(400, 'too many items');
  const cats = d.cats.map(c => {
    if (!c || !isInt(c.slot, 0, 9) || typeof c.name !== 'string' || !c.name.trim() || c.name.length > 24) {
      throw new HttpError(400, 'invalid category');
    }
    return { slot: c.slot, name: c.name };
  });
  let last = -Infinity;
  const events = d.events.map(e => {
    if (!e || !Number.isFinite(e.t) || e.t < last || !isInt(e.z, -900, 900) || !(e.c === null || isInt(e.c, 0, 9))) {
      throw new HttpError(400, 'invalid event');
    }
    last = e.t;
    return { t: e.t, c: e.c, z: e.z };
  });
  return { v: 1, z: d.z, cats, events };
}

const put = (env, id, rec) => env.SHARES.put(`share:${id}`, JSON.stringify(rec), { expirationTtl: TTL_SECONDS });

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...cors },
  });
}

function randomId(bytes) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

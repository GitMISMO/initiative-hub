/* Relay request 12: Cloudflare in front of the relay (Jonna, Dec 3, 2026; Marlon Dyer, MBA IT). Run: node test-r12-edge.mjs
 * The edge header and EDGE_SECRET (log only, then EDGE_ENFORCE), the caller's real address from X-Client-IP only when the
 * edge header matches, Turnstile on the public forms per project, and a browser opening the relay's address going to the
 * website. Nothing changes until IT sets EDGE_SECRET / TURNSTILE_SECRET. The stand-in GitHub is test-r11.mjs's. */
import { pbkdf2Sync } from 'node:crypto';
const ORIGIN = 'https://resources.example', SITE = 'https://collaborate.mismo.org', WWW = 'https://www.mismo.org';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'test-signing-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail' });
const pb = pw => { const s = 'cc'.repeat(16); return `pbkdf2$1000$${s}$${pbkdf2Sync(pw, Buffer.from(s, 'hex'), 1000, 32, 'sha256').toString('hex')}`; };
const PW = 'A-Long-Enough-Pass-1';
const people = { 'perry@example.org': { name: 'Perry Williams', hash: pb(PW), platformAdmin: true, access: {}, group: 'staff' },
  'kellie@example.org': { name: 'Kellie Stoll', hash: pb(PW), access: { glossary: 'staff', 'glossary-data': 'staff', 'hub-requests': 'staff' }, group: 'staff' } };
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'b'); const T0 = Date.parse('2026-10-07T12:00:00Z'); let tick = 0;
const repo = {};   // "repo:path" -> [{ sha, data, message, author, date }] newest last
const put = (key, data, message = 'seed', author = 'Seed') => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message, author, date: new Date(T0 + (tick++) * 60000).toISOString() }); };
const mails = []; const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64');
let DELAY = 0, inFlight = 0, maxInFlight = 0, ghCalls = 0;
const stub = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  if (url === 'https://flow.example/mail') { mails.push(JSON.parse(opts.body)); return { status: 202, json: async () => ({}) }; }
  if (url === 'https://api.anthropic.com/v1/messages') return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ content: [{ type: 'text', text: 'Hello' }], model: 'claude-sonnet-5-5', usage: { input_tokens: 120, output_tokens: 30 } }) };
  const cm = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/commits\?(.*)$/);
  if (cm) { const q = new URLSearchParams(cm[2]); const h = repo[cm[1] + ':' + q.get('path')] || [];
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => h.map((v, i) => ({ sha: v.sha, commit: { message: v.message, author: { name: v.author, date: v.date } }, parents: i ? [{ sha: h[i - 1].sha }] : [] })).reverse() }; }
  const m = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)(?:\?ref=([^&]+))?/);
  if (!m) return { status: 404, ok: false, headers: { get: () => null }, json: async () => ({}) };
  const key = m[1] + ':' + decodeURIComponent(m[2]), h = repo[key], ref = m[3] && decodeURIComponent(m[3]);
  if (method === 'GET') { const v = h && (ref && ref.length === 40 ? h.find(x => x.sha === ref) : h[h.length - 1]);
    return v ? { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ sha: v.sha, content: b64(v.data) }) } : { status: 404, ok: false, headers: { get: () => null }, json: async () => ({}) }; }
  if (method === 'PUT') { const body = JSON.parse(opts.body), cur = h && h[h.length - 1];
    if ((cur ? cur.sha : undefined) !== (body.sha || undefined)) return { status: 409, ok: false, headers: { get: () => null }, json: async () => ({ message: 'conflict' }) };
    put(key, JSON.parse(Buffer.from(body.content, 'base64').toString()), body.message, (body.author && body.author.name) || 'Relay');
    return { status: cur ? 200 : 201, ok: true, headers: { get: () => null }, json: async () => ({ content: { sha: repo[key][repo[key].length - 1].sha } }) }; }
  return { status: 405, ok: false, headers: { get: () => null }, json: async () => ({}) };
};
let VERIFY = { mode: 'ok' }; const verifies = [];
globalThis.fetch = async (url, opts) => {
  if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
    const f = new URLSearchParams(String(opts.body)); verifies.push(Object.fromEntries(f));
    if (VERIFY.mode === 'down') throw new Error('connect ETIMEDOUT');
    return { status: 200, ok: true, json: async () => (VERIFY.mode === 'ok' && f.get('response') === 'good-token' ? { success: true, hostname: 'resources.mismo.org' } : f.get('response') === 'other-site' ? { success: true, hostname: 'example.com' } : f.get('response') === 'www-token' ? { success: true, hostname: 'www.mismo.org' } : { success: false, 'error-codes': ['invalid-input-response'] }) };
  }
  if (!String(url).startsWith('https://api.github.com/')) return stub(url, opts);
  ghCalls++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
  try { if (DELAY) await new Promise(done => setTimeout(done, DELAY)); return await stub(url, opts); } finally { inFlight--; }
};
const relay = await import(process.env.RELAY_FILE || './index.mjs'); const { handler } = relay;
let failed = 0; const ok = (n, c, d) => { if (!c) failed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 300))); };
const J = r => JSON.parse(r.body);
const callWith = h => (m, project, path, token, body) => h({ rawPath: `/${project}${path}`, requestContext: { http: { method: m } }, headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
const call = callWith(handler);
const reset = () => relay.__resetAccessCache && relay.__resetAccessCache();
const PROJECTS = extra => ({ hub: { repo: 'Org/Hub', origin: ORIGIN, writable: ['data/'] },
  'glossary-data': { repo: 'Org/Gloss', origin: ORIGIN, writable: ['data/'], formOrigins: [SITE, 'HTTPS://WWW.MISMO.ORG', 'http://plain.example', 'https://slash.example/', 'https://path.example/x', 'https://a.example', 'https://b.example', 'https://c.example', 'https://sixth.example'] },
  'hub-requests': { repo: 'Org/Req', origin: ORIGIN, writable: ['data/'], formOrigins: [SITE] },
  'mismo-link': { repo: 'Org/Link', origin: ORIGIN, writable: ['data/'], formOrigins: [SITE] }, ...extra });
put('Org/Config:projects.json', PROJECTS());
put('Org/Accounts:access.json', { people });


const ACAO = r => r.headers && (r.headers['Access-Control-Allow-Origin'] || r.headers['access-control-allow-origin']);
const warns = []; const cw = console.warn; console.warn = (...a) => { warns.push(a.join(' ')); };
const term = () => ({ kind: 'new', term: 'Rate Lock Extension Fee', definition: 'A fee the borrower pays to keep a locked rate past its expiry.', why: '', sourceRef: '', name: 'Jordan Park', organization: 'Example Lending', email: 'jordan@example.com', website: '', startedAt: Date.now() - 60000 });
const req = (project, path, { m = 'POST', ip = '203.0.113.9', h = {}, body } = {}) => handler({ rawPath: project ? `/${project}${path}` : path, requestContext: { http: { method: m, sourceIp: ip } }, headers: { origin: ORIGIN, 'content-type': 'application/json', ...h }, body: body === undefined ? undefined : JSON.stringify(body) });
const newProjects = extra => { put('Org/Config:projects.json', PROJECTS(extra)); relay.__resetProjectsCache(); };
let r;

/* 1. Before IT sets anything: exactly as today */
delete process.env.EDGE_SECRET; delete process.env.EDGE_ENFORCE; delete process.env.TURNSTILE_SECRET; delete process.env.TURNSTILE_SECRET_KEY;
for (let i = 0; i < 3; i++) await req('glossary-data', '/suggestions/submit', { ip: '198.51.100.1', h: { 'x-client-ip': '192.0.2.' + (10 + i) }, body: term() });
r = await req('glossary-data', '/suggestions/submit', { ip: '198.51.100.1', h: { 'x-client-ip': '192.0.2.99' }, body: term() });
ok('no EDGE_SECRET: X-Client-IP is ignored, the limit is still per real address (4th from one address: 429)', r.statusCode === 429, r.statusCode);
ok('...and nothing is logged about Cloudflare', !warns.some(w => /^edge:/.test(w)), warns.filter(w => /^edge:/.test(w)));

/* 2. EDGE_SECRET set, log only */
process.env.EDGE_SECRET = 'edge-value-from-it';
warns.length = 0;
r = await req('glossary-data', '/suggestions/submit', { ip: '198.51.100.2', body: term() });
ok('EDGE_SECRET set, a request straight to AWS is still taken (log only)', r.statusCode === 200, { s: r.statusCode, b: J(r) });
ok('...and logged as not through Cloudflare, with the route but nothing personal', warns.some(w => /^edge: allowed POST \/glossary-data\/suggestions not through Cloudflare/.test(w)), warns);
warns.length = 0;
r = await req('glossary-data', '/suggestions/submit', { ip: '198.51.100.3', h: { 'x-mismo-edge': 'edge-value-from-it', 'x-client-ip': '192.0.2.50' }, body: term() });
ok('a request through Cloudflare is taken and not logged', r.statusCode === 200 && !warns.some(w => /^edge:/.test(w)), { s: r.statusCode, warns });
for (let i = 0; i < 6; i++) { r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.1.1', h: { 'X-MISMO-Edge': 'edge-value-from-it', 'X-Client-IP': '192.0.2.' + (60 + i) }, body: term() }); if (r.statusCode !== 200) break; }
ok('through Cloudflare, six people behind one Cloudflare address are six callers, not one (all taken)', r.statusCode === 200, r.statusCode);
for (let i = 0; i < 3; i++) r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.1.' + (2 + i), h: { 'x-mismo-edge': 'edge-value-from-it', 'x-client-ip': '192.0.2.200' }, body: term() });
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.1.9', h: { 'x-mismo-edge': 'edge-value-from-it', 'x-client-ip': '192.0.2.200' }, body: term() });
ok('...and one person through different Cloudflare addresses is still one caller (4th: 429)', r.statusCode === 429, r.statusCode);
for (let i = 0; i < 3; i++) await req('glossary-data', '/suggestions/submit', { ip: '198.51.100.7', h: { 'x-mismo-edge': 'wrong', 'x-client-ip': '192.0.2.' + (120 + i) }, body: term() });
r = await req('glossary-data', '/suggestions/submit', { ip: '198.51.100.7', h: { 'x-mismo-edge': 'wrong', 'x-client-ip': '192.0.2.130' }, body: term() });
ok('a wrong edge value can’t choose its own address: X-Client-IP ignored, limit on the real one (429)', r.statusCode === 429, r.statusCode);
r = await req('glossary-data', '/suggestions/submit', { ip: '198.51.100.8', h: { 'x-mismo-edge': 'edge-value-from-it', 'x-client-ip': 'not an address<script>' }, body: term() });
ok('a malformed X-Client-IP falls back to the real address, and the form still works', r.statusCode === 200, r.statusCode);

/* 3. EDGE_ENFORCE */
process.env.EDGE_ENFORCE = '1'; warns.length = 0;
r = await req('glossary-data', '/suggestions/submit', { ip: '198.51.100.20', body: term() });
ok('EDGE_ENFORCE=1: straight to AWS is refused, 403 EDGE', r.statusCode === 403 && J(r).error === 'EDGE', { s: r.statusCode, b: r.body });
ok('...and logged as refused', warns.some(w => /^edge: refused POST/.test(w)), warns);
r = await req('hub', '/data/x', { m: 'GET', ip: '198.51.100.20' });
ok('...signed-in routes too', r.statusCode === 403 && J(r).error === 'EDGE');
r = await req(null, '/version', { m: 'GET', ip: '198.51.100.20' });
ok('...but /version still answers, for the health check and the Monday report', r.statusCode === 200 && /^[0-9a-f]{64}$/.test(J(r).sha256), r.statusCode);
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.2.1', h: { 'x-mismo-edge': 'edge-value-from-it', 'x-client-ip': '192.0.2.77' }, body: term() });
ok('...and through Cloudflare everything works', r.statusCode === 200, r.statusCode);
r = await handler({ mymismoWgRemind: true });
ok('the relay’s own schedules (no web request) are never refused', !(r && r.statusCode === 403), r && r.statusCode);
delete process.env.EDGE_ENFORCE;

/* 4. A browser opening the address */
r = await req(null, '/', { m: 'GET', h: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
ok('a browser opening the relay’s address goes to www.mismo.org (302)', r.statusCode === 302 && r.headers.Location === 'https://www.mismo.org/', { s: r.statusCode, h: r.headers });
r = await req(null, '/favicon.ico', { m: 'GET', h: { accept: 'text/html' } });
ok('...any address that names no tool, too', r.statusCode === 302);
r = await req(null, '/', { m: 'GET', h: { accept: 'application/json' } });
ok('a page’s own fetch of an unknown address is not redirected', r.statusCode !== 302, r.statusCode);
r = await req('hub', '/data/x', { m: 'GET', h: { accept: 'text/html' } });
ok('an address that names a tool is never redirected (its routes answer as before)', r.statusCode !== 302, r.statusCode);
r = await req(null, '/version', { m: 'GET', h: { accept: 'text/html' } });
ok('/version opened in a browser still shows the fingerprint', r.statusCode === 200, r.statusCode);

/* 5. Turnstile */
process.env.TURNSTILE_SECRET_KEY = 'ts-secret';   /* the name IT used (Marlon, Nov 30) */
const ED = { 'x-mismo-edge': 'edge-value-from-it' };
verifies.length = 0;
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.3.1', h: { ...ED, 'x-client-ip': '192.0.2.150' }, body: term() });
ok('TURNSTILE_SECRET set, a form whose project isn’t switched on works as before, with no check', r.statusCode === 200 && verifies.length === 0, { s: r.statusCode, v: verifies.length });
newProjects({ 'glossary-data': { repo: 'Org/Gloss', origin: ORIGIN, writable: ['data/'], turnstile: true }, 'hub-requests': { repo: 'Org/Req', origin: ORIGIN, writable: ['data/'], turnstile: true } });
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.3.2', h: { ...ED, 'x-client-ip': '192.0.2.151' }, body: term() });
ok('switched on ("turnstile": true): no token, 403 CHECK_NEEDED, and nothing saved', r.statusCode === 403 && J(r).error === 'CHECK_NEEDED', { s: r.statusCode, b: J(r) });
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.3.3', h: { ...ED, 'x-client-ip': '192.0.2.152', 'x-turnstile-token': 'good-token' }, body: term() });
ok('a good token: taken', r.statusCode === 200, { s: r.statusCode, b: J(r) });
const v = verifies[verifies.length - 1] || {};
ok('...checked with Cloudflare with the secret, the token and the caller’s real address', v.secret === 'ts-secret' && v.response === 'good-token' && v.remoteip === '192.0.2.152', v);
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.3.4', h: { ...ED, 'x-client-ip': '192.0.2.153', 'x-turnstile-token': 'bad-token' }, body: term() });
ok('a token Cloudflare rejects: 403 CHECK_FAILED', r.statusCode === 403 && J(r).error === 'CHECK_FAILED', { s: r.statusCode, b: J(r) });
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.3.9', h: { ...ED, 'x-client-ip': '192.0.2.158', 'x-turnstile-token': 'other-site' }, body: term() });
ok('a good token issued for another site (not resources.mismo.org): 403 CHECK_FAILED', r.statusCode === 403 && J(r).error === 'CHECK_FAILED', { s: r.statusCode, b: J(r) });
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.3.10', h: { ...ED, 'x-client-ip': '192.0.2.159', 'x-turnstile-token': 'www-token' }, body: term() });
ok('a good token issued on www.mismo.org (Request 16, CN-406): taken', r.statusCode === 200, { s: r.statusCode, b: J(r) });
VERIFY.mode = 'down';
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.3.5', h: { ...ED, 'x-client-ip': '192.0.2.154', 'x-turnstile-token': 'good-token' }, body: term() });
ok('Cloudflare can’t be reached: 503 CHECK_UNAVAILABLE, nothing sent (never let through unchecked)', r.statusCode === 503 && J(r).error === 'CHECK_UNAVAILABLE', { s: r.statusCode, b: J(r) });
VERIFY.mode = 'ok'; verifies.length = 0;
r = await req('hub-requests', '/ideas/attach', { ip: '172.70.3.6', h: { ...ED, 'x-client-ip': '192.0.2.155' }, body: { ticket: 'x' } });
ok('/ideas/attach takes no token (it has the one-time ticket from /ideas/submit)', J(r).error !== 'CHECK_NEEDED' && verifies.length === 0, { s: r.statusCode, b: J(r) });
r = await req('hub-requests', '/ideas/submit', { ip: '172.70.3.7', h: { ...ED, 'x-client-ip': '192.0.2.156' }, body: { title: 'x' } });
ok('/ideas/submit asks for one once its project is switched on', r.statusCode === 403 && J(r).error === 'CHECK_NEEDED', { s: r.statusCode, b: J(r) });
r = await req('glossary-data', '/suggestions/submit', { m: 'OPTIONS', h: ED });
ok('the preflight lets a form send X-Turnstile-Token', /X-Turnstile-Token/.test((r.headers || {})['Access-Control-Allow-Headers'] || ''), r.headers);
delete process.env.TURNSTILE_SECRET_KEY;
r = await req('glossary-data', '/suggestions/submit', { ip: '172.70.3.8', h: { ...ED, 'x-client-ip': '192.0.2.157' }, body: term() });
ok('switched on but no TURNSTILE_SECRET on the relay: no check, works as today', r.statusCode === 200, r.statusCode);

console.warn = cw;
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);

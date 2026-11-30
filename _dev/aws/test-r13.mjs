/* Relay request 13: the CMS activity log only grows, who-changed-what history, assessor scoping. Run: node test-r13.mjs
 * The Business Glossary chat's change (13 Nov 2026), rebuilt in the relay chat from its second patch, byte-identical
 * (fingerprint 76e5e515…); these checks are the relay chat's own. Only Suggest a Term, Submit an Idea and its files
 * read a project's formOrigins; MISMO Link and everything behind a sign-in keep the one origin.
 * The stand-in GitHub is request 10's (test-r10.mjs). */
import { pbkdf2Sync } from 'node:crypto';
const ORIGIN = 'https://resources.example', SITE = 'https://collaborate.mismo.org', WWW = 'https://www.mismo.org';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'test-signing-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail' });
const pb = pw => { const s = 'cc'.repeat(16); return `pbkdf2$1000$${s}$${pbkdf2Sync(pw, Buffer.from(s, 'hex'), 1000, 32, 'sha256').toString('hex')}`; };
const PW = 'A-Long-Enough-Pass-1';
const people = { 'perry@example.org': { name: 'Perry Williams', hash: pb(PW), platformAdmin: true, access: {}, group: 'staff' },
  'kellie@example.org': { name: 'Kellie Stoll', hash: pb(PW), access: { cms: 'staff', 'marketing-hq': 'staff', 'member-360': 'view' }, group: 'staff' },
  'viewer@example.org': { name: 'Vic Viewer', hash: pb(PW), access: { cms: 'view', 'marketing-hq': 'view' }, group: 'staff' },
  'falcon@example.org': { name: 'Fran Falcon', hash: pb(PW), access: { 'as-falcon': 'staff' }, group: 'assessor' } };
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
globalThis.fetch = async (url, opts) => {
  if (!String(url).startsWith('https://api.github.com/')) return stub(url, opts);
  ghCalls++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
  try { if (DELAY) await new Promise(done => setTimeout(done, DELAY)); return await stub(url, opts); } finally { inFlight--; }
};

const relay = await import(process.env.RELAY_FILE || './index.mjs'); const { handler } = relay;
let failed = 0; const ok = (n, c, d) => { if (!c) failed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 300))); };
const J = r => JSON.parse(r.body);
const call = (m, project, path, token, body, q) => handler({ rawPath: `/${project}${path}`, queryStringParameters: q, requestContext: { http: { method: m } }, headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
const reset = () => relay.__resetAccessCache && relay.__resetAccessCache();
put('Org/Config:projects.json', {
  hub: { repo: 'Org/Hub', origin: ORIGIN, writable: ['data/'] },
  cms: { repo: 'Org/Cms', origin: ORIGIN, writable: ['data/'] },
  'marketing-hq': { repo: 'Org/Media', origin: ORIGIN, writable: ['data/'], history: true, membersOnly: { private: ['kellie@example.org'] } },
  'member-360': { repo: 'Org/M360', origin: ORIGIN, writable: ['data/'] },
  'as-falcon': { repo: 'Org/AsFalcon', origin: ORIGIN, writable: ['findings/'], readable: ['engagements/', 'findings/'] },
  'as-actualize': { repo: 'Org/AsActualize', origin: ORIGIN, writable: ['findings/'], readable: ['engagements/', 'findings/'] } });
put('Org/Config:access.json', { people });
put('Org/Accounts:access.json', { people });
const login = async email => { reset(); const r = await handler({ rawPath: '/hub/auth/login', requestContext: { http: { method: 'POST' } }, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) }); return J(r).token; };
const kel = await login('kellie@example.org'), vic = await login('viewer@example.org'), fal = await login('falcon@example.org'), per = await login('perry@example.org');
ok('test sign-ins work', !!kel && !!vic && !!fal && !!per, { kel: !!kel, vic: !!vic, fal: !!fal, per: !!per });
let r;

/* ---------- the CMS activity log only grows ---------- */
const e1 = { at: '2026-11-01T10:00:00Z', by: 'Kellie Stoll', row: 4, from: 'agreement', to: 'payment' }, e2 = { at: '2026-11-02T10:00:00Z', by: 'Kellie Stoll', row: 5, from: 'payment', to: 'portal' };
put('Org/Cms:data/db-activity.json', { docs: { a1: e1, a2: e2 } });
const cur = async () => J(await call('GET', 'cms', '/data/db-activity', kel));
let c = await cur();
r = await call('PUT', 'cms', '/data/db-activity', kel, { content: { docs: { ...c.data.docs, a3: { at: '2026-11-03T10:00:00Z', by: 'Kellie Stoll', row: 6 } } }, sha: c.sha });
ok('adding an entry is saved, as the CMS does today', r.statusCode === 200, { s: r.statusCode, b: J(r) });
c = await cur();
r = await call('PUT', 'cms', '/data/db-activity', kel, { content: { docs: { ...c.data.docs, a1: { ...e1, to: 'certified' } } }, sha: c.sha });
ok('changing an old entry: 403 LOG_APPEND_ONLY, naming it', r.statusCode === 403 && J(r).error === 'LOG_APPEND_ONLY' && J(r).id === 'a1', { s: r.statusCode, b: J(r) });
const { a2: gone, ...rest } = c.data.docs;
r = await call('PUT', 'cms', '/data/db-activity', kel, { content: { docs: rest }, sha: c.sha });
ok('removing an old entry: 403 LOG_APPEND_ONLY', r.statusCode === 403 && J(r).error === 'LOG_APPEND_ONLY' && J(r).id === 'a2', { s: r.statusCode, b: J(r) });
r = await call('PUT', 'cms', '/data/db-activity', per, { content: { docs: rest }, sha: c.sha });
ok('...a platform administrator too: the log is the record', r.statusCode === 403 && J(r).error === 'LOG_APPEND_ONLY', { s: r.statusCode });
r = await call('PUT', 'cms', '/data/db-activity', kel, { content: { docs: { a2: { row: 5, to: 'portal', from: 'payment', by: 'Kellie Stoll', at: '2026-11-02T10:00:00Z' }, a1: e1, a3: c.data.docs.a3, a4: { row: 7 } } }, sha: c.sha });
ok('the same entries with their keys in another order are not a change', r.statusCode === 200, { s: r.statusCode, b: J(r) });
r = await call('PUT', 'cms', '/data/db-activity', kel, { content: { docs: { ...c.data.docs, a9: { row: 9 } } }, sha: c.sha });
ok('a save from a stale copy gets 409 CONFLICT first, so the page re-reads and adds again', r.statusCode === 409, { s: r.statusCode, b: J(r) });
c = await cur();
ok('...and nothing refused was written: the log holds a1 to a4 as they were', Object.keys(c.data.docs).sort().join() === 'a1,a2,a3,a4' && c.data.docs.a1.to === 'payment');
r = await call('POST', 'cms', '/commit', kel, { message: 'x', files: [{ path: './data//db-activity.json', content: '{}' }] });
ok('/cms/commit can’t write the log, however the path is written', r.statusCode === 403 && J(r).error === 'LOG_APPEND_ONLY', { s: r.statusCode, b: J(r) });
put('Org/Cms:data/db-cycle-state.json', { docs: { r4: { state: 'payment' } } });
c = J(await call('GET', 'cms', '/data/db-cycle-state', kel));
r = await call('PUT', 'cms', '/data/db-cycle-state', kel, { content: { docs: {} }, sha: c.sha });
ok('other CMS files are unchanged: a whole rewrite is still allowed', r.statusCode === 200, { s: r.statusCode });
r = await call('PUT', 'cms', '/data/db-activity', vic, { content: { docs: {} } });
ok('a View account is still refused first, with VIEW_ONLY', r.statusCode === 403 && J(r).error === 'VIEW_ONLY');

/* ---------- who changed what (MISMO Media) ---------- */
put('Org/Media:data/episodes.json', { docs: { e1: { title: 'First' } } }, 'Update', 'Amy Moses');
put('Org/Media:data/episodes.json', { docs: { e1: { title: 'Second' } } }, 'Update', 'Kelly Bradshaw');
r = await call('GET', 'marketing-hq', '/history/episodes', vic);
const saves = r.statusCode === 200 ? J(r).saves : [];
ok('history lists each save with who made it (a View account can read it)', r.statusCode === 200 && saves.length === 2 && saves.some(s => s.by === 'Amy Moses') && saves.some(s => s.by === 'Kelly Bradshaw') && saves.every(s => /^[0-9a-f]{40}$/.test(s.at) && s.when), { s: r.statusCode, b: J(r) });
const amy = saves.find(s => s.by === 'Amy Moses');
r = await call('GET', 'marketing-hq', '/history/episodes', vic, null, { at: amy && amy.at });
ok('...and returns the file as it was after that save', r.statusCode === 200 && J(r).data.docs.e1.title === 'First', { s: r.statusCode, b: J(r) });
c = J(await call('GET', 'marketing-hq', '/data/episodes', kel));
r = await call('PUT', 'marketing-hq', '/data/episodes', kel, { content: J(await call('GET', 'marketing-hq', '/history/episodes', kel, null, { at: amy && amy.at })).data, sha: c.sha });
ok('putting it back is an ordinary save', r.statusCode === 200 && J(await call('GET', 'marketing-hq', '/data/episodes', kel)).data.docs.e1.title === 'First');
r = await call('GET', 'marketing-hq', '/history/episodes', vic, null, { at: 'not-a-sha' });
ok('a malformed version: 400 BAD_SHA', r.statusCode === 400 && J(r).error === 'BAD_SHA');
r = await call('GET', 'marketing-hq', '/history/private', kel);
ok('a members-only file has no history route: 403 NOT_ALLOWED', r.statusCode === 403 && J(r).error === 'NOT_ALLOWED', { s: r.statusCode, b: J(r) });
r = await call('GET', 'marketing-hq', '/history/../x', kel);
ok('a path that isn’t a data file is refused', r.statusCode >= 400 && r.statusCode < 500, r.statusCode);
r = await call('GET', 'cms', '/history/db-activity', kel);
ok('only a project with "history": true has it: 404 on the CMS', r.statusCode === 404, r.statusCode);
r = await call('PUT', 'marketing-hq', '/history/episodes', kel, {});
ok('history is read-only: 405 to anything but GET', r.statusCode === 405, r.statusCode);
r = await call('GET', 'marketing-hq', '/history/episodes', fal);
ok('someone without MISMO Media gets nothing', r.statusCode === 403 && J(r).error === 'NO_ACCESS', { s: r.statusCode, b: J(r) });

/* ---------- assessor scoping ---------- */
put('Org/AsFalcon:engagements/e1.json', { firm: 'falcon' }); put('Org/AsActualize:engagements/e1.json', { firm: 'actualize' });
put('Org/AsFalcon:secret/x.json', { no: 1 });
r = await call('GET', 'as-falcon', '/file/engagements/e1.json', fal);
ok('a Falcon assessor reads their own firm’s engagements', r.statusCode === 200, { s: r.statusCode, b: J(r) });
r = await call('GET', 'as-actualize', '/file/engagements/e1.json', fal);
ok('...but gets 403 on another firm’s project', r.statusCode === 403 && J(r).error === 'NO_ACCESS', { s: r.statusCode, b: J(r) });
r = await call('GET', 'cms', '/data/db-cycle-state', fal);
ok('...and 403 on the CMS', r.statusCode === 403 && J(r).error === 'NO_ACCESS', { s: r.statusCode, b: J(r) });
r = await call('GET', 'as-falcon', '/file/secret/x.json', fal);
ok('...and 403 PATH_NOT_READABLE outside engagements/ and findings/ in their own', r.statusCode === 403 && J(r).error === 'PATH_NOT_READABLE', { s: r.statusCode, b: J(r) });
r = await call('POST', 'as-actualize', '/commit', fal, { message: 'x', files: [{ path: 'findings/f.json', content: '{}' }] });
ok('...and can’t save to another firm', r.statusCode === 403, { s: r.statusCode, b: J(r) });

console.log(failed ? `${failed} FAILED` : 'ALL PASS'); process.exit(failed ? 1 : 0);

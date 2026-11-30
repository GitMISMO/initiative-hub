/* Bookmarks in the sign-in menu (Jonna, 28 Nov 2026), bundled with relay request 12. Run: node test-bookmarks.mjs
 * The harness is test-r13.mjs's. Was: relay request 13: the CMS activity log only grows, who-changed-what history, assessor scoping. Run: node test-r13.mjs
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

const kel = await login('kellie@example.org'), per = await login('perry@example.org');
ok('test sign-ins work', !!kel && !!per);
const getP = async tok => J(await call('GET', 'hub', '/auth/prefs', tok));
const putP = (tok, prefs) => call('PUT', 'hub', '/auth/prefs', tok, { prefs });
const PIN = { kind: 'tool', key: 'hub', id: 'tool:hub', title: 'Initiative Hub', page: '', href: '/initiative-hub/' };

let g = await getP(kel);
ok('nothing saved: no pins, bookmarks null', Array.isArray(g.prefs.pins) && g.prefs.pins.length === 0 && g.prefs.bookmarks === null && g.known === false, g);

let r = await putP(kel, { pins: [PIN] });
ok('pins alone still save as before', r.statusCode === 200 && J(r).saved === 1, J(r));

r = await putP(kel, { bookmarks: { same: false, items: [
  { kind: 'tool', key: 'meeting-trackers' },
  { kind: 'folder', id: 'cert', name: '  Certification   Tools ', open: false, items: [{ kind: 'tool', key: 'cms' }, { kind: 'tool', key: 'Leadership-HQ' }] },
  { kind: 'tool', key: 'cms' },                                   // already in the folder: dropped
  { kind: 'folder', id: 'x', name: 'Nested', items: [{ kind: 'folder', id: 'y', name: 'No', items: [] }, { kind: 'tool', key: 'team-hq' }] },
  { kind: 'page', key: 'something' },                             // unknown kind: dropped
  { kind: 'tool', key: '../etc' },                                // bad key: dropped
  { kind: 'folder', id: 'has spaces!', name: '', items: [] } ] } });
ok('bookmarks save', r.statusCode === 200 && J(r).bookmarks === 4 && J(r).saved === undefined, J(r));
g = await getP(kel);
const b = g.prefs.bookmarks;
ok('pins are kept when only bookmarks are saved', g.prefs.pins.length === 1 && g.prefs.pins[0].id === 'tool:hub', g.prefs.pins);
ok('bookmarks come back cleaned, in order', b && b.same === false && b.items.length === 4 && b.items[0].key === 'meeting-trackers' && b.items[1].kind === 'folder', b);
ok('folder name trimmed and spaces collapsed; open kept', b.items[1].name === 'Certification Tools' && b.items[1].open === false, b.items[1]);
ok('tool keys lowercased; a tool appears once', JSON.stringify(b.items[1].items) === JSON.stringify([{ kind: 'tool', key: 'cms' }, { kind: 'tool', key: 'leadership-hq' }]), b.items[1].items);
ok('no folders inside folders', b.items[2].kind === 'folder' && b.items[2].items.length === 1 && b.items[2].items[0].key === 'team-hq', b.items[2]);
ok('a folder with a bad id and no name gets an id and "Folder"', b.items[3].kind === 'folder' && b.items[3].name === 'Folder' && /^f\d+$/.test(b.items[3].id), b.items[3]);

r = await putP(kel, { pins: [PIN, Object.assign({}, PIN, { key: 'cms', id: 'tool:cms', title: 'CMS', href: '/cms/' })] });
g = await getP(kel);
ok('saving pins keeps the bookmarks', r.statusCode === 200 && g.prefs.pins.length === 2 && g.prefs.bookmarks && g.prefs.bookmarks.items.length === 4, g.prefs);

r = await putP(kel, { pins: [PIN], bookmarks: { same: true, items: [{ kind: 'tool', key: 'hub' }] } });
g = await getP(kel);
ok('both at once', r.statusCode === 200 && J(r).saved === 1 && J(r).bookmarks === 1 && g.prefs.bookmarks.same === true && g.prefs.pins.length === 1, J(r));

const many = Array.from({ length: 80 }, (_, i) => ({ kind: 'tool', key: 'tool-' + i }));
const folders = Array.from({ length: 25 }, (_, i) => ({ kind: 'folder', id: 'f' + i, name: 'F' + i, items: [] }));
r = await putP(kel, { bookmarks: { items: many.concat(folders) } });
g = await getP(kel);
ok('at most 60 tools and 20 folders', r.statusCode === 200 && g.prefs.bookmarks.items.filter(x => x.kind === 'tool').length === 60 && g.prefs.bookmarks.items.filter(x => x.kind === 'folder').length === 20, J(r));
ok('same is false unless it is true', g.prefs.bookmarks.same === false);

for (const [name, prefs] of [['neither', {}], ['bookmarks not an object', { bookmarks: 'x' }], ['bookmarks without items', { bookmarks: { same: true } }], ['pins not a list', { pins: 'x' }]]) {
  r = await putP(kel, prefs); ok('refused: ' + name, r.statusCode === 400 && J(r).error === 'BAD_PREFS', [r.statusCode, J(r)]);
}
g = await getP(per);
ok("someone else's prefs are their own", g.prefs.pins.length === 0 && g.prefs.bookmarks === null, g.prefs);

reset();
const va = J(await call('POST', 'hub', '/auth/view-as', per, { email: 'kellie@example.org' })).token;
ok('View as gets a token', !!va);
g = await getP(va);
ok('View as reads the viewed person\'s bookmarks', !!(g.prefs && g.prefs.bookmarks) && g.prefs.bookmarks.items.length === 80, g.prefs && g.prefs.bookmarks && g.prefs.bookmarks.items.length);
r = await putP(va, { bookmarks: { items: [] } });
ok('View as can\'t save', r.statusCode === 403 && J(r).error === 'VIEW_AS_READ_ONLY', J(r));

console.log(failed ? `\n${failed} FAILED` : '\nAll bookmark checks passed.');
process.exit(failed ? 1 : 0);

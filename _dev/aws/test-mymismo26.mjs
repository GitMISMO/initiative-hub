/* MyMISMO relay request 26: staff and contractors signed in to MyMISMO get their attendee sign-in without a code.
 * Run: node test-mymismo26.mjs. The same stand-in GitHub and mail flow as test-mymismo22.mjs.
 * Every person, address and registration number here is made up. */
import { pbkdf2Sync, createHmac, createHash } from 'node:crypto';
const ORIGIN = 'https://resources.example';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'mymismo-test-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail' });
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'c'); const repo = {};
const put = (key, data, message = 'seed', raw = false) => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message, raw }); };
const pb = pw => { const s = 'cc'.repeat(16); return `pbkdf2$1000$${s}$${pbkdf2Sync(pw, Buffer.from(s, 'hex'), 1000, 32, 'sha256').toString('hex')}`; };
const FEED = { repo: 'Org/SummitData', path: 'data/feed-mymismo-attendees.json' };
const ENTRY = { repo: 'Org/MyMismoData', origin: ORIGIN, writable: [], attendeeFeed: FEED, attendees: true };
const setProjects = entry => { put('Org/Config:projects.json', { mymismo: entry, 'summit-hq': { repo: 'Org/SummitData', origin: ORIGIN, writable: ['data/'] } }); __resetProjectsCache(); };
put('Org/Accounts:access.json', { people: {
  'staff@example.org': { name: 'Sky Staff', hash: pb('x'), platformAdmin: true, access: { mymismo: 'admin', 'summit-hq': 'admin' } },
  'boss@mba.org': { name: 'Bo Admin', hash: pb('x'), platformAdmin: true, access: {} },
  'mt@example.org': { name: 'Mo Tracker', hash: pb('x'), access: { 'meeting-trackers': 'staff' } },
  'fac2@example.org': { name: 'Flo Facilitator', hash: pb('x'), access: { mymismo: 'staff', 'summit-hq': 'staff' } },
  'fac@example.org': { name: 'Fay Facilitator', hash: pb('x'), access: { mymismo: 'staff', 'meeting-trackers': 'staff' } },
  'view@example.org': { name: 'Vic View', hash: pb('x'), access: { mymismo: 'view', 'summit-hq': 'view' } },
  'pat@mba.org': { name: 'Pat MBA', hash: pb('x'), access: { mymismo: 'staff', 'summit-hq': 'staff', 'meeting-trackers': 'staff' } },
  'none@example.org': { name: 'No App', hash: pb('x'), access: { 'summit-hq': 'admin' } },
  'jo@mismo.org': { name: 'Jo Staff', hash: pb('x'), platformAdmin: true, access: { mymismo: 'admin' } },
  'gone@example.org': { name: 'Gone', hash: pb('x'), expires: '2020-01-01', access: { mymismo: 'staff' } } } });
const LAST = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10), FIRST = new Date(Date.now() + 17 * 86400000).toISOString().slice(0, 10);
put('Org/SummitData:data/feed-mymismo-attendees.json', { updated: new Date().toISOString(), summits: {
  nola: { name: '2027 Winter Summit', first: FIRST, last: LAST, people: [
    { e: 'pat@lender.example', first: 'Pat', last: 'Lee', company: 'Lender Co', title: 'CTO', reg: ['1000001'] },
    { e: 'sam@bank.example', first: 'Sam', last: 'Roe', company: 'Bank Inc', title: 'VP Data', reg: ['1000002', 'bad'] },
    { e: 'jo@mba.org', first: 'Jo', last: 'Staff', company: 'MISMO', title: 'Director', reg: ['1000003'] },
    { e: 'fac@example.org', first: 'Fay', last: 'Facilitator', company: 'Fac Co', title: 'Chair', reg: ['1000004'] }] } } });
const mails = [];
const R = (status, j) => ({ status, ok: status < 300, headers: { get: () => null }, json: async () => j, text: async () => '' });
globalThis.fetch = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  if (url === 'https://flow.example/mail') { mails.push(JSON.parse(opts.body)); return R(202, {}); }
  const m = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)/);
  if (!m) return R(404, {});
  const key = m[1] + ':' + decodeURIComponent(m[2]), h = repo[key];
  if (method === 'GET') { const v = h && h[h.length - 1];
    if (!v) { const pre = key + '/', names = Object.keys(repo).filter(k => k.startsWith(pre) && !k.slice(pre.length).includes('/')).map(k => ({ name: k.slice(pre.length), type: 'file' })); return names.length ? R(200, names) : R(404, {}); } return R(200, { sha: v.sha, content: v.raw ? v.data : Buffer.from(JSON.stringify(v.data)).toString('base64') }); }
  if (method === 'PUT') { const body = JSON.parse(opts.body), cur = h && h[h.length - 1];
    if ((cur ? cur.sha : undefined) !== (body.sha || undefined)) return R(409, {});
    let data, raw = false; try { data = JSON.parse(Buffer.from(body.content, 'base64').toString()); } catch (e) { data = body.content; raw = true; }
    put(key, data, body.message, raw); return R(200, { content: { sha: repo[key].at(-1).sha } }); }
  return R(405, {});
};
const { handler, __resetProjectsCache, __resetGithubCache, __resetMyMismoLimits, __resetAccessCache } = await import('./index.mjs');
let failed = 0; const ok = (n, c, d) => { if (!c) failed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 400))); };
const J = r => JSON.parse(r.body);
const call = (m, path, { body, origin = ORIGIN, tok, rawBody } = {}) => { __resetGithubCache(); const [rp, qs] = path.split('?'); return handler({ rawPath: rp, rawQueryString: qs || '', queryStringParameters: qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined, requestContext: { http: { method: m, sourceIp: '203.0.113.1' } },
  headers: { ...(origin ? { origin } : {}), 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: rawBody !== undefined ? rawBody : body ? JSON.stringify(body) : undefined }); };
const file = (p, r = 'Org/MyMismoData') => { const h = repo[r + ':' + p]; return h ? h.at(-1).data : null; };
const checkins = () => { const docs = {}; for (const k of Object.keys(repo)) if (k.startsWith('Org/MyMismoData:scan/nola/checkins/')) Object.assign(docs, repo[k].at(-1).data.docs); return { docs }; };
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const staffTok = email => { const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), bd = b64u(JSON.stringify({ sub: email, name: 'X', iat: now, exp: now + 3600 }));
  return head + '.' + bd + '.' + b64u(createHmac('sha256', process.env.AUTH_SECRET).update(head + '.' + bd).digest()); };
const ST = staffTok('staff@example.org'), FA = staffTok('fac@example.org'), VI = staffTok('view@example.org'), NO = staffTok('none@example.org');

setProjects(ENTRY);

const sess = (tok, summit = 'nola', ip) => call('POST', '/mymismo/att/session', { tok, body: { summit } });
let r = await sess(staffTok('jo@mismo.org'));
ok('staff signed in with @mismo.org, registered with @mba.org: attendee sign-in with no code', r.statusCode === 200 && J(r).token && J(r).me && /Jo/.test(J(r).me.name || ''), [r.statusCode, r.body]);
const tok1 = J(r).token;
const me = await call('GET', '/mymismo/att/me?summit=nola', { tok: tok1 });
ok('that attendee sign-in works for My Profile', me.statusCode === 200, [me.statusCode, me.body]);
r = await sess(staffTok('jo@mismo.org'));
ok('signing in again is the same attendee', r.statusCode === 200 && J(r).me.id === J(me).me.id, [J(r).me, J(me).me]);
r = await sess(staffTok('fac@example.org'));
ok('a facilitator registered with the same address: attendee sign-in', r.statusCode === 200 && J(r).token, r.body);
r = await sess(ST);
ok('staff not registered for the summit: NOT_REGISTERED', r.statusCode === 404 && J(r).error === 'NOT_REGISTERED', r.body);
r = await sess(staffTok('nobody@example.org'));
ok('someone not in People & Access: refused', r.statusCode === 401, r.statusCode);
r = await sess(staffTok('gone@example.org'));
ok('someone whose access has ended: refused', r.statusCode === 401, r.statusCode);
r = await sess(undefined);
ok('no sign-in: refused', r.statusCode === 401, r.statusCode);
r = await sess(tok1);
ok('an attendee sign-in can’t make another one', r.statusCode === 401, r.statusCode);
r = await sess(staffTok('jo@mismo.org'), 'nope');
ok('a summit that isn’t in the feed: NOT_REGISTERED', r.statusCode === 404, r.statusCode);
r = await call('POST', '/mymismo/att/session', { tok: staffTok('jo@mismo.org'), body: { summit: 'nola' }, origin: 'https://evil.example' });
ok('only from MISMO’s own site', r.statusCode === 403, r.statusCode);
ok('no email is sent', mails.length === 0, mails.length);
console.log(failed ? failed + ' FAILED' : 'all passed'); process.exit(failed ? 1 : 0);

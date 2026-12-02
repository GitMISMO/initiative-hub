/* Touchpoint pictures for Member 360 (in relay request 12, Nov 28, 2026). Run: node test-r12-touchpic.mjs. A stand-in GitHub and mail
 * flow, as test-mymismo16.mjs. Every person, address and registration number here is made up. */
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
  /* Request 22 (Jonna, Dec 2, 2026): MISMO staff, who log touchpoints, are the platform administrators. */
  'staff@example.org': { name: 'Sky Staff', hash: pb('x'), platformAdmin: true, access: { mymismo: 'admin', 'summit-hq': 'admin' } },
  'fac@example.org': { name: 'Fay Facilitator', hash: pb('x'), access: { mymismo: 'staff', 'meeting-trackers': 'staff' } },
  'view@example.org': { name: 'Vic View', hash: pb('x'), access: { mymismo: 'view', 'summit-hq': 'view' } },
  'none@example.org': { name: 'No App', hash: pb('x'), access: { 'summit-hq': 'admin' } },
  'm360@example.org': { name: 'Mo Member', hash: pb('x'), access: { 'member-360': 'staff' } },
  'm360v@example.org': { name: 'Val Viewer', hash: pb('x'), access: { 'member-360': 'view' } },
  'staff2@example.org': { name: 'Sue Second', hash: pb('x'), platformAdmin: true, access: { mymismo: 'admin', 'summit-hq': 'admin' } } } });
const LAST = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10), FIRST = new Date(Date.now() + 17 * 86400000).toISOString().slice(0, 10);
put('Org/SummitData:data/feed-mymismo-attendees.json', { updated: new Date().toISOString(), summits: {
  nola: { name: '2027 Winter Summit', first: FIRST, last: LAST, people: [
    { e: 'pat@lender.example', first: 'Pat', last: 'Lee', company: 'Lender Co', title: 'CTO', reg: ['1000001'] },
    { e: 'sam@bank.example', first: 'Sam', last: 'Roe', company: 'Bank Inc', title: 'VP Data', reg: ['1000002', 'bad'] }] } } });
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
const { handler, __resetProjectsCache, __resetGithubCache, __resetMyMismoLimits } = await import('./index.mjs');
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
let r, d;

/* ---------- off until switched on ---------- */
setProjects(ENTRY); __resetMyMismoLimits();
r = await call('GET', '/mymismo/scan/me', { tok: ST });
const M3 = staffTok('m360@example.org'), MV = staffTok('m360v@example.org'), S2 = staffTok('staff2@example.org');
const JPG = 'data:image/jpeg;base64,' + Buffer.alloc(3000, 7).toString('base64');
setProjects({ ...ENTRY, scan: true, photos: true }); __resetMyMismoLimits();

/* ---------- a picture follows its touchpoint ---------- */
r = await call('POST', '/mymismo/scan/touchpic', { tok: ST, body: { summit: 'nola', id: 'n-444444', data: JPG } });
ok('a picture before its touchpoint waits (409)', r.statusCode === 409, r.statusCode);
r = await call('POST', '/mymismo/scan/notes', { tok: ST, body: { summit: 'nola', items: [{ id: 'n-444444', kind: 'touch', reg: '1000001', name: 'Pat Lee', company: 'Lender Co', note: 'Wants a renewal call', rate: 'Hot', at: Date.now() - 1000 }] } });
ok('touchpoint saved', r.statusCode === 200, J(r));
r = await call('POST', '/mymismo/scan/touchpic', { tok: FA, body: { summit: 'nola', id: 'n-444444', data: JPG } });
ok('facilitators can\'t send touchpoint pictures', r.statusCode === 403, r.statusCode);
r = await call('POST', '/mymismo/scan/touchpic', { tok: S2, body: { summit: 'nola', id: 'n-444444', data: JPG } });
ok('someone else\'s touchpoint can\'t get a picture', r.statusCode === 409, r.statusCode);
r = await call('POST', '/mymismo/scan/touchpic', { tok: ST, body: { summit: 'nola', id: 'n-444444', data: 'data:image/png;base64,AAAA' } });
ok('only a JPEG picture', r.statusCode === 400, r.statusCode);
r = await call('POST', '/mymismo/scan/touchpic', { tok: ST, rawBody: JSON.stringify({ summit: 'nola', id: 'n-444444', data: 'data:image/jpeg;base64,' + 'A'.repeat(800_000) }) });
ok('a picture over 700 KB is refused', r.statusCode === 413, r.statusCode);
r = await call('POST', '/mymismo/scan/touchpic', { tok: ST, body: { summit: 'nola', id: 'n-444444', data: JPG } });
ok('staff send the picture for their own touchpoint', r.statusCode === 200, J(r));
ok('picture kept in scan/<summit>/touchpics', (file('scan/nola/touchpics/n-444444.json') || {}).s === JPG);
ok('touchpoint marked pic: true', file('scan/nola/touchpoints.json').docs['n-444444'].pic === true, file('scan/nola/touchpoints.json'));
r = await call('POST', '/mymismo/scan/notes', { tok: ST, body: { summit: 'nola', items: [{ id: 'n-444444', kind: 'touch', reg: '1000001', name: 'Pat Lee', note: 'Wants a renewal call in January', rate: 'Hot' }] } });
ok('editing the touchpoint keeps its picture', file('scan/nola/touchpoints.json').docs['n-444444'].pic === true && /January/.test(file('scan/nola/touchpoints.json').docs['n-444444'].note));

/* ---------- Member 360 reads them ---------- */
r = await call('GET', '/mymismo/scan/touchpoints', { tok: M3 });
d = J(r);
ok('Member 360 staff read every summit\'s touchpoints', r.statusCode === 200 && d.items.length === 1 && d.items[0].summit === 'nola' && d.items[0].pic === true && d.items[0].byName === 'Sky Staff' && d.items[0].company === 'Lender Co', d);
r = await call('GET', '/mymismo/scan/touchpoints?summit=nola', { tok: M3 });
ok('one summit', r.statusCode === 200 && J(r).items.length === 1, J(r));
r = await call('GET', '/mymismo/scan/touchpic?summit=nola&id=n-444444', { tok: M3 });
ok('Member 360 opens the picture', r.statusCode === 200 && J(r).s === JPG, r.statusCode);
r = await call('GET', '/mymismo/scan/touchpoints', { tok: MV });
ok('Member 360 View can\'t read them', r.statusCode === 403, r.statusCode);
r = await call('GET', '/mymismo/scan/touchpoints', { tok: NO });
ok('no Member 360 access: 403', r.statusCode === 403, r.statusCode);
r = await call('GET', '/mymismo/scan/touchpoints', {});
ok('signed out: 401', r.statusCode === 401, r.statusCode);
r = await call('GET', '/mymismo/scan/touchpoints', { tok: M3, origin: 'https://evil.example' });
ok('other sites: 403', r.statusCode === 403, r.statusCode);
r = await call('POST', '/mymismo/scan/touchpoints', { tok: M3, body: {} });
ok('read only (405)', r.statusCode === 405, r.statusCode);
r = await call('POST', '/mymismo/scan/touchpic', { tok: M3, body: { summit: 'nola', id: 'n-444444', remove: true } });
ok('Member 360 can\'t change a picture', r.statusCode === 403, r.statusCode);
r = await call('GET', '/mymismo/scan/notes?summit=nola', { tok: M3 });
ok('Member 360 people don\'t get the scanning routes', r.statusCode === 403, r.statusCode);

/* ---------- removing ---------- */
r = await call('POST', '/mymismo/scan/touchpic', { tok: ST, body: { summit: 'nola', id: 'n-444444', remove: true } });
ok('remove the picture', r.statusCode === 200 && !file('scan/nola/touchpoints.json').docs['n-444444'].pic && file('scan/nola/touchpics/n-444444.json').s === '', file('scan/nola/touchpics/n-444444.json'));
r = await call('GET', '/mymismo/scan/touchpic?summit=nola&id=n-444444', { tok: M3 });
ok('a removed picture is gone (404)', r.statusCode === 404, r.statusCode);
await call('POST', '/mymismo/scan/touchpic', { tok: ST, body: { summit: 'nola', id: 'n-444444', data: JPG } });
r = await call('POST', '/mymismo/scan/notes', { tok: ST, body: { summit: 'nola', items: [{ id: 'n-444444', kind: 'touch', deleted: true }] } });
ok('deleting the touchpoint blanks its picture', r.statusCode === 200 && !file('scan/nola/touchpoints.json').docs['n-444444'] && file('scan/nola/touchpics/n-444444.json').s === '', file('scan/nola/touchpics/n-444444.json'));
r = await call('GET', '/mymismo/scan/touchpoints', { tok: M3 });
ok('and it is off Member 360\'s list', r.statusCode === 200 && J(r).items.length === 0, J(r));

console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);

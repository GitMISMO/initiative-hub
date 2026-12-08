/* MyMISMO relay request 27: one phone with an unusable push key doesn't stop an alert for everyone.
 * Run: node test-mymismo27.mjs. The same stand-in GitHub and mail flow as test-mymismo22.mjs.
 * Every person, address and registration number here is made up. */
import { pbkdf2Sync, createHmac, createHash, createECDH } from 'node:crypto';
const ORIGIN = 'https://resources.example';
import { createECDH as ce } from 'node:crypto';
{ const vk = ce('prime256v1'); vk.generateKeys(); const u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); process.env.MYMISMO_VAPID_PUBLIC = u(vk.getPublicKey()); process.env.MYMISMO_VAPID_PRIVATE = u(vk.getPrivateKey()); }
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'mymismo-test-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail' });
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'c'); const repo = {};
const put = (key, data, message = 'seed', raw = false) => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message, raw }); };
const pb = pw => { const s = 'cc'.repeat(16); return `pbkdf2$1000$${s}$${pbkdf2Sync(pw, Buffer.from(s, 'hex'), 1000, 32, 'sha256').toString('hex')}`; };
const FEED = { repo: 'Org/SummitData', path: 'data/feed-mymismo-attendees.json' };
const ENTRY = { repo: 'Org/MyMismoData', origin: ORIGIN, writable: [], attendeeFeed: FEED, attendees: true, push: true, alertSenders: ['jo@mismo.org'] };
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
const mails = [], pushed = [];
const R = (status, j) => ({ status, ok: status < 300, headers: { get: () => null }, json: async () => j, text: async () => '' });
globalThis.fetch = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  if (url === 'https://flow.example/mail') { mails.push(JSON.parse(opts.body)); return R(202, {}); }
  if (String(url).startsWith('https://fcm.googleapis.com/')) { pushed.push(url); return R(201, {}); }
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

setProjects(ENTRY);

const u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const goodKey = () => { const e = createECDH('prime256v1'); e.generateKeys(); return u(e.getPublicKey()); };
const badKey = u(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]));   /* 65 bytes, the right shape, not on the curve */
const auth = u(Buffer.alloc(16, 3));
const sub = (ep, key) => call('POST', '/mymismo/push/subscribe', { body: { summit: 'nola', sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + ep, keys: { p256dh: key, auth } } } });
let r = await sub('good1', goodKey()); ok('a phone turns alerts on', r.statusCode === 200, r.body);
r = await sub('bad', badKey); ok('a phone with an unusable key is accepted (its shape is right)', r.statusCode === 200, r.body);
r = await sub('good2', goodKey());
r = await call('POST', '/mymismo/push/send', { tok: staffTok('jo@mismo.org'), body: { summit: 'nola', title: 'Room change', body: 'Moved to Salon C.', session: '' } });
ok('the alert still goes out (no error for everyone)', r.statusCode === 200, [r.statusCode, String(r.body).slice(0, 300)]);
ok('both good phones get it', J(r).sent === 2 && pushed.filter(x => /good/.test(x)).length === 2, [J(r), pushed]);
ok('the unusable phone is counted as failed and dropped', J(r).failed === 1 && !Object.keys(file('push/subs.json').docs).some(k => JSON.stringify(file('push/subs.json').docs[k]).includes('/bad')), [J(r), file('push/subs.json')]);
console.log(failed ? failed + ' FAILED' : 'all passed'); process.exit(failed ? 1 : 0);

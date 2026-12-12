/* MyMISMO: survey alerts read back (relay request 33, CN-471) and page errors (relay request 34, CN-488). Run: node test-mymismo33.mjs. A stand-in GitHub and mail flow, as test-huddle.mjs.
 * Every person and address here is made up. */
import { pbkdf2Sync, createECDH, randomBytes, createHmac, createDecipheriv, createPublicKey, verify as cryptoVerify } from 'node:crypto';
const ORIGIN = 'https://resources.example';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'mymismo-test-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail' });
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'c'); const repo = {};
const put = (key, data, message = 'seed') => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message }); };
const pb = pw => { const s = 'cc'.repeat(16); return `pbkdf2$1000$${s}$${pbkdf2Sync(pw, Buffer.from(s, 'hex'), 1000, 32, 'sha256').toString('hex')}`; };
const FEED = { repo: 'Org/SummitData', path: 'data/feed-mymismo-attendees.json' };
const ENTRY = { repo: 'Org/MyMismoData', origin: ORIGIN, writable: [], attendeeFeed: FEED };
const setProjects = entry => { put('Org/Config:projects.json', { mymismo: entry, 'summit-hq': { repo: 'Org/SummitData', origin: ORIGIN, writable: ['data/'] }, huddle: { repo: 'Org/Polls', origin: ORIGIN, writable: ['data/'], attendees: true, attendeeFeed: FEED } }); __resetProjectsCache(); };
put('Org/Accounts:access.json', { people: { 'jc@example.org': { name: 'Jonna C', hash: pb('jonna-pass-123456789'), access: { 'mymismo': 'admin', 'summit-hq': 'admin' }, group: 'staff' } } });
const LAST = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10), FIRST = new Date(Date.now() + 17 * 86400000).toISOString().slice(0, 10);
put('Org/SummitData:data/feed-mymismo-attendees.json', { updated: new Date().toISOString(), summits: {
  nola: { name: '2027 Winter Summit', first: FIRST, last: LAST, people: [
    { e: 'pat@lender.example', first: 'Pat', last: 'Lee', company: 'Lender Co', title: 'CTO' },
    { e: 'Sam@Bank.Example', first: 'Sam', last: 'Roe', company: 'Bank Inc', title: 'VP Data' },
    { e: 'alex@vendor.example', first: 'Alex', last: 'Kim', company: 'Vendor LLC', title: 'Engineer' },
    { e: 'not-an-email', first: 'Bad', last: 'Row' }] },
  old: { name: '2025 Fall Summit', first: '2025-09-15', last: '2025-09-18', people: [{ e: 'pat@lender.example', first: 'Pat', last: 'Lee' }] } } });
const mails = [], pushes = [];
const R = (status, j) => ({ status, ok: status < 300, headers: { get: () => null }, json: async () => j, text: async () => '' });
globalThis.fetch = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  if (String(url).startsWith('https://fcm.googleapis.com/') || String(url).startsWith('https://web.push.apple.com/')) { pushes.push({ url, opts }); return R(String(url).includes('/gone') ? 410 : 201, {}); }
  if (url === 'https://flow.example/mail') { mails.push(JSON.parse(opts.body)); return R(202, {}); }
  const m = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)/);
  if (!m) return R(404, {});
  const key = m[1] + ':' + decodeURIComponent(m[2]), h = repo[key];
  if (method === 'GET') { const v = h && h[h.length - 1]; if (!v) return R(404, {}); return R(200, { sha: v.sha, content: Buffer.from(JSON.stringify(v.data)).toString('base64') }); }
  if (method === 'PUT') { const body = JSON.parse(opts.body), cur = h && h[h.length - 1];
    if ((cur ? cur.sha : undefined) !== (body.sha || undefined)) return R(409, {});
    put(key, JSON.parse(Buffer.from(body.content, 'base64').toString()), body.message); return R(200, { content: { sha: repo[key].at(-1).sha } }); }
  return R(405, {});
};
/* the function's VAPID key pair (made up for the test) */
const vk = createECDH('prime256v1'); vk.generateKeys();
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
process.env.MYMISMO_VAPID_PUBLIC = b64u(vk.getPublicKey()); process.env.MYMISMO_VAPID_PRIVATE = b64u(vk.getPrivateKey());
const { handler, __resetProjectsCache, __resetGithubCache, __resetMyMismoLimits, __resetMyMismo14, mm14encrypt, mm20key, mm20due, __mm20Remind, __mm29Remind, __mm32SurveyPush, mm32due, mm34clean } = await import('./index.mjs');
let failed = 0; const ok = (n, c, d) => { if (!c) failed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 400))); };
const J = r => JSON.parse(r.body);
const call = (m, path, { body, origin = ORIGIN, ip = '203.0.113.1', tok } = {}) => { __resetGithubCache(); const [rp, qs] = path.split('?'); return handler({ rawPath: rp, rawQueryString: qs || '', queryStringParameters: qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined, requestContext: { http: { method: m, sourceIp: ip } },
  headers: { ...(origin ? { origin } : {}), 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); };
const file = p => { const h = repo['Org/MyMismoData:' + p]; return h ? h.at(-1).data : null; };
const ago = () => Date.now() - 9000;
const codeFor = email => { const mm = mails.filter(x => x.to === email).at(-1); return mm && (mm.subject.match(/^(\d{6}) /) || [])[1]; };
async function signIn(email, ip = '203.0.113.9') {
  await call('POST', '/mymismo/att/code', { body: { email, summit: 'nola', startedAt: ago() }, ip });
  const r = await call('POST', '/mymismo/att/verify', { body: { email, summit: 'nola', code: codeFor(email.toLowerCase()) }, ip });
  return J(r);
}
let r, d;
const phone = () => { const e = createECDH('prime256v1'); e.generateKeys(); return { e, auth: randomBytes(16) }; };
const subOf = (p, endpoint) => ({ endpoint, keys: { p256dh: b64u(p.e.getPublicKey()), auth: b64u(p.auth) } });
const H = (k, d) => createHmac('sha256', k).update(d).digest();
function decrypt(buf, p) {   /* the phone's side of RFC 8291 */
  const salt = buf.subarray(0, 16), idlen = buf[20], asPub = buf.subarray(21, 21 + idlen), ct = buf.subarray(21 + idlen);
  const ua = p.e.getPublicKey(), shared = p.e.computeSecret(asPub);
  const ikm = H(H(p.auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub, Buffer.from([1])]));
  const prk = H(salt, ikm);
  const cek = H(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = H(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const dc = createDecipheriv('aes-128-gcm', cek, nonce); dc.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([dc.update(ct.subarray(0, ct.length - 16)), dc.final()]);
  return pt[pt.length - 1] === 2 ? pt.subarray(0, pt.length - 1).toString() : null;
}
const staffTok = (email, iatAgo = 0) => { const now = Math.floor(Date.now() / 1000) - iatAgo;
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), bd = b64u(JSON.stringify({ sub: email, name: 'X', iat: now, exp: now + 3600 }));
  return head + '.' + bd + '.' + b64u(createHmac('sha256', process.env.AUTH_SECRET).update(head + '.' + bd).digest()); };
put('Org/Accounts:access.json', { people: { 'jc@example.org': { name: 'Jonna C', hash: pb('jonna-pass-123456789'), access: { 'summit-hq': 'admin' }, group: 'staff' }, 'kb@example.org': { name: 'Kelly B', hash: pb('kelly-pass-123456789'), access: { 'summit-hq': 'editor' }, group: 'staff' } } });
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['JC@example.org'] }); __resetMyMismoLimits();
const A = phone(), B = phone(), C = phone(), D = phone();
const subs = () => file('push/subs.json').docs, one = ep => Object.values(subs()).find(s => s.endpoint === ep);
const EA = 'https://fcm.googleapis.com/fcm/send/aaa', EB = 'https://web.push.apple.com/QBbb', EC = 'https://fcm.googleapis.com/fcm/send/ccc', ED = 'https://fcm.googleapis.com/fcm/send/gone';
const T0 = Date.now() + 5 * 864e5, MIN = 60000;   /* a session five days from now */
const S1 = { id: 'tue-0900-data', at: T0, t: 'Data Standards in Practice', room: 'Napoleon Ballroom' }, S2 = { id: 'gsx:keynote', at: T0 + 60 * MIN, t: 'Opening Keynote' };


const sTok = (email) => { const now = Math.floor(Date.now() / 1000);
  const hd = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), bd = b64u(JSON.stringify({ sub: email, name: 'X', iat: now, exp: now + 3600 }));
  return hd + '.' + bd + '.' + b64u(createHmac('sha256', process.env.AUTH_SECRET).update(hd + '.' + bd).digest()); };
put('Org/Accounts:access.json', { people: { 'jc@example.org': { name: 'Jonna C', hash: pb('jonna-pass-123456789'), access: { mymismo: 'admin' }, group: 'staff' }, 'kb@example.org': { name: 'Kelly B', hash: pb('kelly-pass-123456789'), access: { mymismo: 'staff' }, group: 'staff' } } });
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'] }); __resetMyMismoLimits();
/* request 33: survey-sent read back */
r = await call('GET', '/mymismo/push/survey-sent', { tok: sTok('jc@example.org') }); ok('nothing sent yet: an empty list', r.statusCode === 200 && JSON.stringify(J(r).summits) === '{}', r.body);
put('Org/MyMismoData:push/survey-sent.json', { sent: { 'nola:sessions': { at: Date.parse('2027-01-13T22:00:00Z'), sig: 'v1', sent: 212, failed: 3 }, 'bad id!:sessions': { at: 1 } } });
r = await call('GET', '/mymismo/push/survey-sent', { tok: sTok('jc@example.org') }); d = J(r);
ok('an alert sender reads when and to how many phones', d.summits.nola.sessions.count === 212 && d.summits.nola.sessions.failed === 3 && d.summits.nola.sessions.at === '2027-01-13T22:00:00.000Z' && Object.keys(d.summits).length === 1, d);
r = await call('GET', '/mymismo/push/survey-sent', { tok: sTok('kb@example.org') }); ok('staff not on alertSenders: refused', r.statusCode === 403);
r = await call('GET', '/mymismo/push/survey-sent'); ok('no sign-in: refused', r.statusCode === 403);
r = await call('GET', '/mymismo/push/survey-sent', { tok: sTok('jc@example.org'), origin: 'https://evil.example' }); ok('another site: refused', r.statusCode === 403);
r = await call('POST', '/mymismo/push/survey-sent', { tok: sTok('jc@example.org') }); ok('read only', r.statusCode === 405);
setProjects({ ...ENTRY, attendees: true, push: false, alertSenders: ['jc@example.org'] });
r = await call('GET', '/mymismo/push/survey-sent', { tok: sTok('jc@example.org') }); ok('push off: not found', r.statusCode === 404);
/* request 34: page errors */
setProjects({ ...ENTRY, attendees: true, push: true }); __resetMyMismoLimits();
const c = mm34clean({ page: 'agenda', msg: 'x is undefined for pat@lender.example ref 1234567890', src: 'https://resources.mismo.org/mymismo/app.js?v=9#a', line: '120', col: 4 });
ok('no email or long number is kept, and the address loses its query', c && !/pat@|1234567890/.test(c.msg) && c.src === 'https://resources.mismo.org/mymismo/app.js' && c.line === 120, c);
ok('an empty message is refused', mm34clean({ page: 'x' }) === null);
const E = { page: 'agenda', msg: 'Cannot read properties of undefined', src: 'https://resources.mismo.org/mymismo/', line: 5512, col: 9, ver: '20261212-1' };
r = await call('POST', '/mymismo/errors', { body: E }); ok('an error is saved', r.statusCode === 200 && file('health/errors.json').errors.length === 1, r.body);
const saves = repo['Org/MyMismoData:health/errors.json'].length;
for (let i = 0; i < 5; i++) await call('POST', '/mymismo/errors', { body: E, ip: '198.51.100.' + i });
ok('the same error from 5 more phones is not saved again within the hour', repo['Org/MyMismoData:health/errors.json'].length === saves);
r = await call('POST', '/mymismo/errors', { body: { ...E, msg: 'Another problem' } }); ok('a different error gets its own row', file('health/errors.json').errors.length === 2);
const row = file('health/errors.json').errors.find(x => x.msg === E.msg);
ok('a row keeps page, message, where, version, first, last and count only', row && row.count === 1 && row.ver === '20261212-1' && row.first && row.last && !('ip' in row) && !('ua' in row), row);
r = await call('POST', '/mymismo/errors', { body: E, origin: 'https://evil.example' }); ok('from another site: refused', r.statusCode === 403);
r = await call('GET', '/mymismo/errors'); ok('send only', r.statusCode === 405);
__resetMyMismoLimits(); let last;
for (let i = 0; i < 31; i++) last = await call('POST', '/mymismo/errors', { body: { ...E, msg: 'Burst ' + i }, ip: '192.0.2.9' });
ok('at most 30 an hour from one address', last.statusCode === 429);
setProjects({ ...ENTRY, attendees: true, push: true, pageErrors: false });
r = await call('POST', '/mymismo/errors', { body: { ...E, msg: 'off' } }); ok('"pageErrors": false turns it off', r.statusCode === 404);
console.log(failed ? failed + ' FAILED' : 'All passed'); if (failed) process.exit(1);

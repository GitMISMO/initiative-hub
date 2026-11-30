/* MyMISMO: Workgroup Meeting Reminders (relay request 20). Run: node test-mymismo20.mjs. A stand-in GitHub and mail flow, as test-huddle.mjs.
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
const { handler, __resetProjectsCache, __resetGithubCache, __resetMyMismoLimits, __resetMyMismo14, mm14encrypt, mm20key, mm20due, __mm20Remind } = await import('./index.mjs');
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


const SCHED = { updated: '2026-11-28T00:00:00Z', groups: [
  { name: 'Architecture Workgroup', cadence: '2nd & 4th Thursday', time: '2–3pm ET', cancelled: ['2026-12-24'] },
  { name: 'Title & Closing COP', cadence: 'Every Thursday', time: '2–3pm ET' },
  { name: 'AI Governance Forum', cadence: 'Kickoff: Thursday, Dec 10, 2026', time: '2–3pm ET' },
  { name: 'Paused Group', cadence: 'On hold', time: '2–3pm ET' },
  { name: 'Morning DWG', cadence: '2nd Thursday', time: '10–11am ET' }] };
let schedHits = 0;
const ghFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => String(url).startsWith('https://resources.mismo.org/meeting-trackers/') ? (schedHits++, R(200, SCHED)) : ghFetch(url, opts);
const ET = (iso, hh, mm) => Date.parse(iso + 'T' + String(hh + 5).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ':00Z');   /* December is UTC-5 */

/* ---------- the group key and the meeting rules match the app ---------- */
ok('group keys are the app\'s keys', mm20key('AI Governance Forum') === 'wgai-governance-forum' && mm20key('Title & Closing COP') === 'wgtitle-and-closing-cop' && mm20key('Housing Counseling Development Workgroup') === 'wghousing-counseling-dwg', [mm20key('Title & Closing COP'), mm20key('Housing Counseling Development Workgroup')]);
let due = mm20due(SCHED.groups, ET('2026-12-10', 13, 47));
ok('13 minutes before: the 2nd-Thursday, every-Thursday and kickoff groups are due', due.map(d => d.key).sort().join() === 'wgai-governance-forum,wgarchitecture-workgroup,wgtitle-and-closing-cop' && due[0].left === 13, due);
ok('...not the group on hold, not the 10am group', !due.some(d => /paused|morning/.test(d.key)));
ok('20 minutes before: nothing yet', mm20due(SCHED.groups, ET('2026-12-10', 13, 40)).length === 0);
ok('at the start time: nothing (too late for a heads-up)', mm20due(SCHED.groups, ET('2026-12-10', 14, 0)).length === 0);
ok('3rd Thursday: only the every-Thursday group', mm20due(SCHED.groups, ET('2026-12-17', 13, 50)).map(d => d.key).join() === 'wgtitle-and-closing-cop');
ok('a cancelled meeting (Dec 24): no reminder for it', !mm20due(SCHED.groups, ET('2026-12-24', 13, 50)).some(d => d.key === 'wgarchitecture-workgroup'));
ok('a Wednesday: nothing', mm20due(SCHED.groups, ET('2026-12-09', 13, 50)).length === 0);

/* ---------- phones turn reminders on with the groups they follow ---------- */
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'] }); __resetMyMismoLimits();
r = await call('POST', '/mymismo/push/subscribe', { body: { news: true, sub: subOf(A, EA) } });
r = await call('POST', '/mymismo/push/subscribe', { body: { wg: ['wgarchitecture-workgroup', 'wgai-governance-forum'], sub: subOf(A, EA) } });
ok('A turns reminders on: its groups kept, MISMO news kept', r.statusCode === 200 && one(EA).news === true && one(EA).wg.join() === 'wgarchitecture-workgroup,wgai-governance-forum', one(EA));
r = await call('POST', '/mymismo/push/subscribe', { body: { wg: ['wgtitle-and-closing-cop'], sub: subOf(B, EB) } });
ok('B: reminders only (no summit, no news) is allowed', r.statusCode === 200 && one(EB).wg.join() === 'wgtitle-and-closing-cop' && one(EB).news === false);
r = await call('POST', '/mymismo/push/subscribe', { body: { wg: [], sub: subOf(C, EC) } });
ok('C: reminders on but following nothing yet', r.statusCode === 200 && Array.isArray(one(EC).wg) && one(EC).wg.length === 0);
r = await call('POST', '/mymismo/push/subscribe', { body: { wg: ['not a key'], sub: subOf(phone(), 'https://fcm.googleapis.com/fcm/send/zzz') } });
ok('a bad group key: refused', r.statusCode === 400);
r = await call('POST', '/mymismo/push/subscribe', { body: { wg: Array.from({ length: 81 }, (_, i) => 'wgg' + i), sub: subOf(phone(), 'https://fcm.googleapis.com/fcm/send/zzz') } });
ok('more than 80 groups: refused', r.statusCode === 400);
r = await call('POST', '/mymismo/push/subscribe', { body: { news: true, sub: subOf(A, EA) } });
ok('turning on MISMO news again keeps A\'s reminders', one(EA).wg.length === 2);
r = await call('GET', '/mymismo/push/ready'); ok('/push/ready says reminders are off until wgRemind is set', J(r).wgRemind === false, J(r));

/* ---------- the 5-minute job ---------- */
let before = pushes.length;
d = await __mm20Remind(ET('2026-12-10', 13, 47));
ok('switched off (no wgRemind): nothing read, nothing sent', d.skipped === 'off' && pushes.length === before && schedHits === 0, d);
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'], wgRemind: true });
r = await call('GET', '/mymismo/push/ready'); ok('/push/ready: wgRemind true', J(r).wgRemind === true);
d = await __mm20Remind(ET('2026-12-10', 13, 30));
ok('30 minutes before: reads the schedule, sends nothing', d.ok && d.due === 0 && pushes.length === before && schedHits === 1, d);
d = await __mm20Remind(ET('2026-12-10', 13, 47));
const got = pushes.slice(before);
ok('13 minutes before: A gets two (Architecture, AI Governance), B gets one (Title & Closing), C none', d.sent === 3 && got.filter(x => x.url === EA).length === 2 && got.filter(x => x.url === EB).length === 1 && !got.some(x => x.url === EC), d);
const mB = JSON.parse(decrypt(Buffer.from(got.find(x => x.url === EB).opts.body), B));
ok('...the words and where it opens', mB.title === 'Title & Closing COP starts in 13 minutes' && mB.body === '2–3pm ET. Tap to see the group and join.' && mB.url === '/mymismo/?page=dash&wg=wgtitle-and-closing-cop', mB);
before = pushes.length;
d = await __mm20Remind(ET('2026-12-10', 13, 52));
ok('5 minutes later: each meeting is sent once', d.sent === 0 && pushes.length === before, d);
ok('the sent record names no person', !/@|endpoint|fcm|apple/.test(JSON.stringify(file('push/wg-sent.json'))));
before = pushes.length;
d = await __mm20Remind(ET('2026-12-24', 13, 47));
ok('a cancelled meeting: A gets nothing for Architecture; B still gets Title & Closing', pushes.slice(before).every(x => x.url === EB) && d.sent === 1, d);

/* ---------- turning reminders off keeps the rest ---------- */
await call('POST', '/mymismo/push/unsubscribe', { body: { endpoint: EA, what: 'wg' } });
ok('A turns reminders off: MISMO news stays', one(EA) && one(EA).news === true && !('wg' in one(EA)));
await call('POST', '/mymismo/push/unsubscribe', { body: { endpoint: EB, what: 'wg' } });
ok('B (reminders only) turns them off: the phone is gone', !one(EB));

console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);

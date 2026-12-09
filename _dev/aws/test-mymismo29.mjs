/* MyMISMO: Session Reminders (relay request 29). Run: node test-mymismo29.mjs. A stand-in GitHub and mail flow, as test-huddle.mjs.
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
const { handler, __resetProjectsCache, __resetGithubCache, __resetMyMismoLimits, __resetMyMismo14, mm14encrypt, mm20key, mm20due, __mm20Remind, __mm29Remind } = await import('./index.mjs');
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
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'] }); __resetMyMismoLimits();
r = await call('GET', '/mymismo/push/ready'); ok('/push/ready says session reminders are off until sesRemind is set', J(r).sesRemind === false, J(r));
/* ---------- phones turn Session Reminders on with their starred sessions ---------- */
r = await call('POST', '/mymismo/push/subscribe', { body: { summit: 'nola', news: true, sub: subOf(A, EA) } });
r = await call('POST', '/mymismo/push/subscribe', { body: { ses: [S1, S2], sub: subOf(A, EA) } });
ok('a phone saves its starred sessions', r.statusCode === 200 && one(EA).ses.length === 2 && one(EA).ses[0].room === 'Napoleon Ballroom', [r.statusCode, J(r)]);
ok('...keeping its Summit Alerts and MISMO News', one(EA).summit === 'nola' && one(EA).news === true, one(EA));
r = await call('POST', '/mymismo/push/subscribe', { body: { ses: [S1], sub: subOf(B, EB) } });
ok('Session Reminders alone is enough to sign a phone up', r.statusCode === 200 && one(EB).ses.length === 1 && !one(EB).summit && one(EB).news === false, one(EB));
r = await call('POST', '/mymismo/push/subscribe', { body: { ses: [], sub: subOf(C, EC) } });
ok('on with nothing starred yet: saved (empty list)', r.statusCode === 200 && Array.isArray(one(EC).ses) && one(EC).ses.length === 0);
r = await call('POST', '/mymismo/push/subscribe', { body: { ses: [S1], sub: subOf(D, ED) } });
for (const [name, bad] of [['a bad id', [{ ...S1, id: 'no spaces allowed' }]], ['no title', [{ ...S1, t: '' }]], ['a time far in the past', [{ ...S1, at: Date.now() - 10 * 864e5 }]], ['a time that isn\'t a number', [{ ...S1, at: 'soon' }]], ['the same session twice', [S1, S1]], ['61 sessions', Array.from({ length: 61 }, (_, i) => ({ ...S1, id: 's' + i }))], ['not a list', { a: 1 }]]) {
  r = await call('POST', '/mymismo/push/subscribe', { body: { ses: bad, sub: subOf(phone(), 'https://fcm.googleapis.com/fcm/send/zzz') } });
  ok('refused: ' + name, r.statusCode === 400, r.statusCode);
}
r = await call('POST', '/mymismo/push/subscribe', { body: { summit: 'nola', sub: subOf(A, EA) } });
ok('turning on another switch keeps the starred sessions', one(EA).ses && one(EA).ses.length === 2, one(EA));
r = await call('POST', '/mymismo/push/subscribe', { body: { ses: [S2], sub: subOf(A, EA) } });
ok('starring again replaces the list (S1 unstarred)', one(EA).ses.length === 1 && one(EA).ses[0].id === 'gsx:keynote');
r = await call('POST', '/mymismo/push/subscribe', { body: { ses: [S1, S2], sub: subOf(A, EA) } });
/* ---------- the 5-minute run ---------- */
let before = pushes.length;
d = await __mm29Remind(T0 - 8 * MIN); ok('switched off (no sesRemind): nothing sent', d.skipped === 'off' && pushes.length === before, d);
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'], sesRemind: true });
r = await call('GET', '/mymismo/push/ready'); ok('/push/ready: sesRemind true', J(r).sesRemind === true);
d = await __mm29Remind(T0 - 20 * MIN); ok('20 minutes before: nothing yet', d.due === 0 && pushes.length === before, d);
d = await __mm29Remind(T0 - 8 * MIN);
const got = pushes.slice(before);
ok('8 minutes before: sent to the 3 phones that starred it (one is gone)', d.due === 3 && got.length === 3 && d.sent === 2 && d.failed === 1, d);
ok('...not to the phone with nothing starred', !got.some(x => x.url === EC));
const msgA = JSON.parse(decrypt(Buffer.from(got.find(x => x.url === EA).opts.body), A));
ok('the reminder reads "<title> starts in 8 minutes", with the room, and opens the session', msgA.title === 'Data Standards in Practice starts in 8 minutes' && msgA.body === 'Napoleon Ballroom. Tap to see the session.' && msgA.kind === 'session' && msgA.url === '/mymismo/?page=agenda&ses=tue-0900-data', msgA);
ok('a phone that\'s gone is removed from the list', !one(ED));
before = pushes.length; d = await __mm29Remind(T0 - 3 * MIN); ok('5 minutes later: not sent again', d.sent === 0 && pushes.length === before, d);
ok('the sent record names no person or phone address', file('push/ses-sent.json') && !/@|endpoint|fcm|apple|Napoleon|Data Standards/.test(JSON.stringify(file('push/ses-sent.json'))), file('push/ses-sent.json'));
before = pushes.length; d = await __mm29Remind(T0 + 52 * MIN);
ok('the next starred session gets its own reminder, only to the phone that starred it', d.sent === 1 && pushes.length === before + 1 && pushes.at(-1).url === EA, d);
/* ---------- turning it off ---------- */
r = await call('POST', '/mymismo/push/unsubscribe', { body: { endpoint: EA, what: 'ses' } });
ok('turning off Session Reminders keeps the phone\'s other switches', r.statusCode === 200 && one(EA) && !one(EA).ses && one(EA).summit === 'nola' && one(EA).news === true, one(EA));
r = await call('POST', '/mymismo/push/unsubscribe', { body: { endpoint: EB, what: 'ses' } });
ok('a phone with only Session Reminders is removed when it turns them off', !one(EB));
/* ---------- the 5-minute event runs both ---------- */
const ev = await handler({ mymismoWgRemind: true });
ok('the {"mymismoWgRemind": true} run does workgroups and sessions', ev && 'ses' in ev && ev.ses.ok === true, ev);
r = await call('POST', '/mymismo/push/subscribe', { body: { wg: ['wgarchitecture-workgroup'], sub: subOf(C, EC) } });
ok('request 20 unchanged: a workgroup sign-up keeps the (empty) session list', r.statusCode === 200 && one(EC).wg.length === 1 && Array.isArray(one(EC).ses));
/* ---------- part 2: starred-session counts ---------- */
put('Org/Accounts:access.json', { people: { 'jc@example.org': { name: 'Jonna C', hash: pb('jonna-pass-123456789'), access: { mymismo: 'admin', 'summit-hq': 'admin' }, group: 'staff' }, 'kb@example.org': { name: 'Kelly B', hash: pb('kelly-pass-123456789'), access: { 'summit-hq': 'editor' }, group: 'staff' } } });
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'], sesRemind: true, scan: true }); __resetMyMismoLimits();
const dev = n => ('phone-' + n).padEnd(20, 'x');
r = await call('POST', '/mymismo/stars', { body: { summit: 'nola', device: dev(1), ids: ['a', 'b'] } });
ok('stars: off until the survey switch is on (404)', r.statusCode === 404, r.statusCode);
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'], sesRemind: true, scan: true, survey: true }); __resetMyMismoLimits();
r = await call('POST', '/mymismo/stars', { body: { summit: 'nola', device: dev(1), ids: ['tue-0900-data', 'gsx:keynote'] } });
ok('stars: a phone sends its starred sessions, no sign-in', r.statusCode === 200, [r.statusCode, r.body]);
await call('POST', '/mymismo/stars', { body: { summit: 'nola', device: dev(2), ids: ['tue-0900-data'] } });
await call('POST', '/mymismo/stars', { body: { summit: 'nola', device: dev(3), ids: ['tue-0900-data', 'wed-1300-ai'] } });
await call('POST', '/mymismo/stars', { body: { summit: 'nola', device: dev(3), ids: ['tue-0900-data'] } });
ok('stars: sending again replaces that phone\'s list', JSON.stringify(file('survey/stars-nola.json')).split('wed-1300-ai').length === 1);
await call('POST', '/mymismo/stars', { body: { summit: 'nola', device: dev(2), ids: [] } });
ok('stars: an empty list removes the phone', Object.keys(file('survey/stars-nola.json').docs).length === 2);
ok('stars: the file names no phone id', !/phone-/.test(JSON.stringify(file('survey/stars-nola.json'))));
for (const [name, body] of [['a bad id', { summit: 'nola', device: dev(4), ids: ['no spaces'] }], ['a short device id', { summit: 'nola', device: 'abc', ids: ['a'] }], ['201 sessions', { summit: 'nola', device: dev(4), ids: Array.from({ length: 201 }, (_, i) => 's' + i) }], ['an unknown summit', { summit: 'zzz', device: dev(4), ids: ['a'] }]]) {
  r = await call('POST', '/mymismo/stars', { body }); ok('stars refused: ' + name, r.statusCode === 400 || r.statusCode === 404, r.statusCode);
}
r = await call('POST', '/mymismo/stars', { body: { summit: 'nola', device: dev(5), ids: ['a'] }, origin: 'https://evil.example' });
ok('stars: another site is refused', r.statusCode === 403, r.statusCode);
r = await call('GET', '/mymismo/staff/stars?summit=nola');
ok('counts: need a staff sign-in', r.statusCode === 401 || r.statusCode === 403, r.statusCode);
r = await call('GET', '/mymismo/staff/stars?summit=nola', { tok: staffTok('kb@example.org') });
ok('counts: not for someone without MyMISMO', r.statusCode === 403, r.statusCode);
r = await call('GET', '/mymismo/staff/stars?summit=nola', { tok: staffTok('jc@example.org') });
ok('counts: staff see how many phones starred each session', r.statusCode === 200 && J(r).counts['tue-0900-data'] === 2 && J(r).counts['gsx:keynote'] === 1 && J(r).phones === 2, [r.statusCode, r.body]);
console.log(failed ? failed + ' FAILED' : 'all passed'); process.exit(failed ? 1 : 0);

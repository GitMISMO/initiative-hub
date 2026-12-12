/* MyMISMO: survey alerts at their approved time (relay request 32, CN-460). Run: node test-mymismo32.mjs. A stand-in GitHub and mail flow, as test-huddle.mjs.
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
const { handler, __resetProjectsCache, __resetGithubCache, __resetMyMismoLimits, __resetMyMismo14, mm14encrypt, mm20key, mm20due, __mm20Remind, __mm29Remind, __mm32SurveyPush, mm32due } = await import('./index.mjs');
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

const SURVEY = { repo: 'Org/MediaData', path: 'data/feed-survey-mail.json' };
const NOW = Date.now(), H1 = 3600e3;
const msg = (o = {}) => Object.assign({ survey: 'sessions', sendAt: new Date(NOW - 60000).toISOString(), subject: 'Tell Us', approved: true, approvedBy: 'jc@example.org', sig: 'v1',
  alert: { title: 'How Were the General Sessions?', body: 'Two minutes, and you could win a prize.', page: 'survey-sessions' } }, o);
const feed = (sessions, experience) => put('Org/MediaData:data/feed-survey-mail.json', { updated: new Date().toISOString(), summits: { nola: { name: '2027 Winter Summit', ...(sessions ? { sessions } : {}), ...(experience ? { experience } : {}) } } });
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'], surveyFeed: SURVEY }); __resetMyMismoLimits();
/* three phones: two follow nola's alerts, one only MISMO news */
put('Org/MyMismoData:push/subs.json', { docs: {
  a: { ...subOf(A, EA), summit: 'nola', news: false, at: NOW }, b: { ...subOf(B, EB), summit: 'nola', news: true, at: NOW },
  c: { ...subOf(C, EC), summit: '', news: true, at: NOW }, d: { ...subOf(D, ED), summit: 'nola', news: false, at: NOW } } });
/* pure rule */
ok('not approved: nothing due', mm32due({ summits: { nola: { sessions: msg({ approved: false }) } } }, {}, NOW).length === 0);
ok('before sendAt: nothing due', mm32due({ summits: { nola: { sessions: msg({ sendAt: new Date(NOW + 60000).toISOString() }) } } }, {}, NOW).length === 0);
ok('more than 2 hours late: nothing due', mm32due({ summits: { nola: { sessions: msg({ sendAt: new Date(NOW - 3 * H1).toISOString() }) } } }, {}, NOW).length === 0);
ok('already sent: nothing due', mm32due({ summits: { nola: { sessions: msg() } } }, { 'nola:sessions': { at: 1 } }, NOW).length === 0);
ok('no alert text: nothing due', mm32due({ summits: { nola: { sessions: msg({ alert: { title: '', body: 'x' } }) } } }, {}, NOW).length === 0);
ok('a relay doc wrapper is read', mm32due({ doc: { summits: { nola: { sessions: msg() } } } }, {}, NOW).length === 1);
ok('a bad summit id is ignored', mm32due({ summits: { 'NOLA!': { sessions: msg() } } }, {}, NOW).length === 0);
/* no feed yet */
r = await __mm32SurveyPush(NOW); ok('no feed file: nothing happens', r.ok && r.due === 0 && pushes.length === 0, r);
/* not approved */
feed(msg({ approved: false }), null); __resetGithubCache();
r = await __mm32SurveyPush(NOW); ok('an unapproved alert is never sent', pushes.length === 0, r);
/* approved, due */
feed(msg(), msg({ survey: 'experience', sendAt: new Date(NOW + 864e5).toISOString(), alert: { title: 'Your Summit, Your Say', body: 'Tell us how it went.', page: 'survey-experience' } })); __resetGithubCache();
r = await __mm32SurveyPush(NOW);
ok('the approved sessions alert goes to the 3 nola phones only (not the news-only phone)', r.sent === 2 && r.failed === 1 && pushes.length === 3 && !pushes.some(p => p.url === EC), r);
const pa = pushes.find(p => p.url === EA), pl = pa && JSON.parse(decrypt(Buffer.from(pa.opts.body), A));
ok('the phone gets the title, the message and a link that opens the survey', pl && pl.title === 'How Were the General Sessions?' && /page=survey-sessions/.test(pl.url), pl);
ok('the gone phone is dropped', !Object.values(subs()).some(s => s.endpoint === ED));
ok('it is recorded as sent', file('push/survey-sent.json').sent['nola:sessions'].sent === 2);
ok('it shows in the summit alert list, marked as scheduled', file('push/alerts.json').alerts.at(-1).by === 'scheduled (MISMO Media survey)');
ok('the experience alert (tomorrow) waits', !file('push/survey-sent.json').sent['nola:experience']);
/* never twice, even if reworded */
const before = pushes.length; feed(msg({ sig: 'v2', alert: { title: 'Changed', body: 'Changed', page: 'survey-sessions' } }), null); __resetGithubCache();
r = await __mm32SurveyPush(NOW + 5 * 60000); ok('never sent twice, even after a wording change', pushes.length === before, r);
/* the 5-minute run carries it */
feed(msg(), msg({ survey: 'experience', sendAt: new Date(NOW - 60000).toISOString(), alert: { title: 'Your Summit, Your Say', body: 'Tell us how it went.', page: 'survey-experience' } })); __resetGithubCache();
r = await handler({ mymismoWgRemind: true }); ok('the 5-minute run sends the experience alert', r.survey && r.survey.sent === 2, r);
/* switched off */
setProjects({ ...ENTRY, attendees: true, push: true, surveyPush: false, surveyFeed: SURVEY }); __resetGithubCache();
r = await __mm32SurveyPush(NOW); ok('"surveyPush": false turns it off', r.skipped === 'off', r);
setProjects({ ...ENTRY, attendees: true, push: false, surveyFeed: SURVEY }); __resetGithubCache();
r = await __mm32SurveyPush(NOW); ok('off while push is off', r.skipped === 'off', r);
console.log(failed ? failed + ' FAILED' : 'All passed'); if (failed) process.exit(1);

/* MyMISMO: The summit survey (relay request 21). Run: node test-mymismo21.mjs. A stand-in GitHub and mail flow, as test-huddle.mjs.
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
const { handler, __resetProjectsCache, __resetGithubCache, __resetMyMismoLimits, __resetMyMismo14, mm14encrypt, mm21clean } = await import('./index.mjs');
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


const TODAY = new Date().toISOString().slice(0, 10), DAY = 86400000, iso = ms => new Date(ms).toISOString().slice(0, 10);
const feedDates = (first, last) => { put('Org/SummitData:data/feed-mymismo-attendees.json', { updated: new Date().toISOString(), summits: { nola: { name: '2027 Winter Summit', first, last, people: [{ e: 'pat@lender.example', first: 'Pat', last: 'Lee' }] } } }); __resetMyMismoLimits(); };
const DEV1 = 'devAAAAAAAAAAAAAAAAAAAAA', DEV2 = 'devBBBBBBBBBBBBBBBBBBBBB';
const S1 = { q1: ['Say Hello to Mimi! MISMO’s AI Powered Chatbot', 'An Update from the GSEs'], q2: 'Met Expectations', q3: 'Yes', q4: 'Real life use cases of process efficiencies.' };
const E1 = { mode: 'In Person', q1: 'Very Satisfied', q2: 'Yes', q4: { Panels: 4, Workgroups: 5, Workshops: 'NA' }, q5: 'MCD', q6: 'Power strips in the general sessions.' };
const send = (body, ip) => call('POST', '/mymismo/survey/answer', { body, ip });

/* ---------- the checker ---------- */
ok('good answers pass', !mm21clean(S1).error && mm21clean(S1).answers.q1.length === 2);
ok('more than 3 picks: refused', !!mm21clean({ q1: ['a', 'b', 'c', 'd'] }).error);
ok('a rating of 6: refused', !!mm21clean({ q4: { Panels: 6 } }).error);
ok('an empty survey: refused', !!mm21clean({ q4: '  ' }).error);
ok('an odd question id: refused', !!mm21clean({ 'Q1;DROP': 'x' }).error);
ok('long words are cut to 2,000', mm21clean({ q6: 'x'.repeat(5000) }).answers.q6.length === 2000);

/* ---------- switched off until "survey": true ---------- */
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'] }); feedDates(TODAY, iso(Date.now() + 3 * DAY));
r = await send({ summit: 'nola', survey: 'sessions', device: DEV1, answers: S1 }); ok('off: 404', r.statusCode === 404);
setProjects({ ...ENTRY, attendees: true, push: true, alertSenders: ['jc@example.org'], survey: true }); __resetMyMismoLimits();

/* ---------- answering ---------- */
r = await send({ summit: 'nola', survey: 'sessions', device: DEV1, answers: S1 }); ok('an answer is saved', r.statusCode === 200, J(r));
r = await send({ summit: 'nola', survey: 'sessions', device: DEV2, answers: S1 }); ok('a second phone too', r.statusCode === 200);
r = await send({ summit: 'nola', survey: 'sessions', device: DEV1, answers: { ...S1, q2: 'Exceeded Expectations' } });
const sess = file('survey/nola/sessions.json');
ok('sending again from the same phone replaces its answer', r.statusCode === 200 && Object.keys(sess.docs).length === 2 && Object.values(sess.docs).some(d => d.answers.q2 === 'Exceeded Expectations'), sess);
r = await send({ summit: 'nola', survey: 'experience', device: DEV1, answers: E1, drawing: 'Pat@Lender.example' });
ok('the experience survey, with a drawing entry', r.statusCode === 200 && file('survey/nola/drawing.json') && Object.values(file('survey/nola/drawing.json').docs)[0].email === 'pat@lender.example');
ok('the answers keep no email, device id or IP', !/@|devA|devB|203\.0\.113/.test(JSON.stringify(file('survey/nola/sessions.json')) + JSON.stringify(file('survey/nola/experience.json'))));
r = await send({ summit: 'nola', survey: 'experience', device: DEV2, answers: E1, drawing: 'not-an-email' }); ok('a bad drawing email: refused', r.statusCode === 400);
r = await send({ summit: 'nola', survey: 'poll', device: DEV1, answers: S1 }); ok('an unknown survey: refused', r.statusCode === 400);
r = await send({ summit: 'nola', survey: 'sessions', device: 'short', answers: S1 }); ok('a bad device id: refused', r.statusCode === 400);
r = await send({ summit: 'zzz', survey: 'sessions', device: DEV1, answers: S1 }); ok('a summit not in the list: 404', r.statusCode === 404);
r = await call('POST', '/mymismo/survey/answer', { body: { summit: 'nola', survey: 'sessions', device: DEV1, answers: S1 }, origin: 'https://evil.example' }); ok('another site: refused', r.statusCode === 403);
r = await call('GET', '/mymismo/survey/answer'); ok('wrong method: 405', r.statusCode === 405);

/* ---------- open only around the summit ---------- */
feedDates(iso(Date.now() + 10 * DAY), iso(Date.now() + 13 * DAY));
r = await send({ summit: 'nola', survey: 'sessions', device: DEV1, answers: S1 }); ok('ten days before the summit: closed', r.statusCode === 409);
feedDates(iso(Date.now() - 20 * DAY), iso(Date.now() - 17 * DAY));
r = await send({ summit: 'nola', survey: 'sessions', device: DEV1, answers: S1 }); ok('17 days after: closed', r.statusCode === 409);
feedDates(iso(Date.now() - 12 * DAY), iso(Date.now() - 9 * DAY));
r = await send({ summit: 'nola', survey: 'sessions', device: DEV1, answers: S1 }); ok('9 days after: still open', r.statusCode === 200);

/* ---------- results for MISMO Media ---------- */
r = await call('GET', '/mymismo/staff/survey?summit=nola'); ok('results need the staff sign-in', r.statusCode === 403);
r = await call('GET', '/mymismo/staff/survey?summit=nola', { tok: staffTok('kb@example.org') }); ok('staff not on the list: refused', r.statusCode === 403);
r = await call('GET', '/mymismo/staff/survey?summit=nola', { tok: staffTok('jc@example.org') }); d = J(r);
ok('Jonna sees both surveys and the drawing list', r.statusCode === 200 && d.sessions.count === 2 && d.experience.count === 1 && d.experience.responses[0].answers.q4.Workgroups === 5 && d.drawing.join() === 'pat@lender.example', d);

console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);

/* MyMISMO: Messages with alerts and news, and year-round updates (relay request 19). Run: node test-mymismo19.mjs. A stand-in GitHub and mail flow, as test-huddle.mjs.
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
const { handler, __resetProjectsCache, __resetGithubCache, __resetMyMismoLimits, __resetMyMismo14, mm14encrypt, mm19msg } = await import('./index.mjs');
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


await call('POST', '/mymismo/push/subscribe', { body: { summit: 'nola', news: true, sub: subOf(A, EA) } });
await call('POST', '/mymismo/push/subscribe', { body: { summit: 'nola', sub: subOf(C, EC) } });
await call('POST', '/mymismo/push/subscribe', { body: { news: true, sub: subOf(B, EB) } });
const TOK = staffTok('jc@example.org');
const MSG = { color: 'navy', image: 'https://resources.mismo.org/mymismo/icons/icon-512.png', blocks: [
  { t: 'h', text: 'Welcome to New Orleans' },
  { t: 'p', text: 'Check-in opens at **8:00 AM** on the 3rd floor.\n\nSee the [agenda](https://www.mismo.org/events/agenda) for rooms.' },
  { t: 'img', src: 'https://www.mismo.org/images/hotel.jpg', alt: 'The InterContinental lobby' },
  { t: 'list', items: ['Pick up your badge', 'Grab coffee'] },
  { t: 'quote', text: 'See you there.', by: 'The MISMO team' },
  { t: 'hr' },
  { t: 'go', label: 'Open the Agenda', page: 'agenda' },
  { t: 'btn', label: 'Hotel Website', url: 'https://www.ihg.com/intercontinental' }] };

/* ---------- the checker on its own ---------- */
ok('a full message passes', mm19msg(MSG).problems.length === 0 && mm19msg(MSG).msg.blocks.length === 8, mm19msg(MSG).problems);
ok('no message is fine (old alerts)', mm19msg(undefined).msg === null && mm19msg(undefined).problems.length === 0);
const bad = (name, m) => ok(name, mm19msg(m).problems.length > 0 && mm19msg(m).msg === null, mm19msg(m));
bad('raw HTML is not a block', { blocks: [{ t: 'html', html: '<script>x</script>' }] });
bad('a picture from another site', { blocks: [{ t: 'img', src: 'https://evil.example/x.png', alt: 'x' }] });
bad('a picture without a description', { blocks: [{ t: 'img', src: 'https://www.mismo.org/x.png', alt: '' }] });
bad('a header picture from another site', { image: 'http://www.mismo.org/x.png', blocks: [{ t: 'h', text: 'Hi' }] });
bad('a button to http (not https)', { blocks: [{ t: 'btn', label: 'Go', url: 'http://example.org' }] });
bad('a button to javascript:', { blocks: [{ t: 'btn', label: 'Go', url: 'javascript:alert(1)' }] });
bad('a link in words to javascript:', { blocks: [{ t: 'p', text: 'Click [here](javascript:alert(1))' }] });
bad('an unknown place in the app', { blocks: [{ t: 'go', label: 'Go', page: 'admin' }] });
ok('a button into a survey is allowed', mm19msg({ blocks: [{ t: 'go', label: 'Rate the Sessions', page: 'survey-sessions' }] }).problems.length === 0);
bad('an unknown color', { color: 'red', blocks: [{ t: 'h', text: 'Hi' }] });
bad('an empty message', { blocks: [] });
bad('41 blocks', { blocks: Array.from({ length: 41 }, () => ({ t: 'hr' })) });
bad('a heading too long', { blocks: [{ t: 'h', text: 'x'.repeat(121) }] });
bad('a list of 13', { blocks: [{ t: 'list', items: Array(13).fill('a') }] });
bad('too long in all', { blocks: Array.from({ length: 12 }, () => ({ t: 'p', text: 'x'.repeat(2900) })) });
const odd = mm19msg({ blocks: [{ t: 'h', text: '  Hi\u0007 there ', onclick: 'x', style: 'y' }], script: 'z' }).msg;
ok('extra fields are dropped and control characters taken out', JSON.stringify(odd) === JSON.stringify({ blocks: [{ t: 'h', text: 'Hi there' }] }), odd);

/* ---------- a summit alert with a message ---------- */
let before = pushes.length;
r = await call('POST', '/mymismo/push/send', { tok: TOK, body: { summit: 'nola', title: 'Welcome', body: 'Your summit guide is in the app.', msg: { blocks: [{ t: 'img', src: 'https://evil.example/x.png', alt: 'x' }] } } });
ok('a bad message: 400 with the problem, nothing sent', r.statusCode === 400 && /MISMO/.test(J(r).problems[0]) && pushes.length === before, J(r));
r = await call('POST', '/mymismo/push/send', { tok: TOK, body: { summit: 'nola', title: 'Welcome', body: 'Your summit guide is in the app.', session: 's1', msg: MSG } }); d = J(r);
ok('an alert with a message: sent to the summit phones', r.statusCode === 200 && d.sent === 2, d);
let m = JSON.parse(decrypt(Buffer.from(pushes.slice(before).find(x => x.url === EA).opts.body), A));
ok('...the notification stays short and opens the message', m.title === 'Welcome' && m.body === 'Your summit guide is in the app.' && m.url === '/mymismo/?page=home&alert=' + d.id + '&msg=' + d.id && !('msg' in m), m);
r = await call('GET', '/mymismo/push/alerts?summit=nola'); let a = J(r).alerts[0];
ok('...the inbox carries the message', a.id === d.id && a.msg.blocks.length === 8 && a.msg.color === 'navy' && a.msg.blocks[1].text.includes('**8:00 AM**'), a);
r = await call('POST', '/mymismo/push/send', { tok: TOK, body: { summit: 'nola', title: 'Room Change', body: 'Moved to La Salle C.', session: 's2' } }); d = J(r);
m = JSON.parse(decrypt(Buffer.from(pushes.filter(x => x.url === EA).at(-1).opts.body), A));
ok('a plain alert works as before (opens the session, no message)', m.url === '/mymismo/?page=home&open=s2&alert=' + d.id, m);
r = await call('GET', '/mymismo/push/alerts?summit=nola');
ok('...and lists with msg null', J(r).alerts[0].msg === null);

/* ---------- year-round updates ---------- */
const UPD = { kind: 'update', ref: 'msg-2026-12-01', title: 'New: MISMO eHELOC FAQ', body: 'Join the webinar on December 8.', msg: { color: 'orange', blocks: [{ t: 'h', text: 'The eHELOC FAQ Is Here' }, { t: 'p', text: 'A plain-language guide.' }, { t: 'go', label: 'See Webinars', page: 'webinars' }] } };
before = pushes.length;
r = await call('POST', '/mymismo/push/news', { body: UPD }); ok('an update needs the staff sign-in', r.statusCode === 403);
r = await call('POST', '/mymismo/push/news', { tok: TOK, body: { ...UPD, msg: { blocks: [{ t: 'nope' }] } } }); ok('an update with a bad message: 400', r.statusCode === 400 && pushes.length === before);
r = await call('POST', '/mymismo/push/news', { tok: TOK, body: UPD }); d = J(r);
ok('an update goes to every phone with MISMO news on, summit or not (A and B, not C)', r.statusCode === 200 && d.sent === 2 && !pushes.slice(before).some(x => x.url === EC), d);
m = JSON.parse(decrypt(Buffer.from(pushes.slice(before).find(x => x.url === EB).opts.body), B));
ok('...and opens its message', m.url === '/mymismo/?page=dash&news=' + d.id + '&msg=' + d.id, m);
r = await call('POST', '/mymismo/push/news', { tok: TOK, body: UPD }); ok('the same update twice: 409 unless again', r.statusCode === 409);
r = await call('GET', '/mymismo/push/news'); let it = J(r).items[0];
ok('GET /push/news lists it with its message, never who sent it', it.kind === 'update' && it.msg.color === 'orange' && it.msg.blocks[2].page === 'webinars' && !/jc@|"by"/.test(r.body), it);
r = await call('POST', '/mymismo/push/news', { tok: TOK, body: { kind: 'matters', ref: '2026-12', title: 'MISMO Matters: December', body: 'Out now.', url: 'https://www.mismo.org/about-mismo/mismo-matters' } });
ok('MISMO Matters without a message works as before', r.statusCode === 200 && J(r).sent === 2);
r = await call('POST', '/mymismo/push/news', { tok: TOK, body: { ...UPD, ref: 'x2', kind: 'promo' } }); ok('still no other kinds', r.statusCode === 400);
ok('the record keeps who sent the update', file('push/news.json').items.find(x => x.kind === 'update').by === 'jc@example.org');

console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);

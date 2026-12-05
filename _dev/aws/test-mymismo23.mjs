/* MyMISMO relay request 23: staying signed in (the MyMISMO pass and staff session, attendee renewal) and the registration
 * desk's sign-in codes. Run: node test-mymismo23.mjs. The same stand-in GitHub and mail flow as test-mymismo22.mjs.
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
  'none@example.org': { name: 'No App', hash: pb('x'), access: { 'summit-hq': 'admin' } } } });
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

const key = p => createHmac('sha256', process.env.AUTH_SECRET).update('mismo-resources:' + p).digest('hex');
const sign = (payload, secret) => { const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), bd = b64u(JSON.stringify(payload)); return h + '.' + bd + '.' + b64u(createHmac('sha256', secret).update(h + '.' + bd).digest()); };
const nowS = () => Math.floor(Date.now() / 1000);
const people = () => JSON.parse(JSON.stringify(repo['Org/Accounts:access.json'].at(-1).data));
const setPeople = p => { put('Org/Accounts:access.json', p); __resetAccessCache(); };
let r, d;
setProjects({ ...ENTRY, scan: true }); __resetMyMismoLimits();

/* ---------- the MyMISMO pass: made only from a full sign-in ---------- */
r = await call('POST', '/mymismo/staff/keep', { tok: ST, body: {} }); d = J(r);
ok('a full staff sign-in makes a MyMISMO pass', r.statusCode === 200 && typeof d.pass === 'string', d);
const PASS = d.pass;
const passDays = (Date.parse(d.passExpiresAt) - Date.now()) / 86400000;
ok('the pass lasts 30 days', passDays > 29.9 && passDays <= 30.01, d.passExpiresAt);
r = await call('POST', '/mymismo/staff/keep', { body: {} });
ok('no sign-in, no pass', r.statusCode === 401, r.statusCode);
r = await call('POST', '/mymismo/staff/keep', { tok: ST, body: {}, origin: 'https://evil.example' });
ok('only from MISMO\'s own site', r.statusCode === 403, r.statusCode);
r = await call('POST', '/mymismo/staff/keep', { tok: staffTok('nobody@example.org'), body: {} });
ok('someone not in People & Access gets no pass', r.statusCode === 401, r.statusCode);
setPeople({ people: { ...people().people, 'gloss@example.org': { name: 'Gil Glossary', hash: pb('x'), access: { glossary: 'admin' } } } });
r = await call('POST', '/mymismo/staff/keep', { tok: staffTok('gloss@example.org'), body: {} });
ok('someone without MyMISMO, Meeting Trackers or Summit HQ gets no pass', r.statusCode === 403, r.statusCode);
r = await call('POST', '/mymismo/staff/keep', { tok: PASS, body: {} });
ok('a pass can\'t make another pass', r.statusCode === 401, r.statusCode);

/* ---------- resume: a MyMISMO staff session without the password ---------- */
r = await call('POST', '/mymismo/staff/resume', { body: { pass: PASS } }); d = J(r);
ok('the pass gives a MyMISMO staff session', r.statusCode === 200 && typeof d.token === 'string' && d.me && d.me.platformAdmin === true && d.me.access.mymismo === 'admin', d);
ok('the session lasts 8 hours and comes with a renewed pass', Math.abs(Date.parse(d.expiresAt) - Date.now() - 8 * 3600000) < 5000 && typeof d.pass === 'string', d);
ok('the session names no password and no hash', !JSON.stringify(d).includes('pbkdf2'), d);
const SES = d.token;
r = await call('GET', '/mymismo/scan/me', { tok: SES }); d = J(r);
ok('the MyMISMO staff session scans as staff', r.statusCode === 200 && d.role === 'staff', d);
r = await call('POST', '/mymismo/staff/keep', { tok: FA, body: {} });
const FSES = J(await call('POST', '/mymismo/staff/resume', { body: { pass: J(r).pass } })).token;
r = await call('GET', '/mymismo/scan/me', { tok: FSES }); d = J(r);
ok('a facilitator\'s MyMISMO session scans as a facilitator', r.statusCode === 200 && d.role === 'facilitator', d);
r = await call('POST', '/mymismo/scan/notes', { tok: FSES, body: { summit: 'nola', items: [{ id: 'n-f11111', kind: 'touch', reg: '1000001', name: 'Pat Lee' }] } });
ok('a facilitator\'s MyMISMO session still can\'t log touchpoints', r.statusCode === 403, r.statusCode);
r = await call('POST', '/mymismo/scan/checkins', { tok: SES, body: { summit: 'nola', items: [{ id: 'c-s11111', ses: 'tp:WG01', reg: '1000001', at: Date.now() }] } }); d = J(r);
ok('the MyMISMO staff session checks people in, recorded as that person', r.statusCode === 200 && d.saved === 1, d);

/* ---------- the session and pass open nothing else ---------- */
r = await call('GET', '/summit-hq/file/data/feed-mymismo-attendees.json', { tok: SES });
ok('the MyMISMO session can\'t open other tools\' files', r.statusCode === 401 || r.statusCode === 403, r.statusCode);
r = await call('GET', '/summit-hq/file/data/feed-mymismo-attendees.json', { tok: PASS });
ok('nor can the pass', r.statusCode === 401 || r.statusCode === 403, r.statusCode);
r = await call('GET', '/summit-hq/auth/me', { tok: SES });
ok('the MyMISMO session is not a MISMO Resources sign-in', r.statusCode >= 400, r.statusCode);
r = await call('POST', '/mymismo/staff/resume', { body: { pass: SES } });
ok('a session isn\'t a pass', r.statusCode === 401, r.statusCode);
r = await call('POST', '/mymismo/staff/resume', { body: { pass: ST } });
ok('a full sign-in isn\'t a pass', r.statusCode === 401, r.statusCode);
r = await call('POST', '/mymismo/staff/resume', { body: { pass: sign({ kind: 'mymismo-pass', sub: 'staff@example.org', a: nowS(), iat: nowS(), exp: nowS() + 3600 }, 'wrong-key') } });
ok('a pass signed with any other key is refused', r.statusCode === 401, r.statusCode);

/* ---------- the pass ends ---------- */
r = await call('POST', '/mymismo/staff/resume', { body: { pass: sign({ kind: 'mymismo-pass', sub: 'staff@example.org', a: nowS() - 40 * 86400, iat: nowS() - 31 * 86400, exp: nowS() - 86400 }, key('mymismo-staff-pass')) } });
ok('a pass not used for 30 days has ended', r.statusCode === 401, r.statusCode);
r = await call('POST', '/mymismo/staff/resume', { body: { pass: sign({ kind: 'mymismo-pass', sub: 'staff@example.org', a: nowS() - 91 * 86400, iat: nowS() - 86400, exp: nowS() + 86400 }, key('mymismo-staff-pass')) } });
ok('90 days after the password was typed, the password is asked for again', r.statusCode === 401, r.statusCode);
r = await call('POST', '/mymismo/staff/resume', { body: { pass: sign({ kind: 'mymismo-pass', sub: 'staff@example.org', a: nowS() - 89 * 86400, iat: nowS() - 86400, exp: nowS() + 86400 }, key('mymismo-staff-pass')) } }); d = J(r);
ok('day 89 still works, and the session never runs past day 90', r.statusCode === 200 && Date.parse(d.expiresAt) <= (nowS() + 86400 + 5) * 1000 && Date.parse(d.passExpiresAt) <= (nowS() + 86400 + 5) * 1000, d);
const pw = people(); pw.people['staff@example.org'].passwordChangedAt = new Date(Date.now() + 2000).toISOString(); setPeople(pw);
r = await call('POST', '/mymismo/staff/resume', { body: { pass: PASS } });
ok('changing the password ends the pass', r.statusCode === 401, r.statusCode);
r = await call('GET', '/mymismo/scan/me', { tok: SES });
ok('and the MyMISMO session made from it', r.statusCode === 401, r.statusCode);
delete pw.people['staff@example.org'].passwordChangedAt; setPeople(pw);
r = await call('POST', '/mymismo/staff/resume', { body: { pass: PASS } });
ok('(the same pass works again once the password change is undone)', r.statusCode === 200, r.statusCode);
const ex = people(); ex.people['staff@example.org'].expires = new Date(Date.now() - 1000).toISOString(); setPeople(ex);
r = await call('POST', '/mymismo/staff/resume', { body: { pass: PASS } });
ok('an expired account\'s pass ends', r.statusCode === 401, r.statusCode);
delete ex.people['staff@example.org'].expires; setPeople(ex);
const lost = people(); lost.people['fac@example.org'].access = { glossary: 'admin' }; setPeople(lost);
r = await call('GET', '/mymismo/scan/me', { tok: FSES });
ok('losing MyMISMO access ends the session at once', r.statusCode === 401 || r.statusCode === 403, r.statusCode);
const gone = people(); delete gone.people['fac@example.org']; setPeople(gone);
r = await call('GET', '/mymismo/scan/me', { tok: FSES });
ok('an archived person\'s session ends at once', r.statusCode === 401, r.statusCode);

/* ---------- the two Summit HQ lists ---------- */
r = await call('GET', '/mymismo/staff/feed?f=attendees', { tok: SES }); d = J(r);
const feed = r.statusCode === 200 ? JSON.parse(Buffer.from(d.content, 'base64').toString()) : null;
ok('the MyMISMO session reads the attendee list, as /summit-hq/file gives it', r.statusCode === 200 && feed.summits.nola.people.length === 2, d);
r = await call('GET', '/mymismo/staff/feed?f=attendees', { tok: ST });
ok('so does a full sign-in', r.statusCode === 200, r.statusCode);
r = await call('GET', '/mymismo/staff/feed?f=checkin', { tok: SES });
ok('the check-in list answers 404 until Summit HQ publishes it', r.statusCode === 404, r.statusCode);
put('Org/SummitData:data/feed-mymismo-checkin.json', { summits: { nola: { sessions: [{ code: 'WG01', name: 'Data', date: FIRST, start: 540, end: 600 }] } } });
r = await call('GET', '/mymismo/staff/feed?f=checkin', { tok: SES }); d = J(r);
ok('then reads it', r.statusCode === 200 && JSON.parse(Buffer.from(d.content, 'base64').toString()).summits.nola.sessions.length === 1, d);
r = await call('GET', '/mymismo/staff/feed?f=../access', { tok: SES });
ok('no other file', r.statusCode === 404, r.statusCode);
r = await call('POST', '/mymismo/staff/keep', { tok: staffTok('mt@example.org'), body: {} });
const MSES = J(await call('POST', '/mymismo/staff/resume', { body: { pass: J(r).pass } })).token;
r = await call('GET', '/mymismo/staff/feed?f=attendees', { tok: MSES });
ok('no Summit HQ access, no attendee list', r.statusCode === 403, r.statusCode);
r = await call('GET', '/mymismo/staff/feed?f=attendees', {});
ok('no sign-in, no list', r.statusCode === 401, r.statusCode);

/* ---------- the registration desk ---------- */
const mailsBefore = mails.length;
r = await call('POST', '/mymismo/staff/code', { tok: SES, body: { summit: 'nola', email: 'Pat@Lender.example' } }); d = J(r);
ok('staff make a sign-in code at the desk', r.statusCode === 200 && /^\d{6}$/.test(d.code) && d.name === 'Pat Lee', d);
ok('nothing is emailed', mails.length === mailsBefore, mails.length);
const DESK = d.code;
r = await call('POST', '/mymismo/staff/code', { tok: SES, body: { summit: 'nola', email: 'stranger@example.com' } }); d = J(r);
ok('only for someone on the registration list', r.statusCode === 404 && d.error === 'NOT_REGISTERED', d);
r = await call('POST', '/mymismo/staff/code', { tok: MSES, body: { summit: 'nola', email: 'pat@lender.example' } });
ok('only staff with Summit HQ (edit) make desk codes', r.statusCode === 403, r.statusCode);
r = await call('POST', '/mymismo/staff/code', { tok: VI, body: { summit: 'nola', email: 'pat@lender.example' } });
ok('not view-only Summit HQ', r.statusCode === 403, r.statusCode);
r = await call('POST', '/mymismo/att/verify', { body: { email: 'pat@lender.example', summit: 'nola', code: DESK } }); d = J(r);
ok('the attendee signs in with the desk code', r.statusCode === 200 && typeof d.token === 'string', d);
const days = (Date.parse(d.expiresAt) - Date.now()) / 86400000;
ok('an attendee sign-in lasts 90 days (no longer ends 3 days after the summit)', days > 89.9 && days <= 90.01, d.expiresAt);
const AT = d.token;
r = await call('POST', '/mymismo/att/verify', { body: { email: 'pat@lender.example', summit: 'nola', code: DESK } });
ok('a desk code works once', r.statusCode === 401, r.statusCode);

/* ---------- attendees: renewed each time the app opens ---------- */
r = await call('POST', '/mymismo/att/renew', { tok: AT, body: {} }); d = J(r);
ok('renewing gives a fresh 90-day sign-in', r.statusCode === 200 && d.renewed === true && typeof d.token === 'string' && (Date.parse(d.expiresAt) - Date.now()) / 86400000 > 89.9, d);
r = await call('GET', '/mymismo/att/me', { tok: d.token }); d = J(r);
ok('the renewed sign-in works', r.statusCode === 200 && d.me && d.me.name === 'Pat Lee', d);
r = await call('POST', '/mymismo/att/renew', { tok: SES, body: {} });
ok('a staff session can\'t renew as an attendee', r.statusCode === 401, r.statusCode);
r = await call('POST', '/mymismo/att/renew', { tok: AT, body: {}, origin: 'https://evil.example' });
ok('renewing only from MISMO\'s own site', r.statusCode === 403, r.statusCode);
r = await call('GET', '/mymismo/scan/me', { tok: AT });
ok('an attendee sign-in still can\'t scan as staff', r.statusCode === 401 || r.statusCode === 403, r.statusCode);
r = await call('POST', '/mymismo/att/delete', { tok: AT, body: { confirm: true } });
ok('(the attendee deletes their account)', r.statusCode === 200, [r.statusCode, r.body]);
r = await call('POST', '/mymismo/att/renew', { tok: AT, body: {} });
ok('an attendee who deleted their account can\'t renew', r.statusCode === 401, r.statusCode);

/* ---------- off until MyMISMO's attendees are switched on ---------- */
setProjects({ ...ENTRY, attendees: false }); __resetMyMismoLimits();
r = await call('POST', '/mymismo/staff/keep', { tok: ST, body: {} });
ok('the staff routes are off until attendees: true', r.statusCode === 404, r.statusCode);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);

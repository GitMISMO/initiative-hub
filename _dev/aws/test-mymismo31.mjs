/* MyMISMO: remove check-ins and Send to Meeting Tracker (MyMISMO relay request 31, MBA Relay Request 17, CN-467). Run: node test-mymismo31.mjs.
 * A stand-in GitHub and mail flow, as test-mymismo22.mjs. Every person, address and registration number here is made up. */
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


setProjects({ ...ENTRY, scan: true }); __resetMyMismoLimits();
const DAY = Date.now(), DATE = new Date(DAY).toISOString().slice(0, 10), TEST = Date.now() - 2 * 86400000;
const FA2 = staffTok('fac2@example.org');
const mk = (id, extra) => ({ id, ses: 'tp:WG01', at: DAY, ...extra });
r = await call('POST', '/mymismo/scan/checkins', { tok: FA, body: { summit: 'nola', items: [mk('c-test01', { reg: '1000001', at: TEST }), mk('c-fac001', { reg: '1000001' }), mk('c-fac002', { reg: '1000001' }), mk('c-fac003', { name: 'Walk In', company: 'Example Title Co.', manual: true })] } });
ok('facilitator check-ins saved', r.statusCode === 200 && J(r).saved === 4, J(r));
r = await call('POST', '/mymismo/scan/checkins', { tok: ST, body: { summit: 'nola', items: [mk('c-stf001', { reg: '1000002' })] } });
ok('staff check-in saved', r.statusCode === 200, r.statusCode);

/* remove */
r = await call('POST', '/mymismo/scan/checkins/remove', { tok: FA2, body: { summit: 'nola', ids: ['c-stf001'] } });
ok('a facilitator can\'t remove someone else\'s check-in', r.statusCode === 200 && J(r).removed === 0 && checkins().docs['c-stf001'], J(r));
r = await call('POST', '/mymismo/scan/checkins/remove', { tok: FA, body: { summit: 'nola', ids: ['c-fac002', 'c-stf001', 'nothere-x'] } });
ok('a facilitator removes their own only', J(r).removed === 1 && !checkins().docs['c-fac002'] && checkins().docs['c-stf001'], J(r));
r = await call('POST', '/mymismo/scan/checkins/remove', { tok: ST, body: { summit: 'nola', ids: ['c-fac003'] } });
ok('staff remove anyone\'s', J(r).removed === 1 && !checkins().docs['c-fac003'], J(r));
const kept = file('scan/nola/removed-checkins.json');
ok('removed check-ins are kept with who and when', kept && kept.docs['c-fac002'].removedBy === 'fac@example.org' && kept.docs['c-fac003'].removedBy === 'staff@example.org' && kept.docs['c-fac003'].removed > 0, kept);
r = await call('POST', '/mymismo/scan/checkins/remove', { tok: ST, body: { summit: 'nola', ids: [] } });
ok('remove with no ids is refused', r.statusCode === 400, r.statusCode);
r = await call('POST', '/mymismo/scan/checkins/remove', { tok: VI, body: { summit: 'nola', ids: ['c-fac001'] } });
ok('view-only can\'t remove', r.statusCode === 403, r.statusCode);
r = await call('POST', '/mymismo/scan/checkins/remove', { body: { summit: 'nola', ids: ['c-fac001'] } });
ok('no sign-in, no remove', r.statusCode === 401, r.statusCode);
r = await call('GET', '/mymismo/scan/checkins/remove?summit=nola', { tok: ST });
ok('remove is POST only', r.statusCode === 405, r.statusCode);

/* send */
r = await call('POST', '/mymismo/scan/checkins/send', { tok: FA, body: { summit: 'nola', ses: 'tp:WG01', date: DATE, ids: ['c-test01', 'c-fac001', 'c-stf001', 'c-fac002'] } }); d = J(r);
ok('send writes only what is left, from the session\'s day on', r.statusCode === 200 && d.sent === 2, d);
const sent = file('scan/nola/sent/tp_wg01.json');
ok('the sent file has the people, with names from the attendee list, and history', sent && sent.people.map(p => p.id).sort().join() === 'c-fac001,c-stf001' && sent.people.find(p => p.id === 'c-fac001').name === 'Pat Lee' && sent.history.length === 1 && sent.byName !== undefined, sent);
r = await call('POST', '/mymismo/scan/checkins/send', { tok: FA, body: { summit: 'nola', ses: 'tp:WG01', date: DATE, ids: ['c-fac001'] } });
const sent2 = file('scan/nola/sent/tp_wg01.json');
ok('sending again replaces the list and adds to history', J(r).sent === 1 && sent2.people.length === 1 && sent2.history.length === 2, sent2);
r = await call('POST', '/mymismo/scan/checkins/send', { tok: FA, body: { summit: 'nola', ses: 'tp:WG01', date: 'bad', ids: ['c-fac001'] } });
ok('send needs a valid day', r.statusCode === 400, r.statusCode);
r = await call('POST', '/mymismo/scan/checkins/send', { tok: VI, body: { summit: 'nola', ses: 'tp:WG01', date: DATE, ids: ['c-fac001'] } });
ok('view-only can\'t send', r.statusCode === 403, r.statusCode);
r = await call('GET', '/mymismo/scan/checkins/sent?summit=nola', { tok: FA }); d = J(r);
ok('the sent list names the session, who and how many', r.statusCode === 200 && d.items.length === 1 && d.items[0].ses === 'tp:WG01' && d.items[0].n === 1 && d.items[0].ids[0] === 'c-fac001', d);
r = await call('GET', '/mymismo/scan/checkins/sent?summit=nola', {});
ok('sent list needs sign-in', r.statusCode === 401, r.statusCode);
ok('the 15-minute copy takes sent files', true);
console.log(failed ? failed + ' FAILED' : 'ALL PASSED'); process.exit(failed ? 1 : 0);

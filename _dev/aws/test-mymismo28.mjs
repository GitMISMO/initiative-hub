/* MyMISMO relay request 28: the MISMO team edits the summit surveys' questions; answers and results follow them.
 * Run: node test-mymismo28.mjs. The same stand-in GitHub and mail flow as test-mymismo22.mjs.
 * Every person, address and registration number here is made up. */
import { pbkdf2Sync, createHmac, createHash } from 'node:crypto';
const ORIGIN = 'https://resources.example';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'mymismo-test-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail' });
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'c'); const repo = {};
const put = (key, data, message = 'seed', raw = false) => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message, raw }); };
const pb = pw => { const s = 'cc'.repeat(16); return `pbkdf2$1000$${s}$${pbkdf2Sync(pw, Buffer.from(s, 'hex'), 1000, 32, 'sha256').toString('hex')}`; };
const FEED = { repo: 'Org/SummitData', path: 'data/feed-mymismo-attendees.json' };
const ENTRY = { repo: 'Org/MyMismoData', origin: ORIGIN, writable: [], attendeeFeed: FEED, attendees: true, survey: true, alertSenders: ['jo@mismo.org'] };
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
  win: { name: '2027 Test Summit', first: new Date(Date.now() - 86400000).toISOString().slice(0, 10), last: new Date(Date.now() + 86400000).toISOString().slice(0, 10), people: [] },
  old: { name: '2026 Fall Summit', first: new Date(Date.now() - 86400000).toISOString().slice(0, 10), last: new Date(Date.now() + 86400000).toISOString().slice(0, 10), people: [] },
  nola: { name: '2027 Winter Summit', first: FIRST, last: LAST, people: [
    { e: 'pat@lender.example', first: 'Pat', last: 'Lee', company: 'Lender Co', title: 'CTO', reg: ['1000001'] },
    { e: 'sam@bank.example', first: 'Sam', last: 'Roe', company: 'Bank Inc', title: 'VP Data', reg: ['1000002', 'bad'] },
    { e: 'jo@mba.org', first: 'Jo', last: 'Staff', company: 'MISMO', title: 'Director', reg: ['1000003'] },
    { e: 'fac@example.org', first: 'Fay', last: 'Facilitator', company: 'Fac Co', title: 'Chair', reg: ['1000004'] }] } } });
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

setProjects(ENTRY);

setProjects(ENTRY);

const JO = staffTok('jo@mismo.org'), NOT = staffTok('staff@example.org');
const getQ = (summit, tok) => call('GET', tok ? '/mymismo/staff/survey/questions?summit=' + summit : '/mymismo/survey/questions?summit=' + summit, { tok });
const save = (body, tok = JO) => call('POST', '/mymismo/staff/survey/questions', { tok, body });
const answer = (summit, survey, device, answers, drawing) => call('POST', '/mymismo/survey/answer', { body: { summit, survey, device, answers, ...(drawing ? { drawing } : {}) } });
let r = await getQ('win'); let d = J(r);
ok('the app gets both surveys, today\'s questions, for a summit nobody has edited', r.statusCode === 200 && d.surveys.sessions.qs.length === 4 && d.surveys.experience.qs.length === 9, d);
ok('the summit\'s name fills in the wording', d.surveys.experience.qs[1].q.includes('2027 Test Summit'), d.surveys.experience.qs[1].q);
r = await getQ('win', JO); d = J(r);
ok('MISMO Media sees them unlocked, with no answers yet', r.statusCode === 200 && d.stored === false && d.locked.experience === false && d.answers.experience === 0, d);
ok('the editor sees {summit} as a placeholder, not a name', d.surveys.experience.qs[1].q.includes('{summit}'));
r = await getQ('win', NOT); ok('someone who can\'t send alerts can\'t see the editor', r.statusCode === 403, r.statusCode);
r = await getQ('win', undefined); ok('the app\'s read needs no sign-in', r.statusCode === 200);
const ex = JSON.parse(JSON.stringify(J(await getQ('win', JO)).surveys.experience));
ex.qs.splice(2, 0, { id: 'q7', kind: 'several', req: false, q: 'Which days did you attend?', max: 2, opts: [{ id: 'mon', t: 'Monday' }, { id: 'tue', t: 'Tuesday' }, { id: 'wed', t: 'Wednesday' }] });
ex.qs[1].opts[0].t = 'Very satisfied!';
r = await save({ summit: 'win', survey: 'experience', ...ex }, NOT); ok('only alert senders can save', r.statusCode === 403, r.statusCode);
r = await save({ summit: 'win', survey: 'experience', ...ex });
ok('an alert sender adds a pick-several question and fixes wording', r.statusCode === 200, r.body);
d = J(await getQ('win'));
ok('the app gets the edited survey', d.surveys.experience.qs[2].id === 'q7' && d.surveys.experience.qs[1].opts[0].t === 'Very satisfied!', d.surveys.experience.qs.slice(0, 3));
ok('the other survey is untouched', d.surveys.sessions.qs.length === 4);
ok('another summit keeps today\'s questions', J(await getQ('old')).surveys.experience.qs.length === 9);
const bad = async (label, f) => { const x = JSON.parse(JSON.stringify(ex)); f(x); const rr = await save({ summit: 'win', survey: 'experience', ...x }); ok('refused: ' + label, rr.statusCode === 400, rr.body); };
await bad('two questions with the same id', x => { x.qs[3].id = 'q1'; });
await bad('a pick-one with one choice', x => { x.qs[1].opts = x.qs[1].opts.slice(0, 1); });
await bad('Yes/No with other choices', x => { const q = x.qs.find(q => q.kind === 'yesno'); q.opts = [{ id: 'y', t: 'Y' }, { id: 'n', t: 'N' }]; });
await bad('"show only when" naming a later question', x => { x.qs[0].when = ['q2', 'no']; });
await bad('two gift card drawings', x => { x.qs.push({ id: 'draw2', kind: 'draw', q: 'Again?' }); });
await bad('an unknown kind', x => { x.qs[0].kind = 'slider'; });
r = await answer('win', 'experience', 'dev-aaaaaaaaaaaaaaaa', { mode: 'virtual', q1: 'a', q7: ['mon', 'tue'], q2: 'no', q2why: 'Too far', q3: 'Good stream', q4: { a: 5, b: 'NA' }, q6: 'More coffee' }, 'pat@lender.example');
ok('an answer naming the choice ids is kept', r.statusCode === 200, r.body);
r = await answer('win', 'experience', 'dev-bbbbbbbbbbbbbbbb', { q1: 'Very Satisfied' }); ok('an answer naming a choice that isn\'t there is refused', r.statusCode === 400, r.body);
r = await answer('win', 'experience', 'dev-bbbbbbbbbbbbbbbb', { q7: ['mon', 'tue', 'wed'] }); ok('more picks than allowed are refused', r.statusCode === 400, r.body);
r = await answer('win', 'experience', 'dev-bbbbbbbbbbbbbbbb', { zz: 'x' }); ok('an answer to a question that isn\'t there is refused', r.statusCode === 400, r.body);
r = await answer('win', 'experience', 'dev-aaaaaaaaaaaaaaaa', { mode: 'in_person', q1: 'b' }); ok('one answer per phone: the same phone replaces its answer', r.statusCode === 200);
d = J(await getQ('win', JO));
ok('after the first answer, the survey is locked', d.locked.experience === true && d.locked.sessions === false && d.answers.experience === 1, d.locked);
const moved = JSON.parse(JSON.stringify(d.surveys.experience)); const L = moved.qs.length; [moved.qs[L - 2], moved.qs[L - 3]] = [moved.qs[L - 3], moved.qs[L - 2]];
r = await save({ summit: 'win', survey: 'experience', ...moved }); ok('locked: reordering is refused', r.statusCode === 409 && J(r).error === 'LOCKED', r.body);
const added = JSON.parse(JSON.stringify(d.surveys.experience)); added.qs.splice(5, 0, { id: 'q8', kind: 'text', q: 'New?' });
r = await save({ summit: 'win', survey: 'experience', ...added }); ok('locked: adding a question is refused', r.statusCode === 409);
const removed = JSON.parse(JSON.stringify(d.surveys.experience)); removed.qs.splice(4, 1);
r = await save({ summit: 'win', survey: 'experience', ...removed }); ok('locked: removing a question is refused', r.statusCode === 409);
const choice = JSON.parse(JSON.stringify(d.surveys.experience)); choice.qs[1].opts.pop();
r = await save({ summit: 'win', survey: 'experience', ...choice }); ok('locked: removing a choice is refused', r.statusCode === 409);
const req = JSON.parse(JSON.stringify(d.surveys.experience)); req.qs[2].req = true;
r = await save({ summit: 'win', survey: 'experience', ...req }); ok('locked: changing required is refused', r.statusCode === 409);
const typo = JSON.parse(JSON.stringify(d.surveys.experience)); typo.qs[2].q = 'Which days did you attend? (Pick up to 2)'; typo.qs[1].opts[1].t = 'Satisfied.'; typo.title = 'Share Your Summit Experience!';
r = await save({ summit: 'win', survey: 'experience', ...typo }); ok('locked: wording fixes are still allowed', r.statusCode === 200, r.body);
const sess = JSON.parse(JSON.stringify(d.surveys.sessions)); sess.qs.pop();
r = await save({ summit: 'win', survey: 'sessions', ...sess }); ok('the other survey, with no answers, can still be changed', r.statusCode === 200, r.body);
r = await call('GET', '/mymismo/staff/survey?summit=win', { tok: JO }); d = J(r);
ok('results carry the questions, with the fixed wording', r.statusCode === 200 && d.questions.experience.qs[2].q.includes('Pick up to 2') && d.questions.experience.title === 'Share Your Summit Experience!', d.questions && d.questions.experience.qs.slice(0, 3));
ok('results carry the answers, naming choice ids', d.experience.count === 1 && d.experience.responses[0].answers.q1 === 'b', d.experience);
ok('the drawing stays apart from the answers', d.drawing.includes('pat@lender.example') && !JSON.stringify(d.experience).includes('pat@lender'), d.drawing);
r = await answer('old', 'experience', 'dev-cccccccccccccccc', { mode: 'In Person', q1: 'Satisfied' });
ok('a summit with no edited copy still takes answers as before', r.statusCode === 200, r.body);
ok('nothing is emailed', mails.length === 0);
console.log(failed ? failed + ' FAILED' : 'all passed'); process.exit(failed ? 1 : 0);

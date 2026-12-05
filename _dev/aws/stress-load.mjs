/* MyMISMO load test: 200 attendees at once, and 100+ name tag scanners. Made-up people only.
 * A stand-in GitHub (real-world delays, 409s on stale saves, about 80 saves a minute), a stand-in S3 (real-world delays,
 * conditional writes) and a stand-in mail flow. One running copy of the relay (the hardest case: every per-copy limit
 * is shared by everyone). Run: node stress-load.mjs [venue|cell] */
import { createHmac, pbkdf2Sync, randomBytes, createECDH } from 'node:crypto';
const MODE = process.argv[2] || 'venue';   /* venue: every phone on the hotel wifi (one address); cell: each its own */
const ORIGIN = 'https://resources.example';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'mymismo-test-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail', MYMISMO_BUCKET: 'test' });
{ const vk = createECDH('prime256v1'); vk.generateKeys(); const u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); process.env.MYMISMO_VAPID_PUBLIC = u(vk.getPublicKey()); process.env.MYMISMO_VAPID_PRIVATE = u(vk.getPrivateKey()); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jit = (a, b) => a + Math.random() * (b - a);
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'c'); const repo = {};
const put = (key, data, message = 'seed') => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message }); };
const pb = pw => { const s = 'cc'.repeat(16); return `pbkdf2$1000$${s}$${pbkdf2Sync(pw, Buffer.from(s, 'hex'), 1000, 32, 'sha256').toString('hex')}`; };

/* ---- made-up summit: 200 attendees, 12 staff ---- */
const FIRST = new Date(Date.now() - 86400000).toISOString().slice(0, 10), LAST = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
const PEOPLE = [...Array(200)].map((_, i) => ({ e: `person${i}@company${i % 40}.example`, first: 'First' + i, last: 'Last' + i, company: 'Company ' + (i % 40), title: 'Title ' + i, reg: [String(2000000 + i)] }));
put('Org/SummitData:data/feed-mymismo-attendees.json', { updated: new Date().toISOString(), summits: { nola: { name: '2027 Winter Summit', first: FIRST, last: LAST, people: PEOPLE } } });
const STAFF = [...Array(12)].map((_, i) => `staff${i}@mismo.example`);
const access = {}; STAFF.forEach((e, i) => { access[e] = { name: 'Staff ' + i, hash: pb('x'), ...(i < 6 ? { platformAdmin: true } : {}), access: { mymismo: i < 4 ? 'admin' : 'staff', 'summit-hq': 'admin' } }; });
put('Org/Accounts:access.json', { people: access });
const CATS = ['Standards', 'Life of Loan', 'Glossary', 'How MISMO Works', 'Certs', 'Mortgage'], QS = [];
CATS.forEach((c, i) => { for (const lv of [1, 2, 3]) for (let k = 0; k < 12; k++) QS.push({ id: `q${i}-${lv}-${k}`, cat: c, q: `${c} ${lv} ${k}?`, choices: ['A' + k, 'B' + k, 'C' + k, 'D' + k], answer: k % 4, level: lv, source: 'https://example.org/s' }); });
put('Org/MyMismoData:trivia/questions.json', { questions: QS, finals: [{ id: 'f1', cat: 'Mortgage', clue: 'A made-up clue.', answers: ['fhfa'], response: 'What is the FHFA?', source: 'https://example.org/f' }] });
const bank = new Map(QS.map(q => [q.q, q]));
put('Org/Config:projects.json', { mymismo: { repo: 'Org/MyMismoData', origin: ORIGIN, writable: [], attendees: true, attendeeFeed: { repo: 'Org/SummitData', path: 'data/feed-mymismo-attendees.json' },
  trivia: true, scan: true, survey: true, push: true, alertSenders: [STAFF[0]] }, 'summit-hq': { repo: 'Org/SummitData', origin: ORIGIN, writable: ['data/'] } });

/* ---- stand-ins with real-world delays ---- */
const st = { ghGet: 0, ghPut: 0, ghPutRefused: 0, gh409: 0, s3Get: 0, s3Put: 0, s3_409: 0, mails: 0 };
const ghPutTimes = [];
const mails = [];
const R = (status, j, h = {}) => ({ status, ok: status < 300, headers: { get: k => h[k.toLowerCase()] ?? null }, json: async () => j, text: async () => '' });
globalThis.fetch = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  if (url === 'https://flow.example/mail') { await sleep(jit(300, 800)); st.mails++; mails.push(JSON.parse(opts.body)); return R(202, {}); }
  const m = String(url).match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)/);
  if (!m) return R(404, {});
  const key = m[1] + ':' + decodeURIComponent(m[2]), h = repo[key];
  if (method === 'GET') { st.ghGet++; await sleep(jit(120, 300)); const v = h && h[h.length - 1];
    if (!v) { const pre = key + '/', names = Object.keys(repo).filter(k => k.startsWith(pre) && !k.slice(pre.length).includes('/')).map(k => ({ name: k.slice(pre.length), type: 'file', sha: repo[k].at(-1).sha })); return names.length ? R(200, names) : R(404, {}); }
    return R(200, { sha: v.sha, content: Buffer.from(JSON.stringify(v.data)).toString('base64') }, { etag: '"' + v.sha + '"' }); }
  if (method === 'PUT') {
    await sleep(jit(450, 900));
    const now = Date.now(); while (ghPutTimes.length && ghPutTimes[0] < now - 60_000) ghPutTimes.shift();
    if (ghPutTimes.length >= 80) { st.ghPutRefused++; return R(403, { message: 'You have exceeded a secondary rate limit' }); }   /* GitHub: about 80 saves a minute */
    ghPutTimes.push(now); st.ghPut++;
    const body = JSON.parse(opts.body), cur = h && h[h.length - 1];
    if ((cur ? cur.sha : undefined) !== (body.sha || undefined)) { st.gh409++; return R(409, {}); }
    put(key, JSON.parse(Buffer.from(body.content, 'base64').toString()), body.message); return R(200, { content: { sha: repo[key].at(-1).sha } });
  }
  return R(405, {});
};
const S3 = new Map(); let tag = 1;
const store = {
  async get(k) { st.s3Get++; await sleep(jit(15, 45)); const v = S3.get(k); return v ? { status: 200, body: v.body, etag: v.etag } : { status: 404 }; },
  async put(k, body, etag) { st.s3Put++; await sleep(jit(35, 90)); const v = S3.get(k); if (etag ? !v || v.etag !== etag : !!v) { st.s3_409++; return { status: 409 }; } const e = '"e' + (tag++) + '"'; S3.set(k, { body, etag: e }); return { status: 200, etag: e }; },
  async list(prefix, deep) { await sleep(jit(25, 60)); return [...S3.keys()].filter(k => k.startsWith(prefix) && (deep || !k.slice(prefix.length).includes('/'))).map(k => ({ name: k.slice(prefix.length), sha: S3.get(k).etag })); }
};
const mod = await import('./index.mjs');
const { handler } = mod; mod.__setHotStore(store, 'Org/MyMismoData');

/* ---- measuring ---- */
const M = {};
const LAMBDA_TIMEOUT = 20_000;
const J = r => { try { return JSON.parse(r.body); } catch { return {}; } };
let ipN = 0;
async function call(label, method, path, { body, tok, ip } = {}) {
  const [rp, qs] = path.split('?'), t0 = Date.now();
  const r = await handler({ rawPath: rp, rawQueryString: qs || '', queryStringParameters: qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined,
    requestContext: { http: { method, sourceIp: MODE === 'venue' ? '198.51.100.7' : (ip || '203.0.' + (113 + (ipN++ % 100)) + '.' + (ipN % 250)) } },
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const ms = Date.now() - t0, m = M[label] = M[label] || { n: 0, ok: 0, busy429: 0, fail5xx: 0, other: 0, timeout: 0, ms: [] };
  m.n++; m.ms.push(ms); if (ms > LAMBDA_TIMEOUT) m.timeout++;
  if (r.statusCode < 300) m.ok++; else if (r.statusCode === 429) m.busy429++; else if (r.statusCode >= 500) m.fail5xx++; else { m.other++; m.last = r.statusCode + ' ' + String(r.body).slice(0, 120); }
  return r;
}
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
function report(title) {
  console.log('\n== ' + title + ' ==');
  console.log('step'.padEnd(30) + 'tries  ok   busy(429) failed(5xx) other  typical  slowest  over20s');
  for (const [k, m] of Object.entries(M)) console.log(k.padEnd(30) + String(m.n).padStart(5) + String(m.ok).padStart(5) + String(m.busy429).padStart(8) + String(m.fail5xx).padStart(10) + String(m.other).padStart(9) + String(pct(m.ms, 0.5) + 'ms').padStart(9) + String(pct(m.ms, 0.99) + 'ms').padStart(9) + String(m.timeout).padStart(8) + (m.last ? '  [' + m.last + ']' : ''));
  for (const k of Object.keys(M)) delete M[k];
}
const spread = (n, windowMs, fn) => Promise.all([...Array(n)].map((_, i) => sleep(Math.random() * windowMs).then(() => fn(i))));
const codeFor = email => { const mm = mails.filter(x => x.to === email).at(-1); return mm && (mm.subject.match(/^(\d{6}) /) || [])[1]; };
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const staffTok = email => { const now = Math.floor(Date.now() / 1000); const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), bd = b64u(JSON.stringify({ sub: email, name: 'X', iat: now, exp: now + 3600 })); return head + '.' + bd + '.' + b64u(createHmac('sha256', process.env.AUTH_SECRET).update(head + '.' + bd).digest()); };
const T0 = Date.now();

/* ======== 1. 200 attendees: the whole room signs in in 2 minutes ======== */
const tok = [], me = [];
await spread(200, 120_000, async i => {
  const p = PEOPLE[i], started = Date.now() - 9000;
  let r = await call('att sign-in: ask for code', 'POST', '/mymismo/att/code', { body: { email: p.e, summit: 'nola', startedAt: started } });
  for (let k = 0; k < 20 && !codeFor(p.e); k++) await sleep(300);
  r = await call('att sign-in: enter code', 'POST', '/mymismo/att/verify', { body: { email: p.e, summit: 'nola', code: codeFor(p.e) } });
  if (r.statusCode !== 200) { await sleep(jit(3000, 8000)); r = await call('att sign-in: enter code (again)', 'POST', '/mymismo/att/verify', { body: { email: p.e, summit: 'nola', code: codeFor(p.e) } }); }
  const d = J(r); tok[i] = d.token; me[i] = d.me && d.me.id;
  /* the app opening after sign-in */
  await Promise.all([call('app opens: me', 'GET', '/mymismo/att/me', { tok: tok[i] }), call('app opens: alerts', 'GET', '/mymismo/push/alerts?summit=nola', { tok: tok[i] }),
    call('app opens: slides', 'GET', '/mymismo/slides/have?summit=nola', { tok: tok[i] }), call('app opens: renew', 'POST', '/mymismo/att/renew', { tok: tok[i], body: {} })]);
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/' + randomBytes(20).toString('hex'), keys: { p256dh: b64u(Buffer.concat([Buffer.from([4]), randomBytes(64)])), auth: b64u(randomBytes(16)) } };
  await call('turn on alerts', 'POST', '/mymismo/push/subscribe', { tok: tok[i], body: { sub, summit: 'nola' } });
});
report(`1. 200 attendees sign in within 2 minutes (${MODE === 'venue' ? 'all on the hotel wifi' : 'each on their own phone signal'})`);

if (!process.env.SKIP) {
/* ======== 2. a busy break: directory, profiles, messages, opening the app again ======== */
await spread(200, 60_000, async i => {
  if (!tok[i]) return;
  await call('directory', 'GET', '/mymismo/att/directory', { tok: tok[i] });
  if (i % 2 === 0) await call('save profile', 'PUT', '/mymismo/att/profile', { tok: tok[i], body: { about: 'Working on digital closings ' + i, title: 'Title ' + i, company: 'Company ' + (i % 40), hidden: false } });
  const to = me[(i + 1 + Math.floor(Math.random() * 198)) % 200]; if (to) await call('send a message', 'POST', '/mymismo/att/message', { tok: tok[i], body: { to, text: 'Coffee at the break? from ' + i } });
  await call('read messages', 'GET', '/mymismo/att/messages', { tok: tok[i] });
  await call('app opens again: alerts', 'GET', '/mymismo/push/alerts?summit=nola', { tok: tok[i] });
  await call('app opens again: slides', 'GET', '/mymismo/slides/have?summit=nola', { tok: tok[i] });
  await call('attendee Who I Met lookup', 'POST', '/mymismo/scan/lookup', { tok: tok[i], body: { summit: 'nola', regs: [String(2000000 + ((i * 7) % 200))] } });
});
report('2. A busy break: 200 people browse, save profiles and message each other within 1 minute');

/* ======== 3. Trivia: 120 people play the Board at the same time ======== */
const ttok = [];
await spread(120, 30_000, async i => {
  const p = PEOPLE[i];
  await call('trivia: ask for code', 'POST', '/mymismo/trivia/code', { body: { email: p.e, startedAt: Date.now() - 9000 } });
  for (let k = 0; k < 20 && !codeFor(p.e); k++) await sleep(300);
  const r = await call('trivia: enter code', 'POST', '/mymismo/trivia/verify', { body: { email: p.e, code: codeFor(p.e), first: p.first, last: p.last } });
  ttok[i] = J(r).token;
  await call('trivia: leaderboard', 'GET', '/mymismo/trivia/board', { tok: ttok[i] });
  await call('trivia: championship', 'GET', '/mymismo/trivia/champ', { tok: ttok[i] });
  const s = await call('trivia: start a board', 'POST', '/mymismo/trivia/play/start', { tok: ttok[i], body: {} });
  if (s.statusCode !== 200) return;
  const cells = [0, 1, 2, 3, 4, 5].map(c => c + '-0').concat([0, 1, 2].map(c => c + '-1'));
  for (const cell of cells) {
    const q = J(await call('trivia: pick a square', 'POST', '/mymismo/trivia/play/pick', { tok: ttok[i], body: { cell } })); if (!q.q) continue;
    await sleep(jit(2500, 6000));
    const real = bank.get(q.q), good = real ? q.choices.indexOf(real.choices[real.answer]) : 0;
    await call('trivia: answer', 'POST', '/mymismo/trivia/play/answer', { tok: ttok[i], body: { cell, choice: Math.random() < 0.7 ? good : (good + 1) % 4 } });
  }
  await call('trivia: end the board', 'POST', '/mymismo/trivia/play/end', { tok: ttok[i], body: {} });
  await call('trivia: leaderboard', 'GET', '/mymismo/trivia/board', { tok: ttok[i] });
});
report('3. Trivia: 120 people sign in and play the Board at the same time');

}
/* ======== 4. the closing session: 200 people send the survey in 2 minutes ======== */
await spread(200, 120_000, async i => {
  await call('send the survey', 'POST', '/mymismo/survey/answer', { tok: tok[i], body: { summit: 'nola', survey: 'experience', device: 'dev' + String(i).padStart(14, '0'), answers: { overall: 'Very good', nps: '9' }, drawing: i % 3 ? PEOPLE[i].e : '' } });
});
report('4. The closing session: 200 people send the summit survey within 2 minutes');

/* ======== 5. name tag scanning: 100 helpers + 12 staff scanning at once, for 3 minutes ======== */
const helpers = [];
for (let i = 0; i < 100; i++) { const r = await call('staff: make a helper link', 'POST', '/mymismo/scan/helper', { tok: staffTok(STAFF[i % 12]), body: { summit: 'nola', ses: 'tp:S' + (i % 20), name: 'Helper ' + i, hours: 4 } }); helpers.push(J(r).token); }
let sentCI = 0, sentNotes = 0, sentTouch = 0; const scanEnd = Date.now() + 180_000;
const scanner = async (tk, ses, staff) => {
  await call('scanner: who am I', 'GET', '/mymismo/scan/me', { tok: tk });
  while (Date.now() < scanEnd) {
    const batch = [...Array(1 + Math.floor(Math.random() * 4))].map(() => ({ id: 'c' + randomBytes(8).toString('hex'), ses, reg: String(2000000 + Math.floor(Math.random() * 200)), at: Date.now() }));
    await call('scanner: name lookup', 'POST', '/mymismo/scan/lookup', { tok: tk, body: { summit: 'nola', regs: batch.map(b => b.reg) } });
    const r = await call('scanner: send check-ins', 'POST', '/mymismo/scan/checkins', { tok: tk, body: { summit: 'nola', items: batch } });
    if (r.statusCode === 200) sentCI += batch.length;
    if (staff) {
      const met = { id: 'm' + randomBytes(8).toString('hex'), kind: 'met', reg: batch[0].reg, note: 'Talked about eNotes', at: Date.now() };
      const tp = { id: 't' + randomBytes(8).toString('hex'), kind: 'touch', reg: batch[0].reg, rate: 'Warm', note: 'Follow up on membership', at: Date.now() };
      const items = staff === 'staff' ? [met, tp] : [met];
      const n = await call(staff === 'staff' ? 'staff: Who I Met + touchpoint' : 'facilitator: Who I Met', 'POST', '/mymismo/scan/notes', { tok: tk, body: { summit: 'nola', items } });
      if (n.statusCode === 200) { sentNotes++; if (staff === 'staff') sentTouch++; }
      if (Math.random() < 0.3) await call('staff: Attendance Now', 'GET', '/mymismo/scan/checkins?summit=nola', { tok: tk });
    }
    await sleep(jit(2000, 6000));   /* the app sends what it has every few seconds */
  }
};
await Promise.all([...helpers.map((h, i) => scanner(h, 'tp:S' + (i % 20), false)), ...STAFF.map((e, i) => scanner(staffTok(e), 'tp:S' + Math.floor(Math.random() * 20), i < 6 ? 'staff' : 'fac')),
  /* and 200 attendees using Who I Met on each other's badges at the same time */
  spread(200, 170_000, async i => { for (let k = 0; k < 3; k++) await call('attendee Who I Met lookup', 'POST', '/mymismo/scan/lookup', { tok: tok[i], body: { summit: 'nola', regs: [String(2000000 + Math.floor(Math.random() * 200))] } }); })]);
report('5. Name tag scanning: 112 scanners (100 helpers, 12 staff) for 3 minutes, plus 200 attendees using Who I Met');
let haveCI = 0; for (const k of S3.keys()) if (k.startsWith('scan/nola/checkins/')) haveCI += Object.keys(JSON.parse(S3.get(k).body).docs || {}).length;
const tps = S3.has('scan/nola/touchpoints.json') ? Object.keys(JSON.parse(S3.get('scan/nola/touchpoints.json').body).docs).length : 0;
let haveMet = 0; for (const k of S3.keys()) if (k.startsWith('scan/nola/notes/')) haveMet += Object.values(JSON.parse(S3.get(k).body).docs || {}).filter(d => d.kind === 'met').length;
console.log('check-ins the server said it saved:', sentCI, ' check-ins actually kept:', haveCI);
console.log('Who I Met notes saved:', sentNotes, ' kept:', haveMet, '   touchpoints saved:', sentTouch, ' kept on the shared touchpoint list:', tps);
/* the 15-minute copy of scan/ to GitHub for Meeting Trackers and Member 360 */
const g0 = st.ghPut, r0 = st.ghPutRefused, tm = Date.now();
const mr = await handler({ mymismoMirror: true });
console.log('copy to GitHub for Meeting Trackers and Member 360:', JSON.stringify(mr).slice(0, 200), ' GitHub saves', st.ghPut - g0, ' refused', st.ghPutRefused - r0, ' took', Math.round((Date.now() - tm) / 1000) + 's');

/* ---- did everything land? ---- */
const s3j = k => S3.has(k) ? JSON.parse(S3.get(k).body) : null;
const gh = k => { const h = repo['Org/MyMismoData:' + k]; return h ? h.at(-1).data : null; };
const ppl = s3j('att/nola/people.json'), msgs = s3j('att/nola/messages.json'), subs = s3j('push/subs.json');
const survey = s3j('survey/nola/experience.json') || gh('survey/nola/experience.json');
console.log('\n== What was saved ==');
console.log('attendees signed in (have an entry):', ppl ? Object.keys(ppl.docs).length : 0, 'of', tok.filter(Boolean).length, 'with a token');
console.log('profiles with an About line:', ppl ? Object.values(ppl.docs).filter(d => /digital closings/.test(d.about || '')).length : 0);
console.log('messages kept:', msgs ? Object.values(msgs.docs || {}).length + ' threads, ' + JSON.stringify(msgs).split('Coffee at the break').length - 1 + ' messages' : 0);
console.log('phones with alerts on:', subs ? Object.keys(subs.docs).length : 0);
console.log('trivia boards scored:', [...S3.keys()].filter(k => k.startsWith('trivia/plays/')).length, 'players');
console.log('survey answers kept:', survey ? Object.keys(survey.docs).length : 0, '(kept in', S3.has('survey/nola/experience.json') ? 'S3)' : 'GitHub)');
console.log('\nGitHub: reads', st.ghGet, ' saves', st.ghPut, ' saves refused for the rate limit', st.ghPutRefused, ' collisions', st.gh409);
console.log('S3: reads', st.s3Get, ' saves', st.s3Put, ' collisions (retried)', st.s3_409, '   mail sent', st.mails, '   total time', Math.round((Date.now() - T0) / 1000) + 's');
process.exit(0);

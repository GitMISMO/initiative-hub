/* Relay request 14: form passes for the public forms that send straight to Power Automate (Jonna, Dec 4, 2026).
 * Run: node test-r14-pass.mjs. A pass from the form's page (Turnstile-checked when switched on), checked once by the
 * flow. The stand-in GitHub and Cloudflare are test-r12-edge.mjs's. */
import { pbkdf2Sync } from 'node:crypto';
const ORIGIN = 'https://resources.example', SITE = 'https://collaborate.mismo.org', WWW = 'https://www.mismo.org';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'test-signing-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail' });
const pb = pw => { const s = 'cc'.repeat(16); return `pbkdf2$1000$${s}$${pbkdf2Sync(pw, Buffer.from(s, 'hex'), 1000, 32, 'sha256').toString('hex')}`; };
const PW = 'A-Long-Enough-Pass-1';
const people = { 'perry@example.org': { name: 'Perry Williams', hash: pb(PW), platformAdmin: true, access: {}, group: 'staff' },
  'kellie@example.org': { name: 'Kellie Stoll', hash: pb(PW), access: { glossary: 'staff', 'glossary-data': 'staff', 'hub-requests': 'staff' }, group: 'staff' } };
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'b'); const T0 = Date.parse('2026-10-07T12:00:00Z'); let tick = 0;
const repo = {};   // "repo:path" -> [{ sha, data, message, author, date }] newest last
const put = (key, data, message = 'seed', author = 'Seed') => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message, author, date: new Date(T0 + (tick++) * 60000).toISOString() }); };
const mails = []; const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64');
let DELAY = 0, inFlight = 0, maxInFlight = 0, ghCalls = 0;
const stub = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  if (url === 'https://flow.example/mail') { mails.push(JSON.parse(opts.body)); return { status: 202, json: async () => ({}) }; }
  if (url === 'https://api.anthropic.com/v1/messages') return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ content: [{ type: 'text', text: 'Hello' }], model: 'claude-sonnet-5-5', usage: { input_tokens: 120, output_tokens: 30 } }) };
  const cm = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/commits\?(.*)$/);
  if (cm) { const q = new URLSearchParams(cm[2]); const h = repo[cm[1] + ':' + q.get('path')] || [];
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => h.map((v, i) => ({ sha: v.sha, commit: { message: v.message, author: { name: v.author, date: v.date } }, parents: i ? [{ sha: h[i - 1].sha }] : [] })).reverse() }; }
  const m = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)(?:\?ref=([^&]+))?/);
  if (!m) return { status: 404, ok: false, headers: { get: () => null }, json: async () => ({}) };
  const key = m[1] + ':' + decodeURIComponent(m[2]), h = repo[key], ref = m[3] && decodeURIComponent(m[3]);
  if (method === 'GET') { const v = h && (ref && ref.length === 40 ? h.find(x => x.sha === ref) : h[h.length - 1]);
    return v ? { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ sha: v.sha, content: b64(v.data) }) } : { status: 404, ok: false, headers: { get: () => null }, json: async () => ({}) }; }
  if (method === 'PUT') { const body = JSON.parse(opts.body), cur = h && h[h.length - 1];
    if ((cur ? cur.sha : undefined) !== (body.sha || undefined)) return { status: 409, ok: false, headers: { get: () => null }, json: async () => ({ message: 'conflict' }) };
    put(key, JSON.parse(Buffer.from(body.content, 'base64').toString()), body.message, (body.author && body.author.name) || 'Relay');
    return { status: cur ? 200 : 201, ok: true, headers: { get: () => null }, json: async () => ({ content: { sha: repo[key][repo[key].length - 1].sha } }) }; }
  return { status: 405, ok: false, headers: { get: () => null }, json: async () => ({}) };
};
let VERIFY = { mode: 'ok' }; const verifies = [];
globalThis.fetch = async (url, opts) => {
  if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
    const f = new URLSearchParams(String(opts.body)); verifies.push(Object.fromEntries(f));
    if (VERIFY.mode === 'down') throw new Error('connect ETIMEDOUT');
    return { status: 200, ok: true, json: async () => (VERIFY.mode === 'ok' && f.get('response') === 'good-token' ? { success: true, hostname: 'resources.mismo.org' } : f.get('response') === 'other-site' ? { success: true, hostname: 'example.com' } : { success: false, 'error-codes': ['invalid-input-response'] }) };
  }
  if (!String(url).startsWith('https://api.github.com/')) return stub(url, opts);
  ghCalls++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
  try { if (DELAY) await new Promise(done => setTimeout(done, DELAY)); return await stub(url, opts); } finally { inFlight--; }
};
const relay = await import(process.env.RELAY_FILE || './index.mjs'); const { handler } = relay;
let failed = 0; const ok = (n, c, d) => { if (!c) failed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 300))); };
const J = r => JSON.parse(r.body);
const callWith = h => (m, project, path, token, body) => h({ rawPath: `/${project}${path}`, requestContext: { http: { method: m } }, headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
const call = callWith(handler);
const reset = () => relay.__resetAccessCache && relay.__resetAccessCache();
const PROJECTS = extra => ({ hub: { repo: 'Org/Hub', origin: ORIGIN, writable: ['data/'] },
  'glossary-data': { repo: 'Org/Gloss', origin: ORIGIN, writable: ['data/'], formOrigins: [SITE, 'HTTPS://WWW.MISMO.ORG', 'http://plain.example', 'https://slash.example/', 'https://path.example/x', 'https://a.example', 'https://b.example', 'https://c.example', 'https://sixth.example'] },
  'hub-requests': { repo: 'Org/Req', origin: ORIGIN, writable: ['data/'], formOrigins: [SITE] },
  'mismo-link': { repo: 'Org/Link', origin: ORIGIN, writable: ['data/'], formOrigins: [SITE] }, ...extra });
put('Org/Config:projects.json', PROJECTS());
put('Org/Accounts:access.json', { people });


const ACAO = r => r.headers && (r.headers['Access-Control-Allow-Origin'] || r.headers['access-control-allow-origin']);
const warns = []; const cw = console.warn; console.warn = (...a) => { warns.push(a.join(' ')); };
const term = () => ({ kind: 'new', term: 'Rate Lock Extension Fee', definition: 'A fee the borrower pays to keep a locked rate past its expiry.', why: '', sourceRef: '', name: 'Jordan Park', organization: 'Example Lending', email: 'jordan@example.com', website: '', startedAt: Date.now() - 60000 });
const req = (project, path, { m = 'POST', ip = '203.0.113.9', h = {}, body } = {}) => handler({ rawPath: project ? `/${project}${path}` : path, requestContext: { http: { method: m, sourceIp: ip } }, headers: { origin: ORIGIN, 'content-type': 'application/json', ...h }, body: body === undefined ? undefined : JSON.stringify(body) });
const newProjects = extra => { put('Org/Config:projects.json', PROJECTS(extra)); relay.__resetProjectsCache(); };
let r;
const pass = (project, body, h = {}, ip = '203.0.113.40') => req(project, '/forms/pass', { ip, h, body });
const check = (project, body) => handler({ rawPath: `/${project}/forms/pass/check`, requestContext: { http: { method: 'POST', sourceIp: '20.42.0.1' } }, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
delete process.env.TURNSTILE_SECRET; delete process.env.TURNSTILE_SECRET_KEY; delete process.env.EDGE_SECRET; delete process.env.EDGE_ENFORCE;

/* 1. Switched off until projects.json lists the forms */
r = await pass('hub', { form: 'amsp' });
ok('no passForms on the project: /forms/pass answers 404', r.statusCode === 404, r.statusCode);
r = await check('hub', { pass: 'x' });
ok('...and so does /forms/pass/check', r.statusCode === 404, r.statusCode);

/* 2. Switched on */
newProjects({ forms: { repo: 'Org/Site', origin: ORIGIN, writable: [], passForms: ['amsp', 'cmsp', 'comment', 'Bad Name', 'membership-application'], formOrigins: [WWW] } });
r = await pass('forms', { form: 'amsp' });
ok('a listed form gets a pass', r.statusCode === 200 && /^fp1\.amsp\.\d{13}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/.test(J(r).pass) && Date.parse(J(r).expiresAt) > Date.now() + 29 * 60000, { s: r.statusCode, b: J(r) });
ok('...answered to the form\'s own site', ACAO(r) === ORIGIN, ACAO(r));
const p1 = J(r).pass;
r = await pass('forms', { form: 'points' });
ok('a form the project doesn\'t list: 400 FORM', r.statusCode === 400 && J(r).error === 'FORM', J(r));
r = await pass('forms', { form: 'Bad Name' });
ok('a badly named entry in passForms is ignored', r.statusCode === 400, r.statusCode);
r = await req('forms', '/forms/pass', { h: { origin: 'https://evil.example' }, body: { form: 'amsp' } });
ok('from another website: 403 ORIGIN', r.statusCode === 403 && J(r).error === 'ORIGIN', J(r));
r = await req('forms', '/forms/pass', { h: { origin: WWW }, body: { form: 'cmsp' } });
ok('from a website in formOrigins (www.mismo.org): a pass, answered to that site', r.statusCode === 200 && ACAO(r) === WWW, { s: r.statusCode, a: ACAO(r) });
r = await req('forms', '/forms/pass', { m: 'OPTIONS', h: { origin: WWW } });
ok('...and its preflight allows that site and the Turnstile header', r.statusCode === 204 && ACAO(r) === WWW && /X-Turnstile-Token/.test(r.headers['Access-Control-Allow-Headers']), r.headers);

/* 3. The flow's check */
r = await check('forms', { pass: p1, form: 'amsp' });
ok('the flow checks a good pass: 200 with the form', r.statusCode === 200 && J(r).ok === true && J(r).form === 'amsp', J(r));
r = await check('forms', { pass: p1, form: 'amsp' });
ok('the same pass a second time: 403 PASS_USED', r.statusCode === 403 && J(r).error === 'PASS_USED', J(r));
r = await pass('forms', { form: 'comment' }); const p2 = J(r).pass;
r = await check('forms', { pass: p2, form: 'amsp' });
ok('a Comment pass sent with an AMSP application: 403 PASS_FORM', r.statusCode === 403 && J(r).error === 'PASS_FORM', J(r));
r = await check('forms', { pass: p2 });
ok('...the same pass checked without naming a form: good (the flow may leave form out)', r.statusCode === 200 && J(r).form === 'comment', J(r));
const parts = J(await pass('forms', { form: 'amsp' })).pass.split('.');
r = await check('forms', { pass: [parts[0], 'cmsp', parts[2], parts[3], parts[4]].join('.') });
ok('a pass with its form changed: 403 PASS_BAD', r.statusCode === 403 && J(r).error === 'PASS_BAD', J(r));
r = await check('forms', { pass: [parts[0], parts[1], String(Number(parts[2]) + 1), parts[3], parts[4]].join('.') });
ok('a pass with its time changed: 403 PASS_BAD', r.statusCode === 403 && J(r).error === 'PASS_BAD', J(r));
r = await check('forms', { pass: 'nonsense' });
ok('nonsense: 403 PASS_BAD', r.statusCode === 403 && J(r).error === 'PASS_BAD', J(r));
r = await check('forms', {});
ok('no pass at all: 403 PASS_BAD', r.statusCode === 403 && J(r).error === 'PASS_BAD', J(r));
newProjects({ forms: { repo: 'Org/Site', origin: ORIGIN, writable: [], passForms: ['amsp', 'cmsp', 'comment'] }, other: { repo: 'Org/Other', origin: ORIGIN, writable: [], passForms: ['amsp'] } });
const p3 = J(await pass('forms', { form: 'amsp' })).pass;
r = await check('other', { pass: p3 });
ok('a pass from one project doesn\'t pass in another: 403 PASS_BAD', r.statusCode === 403 && J(r).error === 'PASS_BAD', J(r));
const realNow = Date.now; Date.now = () => realNow() + 31 * 60000;
r = await check('forms', { pass: p3 });
Date.now = realNow;
ok('a pass more than 30 minutes old: 403 PASS_EXPIRED', r.statusCode === 403 && J(r).error === 'PASS_EXPIRED', J(r));
const p4 = J(await pass('forms', { form: 'cmsp' })).pass;
newProjects({ forms: { repo: 'Org/Site', origin: ORIGIN, writable: [], passForms: ['amsp'] } });
r = await check('forms', { pass: p4 });
ok('a form taken off passForms after its pass was given: 403 PASS_FORM', r.statusCode === 403 && J(r).error === 'PASS_FORM', J(r));

/* 4. Turnstile, once switched on */
newProjects({ forms: { repo: 'Org/Site', origin: ORIGIN, writable: [], passForms: ['amsp'], turnstile: true } });
r = await pass('forms', { form: 'amsp' });
ok('"turnstile": true but no key set yet: a pass as before', r.statusCode === 200, r.statusCode);
process.env.TURNSTILE_SECRET_KEY = 'ts-secret';
r = await pass('forms', { form: 'amsp' }, {}, '203.0.113.41');
ok('key set: no token, 403 CHECK_NEEDED', r.statusCode === 403 && J(r).error === 'CHECK_NEEDED', J(r));
r = await pass('forms', { form: 'amsp' }, { 'x-turnstile-token': 'bad-token' }, '203.0.113.41');
ok('a failed check: 403 CHECK_FAILED', r.statusCode === 403 && J(r).error === 'CHECK_FAILED', J(r));
r = await pass('forms', { form: 'amsp' }, { 'x-turnstile-token': 'good-token' }, '203.0.113.41');
ok('a good check: a pass', r.statusCode === 200 && /^fp1\.amsp\./.test(J(r).pass), J(r));
const p5 = J(r).pass;
r = await check('forms', { pass: p5 });
ok('...which the flow\'s check takes (the check itself needs no Turnstile token)', r.statusCode === 200, J(r));
delete process.env.TURNSTILE_SECRET_KEY;

/* 5. Limits */
let last;
for (let i = 0; i < 31; i++) last = await pass('forms', { form: 'amsp' }, {}, '198.51.100.77');
ok('31st pass in an hour from one address: 429', last.statusCode === 429 && J(last).error === 'RATE_LIMITED', last.statusCode);
r = await pass('forms', { form: 'amsp' }, {}, '198.51.100.78');
ok('...another address is unaffected', r.statusCode === 200, r.statusCode);
r = await req('forms', '/forms/pass', { body: { form: 'amsp', pad: 'x'.repeat(5000) } });
ok('a body over 4 kB: 413', r.statusCode === 413, r.statusCode);

console.warn = cw;
console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);

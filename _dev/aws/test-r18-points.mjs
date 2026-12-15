/* MBA Relay Request 18 (CN-598): the points link code and lookup. Run: node test-r18-points.mjs. Stand-ins as test-r14-pass.mjs. */
import { pbkdf2Sync } from 'node:crypto';
const ORIGIN = 'https://resources.example', SITE = 'https://collaborate.mismo.org', WWW = 'https://www.mismo.org';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'test-signing-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail', MAIL_FLOW_SECRET: 'flow-secret-x' });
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

const flow = (project, path, body, secret = 'flow-secret-x') => req(project, path, { ip: '20.42.0.1', h: { ...(secret ? { 'x-mismo-flow': secret } : {}), origin: undefined }, body });
const whois = (project, code, ip = '203.0.113.50', origin) => req(project, '/forms/points/whois', { ip, h: origin ? { origin } : {}, body: { code } });
const packed = o => JSON.stringify(o);
put('Org/M360:data/peoplelist.json', { updated: 'x', pieces: { ver: 'v1', n: 2, companies: 3 } });
put('Org/M360:data/peoplelist-0.json', { ver: 'v1', i: 0, n: 2, companiesPacked: packed([{ k: 'c1', n: 'Acme Lending', cid: '1', m: 1, p: [['Ann Marie Lee', 'VP Compliance', 'Ann.Lee@acme.example'], ['Bo Chan', '', 'bo@acme.example']] }]) });
put('Org/M360:data/peoplelist-1.json', { ver: 'v1', i: 1, n: 2, companiesPacked: packed([{ k: 'c2', n: 'Beta Bank', cid: '2', m: 0, p: [['Cy Dunn', 'CTO', 'cy@beta.example']] }]) });
put('Org/M360:data/engage-webreg.json', { doc: { rows: [['83571', '1', 'c2', 'Dee Webb', 'Analyst', 'dee@beta.example', '2026-11-04'], ['1', '2', 'c9', 'Eve Fox', 'Mgr', 'ann.lee@acme.example', '2026-11-04']] } });
put('Org/Cms:data/db-ind-people.json', { docs: { p1: { first: 'Fay', last: 'Gold', title: 'Director', company: 'Gamma Co', email: 'fay@gamma.example', formerEmails: ['fay.old@gamma.example'] } } });
newProjects({ forms: { repo: 'Org/Site', origin: ORIGIN, writable: [], formOrigins: [WWW], pointsWhois: true }, 'member-360': { repo: 'Org/M360', origin: ORIGIN, writable: [] }, cms: { repo: 'Org/Cms', origin: ORIGIN, writable: [] }, nowhois: { repo: 'Org/Site', origin: ORIGIN, writable: [] } });

r = await flow('nowhois', '/forms/points/sign', { email: 'a@b.example' });
ok('project without pointsWhois: sign answers 404', r.statusCode === 404, r.statusCode);
r = await whois('nowhois', 'x.y');
ok('...and whois answers 404', r.statusCode === 404, r.statusCode);
r = await flow('forms', '/forms/points/sign', { email: 'ann.lee@acme.example' }, 'wrong');
ok('sign with the wrong flow secret: 403', r.statusCode === 403 && J(r).error === 'FLOW_ONLY', J(r));
r = await flow('forms', '/forms/points/sign', { email: 'ann.lee@acme.example' }, '');
ok('sign with no flow secret: 403', r.statusCode === 403, r.statusCode);
r = await flow('forms', '/forms/points/sign', { email: 'not an email' });
ok('sign with a bad email: 400', r.statusCode === 400, r.statusCode);
r = await flow('forms', '/forms/points/sign', { email: ' Ann.Lee@Acme.example ' });
const code = J(r).code;
ok('sign from the flow: a code', r.statusCode === 200 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(code), r.statusCode);
ok('the code is not the email in plain text', !code.includes('acme'), code);
r = await whois('forms', code);
ok('whois: Member 360 people list first (name split, title, company)', r.statusCode === 200 && J(r).first === 'Ann Marie' && J(r).last === 'Lee' && J(r).title === 'VP Compliance' && J(r).company === 'Acme Lending', J(r));
ok('...only those four fields, no email', Object.keys(J(r)).sort().join() === 'company,first,last,title', J(r));
ok('...answered to the form site', ACAO(r) === ORIGIN, ACAO(r));
const c2 = J(await flow('forms', '/forms/points/sign', { email: 'dee@beta.example' })).code;
r = await whois('forms', c2, '203.0.113.51');
ok('then webinar registrations (company from the org key)', J(r).first === 'Dee' && J(r).last === 'Webb' && J(r).company === 'Beta Bank' && J(r).title === 'Analyst', J(r));
const c3 = J(await flow('forms', '/forms/points/sign', { email: 'fay.old@gamma.example' })).code;
r = await whois('forms', c3, '203.0.113.52');
ok('then the CMS (a former email counts)', J(r).first === 'Fay' && J(r).company === 'Gamma Co', J(r));
const c4 = J(await flow('forms', '/forms/points/sign', { email: 'nobody@nowhere.example' })).code;
r = await whois('forms', c4, '203.0.113.53');
ok('an email on no record: {}', r.statusCode === 200 && Object.keys(J(r)).length === 0, J(r));
const [pt, sg] = code.split('.');
const forged = b64 => b64 + '.' + sg;
const fakePart = Buffer.from(JSON.stringify({ e: 'cy@beta.example', x: Date.now() + 1e9 })).toString('base64url');
r = await whois('forms', forged(fakePart), '203.0.113.54');
ok('a code with its email changed: {}', Object.keys(J(r)).length === 0, J(r));
r = await whois('forms', 'cy@beta.example', '203.0.113.54');
ok('a typed email is not a code: {}', r.statusCode === 200 && Object.keys(J(r)).length === 0, J(r));
const realNow = Date.now; Date.now = () => realNow() + 15 * 86400000;
r = await whois('forms', code, '203.0.113.55'); Date.now = realNow;
ok('a code older than 14 days: {}', Object.keys(J(r)).length === 0, J(r));
r = await whois('forms', code, '203.0.113.56', 'https://evil.example');
ok('from another website: 403 ORIGIN', r.statusCode === 403 && J(r).error === 'ORIGIN', J(r));
r = await whois('forms', code, '203.0.113.57', WWW);
ok('from www.mismo.org (formOrigins): works, answered to it', J(r).first === 'Ann Marie' && ACAO(r) === WWW, { j: J(r), a: ACAO(r) });
r = await req('forms', '/forms/points/whois', { m: 'OPTIONS', h: { origin: WWW } });
ok('its preflight allows www.mismo.org', r.statusCode === 204 && ACAO(r) === WWW, r.headers);
let last; for (let i = 0; i < 31; i++) last = await whois('forms', code, '203.0.113.99');
ok('30 an hour per address, then 429', last.statusCode === 429, last.statusCode);
ok('nothing written to any repository', !Object.keys(repo).some(k => /M360|Cms/.test(k) && repo[k].length > (k.includes('peoplelist-') || k.includes('engage') || k.includes('db-ind') || k.endsWith('peoplelist.json') ? 1 : 0)), Object.keys(repo).filter(k => repo[k].length > 1));
console.warn = cw;
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);

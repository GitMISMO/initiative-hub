/* MBA Relay Request 18 (CN-598): the points link name lookup. Run: node test-r18-points.mjs. Stand-in GitHub from test-r14-pass.mjs. */
import { pbkdf2Sync } from 'node:crypto';
const ORIGIN = 'https://resources.example', SITE = 'https://collaborate.mismo.org', WWW = 'https://www.mismo.org';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'test-signing-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail', MAIL_FLOW_SECRET: 'flow-secret-1' });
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
  'member-360': { repo: 'Org/M360', origin: ORIGIN, writable: ['data/'] }, 'summit-hq': { repo: 'Org/Summit', origin: ORIGIN, writable: ['data/'] }, 'mismo-link': { repo: 'Org/Link', origin: ORIGIN, writable: ['data/'], formOrigins: [SITE] }, ...extra });
put('Org/Config:projects.json', PROJECTS());
put('Org/Accounts:access.json', { people });


const ACAO = r => r.headers && (r.headers['Access-Control-Allow-Origin'] || r.headers['access-control-allow-origin']);
const warns = []; const cw = console.warn; console.warn = (...a) => { warns.push(a.join(' ')); };
const term = () => ({ kind: 'new', term: 'Rate Lock Extension Fee', definition: 'A fee the borrower pays to keep a locked rate past its expiry.', why: '', sourceRef: '', name: 'Jordan Park', organization: 'Example Lending', email: 'jordan@example.com', website: '', startedAt: Date.now() - 60000 });
const req = (project, path, { m = 'POST', ip = '203.0.113.9', h = {}, body } = {}) => handler({ rawPath: project ? `/${project}${path}` : path, requestContext: { http: { method: m, sourceIp: ip } }, headers: { origin: ORIGIN, 'content-type': 'application/json', ...h }, body: body === undefined ? undefined : JSON.stringify(body) });
const newProjects = extra => { put('Org/Config:projects.json', PROJECTS(extra)); relay.__resetProjectsCache(); };
let r;

const sign = (project, email, secret = 'flow-secret-1') => req(project, '/forms/points/sign', { h: secret === null ? {} : { 'x-mismo-flow': secret }, body: { email } });
const who = (project, code, { ip = '203.0.113.50', origin = ORIGIN } = {}) => req(project, '/forms/points/whois', { ip, h: { origin }, body: { code } });
put('Org/M360:data/peoplelist.json', { pieces: { ver: 'v1', n: 2, companies: 2 }, companies: [] });
put('Org/M360:data/peoplelist-0.json', { ver: 'v1', i: 0, n: 2, companiesPacked: JSON.stringify([{ k: 'a', n: 'Alpha Lending', p: [['Ann Lee', 'VP Ops', 'ann@alpha.example']] }]) });
put('Org/M360:data/peoplelist-1.json', { ver: 'v1', i: 1, n: 2, companiesPacked: JSON.stringify([{ k: 'b', n: 'Beta Title', p: [['Bo Van Dyke', 'Director', 'BO@beta.example']] }]) });
put('Org/Summit:data/feeds.json', { docs: { 'registration-pull': { csv: 'registration_id,name,company,email,title\n1,"Cy Stone",Gamma Corp,cy@gamma.example,"Head, Compliance"\n' } } });

r = await sign('hub', 'ann@alpha.example'); ok('off by default: sign 404', r.statusCode === 404, r.statusCode);
r = await who('hub', 'x'); ok('off by default: whois 404', r.statusCode === 404, r.statusCode);
newProjects({ hub: { repo: 'Org/Hub', origin: ORIGIN, writable: ['data/'], pointsWhois: true } });
r = await sign('hub', 'ann@alpha.example', 'wrong'); ok('sign refused with a wrong secret', r.statusCode === 403, r.statusCode);
r = await sign('hub', 'ann@alpha.example', null); ok('sign refused with no secret', r.statusCode === 403, r.statusCode);
r = await sign('hub', 'not-an-email'); ok('sign refuses a bad email', r.statusCode === 400, r.statusCode);
r = await sign('hub', 'Ann@Alpha.example'); const code = J(r).code; ok('sign answers a code', r.statusCode === 200 && /^[\w-]+\.[\w-]{43}$/.test(code), r.body);
r = await who('hub', code); ok('whois: peoplelist pieces match', r.statusCode === 200 && J(r).first === 'Ann' && J(r).last === 'Lee' && J(r).title === 'VP Ops' && J(r).company === 'Alpha Lending' && Object.keys(J(r)).length === 4, r.body);
r = await who('hub', J(await sign('hub', 'bo@beta.example')).code); ok('whois: email matched without case; surname with spaces', J(r).first === 'Bo' && J(r).last === 'Van Dyke', r.body);
r = await who('hub', J(await sign('hub', 'cy@gamma.example')).code); ok('whois: falls to registrations (quoted CSV)', J(r).first === 'Cy' && J(r).title === 'Head, Compliance' && J(r).company === 'Gamma Corp', r.body);
r = await who('hub', J(await sign('hub', 'nobody@x.example')).code); ok('whois: unknown email answers {}', r.statusCode === 200 && r.body === '{}', r.body);
r = await who('hub', code.slice(0, -2) + 'AA'); ok('whois: tampered code answers {}', r.body === '{}', r.body);
r = await who('hub', 'ann@alpha.example'); ok('whois: a typed email is not a code: {}', r.body === '{}', r.body);
const body = Buffer.from(JSON.stringify({ e: 'ann@alpha.example', x: Date.now() - 1000 })).toString('base64url');
const { createHmac } = await import('node:crypto');
const key = createHmac('sha256', 'test-signing-secret').update('points-link').digest();
const old = body + '.' + createHmac('sha256', key).update(body).digest('base64url');
r = await who('hub', old); ok('whois: expired code answers {}', r.body === '{}', r.body);
r = await who('hub', code, { origin: 'https://evil.example' }); ok('whois: other origin refused', r.statusCode === 403, r.statusCode);
r = await who('hub', code, { origin: SITE }); ok('whois: unlisted site refused', r.statusCode === 403, r.statusCode);
let last; for (let i = 0; i < 31; i++) last = await who('hub', code, { ip: '203.0.113.77' });
ok('whois: 30 an hour per address', last.statusCode === 429, last.statusCode);
const writes = Object.keys(repo).filter(k => repo[k].length > 1 && !k.startsWith('Org/Config')); ok('nothing was written', writes.length === 0, writes);
console.warn = cw; console.log(failed ? `${failed} FAILED` : 'ALL PASSED'); process.exit(failed ? 1 : 0);

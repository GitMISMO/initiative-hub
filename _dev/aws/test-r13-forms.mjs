/* Relay request 13: MISMO Media's public forms through the relay. Run: node test-r13-forms.mjs
 * The Business Glossary chat's change (13 Nov 2026), rebuilt in the relay chat from its second patch, byte-identical
 * (fingerprint 76e5e515…); these checks are the relay chat's own. Only Suggest a Term, Submit an Idea and its files
 * read a project's formOrigins; MISMO Link and everything behind a sign-in keep the one origin.
 * The stand-in GitHub is request 10's (test-r10.mjs). */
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
globalThis.fetch = async (url, opts) => {
  if (!String(url).startsWith('https://api.github.com/')) return stub(url, opts);
  ghCalls++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
  try { if (DELAY) await new Promise(done => setTimeout(done, DELAY)); return await stub(url, opts); } finally { inFlight--; }
};

process.env.MEDIA_SIGNUPS_FLOW_URL = 'https://flow.example/signups'; process.env.MEDIA_SIGNUPS_FLOW_KEY = 'relay-only-key';
const sent = []; const inner = globalThis.fetch;
globalThis.fetch = async (url, opts) => { if (url === 'https://flow.example/signups') { sent.push({ headers: opts.headers, body: JSON.parse(opts.body) }); return { status: 202, ok: true, json: async () => ({}) }; } return inner(url, opts); };
const relay = await import(process.env.RELAY_FILE || './index.mjs'); const { handler } = relay;
let failed = 0; const ok = (n, c, d) => { if (!c) failed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 300))); };
const J = r => JSON.parse(r.body);
put('Org/Config:projects.json', { hub: { repo: 'Org/Hub', origin: ORIGIN, writable: ['data/'] },
  'marketing-hq': { repo: 'Org/Media', origin: ORIGIN, writable: ['data/'], formOrigins: [WWW], signupForms: ['subscribe', 'mismo-matters-unsubscribe', 'media-request', 'micdup-guest', 'work-product-download', 'ai-feedback', 'frame-regulators'] }, 'hub-requests': { repo: 'Org/Req', origin: ORIGIN, writable: ['data/'] } });
put('Org/Accounts:access.json', { people });
let ipN = 0;
const send = (project, body, origin = ORIGIN, ip) => handler({ rawPath: `/${project}/signups/submit`, requestContext: { http: { method: 'POST', sourceIp: ip || '203.0.113.' + (++ipN % 250) } }, headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const form = (f, extra = {}) => ({ form: f, email: 'pat@lender.example', firstName: 'Pat', startedAt: Date.now() - 5000, website: '', ...extra });
let r = await send('marketing-hq', form('subscribe'));
ok('a subscribe from resources.mismo.org is passed on to the flow', r.statusCode === 200 && sent.length === 1 && sent[0].body.form === 'subscribe' && sent[0].body.email === 'pat@lender.example', { s: r.statusCode, b: J(r), sent });
ok('...with the relay’s key in a header, and without the robot-check fields', sent[0].headers['x-mismo-relay'] === 'relay-only-key' && !('startedAt' in sent[0].body) && !('website' in sent[0].body), sent[0]);
r = await send('marketing-hq', form('work-product-download', { product: 'ULAD' }), WWW);
ok('the Before You Download form from www.mismo.org (listed in formOrigins) goes through', r.statusCode === 200 && sent.length === 2, { s: r.statusCode, b: J(r) });
r = await send('marketing-hq', form('webinar-signup', { webinar: 'Teach Boot Camp' }), WWW);
ok('the webinar sign-up from www.mismo.org (built in since Request 16, CN-406) goes through', r.statusCode === 200 && sent.length === 3 && sent[2].body.form === 'webinar-signup', { s: r.statusCode, b: J(r) });
sent.pop();
r = await send('marketing-hq', form('frame-regulators'), WWW);
ok('...and a form the project adds in signupForms still goes through beside the built-in ones', r.statusCode === 200 && sent.length === 3 && sent[2].body.form === 'frame-regulators', { s: r.statusCode, b: J(r) });
sent.pop();
r = await send('marketing-hq', form('subscribe'), 'https://evil.example');
ok('any other site: 403 ORIGIN, nothing sent', r.statusCode === 403 && J(r).error === 'ORIGIN' && sent.length === 2);
r = await send('marketing-hq', form('make-me-admin'));
ok('a form type it doesn’t take: 400 FORM, nothing sent', r.statusCode === 400 && J(r).error === 'FORM' && sent.length === 2);
r = await send('marketing-hq', form('subscribe', { website: 'http://spam.example' }));
ok('the hidden field filled in: answered as if accepted, sent nowhere', r.statusCode === 200 && sent.length === 2);
r = await send('marketing-hq', form('subscribe', { startedAt: Date.now() }));
ok('sent the moment the page opened: the same', r.statusCode === 200 && sent.length === 2);
let last; for (let i = 0; i < 21; i++) last = await send('marketing-hq', form('subscribe'), ORIGIN, '198.51.100.7');
ok('more than 20 an hour from one address: 429', last.statusCode === 429, last.statusCode);
r = await handler({ rawPath: '/marketing-hq/signups/submit', requestContext: { http: { method: 'POST', sourceIp: '1.2.3.4' } }, headers: { origin: ORIGIN }, body: 'x'.repeat(70000) });
ok('more than 64 kB: 413', r.statusCode === 413, r.statusCode);
r = await send('hub-requests', form('subscribe'));
ok('only MISMO Media has this route: 404 on any other project', r.statusCode === 404, r.statusCode);
delete process.env.MEDIA_SIGNUPS_FLOW_KEY;
r = await send('marketing-hq', form('subscribe'));
ok('before the flow’s address and key are set on the relay: 503 NOT_SET_UP', r.statusCode === 503 && J(r).error === 'NOT_SET_UP', { s: r.statusCode, b: J(r) });
console.log(failed ? `${failed} FAILED` : 'ALL PASS'); process.exit(failed ? 1 : 0);

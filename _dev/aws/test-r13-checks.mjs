/* Relay request 13: save and email checks for Member 360, the Membership Desk and Team HQ. Run: node test-r13-checks.mjs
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
  'jcritchley@mismo.org': { name: 'Jonna Critchley', hash: pb(PW), platformAdmin: true, access: {}, group: 'staff' },
  'amoses@mismo.org': { name: 'Amy Moses', hash: pb(PW), access: { 'member-360': 'admin', 'membership-desk': 'admin', 'team-hq': 'admin' }, group: 'staff' },
  'kelly@mismo.org': { name: 'Kelly Testing', hash: pb(PW), access: { 'member-360': 'staff', 'team-hq': 'staff' }, group: 'staff' },
  'vic@mismo.org': { name: 'Vic Viewer', hash: pb(PW), access: { 'member-360': 'view' }, group: 'staff' },
  'armonie@mba.org': { name: 'Armonie Desk', hash: pb(PW), access: { 'membership-desk': 'staff', 'member-360': 'staff' }, group: 'contractor' } };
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

const relay = await import(process.env.RELAY_FILE || './index.mjs'); const { handler } = relay;
let failed = 0; const ok = (n, c, d) => { if (!c) failed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 300))); };
const J = r => JSON.parse(r.body);
const call = (m, project, path, token, body) => handler({ rawPath: `/${project}${path}`, requestContext: { http: { method: m } }, headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
const reset = () => relay.__resetAccessCache && relay.__resetAccessCache();
const projects = mode => ({ hub: { repo: 'Org/Hub', origin: ORIGIN, writable: ['data/'] },
  'member-360': { repo: 'Org/M360', origin: ORIGIN, writable: ['data/', 'files/'], checks: mode, ask: false, askPerDay: 2 },
  'membership-desk': { repo: 'Org/Desk', origin: ORIGIN, writable: ['data/'], checks: mode },
  'team-hq': { repo: 'Org/Team', origin: ORIGIN, writable: ['data/', 'receipts/'], readable: ['data/', 'receipts/'], checks: mode, membersOnly: { expenses: ['jcritchley@mismo.org'] } } });
const setMode = mode => { put('Org/Config:projects.json', projects(mode)); relay.__resetProjectsCache && relay.__resetProjectsCache(); };
setMode('enforce');
put('Org/Config:access.json', { people }); put('Org/Accounts:access.json', { people });
const login = async email => { reset(); const r = await handler({ rawPath: '/hub/auth/login', requestContext: { http: { method: 'POST' } }, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) }); return J(r).token; };
const jon = await login('jcritchley@mismo.org'), amy = await login('amoses@mismo.org'), kel = await login('kelly@mismo.org'), vic = await login('vic@mismo.org'), arm = await login('armonie@mba.org');
ok('test sign-ins work', [jon, amy, kel, vic, arm].every(Boolean));
const file = (repo, p) => { const h = repo_(repo, p); return h ? h.data : null; };
const repo_ = (repo, p) => { const k = repo + ':' + p; return (globalThis.__repo || {})[k]; };
const read = async (proj, id, tok) => J(await call('GET', proj, '/data/' + id, tok || jon));
const save = async (proj, id, tok, docs, extra = {}) => { const c = await read(proj, id, tok); return call('PUT', proj, '/data/' + id, tok, { content: { ...extra, docs: typeof docs === 'function' ? docs(c.data ? c.data.docs : {}) : docs }, sha: c.sha }); };
const log = async proj => Object.values((await read(proj, 'relay-denied')).data?.docs || {});
let r;

/* ---------- Member 360, enforcing ---------- */
put('Org/M360:data/settings.json', { docs: { 'settings/main': { shared: { senderKeys: ['amoses', 'kbradshaw', 'jcritchley'], iifMemberMin: 5000 }, staff: [] } } });
put('Org/M360:data/notes.json', { docs: { 'notes/a': { t: 'x' } } });
r = await save('member-360', 'notes', arm, d => ({ ...d, 'notes/b': { t: 'y' } }));
ok('2: a membership team account can’t save in Member 360: 403 MEMBERSHIP_DESK_ONLY', r.statusCode === 403 && J(r).error === 'MEMBERSHIP_DESK_ONLY', { s: r.statusCode, b: J(r) });
r = await save('membership-desk', 'todo', arm, { 'todo/a': { t: 'set up' } });
ok('...and saves in the Membership Desk as before', r.statusCode === 200, { s: r.statusCode, b: J(r) });
r = await save('member-360', 'notes', kel, d => ({ ...d, 'notes/c': { t: 'z' } }));
ok('...while staff save in Member 360 as before', r.statusCode === 200, { s: r.statusCode, b: J(r) });
const batch = (from, to, extra = {}) => ({ step: 'renewal', stepName: 'Renewal', from: from + '@mismo.org', fromKey: from, recipients: [{ to }], status: 'queued', queuedBy: 'Someone Else <x@example.com>', ...extra });
put('Org/M360:data/outbox.json', { docs: {}, list: [] });
r = await save('member-360', 'outbox', amy, d => ({ ...d, 'outbox/b1': batch('amoses', 'member@lender.example') }), { list: [{ id: 'b1', ...batch('amoses', 'member@lender.example') }] });
const ob = (await read('member-360', 'outbox')).data;
ok('4 and 5: a sender queues a batch from her own mailbox, and the relay sets queuedBy to her', r.statusCode === 200 && ob.docs['outbox/b1'].queuedBy === 'Amy Moses <amoses@mismo.org>' && ob.list[0].queuedBy === 'Amy Moses <amoses@mismo.org>', { s: r.statusCode, ob });
r = await save('member-360', 'outbox', kel, d => ({ ...d, 'outbox/b2': batch('kelly', 'member@lender.example') }));
ok('4: someone not on the senders list: 403 NOT_A_SENDER', r.statusCode === 403 && J(r).error === 'NOT_A_SENDER', { s: r.statusCode, b: J(r) });
r = await save('member-360', 'outbox', kel, d => ({ ...d, 'outbox/m1': batch('jcritchley', 'amoses@mismo.org', { step: 'mention' }) }));
ok('...but an internal mention to @mismo.org goes, from anyone who can save', r.statusCode === 200, { s: r.statusCode, b: J(r) });
r = await save('member-360', 'outbox', amy, d => ({ ...d, 'outbox/b3': batch('kbradshaw', 'member@lender.example') }));
ok('6: a sender queuing from a colleague’s mailbox: 403 NOT_YOUR_MAILBOX', r.statusCode === 403 && J(r).error === 'NOT_YOUR_MAILBOX', { s: r.statusCode, b: J(r) });
r = await save('member-360', 'outbox', amy, d => ({ ...d, 'outbox/t1': batch('kbradshaw', 'amoses@mismo.org', { test: true }) }));
ok('...but a test to herself from Kelly’s template is fine', r.statusCode === 200, { s: r.statusCode, b: J(r) });
r = await save('member-360', 'outbox', jon, d => ({ ...d, 'outbox/b4': batch('amoses', 'member@lender.example') }));
ok('...and Jonna (platform administrator) sends from Amy’s mailbox by design (Send As)', r.statusCode === 200, { s: r.statusCode, b: J(r) });
r = await save('member-360', 'outbox', amy, d => { const x = { ...d }; x['outbox/b1'] = { ...x['outbox/b1'], status: 'cancelled' }; return x; });
ok('...and changes to batches already queued aren’t checked', r.statusCode === 200, { s: r.statusCode, b: J(r) });
r = await save('member-360', 'settings', amy, d => ({ ...d, 'settings/main': { ...d['settings/main'], shared: { ...d['settings/main'].shared, senderKeys: ['amoses', 'kelly'] } } }));
ok('7: someone other than Jonna changing the Shared Rules: 403 ADMIN_ONLY', r.statusCode === 403 && J(r).error === 'ADMIN_ONLY', { s: r.statusCode, b: J(r) });
r = await save('member-360', 'settings', amy, d => ({ ...d, 'settings/main': { ...d['settings/main'], staff: ['x'] } }));
ok('...while the rest of the settings save as before', r.statusCode === 200, { s: r.statusCode, b: J(r) });
r = await save('member-360', 'settings', jon, d => ({ ...d, 'settings/main': { ...d['settings/main'], shared: { ...d['settings/main'].shared, iifMemberMin: 6000 } } }));
ok('...and Jonna changes them', r.statusCode === 200, { s: r.statusCode, b: J(r) });
r = await call('POST', 'member-360', '/commit', amy, { message: 'x', files: [{ path: 'data/outbox.json', content: '{}' }] });
ok('/commit can’t step around it: 403', r.statusCode === 403, { s: r.statusCode, b: J(r) });
r = await call('PUT', 'member-360', '/data/relay-denied', jon, { content: { docs: {} } });
ok('9: nobody writes the refusal log through the relay, Jonna included: 403 RELAY_ONLY', r.statusCode === 403 && J(r).error === 'RELAY_ONLY', { s: r.statusCode });
let L = await log('member-360');
ok('9: every refusal is logged with who, the file, the rule and that it was refused', ['2', '4', '6', '7'].every(n => L.some(e => e.rule === n && e.enforced === true && e.who && e.file)) && L.find(e => e.rule === '2').who === 'armonie@mba.org', L);
ok('...and the log is readable for System Health', Array.isArray(L) && L.length >= 5);
r = await call('POST', 'member-360', '/ask', vic, { prompt: 'hi' });
ok('8: Ask Claude in Member 360 with View: 403 EDIT_ONLY', r.statusCode === 403 && J(r).error === 'EDIT_ONLY', { s: r.statusCode, b: J(r) });
await call('POST', 'member-360', '/ask', kel, { prompt: 'hi' }); await call('POST', 'member-360', '/ask', kel, { prompt: 'hi' });
r = await call('POST', 'member-360', '/ask', kel, { prompt: 'hi' });
ok('8: past the daily limit (askPerDay): 429 DAILY_LIMIT', r.statusCode === 429 && J(r).error === 'DAILY_LIMIT', { s: r.statusCode, b: J(r) });

/* ---------- log only ---------- */
setMode('log');
const before = (await log('member-360')).length;
r = await save('member-360', 'notes', arm, d => ({ ...d, 'notes/d': { t: 'w' } }));
L = await log('member-360');
ok('log only (the default): nothing is refused...', r.statusCode === 200, { s: r.statusCode, b: J(r) });
ok('...and the would-be refusal is logged, marked not enforced', L.length === before + 1 && L.some(e => e.rule === '2' && e.enforced === false), L.slice(-2));
r = await save('member-360', 'outbox', kel, d => ({ ...d, 'outbox/b9': batch('kelly', 'member@lender.example') }));
ok('...queuedBy is still set even when nothing is refused', r.statusCode === 200 && (await read('member-360', 'outbox')).data.docs['outbox/b9'].queuedBy === 'Kelly Testing <kelly@mismo.org>');
setMode('off');
const before2 = (await log('member-360')).length;
r = await save('member-360', 'notes', arm, d => ({ ...d, 'notes/e': { t: 'v' } }));
ok('"off": nothing refused and nothing logged', r.statusCode === 200 && (await log('member-360')).length === before2);

/* ---------- Team HQ, enforcing ---------- */
setMode('enforce');
put('Org/Team:data/people.json', { docs: { jonna: { email: 'jcritchley@mismo.org' }, kelly: { email: 'kelly@mismo.org' }, amy: { email: 'amoses@mismo.org' } } });
put('Org/Team:data/mail-jonna.json', { msgs: [{ s: 'private' }] }); put('Org/Team:data/mail-kelly.json', { msgs: [] });
r = await call('GET', 'team-hq', '/data/mail-jonna', kel);
ok('T1: someone else’s email summary: 403 OWNER_ONLY', r.statusCode === 403 && J(r).error === 'OWNER_ONLY', { s: r.statusCode, b: J(r) });
r = await call('GET', 'team-hq', '/data/mail-kelly', kel);
ok('...your own: 200', r.statusCode === 200);
r = await call('GET', 'team-hq', '/data/mail-kelly', jon);
ok('...an admin (System Health checks every inbox): 200', r.statusCode === 200);
put('Org/Team:data/cal-kelly.json', { events: [] });
r = await call('PUT', 'team-hq', '/data/cal-kelly', kel, { content: { events: [1] } });
ok('T3: a calendar saved through the relay: 403 FLOWS_ONLY', r.statusCode === 403 && J(r).error === 'FLOWS_ONLY', { s: r.statusCode, b: J(r) });
r = await call('GET', 'team-hq', '/data/cal-jonna', kel);
ok('...and everyone still reads calendars (Find Time)', r.statusCode === 200, r.statusCode);
put('Org/Team:data/profiles.json', { docs: { 'jcritchley@mismo.org': { layout: 'j' }, 'kelly@mismo.org': { layout: 'k' } } });
let pr = await read('team-hq', 'profiles', kel);
ok('T2: profiles.json gives each person only their own entry', Object.keys(pr.data.docs).join() === 'kelly@mismo.org', pr);
r = await call('PUT', 'team-hq', '/data/profiles', kel, { content: { docs: { 'kelly@mismo.org': { layout: 'k2' } } }, sha: pr.sha });
const pf = (await read('team-hq', 'profiles', jon)).data.docs;
ok('...saving it keeps everyone else’s as they are', r.statusCode === 200 && pf['kelly@mismo.org'].layout === 'k2' && pf['jcritchley@mismo.org'].layout === 'j', { s: r.statusCode, pf });
pr = await read('team-hq', 'profiles', kel);
r = await call('PUT', 'team-hq', '/data/profiles', kel, { content: { docs: { 'kelly@mismo.org': { layout: 'k3' }, 'jcritchley@mismo.org': { layout: 'hacked' } } }, sha: pr.sha });
ok('...and sending someone else’s: 403 OWN_ENTRY_ONLY', r.statusCode === 403 && J(r).error === 'OWN_ENTRY_ONLY', { s: r.statusCode, b: J(r) });
put('Org/Team:data/expenses.json', { docs: { 'ex-1': { members: ['kelly@mismo.org'], amt: 10, submitted: 1, asset: 'aa1' }, 'ex-2': { members: ['kelly@mismo.org'], amt: 20, submitted: 0, asset: 'aa2' }, 'ex-3': { members: ['jcritchley@mismo.org'], amt: 30, asset: 'aa3' } } });
let ex = await read('team-hq', 'expenses', kel);
r = await call('PUT', 'team-hq', '/data/expenses', kel, { content: { docs: { ...ex.data.docs, 'ex-1': { ...ex.data.docs['ex-1'], amt: 99 } } }, sha: ex.sha });
ok('T4: changing your own submitted expense: 403 SUBMITTED', r.statusCode === 403 && J(r).error === 'SUBMITTED', { s: r.statusCode, b: J(r) });
r = await call('PUT', 'team-hq', '/data/expenses', kel, { content: { docs: { 'ex-2': { ...ex.data.docs['ex-2'], amt: 25 } } }, sha: ex.sha });
ok('...and leaving it out (deleting it): 403 SUBMITTED', r.statusCode === 403 && J(r).error === 'SUBMITTED', { s: r.statusCode, b: J(r) });
r = await call('PUT', 'team-hq', '/data/expenses', kel, { content: { docs: { ...ex.data.docs, 'ex-2': { ...ex.data.docs['ex-2'], amt: 25 } } }, sha: ex.sha });
ok('...one not yet submitted saves as before', r.statusCode === 200, { s: r.statusCode, b: J(r) });
put('Org/Team:receipts/aa3-dinner.png', { png: 1 }); put('Org/Team:receipts/aa2-taxi.png', { png: 1 });
r = await call('GET', 'team-hq', '/file/receipts/aa3-dinner.png', kel);
ok('T5: a receipt on someone else’s expense: 403 NOT_YOURS', r.statusCode === 403 && J(r).error === 'NOT_YOURS', { s: r.statusCode, b: J(r) });
r = await call('GET', 'team-hq', '/file/receipts/aa2-taxi.png', kel);
ok('...your own: 200', r.statusCode === 200, r.statusCode);
r = await call('POST', 'team-hq', '/commit', kel, { message: 'x', files: [{ path: 'data/mail-jonna.json', content: '{}' }] });
ok('/commit can’t reach the private files: 403', r.statusCode === 403, { s: r.statusCode, b: J(r) });
L = await log('team-hq');
ok('Team HQ’s refusals are logged in its own refusal log', ['T1', 'T2', 'T3', 'T4', 'T5'].every(n => L.some(e => e.rule === n)), L.map(e => e.rule));
setMode('log');
r = await call('GET', 'team-hq', '/data/mail-jonna', kel);
ok('log only: reads aren’t filtered (and aren’t logged)', r.statusCode === 200);

console.log(failed ? `${failed} FAILED` : 'ALL PASS'); process.exit(failed ? 1 : 0);

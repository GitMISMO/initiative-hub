/* MyMISMO relay request 36 (MBA Relay Request 18): the attendee directory says how each person registered, in person,
 * virtual or both, from Summit HQ's attendee list (fmt). Run: node test-mymismo36.mjs.
 * A stand-in GitHub and mail flow, as test-mymismo15. Every person and address here is made up. */
const ORIGIN = 'https://resources.example';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'mymismo-test-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail' });
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'c'); const repo = {};
const put = (key, data) => { (repo[key] = repo[key] || []).push({ sha: sha(), data }); };
const ENTRY = { repo: 'Org/MyMismoData', origin: ORIGIN, writable: [], attendees: true, attendeeFeed: { repo: 'Org/SummitData', path: 'data/feed-mymismo-attendees.json' } };
put('Org/Config:projects.json', { mymismo: ENTRY });
put('Org/Accounts:access.json', { people: {} });
const T = Date.now();
const FIRST = new Date(T + 17 * 86400000).toISOString().slice(0, 10), LAST = new Date(T + 20 * 86400000).toISOString().slice(0, 10);
put('Org/SummitData:data/feed-mymismo-attendees.json', { updated: new Date(T).toISOString(), summits: { nola: { name: '2027 Winter Summit', first: FIRST, last: LAST, people: [
  { e: 'pat@lender.example', first: 'Pat', last: 'Lee', company: 'Lender Co', title: 'CTO', fmt: 'in-person' },
  { e: 'alex@vendor.example', first: 'Alex', last: 'Kim', company: 'Vendor LLC', title: 'Engineer', fmt: 'virtual' },
  { e: 'sam@bank.example', first: 'Sam', last: 'Roe', company: 'Bank NA', title: 'VP', fmt: 'both' },
  { e: 'lee@old.example', first: 'Lee', last: 'Fox', company: 'Old Feed Inc', title: 'Analyst' },
  { e: 'max@odd.example', first: 'Max', last: 'Ng', company: 'Odd Co', title: 'Lead', fmt: '<b>hybrid</b>' },
  { e: 'kit@firm.example', first: 'Kit', last: 'Ray', company: 'Firm LLP', title: 'Partner', fmt: 'virtual' },
  { e: 'kit@mismo.example', first: 'Kit', last: 'Ray', company: 'MISMO', title: '', fmt: 'in-person' }] } } });
const mails = [];
const R = (status, j) => ({ status, ok: status < 300, headers: { get: () => null }, json: async () => j, text: async () => '' });
globalThis.fetch = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  if (url === 'https://flow.example/mail') { mails.push(JSON.parse(opts.body)); return R(202, {}); }
  const m = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)/);
  if (!m) return R(404, {});
  const key = m[1] + ':' + decodeURIComponent(m[2]), h = repo[key];
  if (method === 'GET') { const v = h && h[h.length - 1]; if (!v) return R(404, {}); return R(200, { sha: v.sha, content: Buffer.from(JSON.stringify(v.data)).toString('base64') }); }
  if (method === 'PUT') { const body = JSON.parse(opts.body), cur = h && h[h.length - 1];
    if ((cur ? cur.sha : undefined) !== (body.sha || undefined)) return R(409, {});
    put(key, JSON.parse(Buffer.from(body.content, 'base64').toString())); return R(200, { content: { sha: repo[key].at(-1).sha } }); }
  return R(405, {});
};
const { handler, __resetGithubCache, __resetMyMismoLimits } = await import('./index.mjs');
let failed = 0, passed = 0; const ok = (n, c, d) => { if (!c) failed++; else passed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 400))); };
const J = r => JSON.parse(r.body);
const call = (m, path, { body, ip = '203.0.113.1', tok } = {}) => { __resetGithubCache(); return handler({ rawPath: path, rawQueryString: '', queryStringParameters: {}, requestContext: { http: { method: m, sourceIp: ip } },
  headers: { origin: ORIGIN, 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); };
const codeFor = email => { const mm = mails.filter(x => x.to === email).at(-1); return mm && (mm.subject.match(/^(\d{6}) /) || [])[1]; };
async function attIn(email, ip) {
  await call('POST', '/mymismo/att/code', { body: { email, summit: 'nola', startedAt: T - 9000 }, ip });
  return J(await call('POST', '/mymismo/att/verify', { body: { email, summit: 'nola', code: codeFor(email) }, ip }));
}
__resetMyMismoLimits();
const ap = await attIn('pat@lender.example', '203.0.113.60'), aa = await attIn('alex@vendor.example', '203.0.113.61');
ok('two attendees signed in', !!(ap.token && aa.token), [ap, aa]);
let r = await call('GET', '/mymismo/att/directory', { tok: ap.token }), d = J(r);
const by = n => (d.people || []).find(x => x.name === n) || {};
ok('directory answers', r.statusCode === 200 && Array.isArray(d.people), d);
ok('registered only, not yet in the app: virtual', by('Alex Kim').format === 'virtual' || by('Alex Kim').joined, by('Alex Kim'));
ok('both in person and virtual: both', by('Sam Roe').format === 'both', by('Sam Roe'));
ok('a feed row with no fmt (older Summit HQ list): empty, nothing made up', by('Lee Fox').format === '', by('Lee Fox'));
ok('anything but in-person, virtual or both is dropped', by('Max Ng').format === '', by('Max Ng'));
ok('the MISMO duplicate is folded into the firm card, and virtual plus in person shows as both', (d.people || []).filter(x => x.name === 'Kit Ray').length === 1 && by('Kit Ray').format === 'both', d.people.filter(x => x.name === 'Kit Ray'));
ok('nothing else about the registration is sent (no email, no reg numbers)', !JSON.stringify(d).includes('@odd.example') && !JSON.stringify(d).includes('"reg"'));
/* once Alex has opened the app, the joined card still carries the registration type */
await call('PUT', '/mymismo/att/profile', { tok: aa.token, body: { listed: true, about: 'Joining from home.' } });
r = await call('GET', '/mymismo/att/directory', { tok: ap.token }); d = J(r);
ok('joined attendee keeps the registration type', by('Alex Kim').joined === true && by('Alex Kim').format === 'virtual', by('Alex Kim'));
r = await call('GET', '/mymismo/att/directory', { tok: aa.token }); d = J(r);
ok('in person shows for Pat to others', by('Pat Lee').format === 'in-person', by('Pat Lee'));
console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);

/* Page errors from any tool (relay request 35, CN-496, CN-501). Run: node test-r35-errors.mjs. A stand-in GitHub.
 * Every address here is made up. */
const ORIGIN = 'https://resources.example';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'r35-test-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts' });
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'c'); const repo = {};
const put = (key, data, message = 'seed') => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message }); };
const R = (status, j) => ({ status, ok: status < 300, headers: { get: () => null }, json: async () => j, text: async () => '' });
globalThis.fetch = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  const m = String(url).match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)/);
  if (!m) return R(404, {});
  const key = m[1] + ':' + decodeURIComponent(m[2]), h = repo[key];
  if (method === 'GET') { const v = h && h[h.length - 1]; if (!v) return R(404, {}); return R(200, { sha: v.sha, content: Buffer.from(JSON.stringify(v.data)).toString('base64') }); }
  if (method === 'PUT') { const body = JSON.parse(opts.body), cur = h && h[h.length - 1];
    if ((cur ? cur.sha : undefined) !== (body.sha || undefined)) return R(409, {});
    put(key, JSON.parse(Buffer.from(body.content, 'base64').toString()), body.message); return R(200, { content: { sha: repo[key].at(-1).sha } }); }
  return R(405, {});
};
const setProjects = qr => { put('Org/Config:projects.json', { qr, sponsorship: { repo: 'Org/SponsorData', origin: ORIGIN, writable: ['data/'] } }); __resetProjectsCache(); };
put('Org/Accounts:access.json', { people: {} });
const { handler, __resetProjectsCache, __resetMyMismoLimits } = await import('./index.mjs');
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL: ' + m); } };
let ip = 10;
const call = (path, body, { origin = ORIGIN, method = 'POST', who } = {}) => handler({ rawPath: path, body: body == null ? '' : JSON.stringify(body),
  headers: { origin, 'content-type': 'application/json' }, requestContext: { http: { method, sourceIp: who || '203.0.113.' + (ip++) } } });
const file = () => { const h = repo['Org/QrData:health/errors.json']; return h ? h.at(-1).data : null; };
const E = { page: 'scan', msg: 'TypeError: x is undefined (pat@lender.example, 1234567890)', src: 'https://resources.example/qr/app.js?c=ABC', line: 12, col: 4, ver: 'b2026.12' };

setProjects({ repo: 'Org/QrData', origin: ORIGIN, writable: ['data/'] });
let r = await call('/qr/errors', E);
ok(r.statusCode === 404, 'off until pageErrors is true: ' + r.statusCode);
ok(!file(), 'nothing written while off');

setProjects({ repo: 'Org/QrData', origin: ORIGIN, writable: ['data/'], pageErrors: true });
r = await call('/qr/errors', E, { origin: 'https://evil.example' });
ok(r.statusCode === 403, 'another site is refused: ' + r.statusCode);
r = await call('/qr/errors', E, { method: 'GET' });
ok(r.statusCode === 405, 'GET is refused: ' + r.statusCode);
r = await call('/qr/errors', { page: 'scan' });
ok(r.statusCode === 400, 'no message is refused: ' + r.statusCode);
r = await call('/qr/errors', E);
ok(r.statusCode === 200, 'saved: ' + r.statusCode + ' ' + r.body);
let f = file();
ok(f && f.errors.length === 1, 'one row');
ok(f && !/pat@lender/.test(JSON.stringify(f)) && !/1234567890/.test(JSON.stringify(f)), 'email and long number blanked');
ok(f && f.errors[0].src === 'https://resources.example/qr/app.js', 'query string dropped');
ok(f && f.errors[0].count === 1 && f.errors[0].first && f.errors[0].last, 'count and times');
ok(f && !JSON.stringify(f).includes('203.0.113'), 'no address kept');
const writes = repo['Org/QrData:health/errors.json'].length;
r = await call('/qr/errors', E);
ok(r.statusCode === 200 && repo['Org/QrData:health/errors.json'].length === writes, 'the same kind within the hour is not written again');
r = await call('/qr/errors', { ...E, msg: 'Another problem', line: 3 });
f = file(); ok(f && f.errors.length === 2, 'a second kind is a second row');
ok(!repo['Org/SponsorData:health/errors.json'], 'other projects untouched');
r = await call('/sponsorship/errors', E);
ok(r.statusCode === 404, 'a project without pageErrors answers NOT_FOUND: ' + r.statusCode);
let last; for (let i = 0; i < 31; i++) last = await call('/qr/errors', { ...E, msg: 'm' + i }, { who: '198.51.100.7' });
ok(last.statusCode === 429, 'more than 30 an hour from one address is refused: ' + last.statusCode);
console.log(`test-r35-errors: ${pass} passed, ${fail} failed`); if (fail) process.exit(1);

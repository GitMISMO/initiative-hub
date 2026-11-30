/* Relay request 12 (CN-014): GitHub's hourly limit is answered the same way on every route: 429 RATE_LIMITED with the
 * time GitHub resets, a Retry-After header and the page's own origin, so a page can keep the person's change and try
 * again. A read with a recent copy is still answered from it; nothing is ever written while GitHub refuses.
 *
 *   cd _dev/aws && node test-r12.mjs
 *
 * GitHub is simulated here, so nothing leaves this machine. */
import { createHash } from 'node:crypto';
process.env.GITHUB_TOKEN = 'ghp_test';
process.env.PROJECTS = JSON.stringify({
  hub:      { repo: 'Org/Repo',     branch: 'main', origin: 'https://org.github.io', writable: ['data/'] },
  glossary: { repo: 'Org/Glossary', branch: 'main', origin: 'https://org.github.io', writable: ['data/'] }
});
const h = s => createHash('sha256').update(s).digest('hex');
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64');
const RESET = Math.floor(Date.now() / 1000) + 25 * 60;          // GitHub resets in 25 minutes

const files = new Map(); let version = 0;
const setFile = (f, json) => { version += 1; files.set(f, { etag: `"v${version}"`, json }); };
const setContents = (f, obj) => setFile(f, { sha: String(version + 1).padEnd(40, 'a'), content: b64(obj) });
let mode = 'ok';                                                  // ok | ratelimit | secondary | perm403
const calls = [];
const reply = (status, json, headers = {}) => ({ status, headers: { get: k => headers[k.toLowerCase()] ?? null },
  json: async () => { if (json === undefined) throw new Error('no body'); return json; } });
globalThis.fetch = async (url, opts) => {
  calls.push({ url, method: opts.method });
  if (mode === 'ratelimit') return reply(403, { message: 'API rate limit exceeded for user ID 1.' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) });
  if (mode === 'secondary') return reply(429, { message: 'You have exceeded a secondary rate limit.' }, { 'retry-after': '120' });
  if (mode === 'perm403') return reply(403, { message: 'Resource not accessible by personal access token' });
  if (opts.method !== 'GET') return reply(200, { content: { sha: 'n'.repeat(40) } });
  for (const [f, v] of files) if (url.includes(f)) return reply(200, v.json, { etag: v.etag });
  return reply(404, { message: 'Not Found' });
};
const warnings = []; const realWarn = console.warn; console.warn = (...a) => warnings.push(a.join(' '));
const { handler, __resetGithubCache: coldStart, __resetFacilitatorsCache: facBust } = await import('./index.mjs');
setContents('/facilitators.json', { admin: { name: 'Paul Admin', hash: h('adminpass-XYZ') }, facilitators: [{ name: 'Jane Facilitator', hash: h('k7Qm-2vXp') }] });
setContents('/data/mcd.json', { rosterData: [1] });
const JANE = 'Jane Facilitator:k7Qm-2vXp';
const ev = (method, path, key, body, project = 'hub') => ({ rawPath: `/${project}${path}`, requestContext: { http: { method } },
  headers: { origin: 'https://org.github.io', ...(key ? { 'x-facilitator-key': key } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined });
const J = r => JSON.parse(r.body);
let failed = 0; const ok = (name, cond) => { if (!cond) failed += 1; console.log((cond ? 'PASS ' : 'FAIL ') + name); };
const fresh = () => { coldStart(); facBust(); calls.length = 0; mode = 'ok'; };
const isLimited = r => r.statusCode === 429 && J(r).error === 'RATE_LIMITED';

console.log('-- a read with no copy --');
fresh(); await handler(ev('GET', '/facilitators', 'Paul Admin:adminpass-XYZ'));   // the key list is read and kept
calls.length = 0; mode = 'ratelimit';
let r = await handler(ev('GET', '/data/mcd', JANE));
ok('answered 429 RATE_LIMITED', isLimited(r));
ok('...with the time GitHub resets', J(r).resetAt === new Date(RESET * 1000).toISOString());
ok('...a Retry-After header in seconds, about 25 minutes', Number(r.headers['Retry-After']) > 24 * 60 && Number(r.headers['Retry-After']) <= 25 * 60);
ok('...and the page\'s origin, so the page can read it', r.headers['Access-Control-Allow-Origin'] === 'https://org.github.io');
ok('...a plain message that nothing was lost', /Nothing was lost/.test(J(r).message));
ok('the function log says so', warnings.some(w => /answering RATE_LIMITED until/.test(w)));

console.log('-- a read with a recent copy is unchanged --');
fresh(); await handler(ev('GET', '/data/mcd', JANE));
mode = 'ratelimit';
r = await handler(ev('GET', '/data/mcd', JANE));
ok('answered from the last good copy, as before', r.statusCode === 200 && J(r).data.rosterData[0] === 1);

console.log('-- a save --');
fresh(); await handler(ev('GET', '/data/mcd', JANE));
calls.length = 0; mode = 'ratelimit';
r = await handler(ev('PUT', '/data/mcd', JANE, { content: { rosterData: [9] }, sha: 'a'.repeat(40) }));
ok('a save GitHub refuses for the limit is answered RATE_LIMITED, not a rejected token', isLimited(r));
ok('...and is not retried (the page tries again itself)', calls.filter(c => c.method === 'PUT').length <= 1);
mode = 'secondary';
r = await handler(ev('PUT', '/data/mcd', JANE, { content: { rosterData: [9] }, sha: 'a'.repeat(40) }));
ok('a secondary limit (429 with Retry-After) is answered RATE_LIMITED too', isLimited(r) && Number(r.headers['Retry-After']) >= 60);

console.log('-- a commit --');
fresh(); setFile('/git/ref/heads/main', { object: { sha: 'p'.repeat(40) } });
mode = 'ratelimit';
r = await handler(ev('POST', '/commit', JANE, { files: [{ path: 'data/x.json', content: '{}' }], parentSha: 'p'.repeat(40) }, 'glossary'));
ok('a commit while the allowance is spent is answered RATE_LIMITED', isLimited(r));
ok('...and nothing was written', !calls.some(c => c.method !== 'GET'));

console.log('-- a real permission problem is still reported as one --');
fresh(); await handler(ev('GET', '/data/mcd', JANE));
mode = 'perm403';
r = await handler(ev('PUT', '/data/mcd', JANE, { content: { rosterData: [9] }, sha: 'a'.repeat(40) }));
ok('a permission 403 is not called a rate limit', r.statusCode !== 429);

console.warn = realWarn;
console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
process.exit(failed ? 1 : 0);

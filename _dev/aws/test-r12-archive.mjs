/* Relay request 12, CN-008 (archive, never delete): stakeholder-types.json keeps an archived list beside the live
 * one. A type a dashboard uses still can't leave the live list; an archived type keeps its key so it can be brought
 * back; a key or name can't be live and archived at once; bad archived entries are refused like live ones.
 *
 *   cd _dev/aws && node test-r12-archive.mjs */
import { createHash } from 'node:crypto';
process.env.GITHUB_TOKEN = 'ghp_test';
process.env.PROJECTS = JSON.stringify({ hub: { repo: 'Org/Repo', branch: 'main', origin: 'https://org.github.io', writable: ['data/'] } });
const h = s => createHash('sha256').update(s).digest('hex');
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64');
const facFile = { admin: { name: 'Paul Admin', hash: h('adminpass-XYZ') }, facilitators: [{ name: 'Jane Facilitator', hash: h('k7Qm-2vXp') }] };
let typesFile = { types: [{ key: 'Lender', name: 'Lender' }, { key: 'GSE', name: 'GSE' }, { key: 'Unused', name: 'Unused' }], usage: { ccs: ['Lender', 'GSE'] } };
const calls = [];
globalThis.fetch = async (url, opts) => {
  calls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
  if (opts.method === 'GET' && url.includes('/facilitators.json')) return { status: 200, headers: { get: () => null }, json: async () => ({ sha: 'fac'.padEnd(40, '0'), content: b64(facFile) }) };
  if (opts.method === 'GET' && url.includes('/stakeholder-types.json')) return { status: 200, headers: { get: () => null }, json: async () => ({ sha: '7'.repeat(40), content: b64(typesFile) }) };
  if (opts.method === 'PUT') return { status: 200, headers: { get: () => null }, json: async () => ({ content: { sha: 'n'.repeat(40) } }) };
  return { status: 404, headers: { get: () => null }, json: async () => ({}) };
};
const { handler } = await import('./index.mjs');
const ADMIN = 'Paul Admin:adminpass-XYZ';
const ev = (method, path, body) => ({ rawPath: '/hub' + path, requestContext: { http: { method } }, headers: { origin: 'https://org.github.io', 'x-facilitator-key': ADMIN }, body: body ? JSON.stringify(body) : undefined });
const J = r => JSON.parse(r.body);
let failed = 0; const ok = (n, c) => { if (!c) failed += 1; console.log((c ? 'PASS ' : 'FAIL ') + n); };
const written = () => JSON.parse(Buffer.from(calls.filter(c => c.method === 'PUT').at(-1).body.content, 'base64').toString());
const SHA = '7'.repeat(40);

let r = await handler(ev('PUT', '/config/stakeholder-types', { sha: SHA, content: { types: [{ key: 'Lender', name: 'Lender' }, { key: 'GSE', name: 'GSE' }],
  archived: [{ key: 'Unused', name: 'Unused', archivedAt: '2026-11-30T19:00:00Z', by: 'Perry Williams' }] } }));
let w = written();
ok('archiving an unused type is saved', r.statusCode === 200);
ok('...it leaves the live list', !w.types.some(t => t.key === 'Unused'));
ok('...and is kept in archived with its key, name, date and who', w.archived && w.archived[0].key === 'Unused' && w.archived[0].name === 'Unused' && w.archived[0].archivedAt === '2026-11-30T19:00:00.000Z' && w.archived[0].by === 'Perry Williams');
ok('...usage still comes from the committed file', JSON.stringify(w.usage) === JSON.stringify(typesFile.usage));

r = await handler(ev('PUT', '/config/stakeholder-types', { sha: SHA, content: { types: [{ key: 'GSE', name: 'GSE' }, { key: 'Unused', name: 'Unused' }], archived: [{ key: 'Lender', name: 'Lender' }] } }));
ok('a type a dashboard uses still can\u2019t be archived (IN_USE)', r.statusCode === 400 && J(r).error === 'IN_USE' && J(r).key === 'Lender');

r = await handler(ev('PUT', '/config/stakeholder-types', { sha: SHA, content: { types: [{ key: 'Lender', name: 'Lender' }, { key: 'GSE', name: 'GSE' }, { key: 'Unused', name: 'Unused' }], archived: [{ key: 'Unused', name: 'Old Unused' }] } }));
ok('a key can\u2019t be live and archived at once', r.statusCode === 400 && J(r).error === 'DUPLICATE_KEY');

r = await handler(ev('PUT', '/config/stakeholder-types', { sha: SHA, content: { types: [{ key: 'Lender', name: 'Lender' }, { key: 'GSE', name: 'GSE' }], archived: [{ key: 'Unused', name: 'gse' }] } }));
ok('an archived name can\u2019t match a live one', r.statusCode === 400 && J(r).error === 'DUPLICATE_NAME');

r = await handler(ev('PUT', '/config/stakeholder-types', { sha: SHA, content: { types: [{ key: 'Lender', name: 'Lender' }, { key: 'GSE', name: 'GSE' }], archived: [{ key: '', name: 'x' }] } }));
ok('a blank archived key is refused', r.statusCode === 400 && J(r).error === 'BAD_KEY');
r = await handler(ev('PUT', '/config/stakeholder-types', { sha: SHA, content: { types: [{ key: 'Lender', name: 'Lender' }, { key: 'GSE', name: 'GSE' }], archived: 'Unused' } }));
ok('archived must be a list', r.statusCode === 400 && J(r).error === 'BAD_CONTENT');

r = await handler(ev('PUT', '/config/stakeholder-types', { sha: SHA, content: { types: [{ key: 'Lender', name: 'Lender' }, { key: 'GSE', name: 'GSE' }, { key: 'Unused', name: 'Unused' }], archived: [] } }));
w = written();
ok('bringing a type back (empty archived) writes no archived key, as before', r.statusCode === 200 && !('archived' in w) && w.types.length === 3);

r = await handler(ev('PUT', '/config/stakeholder-types', { sha: SHA, content: { types: [{ key: 'Lender', name: 'Lender' }, { key: 'GSE', name: 'GSE' }], archived: [{ key: 'Unused', name: 'Unused', archivedAt: 'not a date', by: 7 }] } }));
w = written();
ok('a bad date or name for who is dropped, not saved', r.statusCode === 200 && !('archivedAt' in w.archived[0]) && !('by' in w.archived[0]));

console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
process.exit(failed ? 1 : 0);

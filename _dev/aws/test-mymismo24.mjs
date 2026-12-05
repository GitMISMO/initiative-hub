/* MyMISMO relay request 24: a whole room on one wifi, and the GitHub copy with 100+ scanners. Run: node test-mymismo24.mjs
 * (next to index.mjs). A stand-in GitHub, S3 and mail flow. Every person, address and number here is made up. */
import { createHmac, createECDH, randomBytes } from 'node:crypto';
const ORIGIN = 'https://resources.example';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'mymismo-test-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail', MYMISMO_BUCKET: 'test' });
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
{ const vk = createECDH('prime256v1'); vk.generateKeys(); process.env.MYMISMO_VAPID_PUBLIC = b64u(vk.getPublicKey()); process.env.MYMISMO_VAPID_PRIVATE = b64u(vk.getPrivateKey()); }
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'c'); const repo = {};
const put = (key, data, message = 'seed') => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message }); };
const FIRST = new Date(Date.now() - 86400000).toISOString().slice(0, 10), LAST = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
put('Org/SummitData:data/feed-mymismo-attendees.json', { updated: new Date().toISOString(), summits: { nola: { name: '2027 Winter Summit', first: FIRST, last: LAST,
  people: [...Array(20)].map((_, i) => ({ e: `p${i}@co.example`, first: 'P' + i, last: 'L' + i, company: 'Co', title: 'T', reg: [String(3000000 + i)] })) } } });
put('Org/Accounts:access.json', { people: { 'staff@mismo.example': { name: 'Sky Staff', platformAdmin: true, access: { mymismo: 'admin' } } } });
put('Org/Config:projects.json', { mymismo: { repo: 'Org/MyMismoData', origin: ORIGIN, writable: [], attendees: true, attendeeFeed: { repo: 'Org/SummitData', path: 'data/feed-mymismo-attendees.json' }, trivia: true, scan: true, survey: true, push: true } });
let ghPuts = 0;
const R = (status, j) => ({ status, ok: status < 300, headers: { get: () => null }, json: async () => j, text: async () => '' });
globalThis.fetch = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  if (url === 'https://flow.example/mail') return R(202, {});
  const m = String(url).match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)/); if (!m) return R(404, {});
  const key = m[1] + ':' + decodeURIComponent(m[2]), h = repo[key];
  if (method === 'GET') { const v = h && h[h.length - 1]; if (!v) return R(404, {}); return R(200, { sha: v.sha, content: Buffer.from(JSON.stringify(v.data)).toString('base64') }); }
  if (method === 'PUT') { ghPuts++; const body = JSON.parse(opts.body), cur = h && h[h.length - 1]; if ((cur ? cur.sha : undefined) !== (body.sha || undefined)) return R(409, {});
    put(key, JSON.parse(Buffer.from(body.content, 'base64').toString()), body.message); return R(200, { content: { sha: repo[key].at(-1).sha } }); }
  return R(405, {});
};
const S3 = new Map(); let tag = 1;
const store = {
  async get(k) { const v = S3.get(k); return v ? { status: 200, body: v.body, etag: v.etag } : { status: 404 }; },
  async put(k, body, etag) { const v = S3.get(k); if (etag ? !v || v.etag !== etag : !!v) return { status: 409 }; const e = '"e' + (tag++) + '"'; S3.set(k, { body, etag: e }); return { status: 200, etag: e }; },
  async list(prefix, deep) { return [...S3.keys()].filter(k => k.startsWith(prefix) && (deep || !k.slice(prefix.length).includes('/'))).map(k => ({ name: k.slice(prefix.length), sha: S3.get(k).etag })); }
};
const mod = await import('./index.mjs'); const { handler } = mod; mod.__setHotStore(store, 'Org/MyMismoData');
let failed = 0; const ok = (n, c, d) => { if (!c) failed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 300))); };
const WIFI = '198.51.100.7';
const call = (m, path, { body, tok, ip = WIFI } = {}) => { const [rp, qs] = path.split('?'); return handler({ rawPath: rp, rawQueryString: qs || '', queryStringParameters: qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined, requestContext: { http: { method: m, sourceIp: ip } },
  headers: { origin: ORIGIN, 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); };
const staffTok = email => { const now = Math.floor(Date.now() / 1000); const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), bd = b64u(JSON.stringify({ sub: email, name: 'X', iat: now, exp: now + 3600 })); return head + '.' + bd + '.' + b64u(createHmac('sha256', process.env.AUTH_SECRET).update(head + '.' + bd).digest()); };

/* ---- the survey: a whole room on one wifi ---- */
const sv = i => call('POST', '/mymismo/survey/answer', { body: { summit: 'nola', survey: 'experience', device: 'device' + String(i).padStart(12, '0'), answers: { overall: 'Very good' } } });
const rs = await Promise.all([...Array(300)].map((_, i) => sv(i)));
ok('survey: 300 phones on one wifi send it at once, and every answer is kept', rs.every(r => r.statusCode === 200) && Object.keys(JSON.parse(S3.get('survey/nola/experience.json').body).docs).length === 300, rs.map(r => r.statusCode).filter(s => s !== 200).slice(0, 5));
ok('survey: the answers are kept in S3, not GitHub', S3.has('survey/nola/experience.json') && !repo['Org/MyMismoData:survey/nola/experience.json']);
let last; for (let k = 0; k < 10; k++) last = await sv(0);
ok('survey: one phone can’t send more than 10 an hour', last.statusCode === 429, last.statusCode);
/* ---- reads from one wifi ---- */
const reads = await Promise.all([...Array(700)].map(() => call('GET', '/mymismo/push/alerts?summit=nola')));
ok('alerts: 700 reads from one wifi in an hour all answered (was cut off at 600)', reads.every(r => r.statusCode === 200), reads.map(r => r.statusCode).filter(s => s !== 200).length);
const boards = await Promise.all([...Array(700)].map((_, i) => call('GET', i % 2 ? '/mymismo/trivia/board' : '/mymismo/trivia/champ')));
ok('Trivia leaderboard: 700 looks from one wifi all answered (was cut off at 600)', boards.every(r => r.statusCode === 200), boards.map(r => r.statusCode).filter(s => s !== 200).length);
const subs = await Promise.all([...Array(700)].map(() => call('POST', '/mymismo/push/subscribe', { body: { summit: 'nola', sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + randomBytes(20).toString('hex'), keys: { p256dh: b64u(Buffer.concat([Buffer.from([4]), randomBytes(64)])), auth: b64u(randomBytes(16)) } } } })));
ok('alerts: 700 phones on one wifi turn them on, and every phone is kept', subs.every(r => r.statusCode === 200) && Object.keys(JSON.parse(S3.get('push/subs.json').body).docs).length === 700, subs.map(r => r.statusCode).filter(s => s !== 200).length);

/* ---- the GitHub copy with 120 scanners ---- */
const doc = n => JSON.stringify({ docs: { ['c' + n]: { ses: 'tp:S1', reg: '3000001', saved: n } } });
for (let i = 0; i < 120; i++) await store.put('scan/nola/checkins/' + i.toString(16).padStart(20, '0') + '.json', doc(i), null);
for (let i = 0; i < 12; i++) await store.put('scan/nola/notes/' + i.toString(16).padStart(20, 'a') + '.json', JSON.stringify({ by: 's@x', docs: { m: { kind: 'met', note: 'private' } } }), null);
await store.put('scan/nola/touchpoints.json', JSON.stringify({ docs: { t1: { rate: 'Warm' } } }), null);
const ctx = ms => { const end = Date.now() + ms; return { getRemainingTimeInMillis: () => end - Date.now() }; };
let p0 = ghPuts, r = await handler({ mymismoMirror: true }, ctx(20_000));
ok('copy: at most 50 GitHub saves a run, and it says how many are still waiting', r.copied === 50 && r.waiting === 71 && ghPuts - p0 === 50, r);
ok('copy: progress is recorded, so the next run doesn’t redo it', Object.keys(JSON.parse(S3.get('mirror/manifest.json').body).files).length === 50);
r = await handler({ mymismoMirror: true }, ctx(20_000)); const r3 = await handler({ mymismoMirror: true }, ctx(20_000));
ok('copy: the next runs pick up the rest, the longest waiting first', r.copied === 50 && r3.copied === 21 && r3.waiting === 0, [r, r3]);
ok('copy: every check-in file and the touchpoint list are on GitHub for Meeting Trackers and Member 360', Object.keys(repo).filter(k => k.startsWith('Org/MyMismoData:scan/nola/checkins/')).length === 120 && !!repo['Org/MyMismoData:scan/nola/touchpoints.json']);
ok('copy: nobody’s Who I Met notes go to GitHub', !Object.keys(repo).some(k => k.includes('scan/nola/notes/')));
await store.put('scan/nola/checkins/' + (5).toString(16).padStart(20, '0') + '.json', doc(999), S3.get('scan/nola/checkins/' + (5).toString(16).padStart(20, '0') + '.json').etag);
p0 = ghPuts; r = await handler({ mymismoMirror: true }, ctx(20_000));
ok('copy: a file that changes again is copied again, and nothing else', r.copied === 1 && ghPuts - p0 === 1 && repo['Org/MyMismoData:scan/nola/checkins/' + (5).toString(16).padStart(20, '0') + '.json'].at(-1).data.docs.c999, r);
for (let i = 0; i < 120; i++) { const k = 'scan/nola/checkins/' + i.toString(16).padStart(20, '0') + '.json'; await store.put(k, doc(5000 + i), S3.get(k).etag); }
const t0 = Date.now(); r = await handler({ mymismoMirror: true }, ctx(6_000));
ok('copy: with little time left it stops in time and keeps what it did', Date.now() - t0 < 4000 && r.copied < 50 && r.waiting === 120 - r.copied, [r, Date.now() - t0]);
console.log(failed ? failed + ' FAILED' : 'all passed'); process.exit(failed ? 1 : 0);

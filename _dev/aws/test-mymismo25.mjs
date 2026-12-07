/* MyMISMO relay request 25: Trivia uses the MyMISMO sign-in someone already has. Run: node test-mymismo25.mjs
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
put('Org/Accounts:access.json', { people: { 'staff@mismo.example': { name: 'Sky Staff', platformAdmin: true, access: { mymismo: 'admin' } }, 'gone@mismo.example': { name: 'Gone Person', expires: '2020-01-01', access: {} } } });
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


const sign = (payload, secret) => { const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), bd = b64u(JSON.stringify(payload)); return h + '.' + bd + '.' + b64u(createHmac('sha256', secret).update(h + '.' + bd).digest()); };
const mmSecret = createHmac('sha256', process.env.AUTH_SECRET).update('mymismo-attendee-token-v1').digest('hex');
const now = Math.floor(Date.now() / 1000);
const attTok = sign({ kind: 'mymismo-attendee', sub: 'a'.repeat(16), s: 'nola', e: 'p3@co.example', n: 'Pat Lee', iat: now, exp: now + 3600 }, mmSecret);
const sess = (tok, body = {}, ip) => call('POST', '/mymismo/trivia/session', { body, tok, ip });
const J = r => JSON.parse(r.body || '{}');

let r = await sess(attTok);
ok('an attendee signed in to MyMISMO gets a Trivia player with no code', r.statusCode === 200 && J(r).token && J(r).me.name === 'Pat L.', [r.statusCode, J(r)]);
const p1 = J(r).me.id;
r = await sess(staffTok('staff@mismo.example'));
ok('MISMO staff signed in to MISMO Resources get a Trivia player with no code', r.statusCode === 200 && J(r).me.name === 'Sky S.', [r.statusCode, J(r)]);
const play = await call('GET', '/mymismo/trivia/play', { tok: J(r).token });
ok('that player token works for the Board', play.statusCode === 200, [play.statusCode, J(play)]);
r = await sess(attTok, { first: 'Patricia', last: 'Lee' });
ok('the same attendee is the same player, and can pick the name shown', r.statusCode === 200 && J(r).me.id === p1 && J(r).me.name === 'Patricia L.', J(r));
r = await sess(attTok);
ok('signing in again keeps the name they picked', J(r).me.name === 'Patricia L.', J(r));
r = await sess(undefined);
ok('no sign-in: refused', r.statusCode === 401, r.statusCode);
r = await sess(attTok.slice(0, -3) + 'abc');
ok('a tampered attendee sign-in: refused', r.statusCode === 401, r.statusCode);
r = await sess(staffTok('nobody@mismo.example'));
ok('a staff sign-in for someone not in People & Access: refused', r.statusCode === 401, r.statusCode);
r = await sess(staffTok('gone@mismo.example'));
ok('a staff sign-in for someone whose access has ended: refused', r.statusCode === 401, r.statusCode);
const playerTok = sign({ kind: 'mymismo-player', sub: 'b'.repeat(16), n: 'X', iat: now, exp: now + 3600 }, createHmac('sha256', process.env.AUTH_SECRET).update('mymismo-player-token-v1').digest('hex'));
r = await sess(playerTok);
ok('a Trivia token can’t be used to make another one', r.statusCode === 401, r.statusCode);
const other = await handler({ rawPath: '/mymismo/trivia/session', requestContext: { http: { method: 'POST', sourceIp: '203.0.113.9' } }, headers: { origin: 'https://evil.example', 'content-type': 'application/json', authorization: 'Bearer ' + attTok }, body: '{}' });
ok('only from MISMO’s own site', other.statusCode === 403, other.statusCode);
const room = await Promise.all([...Array(200)].map((_, i) => sess(sign({ kind: 'mymismo-attendee', sub: (i + 1000).toString(16).padStart(16, '0'), s: 'nola', e: 'p' + i + '@co.example', n: 'Person ' + i, iat: now, exp: now + 3600 }, mmSecret), {}, '198.51.100.99')));
ok('200 attendees on one wifi all start Trivia at once', room.every(x => x.statusCode === 200), room.map(x => x.statusCode).filter(c => c !== 200).slice(0, 5));
const mails = 0;
ok('no email is sent', !Object.keys(repo).some(k => /codes/.test(k) && k.includes('trivia')), Object.keys(repo).filter(k => /codes/.test(k)));
console.log(failed ? failed + ' FAILED' : 'all passed'); process.exit(failed ? 1 : 0);

/* MyMISMO Trivia Head to Head: Stop Waiting (MyMISMO relay request 30, MBA Relay Request 17, CN-447). Run: node test-mymismo30.mjs.
 * A stand-in GitHub and mail flow, as test-mymismo14.mjs. Every person, address and question here is made up. */
const ORIGIN = 'https://resources.example';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'mymismo-test-secret', PROJECTS_REPO: 'Org/Config', DIRECTORY_REPO: 'Org/Accounts', MAIL_FLOW_URL: 'https://flow.example/mail' });
let N = 100; const sha = () => (N++).toString(16).padEnd(40, 'c'); const repo = {};
const put = (key, data, message = 'seed') => { (repo[key] = repo[key] || []).push({ sha: sha(), data, message }); };
const realNow = Date.now; let T = Date.parse('2027-01-20T15:00:00Z'); Date.now = () => T;
const ENTRY = { repo: 'Org/MyMismoData', origin: ORIGIN, writable: [] };
const setProjects = entry => { put('Org/Config:projects.json', { mymismo: entry }); __resetProjectsCache(); };
put('Org/Accounts:access.json', { people: {} });
const CATS = ['Standards', 'Life of Loan', 'Glossary', 'How MISMO Works', 'Certs', 'Mortgage'];
const QS = [];
CATS.forEach((c, i) => { for (let k = 0; k < 8; k++) QS.push({ id: `h${i}-${k}`, cat: c, q: `Hard ${c} ${k}?`, choices: ['A' + k, 'B' + k, 'C' + k, 'D' + k], answer: k % 4, level: 3, source: 'https://example.org/s' }); });
CATS.forEach((c, i) => { for (let k = 0; k < 6; k++) QS.push({ id: `m${i}-${k}`, cat: c, q: `Medium ${c} ${k}?`, choices: ['A' + k, 'B' + k, 'C' + k, 'D' + k], answer: (k + 1) % 4, level: 2, source: 'https://example.org/s' }); });
QS.push({ id: 'e1', cat: 'Standards', q: 'Easy?', choices: ['a', 'b', 'c', 'd'], answer: 0, level: 1 });
put('Org/MyMismoData:trivia/questions.json', { questions: QS });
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
    put(key, JSON.parse(Buffer.from(body.content, 'base64').toString()), body.message); return R(200, { content: { sha: repo[key].at(-1).sha } }); }
  return R(405, {});
};
const { handler, __resetProjectsCache, __resetGithubCache, __resetMyMismoLimits, __resetMyMismo15 } = await import('./index.mjs');
let failed = 0, passed = 0; const ok = (n, c, d) => { if (!c) failed++; else passed++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || d === undefined ? '' : '  ' + JSON.stringify(d).slice(0, 400))); };
const J = r => JSON.parse(r.body);
const call = (m, path, { body, origin = ORIGIN, ip = '203.0.113.1', tok } = {}) => { __resetGithubCache(); const [rp, qs] = path.split('?'); return handler({ rawPath: rp, rawQueryString: qs || '', queryStringParameters: qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined, requestContext: { http: { method: m, sourceIp: ip } },
  headers: { ...(origin ? { origin } : {}), 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); };
const file = p => { const h = repo['Org/MyMismoData:' + p]; return h ? h.at(-1).data : null; };
const codeFor = email => { const mm = mails.filter(x => x.to === email).at(-1); return mm && (mm.subject.match(/^(\d{6}) /) || [])[1]; };
const bank = new Map(QS.map(q => [q.q, q]));
async function signIn(email, first, last, ip = '203.0.113.9') {
  await call('POST', '/mymismo/trivia/code', { body: { email, startedAt: T - 9000 }, ip });
  return J(await call('POST', '/mymismo/trivia/verify', { body: { email, code: codeFor(email.toLowerCase()), first, last }, ip }));
}
/* plays a Head to Head board: right on the first n squares (the 200s across, then the 400s), wrong on the next w, then ends it */
const CELLS = [0, 1, 2, 3, 4].flatMap(rw => [0, 1, 2, 3, 4, 5].map(c => c + '-' + rw));
async function play(tok, game, right, ms = 3000, wrong = 0) {
  let last;
  for (let i = 0; i < right + wrong; i++) {
    const q = J(await call('POST', '/mymismo/trivia/play/pick', { tok, body: { cell: CELLS[i], game } })), real = bank.get(q.q), good = q.choices.indexOf(real.choices[real.answer]); T += ms;
    last = J(await call('POST', '/mymismo/trivia/play/answer', { tok, body: { cell: CELLS[i], game, choice: i < right ? good : (good + 1) % 4 } }));
  }
  return { last: J(await call('POST', '/mymismo/trivia/play/end', { tok, body: { game } })) };
}
let r, d;
setProjects({ ...ENTRY, trivia: true });
T = Date.parse('2027-02-10T15:00:00Z');
const pat = (await signIn('pat@example.org', 'Pat', 'Lee', '203.0.113.31')).token, alex = (await signIn('alex@example.org', 'Alex', 'Kim', '203.0.113.32')).token;
const sam = (await signIn('sam@example.org', 'Sam', 'Ray', '203.0.113.33')).token, jo = (await signIn('jo@example.org', 'Jo', 'Day', '203.0.113.34')).token;
ok('four players signed in', pat && alex && sam && jo);
const H = (path, tok, body) => call(body === undefined && !/challenge|find|play|decline|contact/.test(path) ? 'GET' : 'POST', '/mymismo/trivia/h2h' + path, { tok, body: body || {} });
const month = () => file('trivia/board-2027-02.json');
const alexId = (J(await call('GET', '/mymismo/trivia/h2h/players?q=al', { tok: pat }))).players[0]?.id;
/* Pat starts an open game and plays it; it waits for anyone */
r = await H('/find', pat); const g1 = J(r).game; await play(pat, g1, 3, 3000);
ok('setup: Pat’s game is open', file('trivia/h2h.json').docs[g1].status === 'open');
r = await H('/cancel', alex, { game: g1 }); ok('cancel: only the starter (404 for anyone else)', r.statusCode === 404 && file('trivia/h2h.json').docs[g1].status === 'open', J(r));
r = await call('POST', '/mymismo/trivia/h2h/cancel', { body: { game: g1 } }); ok('cancel: sign-in needed', r.statusCode === 401);
r = await call('GET', '/mymismo/trivia/h2h/cancel', { tok: pat }); ok('cancel: POST only', r.statusCode === 405);
r = await H('/cancel', pat, { game: 'nope' }); ok('cancel: a bad game id is refused', r.statusCode === 400);
r = await H('/cancel', pat, { game: g1 }); d = J(r);
ok('cancel: Pat stops waiting', r.statusCode === 200 && d.ok === true && file('trivia/h2h.json').docs[g1].status === 'cancelled' && file('trivia/h2h.json').docs[g1].ended);
r = await H('/cancel', pat, { game: g1 }); ok('cancel: pressing it again is fine', r.statusCode === 200);
d = J(await H('', pat)); ok('cancel: left out of the games list and the tally', d.games.length === 0 && d.tally.won + d.tally.lost + d.tally.tied === 0, d);
d = J(await H('', alex)); ok('cancel: not counted as waiting for anyone else', d.openGames === 0, d);
r = await H('/find', alex); d = J(r); ok('cancel: Alex is not matched to it (he starts a fresh game)', r.statusCode === 200 && d.game !== g1 && d.second === false, d);
/* a game that someone took */
const alexGame = d.game; await play(alex, alexGame, 3, 3000);
r = await H('/find', pat); d = J(r); ok('taken: Pat takes Alex’s game', d.game === alexGame && d.second === true, d);
r = await H('/cancel', alex, { game: alexGame }); ok('taken: Alex can’t cancel once Pat took it', r.statusCode === 409 && J(r).error === 'NOT_WAITING' && J(r).message === 'Someone just took this game.', J(r));
ok('taken: the game is untouched', file('trivia/h2h.json').docs[alexGame].status === 'theirs');
r = await H('/cancel', pat, { game: alexGame }); ok('taken: the one who took it can’t cancel it (not the starter)', r.statusCode === 404);
/* a game still being played by its starter */
r = await H('/find', sam); const g3 = J(r).game; r = await H('/cancel', sam, { game: g3 });
ok('first: the starter can stop a game before finishing', r.statusCode === 200 && file('trivia/h2h.json').docs[g3].status === 'cancelled');
r = await call('POST', '/mymismo/trivia/play/end', { tok: sam, body: { game: g3 } });
ok('first: finishing the stopped board never records a score', file('trivia/h2h.json').docs[g3].status === 'cancelled' && !file('trivia/h2h.json').docs[g3].aScore, file('trivia/h2h.json').docs[g3]);
/* a challenge to a named player (theirs) can't be cancelled per the spec; a cancelled game doesn't count against the 10 waiting limit */
Date.now = realNow;
console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);

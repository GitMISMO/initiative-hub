/* Back button check (CN-033), like Summit HQ's check 31. Serves this repository at /hub/ with a stand-in sign-in and
   the live /assets/back.js (or BACK_JS=<path> for a local copy), then in headless Chromium:
   1. the home page: two menu pages, Back returns to the first, Forward goes again;
   2. a dashboard: open the meeting calendar, Back closes it and stays on the page; open it again, close it with
      Escape, and Back goes straight to the page before;
   3. no page errors.
   Run: node _dev/tests/back-check.mjs   (needs playwright: NODE_PATH=<global node_modules> if it isn't installed here) */
import { createServer } from 'http';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const back = process.env.BACK_JS ? readFileSync(process.env.BACK_JS, 'utf8') : await (await fetch('https://resources.mismo.org/assets/back.js')).text();
const session = `window.ResourcesSession = new Proxy({}, { get: (t, k) => k === 'current' ? () => ({ email: 'test.person@mismo.org', name: 'Test Person' })
  : k === 'requireAccess' ? () => Promise.resolve() : k === 'role' ? () => 'admin' : k === 'canEdit' ? () => true : () => undefined });`;
const srv = createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  if (u === '/assets/back.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(back); }
  if (u === '/assets/session.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(session); }
  if (u === '/start.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>Start</title><p>Start</p>'); }
  const f = u.startsWith('/hub/') ? join(ROOT, u.slice(5)) : null;
  if (!f || !existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(readFileSync(f));
}).listen(0);
const base = 'http://localhost:' + srv.address().port;
const b = await chromium.launch(); const errors = []; const fails = [];
const ok = (c, m) => { if (!c) fails.push(m); };
async function page() {
  const pg = await b.newPage({ viewport: { width: 1300, height: 860 } });
  pg.on('pageerror', e => { if (!/ResourcesSession|MismoStore|is not a function|Cannot read properties of undefined/.test(e.message)) errors.push(e.message); });
  pg.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text())) errors.push('safety list refused: ' + m.text().slice(0, 160)); });
  await pg.route(/lambda-url|api\.github\.com|fonts\.g/, r => r.fulfill({ status: 404, body: '{}' }));
  return pg;
}
const cur = pg => pg.evaluate(() => { const b = document.querySelector('nav button[data-hq][aria-current]'); return b ? b.getAttribute('data-hq') : ''; });
const pause = ms => new Promise(r => setTimeout(r, ms));
{ /* 1. the home page */
  const pg = await page(); await pg.goto(base + '/hub/index.html'); await pause(1500);
  ok(await pg.evaluate(() => !!window.MismoBack), 'home: back.js loaded');
  await pg.click('nav button[data-hq="potential"]'); await pause(400);
  await pg.click('nav button[data-hq="initiatives"]'); await pause(400);
  ok(await cur(pg) === 'initiatives', 'home: on MISMO Initiatives');
  await pg.goBack(); await pause(700); ok(await cur(pg) === 'potential', 'home: Back returns to Potential Initiatives');
  await pg.goForward(); await pause(700); ok(await cur(pg) === 'initiatives', 'home: Forward goes to MISMO Initiatives again');
  await pg.close();
}
{ /* 2. a dashboard's meeting calendar */
  const pg = await page(); await pg.goto(base + '/start.html'); await pg.goto(base + '/hub/mcd-dashboard.html'); await pause(1800);
  const open = () => pg.evaluate(() => { const p = document.getElementById('mPop'); return !!p && !p.hidden; });
  await pg.click('#mCal'); await pause(400); ok(await open(), 'dashboard: calendar opens');
  await pg.goBack(); await pause(700);
  ok(!(await open()), 'dashboard: Back closes the calendar'); ok(pg.url().endsWith('/hub/mcd-dashboard.html'), 'dashboard: Back stays on the page');
  await pg.click('#mCal'); await pause(400); await pg.keyboard.press('Escape'); await pause(500);
  ok(!(await open()), 'dashboard: Escape closes the calendar');
  await pg.goBack(); await pause(900); ok(pg.url().endsWith('/start.html'), 'dashboard: after closing with Escape, Back goes straight to the page before');
  await pg.close();
}
ok(!errors.length, 'no page errors: ' + errors.join(' | '));
await b.close(); srv.close();
if (fails.length) { console.log('FAILED:\n- ' + fails.join('\n- ')); process.exit(1); }
console.log('Back check passed: home page menu, Forward, dashboard calendar, no page errors.');

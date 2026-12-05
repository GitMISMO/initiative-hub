/* Save Relay Health (Perry, 2 Dec 2026): is the live relay answering, on a version we know, with the public forms open?
 * Run every 30 minutes by .github/workflows/save-relay-health.yml, and by hand with: node _dev/aws/health-check.mjs
 * Reads only; nothing is saved and no one is emailed. Each check is tried 3 times, 20 seconds apart, so a passing
 * network blip isn't an alarm. A failure fails the job, which the Failure Watcher sees and turns into a Change Notice
 * for the Save relay (Jonna's since Dec 2, 2026). LIVE.json beside this file says which fingerprints are fine to see. */
import { readFileSync } from 'node:fs';
const CFG = JSON.parse(readFileSync(new URL('./LIVE.json', import.meta.url), 'utf8'));
const RESOURCES = 'https://resources.mismo.org', MISMO = 'https://collaborate.mismo.org';
const wait = ms => new Promise(r => setTimeout(r, ms));
const notes = [], problems = [];
async function tries(name, fn) {
  let last;
  for (let i = 0; i < 3; i++) {
    try { const msg = await fn(); console.log(`OK   ${name}${msg ? ': ' + msg : ''}`); return true; }
    catch (e) { last = e; if (i < 2) await wait(20000); }
  }
  problems.push(`${name}: ${last.message}`); console.log(`FAIL ${name}: ${last.message}`); return false;
}
const get = (path, init = {}) => fetch(CFG.url + path, { ...init, signal: AbortSignal.timeout(20000) });

await tries('the relay answers /version, on a version we know', async () => {
  const r = await get('/version'); if (r.status !== 200) throw new Error('answered ' + r.status);
  const fp = (await r.json()).sha256 || '';
  if (fp === CFG.live.fingerprint) return `request ${CFG.live.request} (${fp.slice(0, 8)})`;
  if (CFG.pending && fp === CFG.pending.fingerprint) { notes.push(`Request ${CFG.pending.request} looks deployed (${fp.slice(0, 8)}): move it to "live" in _dev/aws/LIVE.json.`); return `request ${CFG.pending.request} (${fp.slice(0, 8)}), just deployed`; }
  throw new Error(`unexpected fingerprint ${fp.slice(0, 8)}: not request ${CFG.live.request} (${CFG.live.fingerprint.slice(0, 8)})` + (CFG.pending ? ` or ${CFG.pending.request} (${CFG.pending.fingerprint.slice(0, 8)})` : ''));
});
await tries('it reads its project list and asks for a sign-in (GitHub key working)', async () => {
  const r = await get('/hub/data/health-check', { headers: { Origin: RESOURCES } });
  if (r.status === 401) return '401, as it should without a sign-in';
  throw new Error('answered ' + r.status + ' instead of 401: the relay may not be reading GitHub (key, limit or projects.json)');
});
for (const [label, path] of [['Suggest a Term', '/glossary-data/suggestions/submit'], ['Submit an Idea', '/hub-requests/ideas/submit']]) {
  await tries(`${label} is open from resources.mismo.org`, async () => {
    const r = await get(path, { method: 'OPTIONS', headers: { Origin: RESOURCES, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    const allow = r.headers.get('access-control-allow-origin');
    if (r.status >= 300 || allow !== RESOURCES) throw new Error(`preflight answered ${r.status}, allowing ${allow || 'nothing'}`);
  });
  const r = await get(path, { method: 'OPTIONS', headers: { Origin: MISMO, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } }).catch(() => null);
  if (!r || r.headers.get('access-control-allow-origin') !== MISMO) notes.push(`${label} isn't open from collaborate.mismo.org right now (formOrigins in projects.json?).`);
}
for (const n of notes) console.log('NOTE ' + n);
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Save relay health\n\n${problems.length ? problems.map(p => '- **Problem:** ' + p).join('\n') : '- All checks passed.'}\n${notes.map(n => '- Note: ' + n).join('\n')}\n`);
}
process.exitCode = problems.length ? 1 : 0;

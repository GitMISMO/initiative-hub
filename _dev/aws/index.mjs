/* MISMO Initiative Hub — save relay
 *
 * One Lambda, one job: accept a dashboard save from someone who holds a valid key, and
 * commit it to the repository with the single GitHub token that lives here and nowhere
 * else. Nobody but the AWS account holder ever sees that token.
 *
 * WHO CAN DO WHAT
 * Keys are managed in the repository, not here. The file facilitators.json at the repo
 * root holds one admin and any number of facilitators, each as a display name plus the
 * SHA-256 hash of a generated passcode. This function reads that file from GitHub on
 * each request (cached briefly), so adding or removing a person is a commit — made in
 * the GitHub web UI, or by the admin panel through this relay — and needs no AWS access.
 *
 * Access is held per tool, at one of three levels. The central directory
 * (_internal/access.json, described under THE DIRECTORY) is the source; a tool's own
 * facilitators.json is the fallback for anything that predates it.
 *
 *   view          read a tool. Every write route refuses them, whatever the page shows.
 *   staff         read and write
 *   admin         everything staff can do, plus read and write that tool's own settings
 *
 * No entry for a tool means no access to it; there is no fourth "none" value to store.
 * Platform administration — editing who holds what — is a separate flag on the person,
 * not a level, so nobody acquires it by being an admin of something.
 *
 * The file is public (the repo is), which is why it holds hashes and why passcodes must
 * be generated, never chosen. key-helper.html generates them.
 *
 * ENVIRONMENT VARIABLES (set once, by whoever owns the AWS account)
 *   GITHUB_TOKEN     Fine-grained PAT owned by the repository's owner. This repo only,
 *                    Contents: Read and write. The only secret in the system.
 *   GITHUB_REPO      e.g. YourOrg/initiative-hub
 *   GITHUB_BRANCH    e.g. main
 *   ALLOWED_ORIGIN   e.g. https://yourorg.github.io   (exactly, no trailing slash)
 *
 * ROUTES (all under the function URL; key in header X-Facilitator-Key as "Name:passcode")
 *   GET  /data/{id}       Fresh read of data/{id}.json with its blob SHA.   facilitator+
 *   PUT  /data/{id}       Commit a new version. Body: {content, sha}.       facilitator+
 *   GET  /facilitators    The list (with hashes — the panel resends them) + SHA. admin
 *   PUT  /facilitators    Replace the list. Body: {facilitators, sha}.      admin
 *                         The admin entry is preserved as-is; it cannot be changed
 *                         through this route, so the admin can't lock themselves out.
 *                         To rotate the admin key, edit facilitators.json directly.
 *   GET  /potential/{id}  Read data/potential/{id}.json with its SHA.       facilitator+
 *   PUT  /potential/{id}  Create or update one. Body: {content, sha}.       facilitator+
 *                         Validated (stage, engagement, stakeholder types against
 *                         stakeholder-types.json). On create, the id is added to
 *                         data/potential/index.json, which is what the hub lists.
 *   GET  /config/{name}   Read a global config file with its SHA.           admin
 *   PUT  /config/{name}   Replace it. Body: {content, sha}. Validated.      admin
 *                         Only names in CONFIG_FILES are served. For stakeholder-types,
 *                         the `usage` index is preserved from the current file, never
 *                         taken from the body — it is maintained by _dev/check-types.py.
 *   OPTIONS *             CORS preflight. Handled here — leave CORS DISABLED on the
 *                         function URL, or the browser gets duplicate headers.
 *
 * THE LOCK
 * Every PUT carries the SHA of the version the caller READ. It is forwarded to GitHub
 * untouched; GitHub refuses with 409 if anyone committed since, and that comes straight
 * back. This function must never fetch a fresh SHA on the caller's behalf.
 *
 * No AWS services are called and no data is stored here.
 */

import { createHash, createHmac, timingSafeEqual, pbkdf2Sync, randomBytes, randomInt, createPrivateKey, createECDH, createCipheriv, sign as cryptoSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/* The fingerprint of the code actually running.
 *
 * Code changes only reach AWS when someone uploads them; nothing redeploys on push. That
 * once broke every sign-in: the account file changed to a format only newer code could
 * read, while older code was still running, and nothing said so. GET /version returns a
 * SHA-256 of this very file, so "is the deployed relay current?" is answered by comparing
 * it with the same hash of index.mjs in the repository — no version number to remember
 * to bump, because the file fingerprints itself. */
/* Normalised before hashing: Windows line endings become Unix ones and trailing blank
 * space at the very end is dropped. Pasting through the Lambda console on Windows does
 * both, and before this a correct deploy reported a different value from the one the
 * request predicted, and looked for twenty minutes like a failed one (Sept 2026). The
 * code is the same either way, so the fingerprint now is too. Compare with:
 *   python3 -c "import hashlib,re; t=open('_dev/aws/index.mjs',encoding='utf-8').read(); \
 *     print(hashlib.sha256(re.sub(r'\s+$','',t.replace('\r\n','\n')).encode()).hexdigest())" */
export function fingerprint(text) {
  return createHash('sha256').update(String(text).replace(/\r\n/g, '\n').replace(/\s+$/, ''), 'utf8').digest('hex');
}
let SOURCE_SHA256 = 'unknown';
try { SOURCE_SHA256 = fingerprint(readFileSync(fileURLToPath(import.meta.url), 'utf8')); }
catch (e) { /* unreadable in some test harnesses; the route then reports 'unknown' */ }

const GITHUB_API = 'https://api.github.com';
/* Under _internal/ so GitHub Pages does not serve it. Jekyll skips underscore-prefixed
 * paths, and the relay reads this through the GitHub API rather than over the web, so the
 * move is invisible to it. At the repository root the file was downloadable by anyone at
 * <site>/facilitators.json, which published the list of everyone holding edit access. */
const FACILITATORS_PATH = '_internal/facilitators.json';
const PBKDF2_ITERATIONS = 210000;        // OWASP's 2023 floor for PBKDF2-HMAC-SHA256
const PBKDF2_KEYLEN = 32;
const TOKEN_TTL_SECONDS = 8 * 60 * 60;    // a sign-in lasts eight hours (relay request 10, Jonna via Perry, 2 Nov 2026; four before)
const VIEW_AS_SECONDS = 30 * 60;           // View as lasts half an hour (relay request 9)
const ACCESS_PATH_DEFAULT = '_internal/access.json';
/* The sections of People & Access in the admin panel. Kept with each person, set by admins. */
const PEOPLE_GROUPS = new Set(['staff', 'facilitator', 'contractor', 'process']);   /* facilitator: relay request 9 (Perry, 6 Oct 2026) */
const ACCESS_CACHE_MS = 30000;           // a permission change lands within half a minute
const FACILITATORS_CACHE_MS = 30_000;              // revocation lands within half a minute
const PROJECTS_CACHE_MS = 60_000;                  // a newly added tool is live within a minute
const MAX_BODY_BYTES = 1_000_000;                  // dashboards are ~10 KB; 1 MB is generous
/* /commit carries whole files. Publishing the glossary sends data/glossary.json, 2.8 MB
 * and growing, plus the draft and reference files, all escaped inside a JSON body (about
 * 3.5 MB today), so 1 MB made publishing impossible (Sept 28, 2026). A Function URL accepts
 * at most 6 MB per request; this stays under that with room for the envelope. */
const MAX_COMMIT_BYTES = 5_500_000;
const DASHBOARD_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;   // data/<id>.json — no dots, no slashes
const RESERVED_IDS = new Set(['facilitators', 'stakeholder-types']);   // never dashboards
/* Global config files the admin may edit through /config/{name}, with a validator each. */
const CONFIG_FILES = {
  'stakeholder-types': {
    path: 'stakeholder-types.json',
    validate(body, current) {
      if (!body || !Array.isArray(body.types)) return { error: 'BAD_CONTENT' };
      const keys = new Set(), names = new Set(), types = [];
      for (const t of body.types) {
        const key = typeof t?.key === 'string' ? t.key.trim() : '';
        const name = typeof t?.name === 'string' ? t.name.trim() : '';
        if (!key || key.length > 80) return { error: 'BAD_KEY', key };
        if (!name || name.length > 80) return { error: 'BAD_NAME', key };
        if (keys.has(key)) return { error: 'DUPLICATE_KEY', key };
        if (names.has(name.toLowerCase())) return { error: 'DUPLICATE_NAME', key };
        keys.add(key); names.add(name.toLowerCase());
        types.push({ key, name });
      }
      // A type still referenced by a dashboard cannot be removed or archived. usage comes from
      // the committed file, so the guard cannot be bypassed by editing the request.
      const usage = current?.usage && typeof current.usage === 'object' ? current.usage : {};
      for (const [dash, used] of Object.entries(usage)) {
        for (const k of used) if (!keys.has(k)) return { error: 'IN_USE', key: k, dashboard: dash };
      }
      /* Archived types (relay request 12, CN-008: archive, never delete). Kept beside the live list so a type can be
       * brought back with its key, and so dashboards can still name one in saved data; only `types` is offered for
       * new choices. Same checks as a live type, and a key or name can't be both live and archived. */
      const archived = [];
      if (body.archived !== undefined && !Array.isArray(body.archived)) return { error: 'BAD_CONTENT' };
      const aKeys = new Set(), aNames = new Set();
      for (const t of body.archived || []) {
        const key = typeof t?.key === 'string' ? t.key.trim() : '';
        const name = typeof t?.name === 'string' ? t.name.trim() : '';
        if (!key || key.length > 80) return { error: 'BAD_KEY', key };
        if (!name || name.length > 80) return { error: 'BAD_NAME', key };
        if (keys.has(key) || aKeys.has(key)) return { error: 'DUPLICATE_KEY', key };
        if (names.has(name.toLowerCase()) || aNames.has(name.toLowerCase())) return { error: 'DUPLICATE_NAME', key };
        aKeys.add(key); aNames.add(name.toLowerCase());
        const entry = { key, name };
        if (typeof t.archivedAt === 'string' && Number.isFinite(Date.parse(t.archivedAt))) entry.archivedAt = new Date(Date.parse(t.archivedAt)).toISOString();
        if (typeof t.by === 'string' && t.by.trim()) entry.by = t.by.trim().slice(0, 120);
        archived.push(entry);
      }
      return { content: archived.length ? { types, usage, archived } : { types, usage } };
    }
  }
};
const SHA256_HEX = /^[a-f0-9]{64}$/;
const PBKDF2_STORED = /^pbkdf2\$\d{4,}\$[a-f0-9]{16,}\$[a-f0-9]{64}$/;
const isStoredHash = (h) => PBKDF2_STORED.test(h) || SHA256_HEX.test(h);
const POTENTIAL_INDEX = 'data/potential/index.json';
const STAGES = new Set(['not-started', 'in-progress', 'in-approvals', 'kickoff-set', 'launched']);
const ENGAGEMENTS = new Set(['not-contacted', 'declined', 'contacted', 'interested', 'committed']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LEADERSHIP_ROLES = new Set(['Chair', 'Vice-Chair', 'Architecture Representative', 'Information Management Representative', 'Education Representative']);

/* A potential-initiative record, checked field by field. Returns {content} or {error, …}.
 * `typeKeys` is the set of keys in stakeholder-types.json; anything else is refused so a
 * record can't reference a type the admin panel doesn't know about. */
function validatePotential(id, body, typeKeys) {
  if (!body || typeof body !== 'object') return { error: 'BAD_CONTENT' };
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const name = str(body.name, 160);
  if (!name) return { error: 'BAD_NAME' };
  const stage = str(body.stage, 20) || 'not-started';
  if (!STAGES.has(stage)) return { error: 'BAD_STAGE', stage };
  const dateLogged = str(body.dateLogged, 10);
  if (dateLogged && !ISO_DATE.test(dateLogged)) return { error: 'BAD_DATE' };

  const stakeholderTypes = [];
  for (const t of Array.isArray(body.stakeholderTypes) ? body.stakeholderTypes : []) {
    const k = str(t, 80);
    if (!typeKeys.has(k)) return { error: 'UNKNOWN_TYPE', type: k };
    if (!stakeholderTypes.includes(k)) stakeholderTypes.push(k);
  }
  const organizations = [];
  for (const o of Array.isArray(body.organizations) ? body.organizations : []) {
    const org = str(o?.org, 120), type = str(o?.type, 80), engagement = str(o?.engagement, 20) || 'not-contacted';
    if (!org) return { error: 'BAD_ORG' };
    if (!typeKeys.has(type)) return { error: 'UNKNOWN_TYPE', type, org };
    if (!ENGAGEMENTS.has(engagement)) return { error: 'BAD_ENGAGEMENT', org };
    organizations.push({ org, type, engagement, contact: str(o?.contact, 160), barrier: str(o?.barrier, 400), notes: str(o?.notes, 2000) });
  }
  const leadership = [];
  for (const l of Array.isArray(body.leadership) ? body.leadership : []) {
    const name = str(l?.name, 120), title = str(l?.title, 120), company = str(l?.company, 120), role = str(l?.role, 60);
    if (!name) return { error: 'BAD_LEADER' };
    if (!LEADERSHIP_ROLES.has(role)) return { error: 'BAD_ROLE', name, role };
    leadership.push({ name, title, company, role });
  }
  const potentialSolutions = [];
  for (const x of Array.isArray(body.potentialSolutions) ? body.potentialSolutions : []) {
    const t = str(x, 400); if (t) potentialSolutions.push(t);
  }
  const updates = [];
  for (const u of Array.isArray(body.updates) ? body.updates : []) {
    const text = str(u?.text, 2000), by = str(u?.by, 120), at = str(u?.at, 40);
    if (!text) return { error: 'BAD_UPDATE' };
    if (at && !Number.isFinite(Date.parse(at))) return { error: 'BAD_UPDATE_DATE' };
    updates.push({ text, by, at: at || new Date().toISOString() });
  }
  updates.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { content: {
    id, name, domain: str(body.domain, 80), stage,
    summary: str(body.summary, 4000), whyRaised: str(body.whyRaised, 4000),
    broughtBy: str(body.broughtBy, 200), dateLogged,
    potentialSolutions, leadership, stakeholderTypes, organizations, updates
  } };
}
const BLOB_SHA = /^[0-9a-f]{40}$/;

function env(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

/* PROJECTS maps a project key to its repository, branch and allowed origin:
 *   {"hub":{"repo":"GitMISMO/initiative-hub","branch":"main","origin":"https://…"},
 *    "glossary":{"repo":"GitMISMO/glossary","branch":"main","origin":"https://…"}}
 *
 * Every route is prefixed with the project key, and ONE lookup resolves repo, branch,
 * origin and facilitator list together. That is deliberate: routing, the origin check and
 * the key check must never be able to disagree about which project a request belongs to,
 * or a key for one project could write to the other's repository. Nothing below may take
 * a repo from anywhere else. */
/* WHERE THE LIST LIVES. Two modes, and exactly one is authoritative at a time:
 *
 *   PROJECTS_REPO set  -> the list is projects.json in that repository. Adding a tool is
 *                         a commit, reviewable, attributable and revertible, and needs
 *                         nobody with AWS access.
 *   PROJECTS_REPO unset -> the list is the PROJECTS environment variable.
 *
 * There is deliberately no fallback from the first to the second. If the file cannot be
 * read we serve 503 rather than quietly using a stale copy from the environment: a stale
 * copy could still name a repo that has since been repointed, and writing to the wrong
 * repository is far worse than being briefly unavailable.
 *
 * This is NOT a weakening of access control. The relay's token only reaches repositories
 * it was explicitly granted, and that grant lives in GitHub under org-admin control. A
 * rogue entry here names a repo the token cannot write, and GitHub refuses it. The file
 * decides which repos the relay *knows about*; the token decides which it can *touch*. */
const projectsCache = { at: 0, value: null };
let currentProjectKey = null;   // set per request; a token is only valid for its own project
let lastKnownOrigin = null;   // see corsHeaders

/* Test hook only. Lambda never calls this — a real container simply ages out after
 * PROJECTS_CACHE_MS. It exists so the suite can simulate a cold start, which is the
 * only way to exercise the "list unreadable and nothing cached" path. */
export function __resetProjectsCache() { projectsCache.at = 0; projectsCache.value = null; lastKnownOrigin = null; __resetGithubCache(); }

function parseProjects(raw, source) {
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (e) { throw new Error(`${source} is not valid JSON`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${source} must be a JSON object of project keys`);
  }
  return parsed;
}

async function projects() {
  const configRepo = process.env.PROJECTS_REPO;
  if (!configRepo) {
    const value = parseProjects(env('PROJECTS'), 'PROJECTS');
    lastKnownOrigin = Object.values(value)[0]?.origin || lastKnownOrigin;
    return value;
  }

  const now = Date.now();
  if (projectsCache.value && now - projectsCache.at < PROJECTS_CACHE_MS) return projectsCache.value;

  const branch = process.env.PROJECTS_BRANCH || 'main';
  const path = process.env.PROJECTS_PATH || 'projects.json';
  const file = await readFile(configRepo, branch, path);
  let value = null;
  if (file.status === 200) {
    try { value = parseProjects(JSON.stringify(file.data), `${path} in ${configRepo}`); }
    catch (e) { console.error('projects list is the wrong shape:', e.message); }
  }
  if (value) {
    projectsCache.at = now;
    projectsCache.value = value;
    lastKnownOrigin = Object.values(value)[0]?.origin || lastKnownOrigin;
    return value;
  }

  /* Unreadable or broken. Two different failures, handled differently:
   *
   *   GitHub did not answer          -> the last good copy if this container has one.
   *   GitHub answered with a file    -> the same, and if this container is fresh, the
   *   that is not valid                most recent version in the file's history that is.
   *
   * The second exists because projects.json is edited by hand in GitHub's web editor. A
   * single trailing comma (Sept 2026) made it invalid, and every freshly started container
   * would have refused every tool until someone noticed. The previous commit is a list an
   * administrator already approved, so falling back to it is safe; the broken edit simply
   * has no effect until it is fixed. A GitHub outage is NOT given the history fallback: the
   * history would be unreachable too, and guessing would be worse than a clear 503.
   *
   * The time is updated in both cases so a broken file is re-checked once a minute, as a
   * good one is, rather than on every request. */
  const why = file.corrupt ? 'is not valid JSON' : file.status === 200 ? 'is the wrong shape' : `returned ${file.status}`;
  if (projectsCache.value) {
    console.error(`${path} in ${configRepo} ${why}; still using the last good copy`);
    projectsCache.at = now;
    return projectsCache.value;
  }
  if (file.status === 200 || file.corrupt) {
    const good = await lastGoodProjects(configRepo, branch, path);
    if (good) {
      console.error(`${path} in ${configRepo} ${why}; using the version from ${good.sha.slice(0, 7)}`);
      projectsCache.at = now;
      projectsCache.value = good.value;
      lastKnownOrigin = Object.values(good.value)[0]?.origin || lastKnownOrigin;
      return good.value;
    }
  }
  throw new Error(`CONFIG_UNAVAILABLE: ${path} in ${configRepo} ${why}`);
}

/* The newest earlier version of the project list that parses, or null. Looks back a
 * short way only: this is for a mistake made in the last edit or two, not a history
 * search, and each step is a round trip to GitHub on a request someone is waiting for. */
const PROJECTS_HISTORY_DEPTH = 5;
async function lastGoodProjects(repo, branch, path) {
  const list = await github('GET',
    `/repos/${repo}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(branch)}&per_page=${PROJECTS_HISTORY_DEPTH + 1}`);
  if (list.status !== 200 || !Array.isArray(list.json)) return null;
  /* The first entry is the current, broken version; start from the one before it. */
  for (const c of list.json.slice(1, PROJECTS_HISTORY_DEPTH + 1)) {
    const f = await readFile(repo, c.sha, path);
    if (f.status !== 200) continue;
    try { return { sha: c.sha, value: parseProjects(JSON.stringify(f.data), `${path}@${c.sha}`) }; }
    catch (e) { /* this one was broken too; keep looking */ }
  }
  return null;
}

/* Every project must live under the same owner as the config file itself. The token is
 * the real boundary, but this turns "someone added another org's repo" into a clear
 * refusal at the door instead of a 404 from GitHub three calls later. */
function sameOwner(repo, configRepo) {
  if (!configRepo) return true;
  return repo.split('/')[0].toLowerCase() === configRepo.split('/')[0].toLowerCase();
}

async function projectConfig(key) {
  const all = await projects();
  const p = all[key];
  if (!p || typeof p !== 'object') return null;
  if (typeof p.repo !== 'string' || !/^[^/]+\/[^/]+$/.test(p.repo)) return null;
  if (typeof p.origin !== 'string' || !p.origin || p.origin.endsWith('/')) return null;
  if (!sameOwner(p.repo, process.env.PROJECTS_REPO)) return null;
  /* 'writable' lists the path prefixes /commit may touch for this project. Absent or
   * empty means /commit refuses everything for it — a project has to declare what it
   * writes, rather than getting the whole repository by default. */
  const cleanPrefixes = list => Array.isArray(list)
    ? list.filter(w => typeof w === 'string' && w && !w.startsWith('/') && !w.includes('..'))
    : [];
  const writable = cleanPrefixes(p.writable);
  /* 'readable' lists prefixes this project may READ but not write. It is ADDITIVE: every
   * writable prefix stays readable, so a project that does not mention 'readable' behaves
   * exactly as it did before this existed. That is deliberate — the three tools live when
   * this was added (hub, glossary, hub-files) declare only 'writable', and none of them
   * changes by one byte.
   *
   * Why it exists: 'writable' governed reads as well, so anyone who could see a file could
   * also overwrite it. A contracting company reading its own service order could rewrite
   * its own rate. Two lists make read-only expressible.
   *
   * It deliberately cannot make a path writable-but-not-readable: nothing wants that, and
   * it would let a caller write a file it cannot read back to check. */
  const readable = Array.from(new Set([...writable, ...cleanPrefixes(p.readable)]));
  /* Relay request 9 (6 Oct 2026). 'ask': true lets the project use POST /{project}/ask, which spends money, so it is
   * opt-in per tool by a reviewed commit. 'membersOnly' names data files whose items carry a members list, each with
   * the emails that may see every item (see MEMBERS-ONLY FILES).
   * Relay request 10 (Perry, 30 Oct 2026). 'guestLinks': true switches on the Scheduler's outside-guest routes (see THE
   * SCHEDULER'S OUTSIDE GUESTS). Off unless exactly true, so they ship switched off and are turned on by a reviewed commit
   * to projects.json, with no deploy.
   * Relay request 10 (Perry, 2 Nov 2026). 'askMaxTokens' lets one tool's Ask answers run longer than the shared cap
   * (ASK_MAX_TOKENS): a whole number from 1,000 to 16,000, anything else ignored. MMS sets 8,000 for its IM Pre-Review
   * (12 rows an answer, 4 at a time), whose answers were being cut short. Only that tool's answers change.
   * Relay request 12 (Jonna, Dec 3, 2026). 'turnstile': true makes this project's public form send a Cloudflare
   * Turnstile token, checked when TURNSTILE_SECRET is set (see CLOUDFLARE IN FRONT). Off unless exactly true.
   * Relay request 11 (Perry, 13 Nov 2026). 'formOrigins' lists the other websites a project's public form may be sent
   * from, besides the project's own origin, as the forms move onto mismo.org's own pages (collaborate.mismo.org until the
   * site moves to www.mismo.org). Only the routes in FORM_ROUTES read it, with their preflights: glossary-data's Suggest a
   * Term and hub-requests' Submit an Idea (sending and attaching files). Not MISMO Link's signing pages (Perry, 13 Nov
   * 2026), and no route behind a sign-in; every other route keeps the one origin. Each entry is an https address with no
   * path and no trailing slash, at most 5; anything else is ignored. Absent means the project's own site only, as before,
   * so it ships switched off and is turned on, or changed when the site moves, by a reviewed commit to projects.json.
   * Relay request 14 (Jonna, Dec 4, 2026). 'passForms' lists the public forms that send straight to a Power Automate flow
   * and get a form pass first (see FORM PASSES): form names, lowercase letters, digits and dashes. Absent or empty, the
   * pass routes answer 404 for the project, so it ships switched off and is turned on by a reviewed commit.
   * Relay request 12 (Jonna, Nov 2026). 'groupPolls': true switches on Huddle's respondent routes (see HUDDLE).
   * Off unless exactly true, and only for the huddle project. */
  const formOrigins = Array.isArray(p.formOrigins)
    ? p.formOrigins.filter(o => typeof o === 'string').map(o => o.trim().toLowerCase())
        .filter(o => /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(o)).slice(0, 5)
    : [];
  const membersOnly = {};
  if (p.membersOnly && typeof p.membersOnly === 'object' && !Array.isArray(p.membersOnly)) {
    for (const [file, all] of Object.entries(p.membersOnly)) {
      if (DASHBOARD_ID.test(file) && Array.isArray(all)) membersOnly[file] = all.filter(e => typeof e === 'string' && e.includes('@')).map(e => e.trim().toLowerCase());
    }
  }
  return { key, repo: p.repo, branch: p.branch || 'main', origin: p.origin, writable, readable, ask: p.ask === true, askMaxTokens: askTokensOf(p.askMaxTokens), guestLinks: p.guestLinks === true, turnstile: p.turnstile === true, groupPolls: p.groupPolls === true, formOrigins, membersOnly, history: p.history === true,
    checks: ['log', 'enforce', 'off'].includes(p.checks) ? p.checks : 'log', askPerDay: Number(p.askPerDay) >= 1 ? Math.floor(Number(p.askPerDay)) : 60,
    signupForms: Array.isArray(p.signupForms) ? p.signupForms.filter(f => typeof f === 'string' && /^[a-z0-9-]{1,40}$/.test(f)) : null,
    passForms: Array.isArray(p.passForms) ? p.passForms.filter(f => typeof f === 'string' && /^[a-z0-9-]{1,40}$/.test(f)).slice(0, 60) : [],
    pointsWhois: p.pointsWhois === true /* MBA Relay Request 18 (CN-598): the points link's name lookup, off unless exactly true */ };
}

/* Relay request 11: the public forms that may be sent from a website the project lists in formOrigins. */
const FORM_ROUTES = { 'glossary-data': ['/suggestions/submit'], 'hub-requests': ['/ideas/submit', '/ideas/attach'], 'marketing-hq': ['/signups/submit'] };
function fromListedSite(proj, subPath, origin) {
  if (proj && proj.pointsWhois && subPath === '/forms/points/whois') return !!origin && proj.formOrigins.includes(origin);   /* MBA Relay Request 18 */
  if (proj && proj.passForms && proj.passForms.length && subPath === '/forms/pass') return !!origin && proj.formOrigins.includes(origin);   /* relay request 14 */
  return !!proj && !!origin && (FORM_ROUTES[proj.key] || []).includes(subPath) && proj.formOrigins.includes(origin);
}

/* ---------- what /commit may write ----------
 *
 * /commit writes through the Git Data API and would otherwise accept any path in the
 * repository. That is far wider than any tool needs, and it was reachable by every
 * account, not only admins. A staff account could have rewritten _internal/
 * facilitators.json — making itself an admin, or locking everyone else out — and in a
 * repository with a GitHub Actions workflow, could have rewritten the workflow and run
 * its own code in the build.
 *
 * Two layers, deliberately independent:
 *   1. The path must sit under a prefix the project declares in projects.json.
 *   2. Some locations are refused whatever a project declares: account and configuration
 *      files, CI workflows and git internals. A mistaken projects.json entry must not be
 *      able to reopen them. */
const NEVER_WRITABLE = ['_internal/', '.github/', '.git/'];

function pathAllowed(path, prefixes) {
  const p = String(path).replace(/^\.\//, '');
  if (NEVER_WRITABLE.some(n => p === n.slice(0, -1) || p.startsWith(n))) return false;
  if (!prefixes || !prefixes.length) return false;
  return prefixes.some(prefix => p.startsWith(prefix));
}

/* The write side keeps its own name. NEVER_WRITABLE applies to BOTH lists, so the account
 * list, the CI workflows and git internals stay unreadable as well as unwritable, whatever
 * either list declares. */
function commitPathAllowed(path, writable) { return pathAllowed(path, writable); }

/* ---------- GitHub ----------
 *
 * Every call to GitHub goes through github(). Reads (GET) get three things writes do not.
 *
 *   Asked, not fetched. Each answer is kept with its ETag, and the next read of the same
 *   address sends If-None-Match. An unchanged file comes back as 304, which GitHub does
 *   not count against the token's allowance of 5,000 requests an hour. Summit HQ and the
 *   Sponsorship Portal re-read their files every 20 to 30 seconds per open tab, and each
 *   container re-reads the access list and project list every 30 to 60 seconds; almost
 *   all of those find nothing new. In Sept 2026 the allowance ran out during the working
 *   day and every tool failed at once (the admin panel's "The save relay returned an
 *   error" was the part people saw).
 *
 *   One retry. A 5xx or a dropped connection is tried once more after a short pause. A
 *   rate-limit refusal is not: retrying it only spends more of what has run out.
 *
 *   The last good copy. If GitHub still refuses (5xx, no connection, or a rate limit), the
 *   read is answered from the copy last confirmed, if that was within GITHUB_STALE_MAX_MS.
 *   Not after a 401 or a permission 403, which mean the token is wrong and must surface;
 *   not for a 404; and not where the caller passes { stale: false } (the branch head read
 *   just before a commit, which must be current).
 *
 * Writes are never retried (one that timed out may have landed) and never kept. Copies
 * last only as long as the container, within GITHUB_CACHE_BYTES, so a freshly started
 * container still pays for its first read of each file. Saves are unaffected: they carry
 * the SHA the page read, and GitHub refuses a stale one whatever this layer served. */
const GITHUB_CACHE_BYTES = 64 * 1024 * 1024;        // well inside a 256 MB function
const GITHUB_CACHE_ENTRY_MAX = 8 * 1024 * 1024;     // larger answers are not kept
const GITHUB_STALE_MAX_MS = 60 * 60_000;            // covers one full rate-limit window
const GITHUB_RETRY_MS = 300;
const GITHUB_LOW_ALLOWANCE = 500;
const githubCache = new Map();                      // API path -> { etag, json, size, at }; oldest first
let githubCacheBytes = 0;
let lowAllowanceWarnedAt = 0;

/* Test hook, like __resetProjectsCache: a cold start has no copies. */
export function __resetGithubCache() { githubCache.clear(); githubCacheBytes = 0; lowAllowanceWarnedAt = 0; }

const headerOf = (res, name) => (res && res.headers && typeof res.headers.get === 'function') ? res.headers.get(name) : null;

function cacheDrop(path) {
  const hit = githubCache.get(path);
  if (hit) { githubCacheBytes -= hit.size; githubCache.delete(path); }
}
function cacheKeep(path, etag, json) {
  cacheDrop(path);
  const size = (typeof json?.content === 'string' ? json.content.length : 0) + 2048;
  if (!etag || size > GITHUB_CACHE_ENTRY_MAX) return;
  githubCache.set(path, { etag, json, size, at: Date.now() });
  githubCacheBytes += size;
  for (const [k, v] of githubCache) {
    if (githubCacheBytes <= GITHUB_CACHE_BYTES) break;
    githubCacheBytes -= v.size; githubCache.delete(k);
  }
}

function rateLimited(r) {
  if (r.status === 429) return true;
  if (r.status !== 403) return false;
  return headerOf(r.res, 'x-ratelimit-remaining') === '0' || /rate limit/i.test(r.json?.message || '');
}

/* GitHub's hourly allowance ran out and there is no recent copy to answer from (relay request 12, CN-014). Thrown, so
 * every route answers the same way: 429 RATE_LIMITED with the time GitHub resets (handler, at the end of this file).
 * Nothing was written, and the page keeps the person's change and tries again then; it never takes a save back.
 * Before this, the refusal surfaced as GitHub's own 403, which some routes reported as a rejected token. */
class RateLimited extends Error {
  constructor(res) {
    super('GitHub rate limit');
    this.rateLimited = true;
    const reset = Number(headerOf(res, 'x-ratelimit-reset')) * 1000, after = Number(headerOf(res, 'retry-after')) * 1000;
    this.resetAt = reset ? new Date(reset).toISOString() : after ? new Date(Date.now() + after).toISOString() : null;
  }
}

/* Written to the function's log so IT can see the allowance running down before it runs out. */
function noteAllowance(res) {
  const left = headerOf(res, 'x-ratelimit-remaining');
  if (left === null || Number(left) >= GITHUB_LOW_ALLOWANCE) return;
  const now = Date.now();
  if (now - lowAllowanceWarnedAt < 60_000) return;
  lowAllowanceWarnedAt = now;
  const reset = Number(headerOf(res, 'x-ratelimit-reset')) * 1000;
  console.warn(`GitHub allowance low: ${left} requests left${reset ? ' until ' + new Date(reset).toISOString() : ''}`);
}

/* ---------- Relay request 18: MyMISMO's live files in Amazon S3 (Jonna, Nov 27, 2026) ----------
 * GitHub allows one account about 500 saves an hour; a summit with hundreds of people on MyMISMO needs thousands. When
 * MYMISMO_BUCKET names a private S3 bucket (versioning on, so every earlier copy is kept, like GitHub's history), the
 * files MyMISMO changes all day are kept there instead of in its GitHub repository: sign-in codes and profiles,
 * messages, reports, headshots, check-ins, Who I Met and touchpoints, summit photos, alert phones and the alerts sent,
 * and Trivia plays, boards and contacts. The question bank, Trivia settings and MISMO Media's news alerts stay on GitHub.
 * Every route reads and writes exactly as before (readFile and updateRepoJson pick the store), each save is checked
 * against the copy it changed (S3 conditional writes, like GitHub's sha), and a file not yet in S3 is read from GitHub
 * once, so nothing is lost on the switch. Meeting Trackers and Member 360 read scan/ from GitHub, so a scheduled run
 * (EventBridge, every 15 minutes, input {"mymismoMirror": true}) copies the scan/ files that changed to GitHub.
 * With MYMISMO_BUCKET unset, nothing changes. */
/* relay request 24 (Jonna, Dec 5, 2026, load test): the summit survey's answers too, so a room sending it at once never
   waits on GitHub's save limit */
const MM18_HOT = /^(att\/|scan\/|photos\/|survey\/|push\/(subs|alerts)\.json$|trivia\/(?!questions\.json$|settings\.json$))/;
let mm18Repo = '', mm18S3 = null;
function mm18IsHot(repo, path) { return !!(process.env.MYMISMO_BUCKET && mm18Repo && repo === mm18Repo && MM18_HOT.test(path)); }
/* In S3, the files everyone writes at once are split one per person (sign-in codes, Trivia boards in play), so two
 * people never wait on each other; on GitHub they stay one file, as before. */
function mm18Shard(repo, path, id) { return mm18IsHot(repo, path) && /^[0-9a-z]{6,40}$/.test(String(id)) ? path.replace(/\.json$/, '') + '/' + id + '.json' : path; }
export function __setHotStore(store, repo) { mm18S3 = store; mm18Repo = repo || ''; }
async function mm18Store() {
  if (mm18S3) return mm18S3;
  const m = await import('@aws-sdk/client-s3'), c = new m.S3Client({}), Bucket = process.env.MYMISMO_BUCKET;
  const code = e => (e && e.$metadata && e.$metadata.httpStatusCode) || 0;
  mm18S3 = {
    async get(Key) {
      try { const r = await c.send(new m.GetObjectCommand({ Bucket, Key })); return { status: 200, body: await r.Body.transformToString(), etag: r.ETag }; }
      catch (e) { return { status: e && (e.name === 'NoSuchKey' || code(e) === 404) ? 404 : 502 }; }
    },
    async put(Key, body, etag) {   /* etag: change only that copy; null: only if there is none yet */
      try { const r = await c.send(new m.PutObjectCommand({ Bucket, Key, Body: body, ContentType: 'application/json', ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }) })); return { status: 200, etag: r.ETag }; }
      catch (e) { const s = code(e); return { status: s === 412 || s === 409 ? 409 : 502 }; }
    },
    async list(Prefix, deep) {   /* [{ name, sha }]: the files directly in a folder (or everything under it) */
      const out = []; let ContinuationToken;
      do {
        const r = await c.send(new m.ListObjectsV2Command({ Bucket, Prefix, ContinuationToken, ...(deep ? {} : { Delimiter: '/' }) }));
        for (const o of r.Contents || []) out.push({ name: o.Key.slice(Prefix.length), sha: o.ETag });
        ContinuationToken = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (ContinuationToken);
      return out;
    }
  };
  return mm18S3;
}
async function mm18Read(repo, branch, path) {
  const st = await mm18Store(), r = await st.get(path).catch(() => ({ status: 502 }));
  if (r.status === 200) { try { return { status: 200, data: JSON.parse(r.body), sha: r.etag }; } catch { return { status: 500, data: null, sha: null, corrupt: true }; } }
  if (r.status !== 404) return { status: 502, data: null, sha: null };
  const g = await readFileGitHub(repo, branch, path);   /* not moved yet: GitHub's copy, written to S3 on the next save */
  return g.status === 200 ? { status: 200, data: g.data, sha: null } : g;
}
async function mm18Update(repo, branch, path, change) {
  const st = await mm18Store();
  const until = Date.now() + 12_000;   /* a burst (a whole room signing in at once) waits its turn rather than failing */
  for (let tries = 0; tries < 60 && Date.now() < until; tries++) {
    const cur = await mm18Read(repo, branch, path);
    if (cur.status !== 200 && cur.status !== 404) return { error: 'UNREADABLE' };
    const next = change(cur.status === 200 && cur.data && typeof cur.data === 'object' ? JSON.parse(JSON.stringify(cur.data)) : {});
    const w = await st.put(path, JSON.stringify(next, null, 2) + '\n', cur.sha || null).catch(() => ({ status: 502 }));
    if (w.status === 200) return { ok: true, data: next };
    if (w.status !== 409) return { error: 'STORE', status: w.status };
    await new Promise(r => setTimeout(r, 10 + Math.floor(Math.random() * Math.min(400, 20 * 2 ** Math.min(tries, 5)))));   /* someone saved first: read again */
  }
  return { error: 'CONFLICT' };
}
/* the files directly in one folder of MyMISMO's repository, wherever they are kept: [{ name, sha }] */
async function mm18ListDir(repo, branch, dir) {
  const fromGitHub = async () => { const ls = await github('GET', `/repos/${repo}/contents/${dir}?ref=${encodeURIComponent(branch)}`); if (ls.status !== 200 && ls.status !== 404) return null; return (ls.status === 200 && Array.isArray(ls.json) ? ls.json : []).filter(f => f && f.type !== 'dir').map(f => ({ name: f.name, sha: f.sha })); };
  if (!mm18IsHot(repo, dir + '/')) return fromGitHub();
  const st = await mm18Store(), s3 = await st.list(dir + '/').catch(() => null); if (!s3) return null;
  const gh = await fromGitHub() || [], have = new Set(s3.map(f => f.name));
  return s3.concat(gh.filter(f => !have.has(f.name)).map(f => ({ name: f.name, sha: null })));   /* files not moved yet */
}
/* the scheduled copy of scan/ to GitHub, for Meeting Trackers and Member 360: only files changed since the last copy */
/* relay request 24 (Jonna, Dec 5, 2026, load test with 112 scanners): the copy takes only what other systems read on
 * GitHub (check-ins, and the touchpoint list), never anyone's Who I Met notes; it copies the files that have waited
 * longest first, at most MM24_MIRROR_MAX a run (inside MyMISMO's hourly share of GitHub saves), stops in time for the
 * function's timeout, and records each copy as it goes, so a run that is cut short never repeats work. Was: every
 * changed scan/ file in one go, which with 100+ scanners took about 2 minutes and 125 saves a run. */
const MM24_MIRROR_MAX = 50, MM24_MIRROR_MS = 14_000;
const mm24Mirrored = name => /^[^/]+\/(checkins\/[a-f0-9]{20}\.json|touchpoints\.json|sent\/[a-z0-9_-]{1,80}\.json)$/.test(name);
async function mm18Mirror(context) {
  if (!process.env.MYMISMO_BUCKET) return { ok: true, skipped: 'no bucket' };
  const proj = await projectConfig(MM_PROJECT).catch(() => null); if (!proj || !proj.repo) return { ok: false, error: 'NO_PROJECT' };
  mm18Repo = proj.repo; MM_OWN_REPOS.add('/repos/' + proj.repo + '/');
  const st = await mm18Store(), branch = proj.branch || 'main', t0 = Date.now();
  const left = () => Math.min(MM24_MIRROR_MS - (Date.now() - t0), context && typeof context.getRemainingTimeInMillis === 'function' ? context.getRemainingTimeInMillis() - 4000 : Infinity);
  let man = await st.get('mirror/manifest.json');
  const m0 = man.status === 200 ? JSON.parse(man.body) : {}, done = m0.files || {}, when = m0.when || {};
  let etag = man.status === 200 ? man.etag : null;
  const keep = async () => { const w = await st.put('mirror/manifest.json', JSON.stringify({ at: Date.now(), files: done, when }), etag).catch(() => ({ status: 502 })); if (w.status === 200) etag = w.etag; return w.status === 200; };
  const files = (await st.list('scan/', true)).filter(f => mm24Mirrored(f.name) && done['scan/' + f.name] !== f.sha)
    .sort((a, b) => (when['scan/' + a.name] || 0) - (when['scan/' + b.name] || 0));   /* the longest wait first */
  let copied = 0, failed = 0, n = 0;
  for (const f of files) {
    if (copied >= MM24_MIRROR_MAX || left() < 2500) break;
    const path = 'scan/' + f.name, r = await st.get(path); if (r.status !== 200) { failed++; continue; }
    const gh = await readFileGitHub(proj.repo, branch, path);
    if (gh.status === 200 && JSON.stringify(gh.data) === JSON.stringify(JSON.parse(r.body))) { done[path] = f.sha; when[path] = Date.now(); continue; }
    const { status } = await github('PUT', `/repos/${proj.repo}/contents/${path}`, { message: 'MyMISMO: copy of the live file for Meeting Trackers and Member 360', content: Buffer.from(r.body, 'utf8').toString('base64'), branch, sha: gh.sha || undefined });
    if (status === 200 || status === 201) { done[path] = f.sha; when[path] = Date.now(); copied++; if (++n % 10 === 0) await keep(); } else failed++;
  }
  await keep();
  const waiting = files.filter(f => done['scan/' + f.name] !== f.sha).length;
  return { ok: failed === 0, copied, failed, waiting };
}

/* MyMISMO's own GitHub account (relay request 17, load test Nov 27, 2026). A summit with hundreds of people on MyMISMO
 * makes far more saves than the other tools, and GitHub allows one account about 500 saves an hour. So MyMISMO's own
 * repositories use MYMISMO_GITHUB_TOKEN when it is set (a token for a SEPARATE GitHub account or GitHub App: a second
 * token from the same account shares the same limits), and the other tools keep the main budget to themselves.
 * Until it is set, MyMISMO is held to MYMISMO_WRITE_CAP saves an hour (default 250) on the shared account, so it can
 * never use up what everything else needs; past that its saves answer "busy" and the app keeps them and tries later. */
const MM_OWN_REPOS = new Set();   /* path starts: MyMISMO's own repository, and only the photos folder of MISMO Media's inbox */
const mmWrites = [];
function mmOwnPath(path) { for (const p of MM_OWN_REPOS) if (path.startsWith(p)) return true; return false; }
function githubTokenFor(path) { return process.env.MYMISMO_GITHUB_TOKEN && mmOwnPath(path) ? process.env.MYMISMO_GITHUB_TOKEN : env('GITHUB_TOKEN'); }
function mmOverCap(method, path) {
  if (method === 'GET' || process.env.MYMISMO_GITHUB_TOKEN || !mmOwnPath(path)) return false;
  const now = Date.now(), cap = Number(process.env.MYMISMO_WRITE_CAP) || 250;
  while (mmWrites.length && mmWrites[0] < now - 3_600_000) mmWrites.shift();
  if (mmWrites.length >= cap) return true;
  mmWrites.push(now); return false;
}
const MM17_CI = new Map();   /* each scanner's check-ins file, by its version, so unchanged files aren't read again */
export function __resetMmBudget() { MM_OWN_REPOS.clear(); mmWrites.length = 0; }
async function githubOnce(method, path, body, extra) {
  let res;
  if (mmOverCap(method, path)) return { status: 429, json: { message: 'MyMISMO is busy (its hourly share of saves is used up)' }, res: null };
  const request = fetch(GITHUB_API + path, {
    method,
    headers: {
      Authorization: `Bearer ${githubTokenFor(path)}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'mismo-initiative-hub-save-relay',
      ...(extra || {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (method !== 'GET') res = await request;       // a write that cannot connect throws, as before
  else {
    try { res = await request; }
    catch (e) { return { status: 0, json: { message: String(e && e.message || e) }, res: null }; }
  }
  let json = null;
  try { json = await res.json(); } catch { /* some errors have no body */ }
  return { status: res.status, json, res };
}

async function github(method, path, body, { stale = true } = {}) {
  if (method !== 'GET') {
    const r = await githubOnce(method, path, body);
    if (rateLimited(r)) throw new RateLimited(r.res);
    return { status: r.status, json: r.json };
  }
  const hit = githubCache.get(path);
  const ask = hit ? { 'If-None-Match': hit.etag } : null;
  let r = await githubOnce('GET', path, null, ask);
  if (r.status === 0 || r.status >= 500) {
    await new Promise(done => setTimeout(done, GITHUB_RETRY_MS));
    r = await githubOnce('GET', path, null, ask);
  }
  noteAllowance(r.res);

  if (r.status === 304 && hit) {                   // unchanged: free, and the copy is current
    hit.at = Date.now();
    githubCache.delete(path); githubCache.set(path, hit);
    return { status: 200, json: hit.json };
  }
  if (r.status === 200) { cacheKeep(path, headerOf(r.res, 'etag'), r.json); return { status: 200, json: r.json }; }
  if (r.status === 404) { cacheDrop(path); return { status: 404, json: r.json }; }

  const refused = r.status === 0 || r.status >= 500 || rateLimited(r);
  if (refused && stale && hit && Date.now() - hit.at < GITHUB_STALE_MAX_MS) {
    console.warn(`GitHub ${r.status || 'unreachable'} for ${path.split('?')[0]}; answering from the copy confirmed ${Math.round((Date.now() - hit.at) / 1000)}s ago`);
    return { status: 200, json: hit.json, stale: true };
  }
  if (rateLimited(r)) throw new RateLimited(r.res);
  return { status: r.status, json: r.json };
}

const decodeBase64Utf8 = (b64) => Buffer.from(b64.replace(/\n/g, ''), 'base64').toString('utf8');
const encodeBase64Utf8 = (obj) => Buffer.from(JSON.stringify(obj, null, 2) + '\n', 'utf8').toString('base64');

async function readFile(repo, branch, path) {
  if (mm18IsHot(repo, path)) return mm18Read(repo, branch, path);   /* relay request 18: MyMISMO's live files */
  return readFileGitHub(repo, branch, path);
}
async function readFileGitHub(repo, branch, path) {
  const { status, json } = await github('GET', `/repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`);
  if (status === 404) return { status, data: null, sha: null };
  if (status !== 200) return { status, data: null, sha: null, message: json?.message };
  let data;
  try { data = JSON.parse(decodeBase64Utf8(json.content)); } catch { return { status: 500, data: null, sha: null, corrupt: true }; }
  return { status, data, sha: json.sha };
}

/* ---------- facilitators ---------- */

/* Keyed BY REPOSITORY, not global. A single shared cache across projects would let a
 * cached facilitator list from one project authenticate a request for another — the exact
 * cross-project leak a shared relay has to prevent. Found by test, not by reading. */
/* ---------- the account directory ----------
 *
 * One file, in the same repository as projects.json, listing every person once:
 *
 *   { "people": {
 *       "jane@mismo.org": {
 *         "name": "Jane Facilitator",
 *         "hash": "pbkdf2$...",
 *         "expires": null,
 *         "access": { "hub": "admin", "glossary": "staff" }
 *       } } }
 *
 * Signing in is therefore global, and what you may do is per project. That is the whole
 * point: one account, permissions set per person.
 *
 * Permissions are read on EVERY request rather than written into the token. A token that
 * carried its role would keep working until it expired, so removing someone would take up
 * to TOKEN_TTL_SECONDS to take effect. Read per request, with this cache, a change lands
 * within ACCESS_CACHE_MS. The token proves who you are; the file decides what that means.
 */
const accessCache = { at: 0, value: null };

export function __resetAccessCache() { accessCache.at = 0; accessCache.value = null; }

async function loadAccess() {
  if (!directoryLoc().repo) return { error: 'NO_DIRECTORY' };
  const now = Date.now();
  if (accessCache.value && now - accessCache.at < ACCESS_CACHE_MS) return accessCache.value;

  /* From the private repository once DIRECTORY_REPO is set (see SELF-SERVICE PASSWORDS),
   * otherwise from PROJECTS_REPO as before. */
  const dir = await readDirectory();
  if (dir.error === 'NO_DIRECTORY') return { error: 'NO_DIRECTORY' };
  if (dir.error) {
    if (accessCache.value) return accessCache.value;   // ride out a brief GitHub failure
    return { error: 'DIRECTORY_UNREADABLE' };
  }
  const people = (dir.people && typeof dir.people === 'object' && dir.people) || {};
  const value = { people };
  accessCache.at = now;
  accessCache.value = value;
  return value;
}

/* Finds a person by email in the directory and checks their password. */
async function findPerson(email, password) {
  const dir = await loadAccess();
  if (dir.error) return { error: dir.error };
  const id = String(email).trim().toLowerCase();

  // Exactly one PBKDF2 per attempt — see findAccount. The comment this replaces claimed
  // walking every entry hid which emails exist; it did not, because the hash only ran on
  // a match, so a miss returned immediately.
  let found = null, matched = null;
  for (const [addr, person] of Object.entries(dir.people)) {
    if (!matched && person && addr.toLowerCase() === id) matched = { email: addr, ...person };
  }
  const ok = verifyPassword(password, matched ? matched.hash : DECOY_HASH);
  if (matched && ok) found = matched;
  if (!found) return { error: 'SIGNIN_FAILED' };
  if (isExpired(found)) return { error: 'ACCOUNT_EXPIRED' };
  return found;
}

/* What this person may do on this project, read fresh. Returns a role or null. */
/* Editing the directory is its own permission, not "admin of something".
 *
 * The directory spans every tool, so if any tool's admin could edit it, an admin of one
 * tool could grant themselves admin of another. It is marked explicitly instead, with
 * platformAdmin on the person. Nobody gets it by implication.
 *
 * If no one is marked, the directory cannot be edited through the relay at all and has to
 * be changed in the repository by hand. That is the safe failure: it locks the door rather
 * than opening it to whoever happens to be an admin somewhere. */
async function isPlatformAdmin(email) {
  const dir = await loadAccess();
  if (dir.error) return { error: dir.error };
  const person = Object.entries(dir.people)
    .find(([addr]) => addr.toLowerCase() === String(email).toLowerCase())?.[1];
  if (!person || person.platformAdmin !== true) return { error: 'NOT_PLATFORM_ADMIN' };
  if (isExpired(person)) return { error: 'ACCOUNT_EXPIRED' };
  return { ok: true };
}

async function roleFor(email, projectKey) {
  const dir = await loadAccess();
  if (dir.error) return { error: dir.error };
  const person = Object.entries(dir.people).find(([addr]) => addr.toLowerCase() === String(email).toLowerCase())?.[1];
  if (!person) return { error: 'NO_ACCOUNT' };
  if (isExpired(person)) return { error: 'ACCOUNT_EXPIRED' };
  /* Administrators have every tool, including ones added after their access was last saved (relay request 9; Perry,
   * 8 Oct 2026: a new tool, IIF Planning HQ, turned its own administrator away until People & Access was saved). */
  const role = person.platformAdmin === true ? 'admin' : normaliseRole(person.access && person.access[projectKey]);
  if (!role) return { error: 'NO_ACCESS' };
  return { name: person.name || email, role };
}

/* The three levels a person can hold on one tool, plus the one historical spelling.
 *
 *   admin   read and write, and edit that tool's own settings
 *   staff   read and write
 *   view    read only — every write route refuses them
 *
 * Anything else, including an absent entry, means no access at all. Returning null
 * rather than a default is deliberate: a typo in access.json must lock someone out,
 * never quietly grant them something. */
const ROLES = new Set(['admin', 'staff', 'view']);
function normaliseRole(role) {
  /* 'facilitator' is accepted as a synonym for 'staff'. The role was renamed in Sept
   * 2026 while access.json was still empty, so nothing needed migrating — this only
   * covers a hand-edited file that predates the rename. */
  if (role === 'facilitator') return 'staff';
  return ROLES.has(role) ? role : null;
}

const facilitatorsCache = new Map();

/* Test hook only, matching __resetProjectsCache. Lambda never calls it — a warm container
 * simply ages out after FACILITATORS_CACHE_MS. The suite needs it to swap the fixture
 * mid-run without waiting out the cache. */
export function __resetFacilitatorsCache() { facilitatorsCache.clear(); }

/* Reads facilitators.json from GitHub. Cached across invocations of a warm container for
 * FACILITATORS_CACHE_MS so a burst of saves doesn't burst the GitHub API; bypassed for
 * admin reads and after admin writes so the panel always sees the truth. */
async function loadFacilitators(repo, branch, { fresh = false } = {}) {
  const now = Date.now();
  const hit = facilitatorsCache.get(repo);
  if (!fresh && hit && now - hit.at < FACILITATORS_CACHE_MS) return hit.value;
  const file = await readFile(repo, branch, FACILITATORS_PATH);
  const value = {
    sha: file.sha,
    /* Two shapes are accepted. 'admins' is an array and is the one to use; 'admin' is a
     * single object kept working so an existing file does not have to be rewritten.
     * Everything downstream reads adminList, so the rest of the relay does not care
     * which shape the file used. */
    admin: file.data?.admin || null,
    rawAdmins: Array.isArray(file.data?.admins) ? file.data.admins : null,
    adminList: Array.isArray(file.data?.admins)
      ? file.data.admins
      : (file.data?.admin ? [file.data.admin] : []),
    facilitators: Array.isArray(file.data?.facilitators) ? file.data.facilitators : [],
    missing: file.status === 404,
    error: file.status !== 200 && file.status !== 404 ? (file.corrupt ? 'CORRUPT' : `HTTP ${file.status}`) : null
  };
  facilitatorsCache.set(repo, { at: now, value });
  return value;
}

const sha256hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

/* ---------- passwords ----------
 *
 * Verified here and nowhere else: the browser sends the password over HTTPS and never
 * sees a hash. Stored as "pbkdf2$<iterations>$<salt-hex>$<hash-hex>".
 *
 * PBKDF2 rather than a bare SHA-256 because SHA-256 is fast. A commodity GPU tries
 * billions of candidates a second, so a stolen file of unsalted SHA-256 hashes of
 * human-chosen passwords falls in minutes. A per-account random salt stops the work being
 * shared across accounts, and the iteration count makes each guess expensive.
 *
 * Plain SHA-256 entries are still accepted so existing passcodes keep working through the
 * changeover. Those were only ever safe because key-helper.html generated them at high
 * entropy; reissue them as pbkdf2 and delete that branch. */
function pbkdf2Hex(password, saltHex, iterations) {
  return pbkdf2Sync(password, Buffer.from(saltHex, 'hex'), iterations, PBKDF2_KEYLEN, 'sha256').toString('hex');
}

/* A stored hash that matches no password, at the same iteration count as real accounts.
 * When no account matches the identifier, the password is checked against this instead,
 * so a failed sign-in costs one full PBKDF2 whether or not the email exists.
 *
 * Without it, an unknown email skipped the hash entirely and returned several hundred
 * times faster than a known one — measured at 374x — which let anyone discover which MISMO
 * addresses have accounts simply by timing failed sign-ins. The salt and derived key are
 * arbitrary; only the iteration count matters, and it must track PBKDF2_ITERATIONS. */
const DECOY_HASH = 'pbkdf2$' + PBKDF2_ITERATIONS + '$' + '9f8e7d6c5b4a39281706f5e4d3c2b1a0' + '$' + '0'.repeat(64);

function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored) return false;
  if (stored.startsWith('pbkdf2$')) {
    const [, iterStr, saltHex, hashHex] = stored.split('$');
    const iterations = Number(iterStr);
    if (!Number.isInteger(iterations) || iterations < 1000 || !saltHex || !hashHex) return false;
    return hashesMatch(hashHex, pbkdf2Hex(password, saltHex, iterations));
  }
  return hashesMatch(stored, sha256hex(password));   // legacy, remove once all are pbkdf2
}

/* ---------- session tokens ----------
 *
 * Signed with a secret held only by the Lambda, so a browser cannot mint one. Deliberately
 * the same shape as a JWT (header.payload.signature, base64url) so that swapping in Cognito
 * later changes how a token is VERIFIED and nothing about how it is carried. Every route
 * downstream reads the token, never the password. */
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlDecode = (str) => Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function signToken(payload, secret) {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const sig = b64url(createHmac('sha256', secret).update(head + '.' + body).digest());
  return head + '.' + body + '.' + sig;
}

function verifyToken(token, secret) {
  if (typeof token !== 'string') return { error: 'TOKEN_BAD' };
  const parts = token.split('.');
  if (parts.length !== 3) return { error: 'TOKEN_BAD' };
  const [head, body, sig] = parts;
  const expect = b64url(createHmac('sha256', secret).update(head + '.' + body).digest());
  if (sig.length !== expect.length) return { error: 'TOKEN_BAD' };
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return { error: 'TOKEN_BAD' };
  let payload;
  try { payload = JSON.parse(b64urlDecode(body)); } catch (e) { return { error: 'TOKEN_BAD' }; }
  if (!payload || typeof payload.exp !== 'number') return { error: 'TOKEN_BAD' };
  if (payload.exp * 1000 <= Date.now()) return { error: 'TOKEN_EXPIRED' };
  return payload;
}

/* Constant-time comparison of two hex digests, so a passcode can't be guessed one
 * character at a time by timing the response. */
function hashesMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function isExpired(entry) {
  if (!entry.expires) return false;
  const t = Date.parse(entry.expires);
  return Number.isFinite(t) && t <= Date.now();
}

/* Resolves the caller to { email, name, role } or { error }.
 *
 * Two ways in, on purpose:
 *   Authorization: Bearer <token>   the new path. A token minted by /auth/login.
 *   X-Facilitator-Key: Name:pass    the old path, kept so nothing breaks mid-changeover.
 *
 * The token is checked first and costs no GitHub call, so the common case is fast. The
 * legacy path still reads facilitators.json on every request, which is the other reason
 * to retire it.
 *
 * A token carries the role it was minted with, so a revoked or demoted account keeps its
 * access until the token expires. TOKEN_TTL_SECONDS is the bound on that, and it is why
 * the TTL is a working day rather than a week. Removing someone urgently means rotating
 * AUTH_SECRET, which invalidates every token at once. */
async function authenticate(headers, repo, branch) {
  const auth = headers['authorization'] || headers['Authorization'] || '';
  if (auth.startsWith('Bearer ')) {
    const secret = process.env.AUTH_SECRET;
    if (!secret) return { error: 'NO_AUTH_SECRET' };
    const payload = verifyToken(auth.slice(7).trim(), secret);
    if (payload.error) return { error: payload.error };

    /* A token proves WHO. What they may do here is read fresh from the directory on every
     * request, so removing someone or changing their role takes effect within
     * ACCESS_CACHE_MS rather than waiting out the token's lifetime.
     *
     * Tokens minted before the directory existed carry a project and a role; those are
     * still honoured for their own project so nobody is signed out by this change. */
    if (currentProjectKey) {
      const perm = await roleFor(payload.sub, currentProjectKey);
      if (!perm.error) {
        const dirNow = await loadAccess();
        if (!dirNow.error && tokenIsStale(payload, personByEmail(dirNow.people, payload.sub))) return { error: 'TOKEN_STALE' };
        return { email: payload.sub, name: perm.name, role: perm.role, viewAs: payload.va || null };
      }
      if (perm.error === 'NO_DIRECTORY') {
        /* No directory yet. The token has already proved who this is, so the role comes
         * from whichever list does exist: the token's own claim if it was minted before
         * the change, otherwise this project's facilitators.json looked up by email. No
         * password is involved — identity was established at sign-in. */
        if (payload.project && payload.project === currentProjectKey && payload.role) {
          return { email: payload.sub, name: payload.name || payload.sub, role: payload.role };
        }
        const legacy = await roleFromFacilitators(repo, branch, payload.sub);
        if (legacy.error) return { error: legacy.error };
        return { email: payload.sub, name: legacy.name, role: legacy.role };
      }
      if (perm.error === 'DIRECTORY_UNREADABLE') return { error: perm.error };
      return { error: perm.error };
    }
    return { email: payload.sub, name: payload.name || payload.sub, role: payload.role };
  }

  const raw = headers['x-facilitator-key'] || '';
  const colon = raw.indexOf(':');
  if (colon <= 0) return { error: 'KEY_BAD' };
  const who = raw.slice(0, colon).trim();
  const pass = raw.slice(colon + 1).trim();
  if (!who || !pass) return { error: 'KEY_BAD' };

  const found = await findAccount(repo, branch, who, pass);
  if (found.error) return found;
  return { email: found.email, name: found.name, role: found.role };
}

/* Role for an already-authenticated email, from a project's own facilitators.json.
 * Used only while no central directory exists. */
async function roleFromFacilitators(repo, branch, email) {
  const list = await loadFacilitators(repo, branch);
  if (list.error) return { error: 'FACILITATORS_UNREADABLE' };
  const id = String(email).trim().toLowerCase();
  const candidates = [];
  for (const a of list.adminList) candidates.push({ ...a, role: 'admin' });
  for (const f of list.facilitators) candidates.push({ ...f, role: 'staff' });
  for (const c of candidates) {
    const matches = (c.email && c.email.toLowerCase() === id) || (c.name && c.name.toLowerCase() === id);
    if (matches) {
      if (isExpired(c)) return { error: 'ACCOUNT_EXPIRED' };
      return { name: c.name, role: c.role };
    }
  }
  return { error: 'NO_ACCESS' };
}

/* Shared by the legacy header and /auth/login. Matches on email, and on display name too
 * so existing keys keep working. Every candidate is checked even after a match, so the
 * response time does not reveal which account exists or where it sits in the list. */
async function findAccount(repo, branch, identifier, password) {
  const list = await loadFacilitators(repo, branch);
  if (list.error) return { error: 'FACILITATORS_UNREADABLE' };

  const candidates = [];
  for (const a of list.adminList) candidates.push({ ...a, role: 'admin' });
  for (const f of list.facilitators) candidates.push({ ...f, role: 'staff' });

  const id = String(identifier).trim().toLowerCase();
  let found = null;
  /* Exactly one PBKDF2 per attempt, whether or not the identifier matched. Resolve the
   * candidate first, then hash once — against the real hash on a match, the decoy on a
   * miss. Hashing inside the loop with && short-circuited on a miss, which is what made
   * unknown emails return hundreds of times faster than known ones. */
  let matched = null;
  for (const c of candidates) {
    const matchesId = (c.email && c.email.toLowerCase() === id) || (c.name && c.name.toLowerCase() === id);
    if (matchesId && !matched) matched = c;
  }
  const ok = verifyPassword(password, matched ? matched.hash : DECOY_HASH);
  if (matched && ok) found = matched;
  if (!found) return { error: 'KEY_BAD' };
  if (isExpired(found)) return { error: 'KEY_EXPIRED' };
  return { email: found.email || found.name, name: found.name, role: found.role };
}

/* ---------- HTTP ---------- */

function corsHeaders(origin) {
  return {
    // Echoes only an origin that a configured project declared. Never '*': these routes
    // are authenticated by a header, so a wildcard would let any site call them.
    // corsHeaders is synchronous and the project list is now an async read, so it uses
    // the origin remembered from the last successful load rather than looking one up.
    // Only matters for errors raised before a project is resolved (unknown project, or
    // the list being unreadable) — without it the browser hides the error body and the
    // page reports a generic network failure instead of the real reason.
    'Access-Control-Allow-Origin': origin || lastKnownOrigin || 'null',
    'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Facilitator-Key, Authorization, X-Turnstile-Token',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin'
  };
}

let responseOrigin = null;   // set once the project is resolved, so CORS matches the caller
const respond = (status, body) => ({
  statusCode: status,
  headers: { 'Content-Type': 'application/json', ...corsHeaders(responseOrigin) },
  body: JSON.stringify(body)
});

function parseBody(event, max = MAX_BODY_BYTES) {
  const text = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  if (Buffer.byteLength(text) > max) return { error: respond(413, { error: 'TOO_LARGE', max }) };
  try { return { body: JSON.parse(text) }; } catch { return { error: respond(400, { error: 'BAD_JSON' }) }; }
}

/* ---------- ASK (relay request 9, Jonna's spec, 5 Oct 2026) ----------
 * POST /{project}/ask {prompt, tier?: 'default'|'complex', files?: [{mediaType, data}]} passes one question, and up to
 * three pictures or PDFs, to Anthropic's Messages API with the key held here (ANTHROPIC_API_KEY), so no key sits in a
 * page. Checks in this order: signed in, project opted in ('ask': true), key set, a question present. An empty
 * question answers 400 NO_PROMPT with what the route can read: that is how a page learns the route is ready, at no
 * cost. View accounts may ask: asking writes nothing. Nothing is stored; logs hold counts only, never the question,
 * the answer or a file. ANTHROPIC_MODEL (default claude-sonnet-5-5), ANTHROPIC_MODEL_COMPLEX (default: the same),
 * ASK_PER_HOUR (default 40 a person, per container; the real ceiling is the console's monthly spend limit).
 * Answers are capped at ASK_MAX_TOKENS, or at the project's own 'askMaxTokens' (see the projects.json notes). */
const ASK_MAX_BODY = 6_500_000;                       // above the ~6 MB a Lambda function URL delivers, so the file-size check answers first
const ASK_MAX_PROMPT = 300_000;                       // characters; Team HQ's whole board is about 46,000
const ASK_MAX_FILES = 3, ASK_MAX_FILE_BYTES = 4.5 * 1024 * 1024;
const ASK_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']);
const askRecent = new Map();                          // email -> recent question times, this container
let currentContext = null;                            // the Lambda context, for the time left
const askPerHour = () => Math.max(1, Number(process.env.ASK_PER_HOUR) || 40);
const ASK_MAX_TOKENS = 2000;   /* relay request 10 (Perry, 16 Oct 2026): room for fuller answers, the same for every tier (was 1,000; 1,500 complex) */
function askTokensOf(v) { return Number.isInteger(v) && v >= 1000 && v <= 16000 ? v : null; }   /* a project's own cap, or none (Perry, 2 Nov 2026) */
const askTimeoutMs = () => {
  const left = currentContext && typeof currentContext.getRemainingTimeInMillis === 'function' ? currentContext.getRemainingTimeInMillis() : 30_000;
  return Math.max(1_000, left - 4_000);               // answer ASK_TIMEOUT a few seconds before the function's own timeout
};
async function askRoute(proj, who, event) {
  if (!proj.ask) return respond(403, { error: 'ASK_OFF', message: 'Asking Claude is not switched on for this application.' });
  if (who.viewAs) return respond(403, { error: 'VIEW_AS_READ_ONLY', message: 'Viewing as someone else is read-only.' });
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return respond(503, { error: 'ASK_NOT_SET_UP', message: 'Asking Claude is not set up on the relay yet.' });
  const { body, error } = parseBody(event, ASK_MAX_BODY);
  if (error) return error;
  const prompt = body && typeof body.prompt === 'string' ? body.prompt : '';
  if (!prompt.trim()) return respond(400, { error: 'NO_PROMPT', images: true, pdf: true });
  if (prompt.length > ASK_MAX_PROMPT) return respond(413, { error: 'PROMPT_TOO_BIG', max: ASK_MAX_PROMPT });
  const files = Array.isArray(body.files) ? body.files : [];
  if (files.length > ASK_MAX_FILES) return respond(400, { error: 'TOO_MANY_FILES', max: ASK_MAX_FILES });
  const blocks = []; let bytes = 0;
  for (const f of files) {
    if (!f || typeof f.data !== 'string' || !ASK_TYPES.has(f.mediaType)) return respond(400, { error: 'FILE_TYPE' });
    bytes += Math.floor(f.data.replace(/=+$/, '').length * 3 / 4);
    blocks.push(f.mediaType === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } }
      : { type: 'image', source: { type: 'base64', media_type: f.mediaType, data: f.data } });
  }
  if (bytes > ASK_MAX_FILE_BYTES) return respond(413, { error: 'FILE_TOO_BIG' });
  const me = lowerOf(who.email), now = Date.now(), recent = (askRecent.get(me) || []).filter(t => now - t < 3_600_000);
  if (recent.length >= askPerHour()) return respond(429, { error: 'RATE_LIMITED', message: 'That is a lot of questions this hour. Give it a little while.' });
  recent.push(now); askRecent.set(me, recent);
  const complex = body.tier === 'complex';
  const model = (complex && process.env.ANTHROPIC_MODEL_COMPLEX) || process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), askTimeoutMs());
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: ctl.signal,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: proj.askMaxTokens || ASK_MAX_TOKENS, messages: [{ role: 'user', content: [...blocks, { type: 'text', text: prompt }] }] }) });
  } catch (e) {
    clearTimeout(timer);
    return e && e.name === 'AbortError' ? respond(504, { error: 'ASK_TIMEOUT' }) : respond(502, { error: 'ASK_FAILED' });
  }
  clearTimeout(timer);
  if (res.status === 429 || res.status === 529) return respond(429, { error: 'RATE_LIMITED' });
  if (res.status === 401 || res.status === 403) return respond(502, { error: 'ASK_KEY', message: 'The relay\'s Anthropic key was refused. The site owner needs to check it.' });
  if (!res.ok) return respond(502, { error: 'ASK_FAILED', status: res.status });
  let j = {}; try { j = await res.json(); } catch {}
  const text = (Array.isArray(j.content) ? j.content : []).filter(c => c && c.type === 'text').map(c => c.text).join('\n');
  const usage = { in: (j.usage && j.usage.input_tokens) || 0, out: (j.usage && j.usage.output_tokens) || 0 };
  console.log(JSON.stringify({ ask: proj.key, email: me, model: j.model || model, tier: complex ? 'complex' : 'default', files: files.length, in: usage.in, out: usage.out }));   // counts only
  recordUsage(proj.key, j.model || model, usage.in, usage.out); await flushUsage(false);   /* spending by tool */
  return respond(200, { text, model: j.model || model, usage });
}


/* =====================================================================================
 * MEMBERS-ONLY FILES (relay request 9; Jonna's spec, 5 Oct 2026)
 *
 * A project's 'membersOnly' names data files of the form {docs: {<id>: {..., members: [email, ...]}}}, each with the
 * emails that may see every doc in it. A read returns the docs whose members include the caller (or every doc, for
 * someone on that file's list). A member's save changes only their own docs: anything they are in becomes what was
 * sent (left out: deleted); docs they are not in stay exactly as stored and can't be touched; a new doc must list
 * them; on an existing doc they may take only themselves off. A see-all save writes the whole file and must carry
 * the version it read. No administrator override: the one way in is BREAK GLASS below. View as sees none of them.
 * /file and /commit refuse these files, so they can't be read or written around the rules.
 * ===================================================================================== */
const docsOf = d => (d && typeof d.docs === 'object' && d.docs && !Array.isArray(d.docs)) ? d.docs : {};
const membersOf = doc => (doc && Array.isArray(doc.members) ? doc.members : []).map(lowerOf);
const DOC_ID = /^[^/\\]{1,120}$/;
const membersPaths = proj => new Set(Object.keys(proj.membersOnly || {}).map(f => `data/${f}.json`));
async function membersData(proj, all, method, id, event, who) {
  const me = lowerOf(who.email), path = `data/${id}.json`, seeAll = all.includes(me);
  if (method === 'GET') {
    const file = await readFile(proj.repo, proj.branch, path);
    if (file.status !== 200 && file.status !== 404) return respond(502, { error: 'GITHUB', status: file.status });
    const docs = file.status === 404 ? {} : docsOf(file.data);
    if (who.viewAs) return respond(200, { sha: file.sha || null, data: { docs: {} }, scope: 'members', hidden: true });
    let view = {}; const readOnly = [];
    if (seeAll) view = docs;
    else {
      const g = await bgGrants(proj.key, id, me);
      for (const [k, d] of Object.entries(docs)) {
        const m = membersOf(d);
        if (m.includes(me)) view[k] = d;
        else if (g.persons.some(x => m.includes(x))) { view[k] = d; readOnly.push(k); }   /* break glass: read-only */
      }
      if (readOnly.length) await bgOpened(g.ids, me, proj.key, id);
    }
    return respond(200, { sha: file.sha || null, data: { docs: view }, scope: 'members', ...(readOnly.length ? { readOnly } : {}) });
  }
  if (method !== 'PUT') return respond(405, { error: 'METHOD' });
  const { body, error } = parseBody(event); if (error) return error;
  const sent = docsOf(body && body.content);
  for (const [k, d] of Object.entries(sent)) if (!DOC_ID.test(k) || !d || typeof d !== 'object' || !Array.isArray(d.members)) return respond(400, { error: 'BAD_DOC', id: k });
  for (let tries = 0; tries < 4; tries++) {
    const file = await readFile(proj.repo, proj.branch, path);
    if (file.status !== 200 && file.status !== 404) return respond(502, { error: 'GITHUB', status: file.status });
    const stored = file.status === 404 ? {} : docsOf(file.data), sha = file.sha || null;
    let next;
    if (seeAll) {
      if ((body.sha || null) !== sha) return respond(409, { error: 'CONFLICT', message: 'Someone saved since you read this. Reload, then save again.' });
      next = sent;
    } else {
      next = {};
      const t4 = await teamExpenseCheck(proj, id, stored, sent, who); if (t4) return t4;   /* see SAVE AND EMAIL CHECKS */
      for (const [k, d] of Object.entries(stored)) if (!membersOf(d).includes(me)) next[k] = d;        /* not theirs: exactly as stored */
      for (const [k, d] of Object.entries(sent)) {
        const old = stored[k], nm = membersOf(d);
        if (old && !membersOf(old).includes(me)) return respond(403, { error: 'NOT_A_MEMBER', id: k, message: 'That isn\u2019t yours to change.' });
        if (!old && !nm.includes(me)) return respond(403, { error: 'NOT_A_MEMBER', id: k, message: 'A new item has to include you.' });
        if (old && membersOf(old).some(x => x !== me && !nm.includes(x))) return respond(403, { error: 'MEMBERS_REMOVED', id: k, message: 'You can take yourself off, but not someone else.' });
        next[k] = d;
      }
    }
    const content = { ...((file.data && typeof file.data === 'object') ? file.data : {}), docs: next };
    const { status, json } = await github('PUT', `/repos/${proj.repo}/contents/${path}`, { message: `Save ${id} (${me})`, content: encodeBase64Utf8(content),
      branch: proj.branch, sha: sha || undefined, author: authorFor(who.name || me) });
    if (status === 200 || status === 201) {
      const view = seeAll ? next : Object.fromEntries(Object.entries(next).filter(([, d]) => membersOf(d).includes(me)));
      return respond(200, { sha: json && json.content && json.content.sha, data: { docs: view }, scope: 'members' });
    }
    if (seeAll || (status !== 409 && status !== 422)) return writeOutcome(status, json, !!sha);
  }
  return respond(409, { error: 'CONFLICT' });
}

/* =====================================================================================
 * BREAK GLASS (relay request 9; Perry and Jonna, 6 Oct 2026)
 *
 * One administrator asks to open one person's members-only items in one tool (Team HQ's Sync Ups), with a reason;
 * every other administrator is emailed; any one of them may approve or decline, never the one who asked. Approved:
 * read-only, for 24 hours. Unanswered for 3 days: lapsed. Every request, decision and opening is kept in
 * break-glass.json beside the account list. The item's members are not told.
 * ===================================================================================== */
const BG_LAPSE_MS = 3 * 24 * 3_600_000, BG_ACCESS_MS = 24 * 3_600_000;
const bgOpenSeen = new Map();
async function bgGrants(projectKey, file, me) {
  const r = await acctRead(BG_PATH); if (r.error) return { persons: [], ids: [] };
  const now = Date.now();
  const live = (Array.isArray(r.data.requests) ? r.data.requests : []).filter(q => q.status === 'approved' && lowerOf(q.by) === me && q.project === projectKey
    && Array.isArray(q.files) && q.files.includes(file) && Date.parse(q.expiresAt) > now);
  return { persons: live.map(q => lowerOf(q.person)), ids: live.map(q => q.id) };
}
async function bgOpened(ids, me, project, file) {
  const now = Date.now(), due = ids.filter(id => now - (bgOpenSeen.get(id) || 0) > 3_600_000);   /* recorded at most hourly */
  if (!due.length) return;
  due.forEach(id => bgOpenSeen.set(id, now));
  await acctUpdate(BG_PATH, d => { (d.requests || []).forEach(q => { if (due.includes(q.id)) (q.opened = q.opened || []).push(new Date(now).toISOString()); }); return d; },
    `Break glass: ${me} opened ${file} in ${project}`);
}
const ADMIN_URL = 'https://resources.mismo.org/initiative-hub/admin.html#requests';
function bgMail(kind, q) {
  const what = `${q.personName || q.person}\u2019s members-only items in ${q.project} (${(q.files || []).join(', ')})`;
  const m = kind === 'request'
    ? { subject: `Break glass: ${q.byName || q.by} asks to open ${q.personName || q.person}\u2019s items`,
        text: `${q.byName || q.by} has asked to open ${what}, read-only, for 24 hours.\n\nReason: \u201c${q.reason}\u201d\n\nApprove or decline it in the Admin Console: ${ADMIN_URL}\n\nAny administrator other than the one who asked can decide. If nobody does within 3 days, the request lapses. The item\u2019s members are not told.` }
    : { subject: `Break glass ${kind}: ${q.personName || q.person}\u2019s items`,
        text: kind === 'approved' ? `${q.decidedByName || q.decidedBy} approved your request to open ${what}. You can read it until ${new Date(q.expiresAt).toUTCString()}; it opens read-only in the tool itself.`
                                  : `${q.decidedByName || q.decidedBy} declined your request to open ${what}.` };
  return { subject: m.subject, text: m.text, html: htmlOf(m.text) };
}
async function breakGlass(method, subPath, event, who) {
  const me = lowerOf(who.email);
  const pa = await isPlatformAdmin(me);   /* { ok: true } or { error }: an object either way, so test .ok */
  if (!pa.ok) return respond(403, { error: pa.error || 'NOT_PLATFORM_ADMIN' });
  const id = (subPath.match(/^\/breakglass\/([A-Za-z0-9-]+)$/) || [])[1];
  if (method === 'GET' && !id) {
    const r = await acctRead(BG_PATH); if (r.error) return respond(502, { error: r.error });
    const now = Date.now();
    const list = (Array.isArray(r.data.requests) ? r.data.requests : []).map(q => ({ ...q,
      status: q.status === 'pending' && now - Date.parse(q.at) > BG_LAPSE_MS ? 'lapsed' : (q.status === 'approved' && Date.parse(q.expiresAt) <= now ? 'ended' : q.status) }));
    return respond(200, { requests: list.slice(0, 200), me });
  }
  if (method === 'POST' && !id) {
    const { body, error } = parseBody(event); if (error) return error;
    const project = String((body && body.project) || ''), reason = String((body && body.reason) || '').trim().slice(0, 500);
    const target = project ? await projectConfig(project) : null;
    const mo = Object.keys((target && target.membersOnly) || {});
    const files = (Array.isArray(body && body.files) ? body.files : mo).filter(f => mo.includes(f));
    if (!target || !files.length) return respond(400, { error: 'NOTHING_TO_OPEN', message: 'That tool has no members-only files.' });
    if (!reason) return respond(400, { error: 'NO_REASON', message: 'Give a reason.' });
    const dir = await loadAccess(); if (dir.error) return respond(502, { error: dir.error });
    const person = personByEmail(dir.people, lowerOf(body.person)); if (!person) return respond(404, { error: 'NO_ACCOUNT' });
    const others = Object.entries(dir.people).filter(([e, x]) => x.platformAdmin === true && lowerOf(e) !== me && !isExpired(x));
    if (!others.length) return respond(409, { error: 'NO_SECOND_ADMIN', message: 'Break glass needs a second administrator to approve it.' });
    const q = { id: 'bg-' + randomBytes(6).toString('hex'), project, files, person: person.email, personName: person.name || person.email, reason,
                by: me, byName: who.name || me, at: new Date().toISOString(), status: 'pending' };
    const w = await acctUpdate(BG_PATH, d => ({ ...d, requests: [q, ...(Array.isArray(d.requests) ? d.requests : [])].slice(0, 500) }), `Break glass requested by ${me}: ${project}, ${person.email}`);
    if (w.error) return respond(502, { error: w.error });
    for (const [e] of others) await sendMail({ kind: 'break-glass-request', to: e, ...bgMail('request', q) });
    return respond(200, { request: q });
  }
  if (method === 'POST' && id) {
    const { body, error } = parseBody(event); if (error) return error;
    const decision = body && body.decision; if (decision !== 'approve' && decision !== 'decline') return respond(400, { error: 'BAD_DECISION' });
    let decided = null;
    const w = await acctUpdate(BG_PATH, d => {
      const q = (Array.isArray(d.requests) ? d.requests : []).find(x => x.id === id);
      if (!q) return { __error: 'NOT_FOUND' };
      if (lowerOf(q.by) === me) return { __error: 'OWN_REQUEST' };
      if (q.status !== 'pending') return { __error: 'ALREADY_DECIDED' };
      if (Date.now() - Date.parse(q.at) > BG_LAPSE_MS) return { __error: 'LAPSED' };
      q.status = decision === 'approve' ? 'approved' : 'declined'; q.decidedBy = me; q.decidedByName = who.name || me; q.decidedAt = new Date().toISOString();
      if (decision === 'approve') q.expiresAt = new Date(Date.now() + BG_ACCESS_MS).toISOString();
      decided = q; return d;
    }, `Break glass ${decision === 'approve' ? 'approved' : 'declined'} by ${me}: ${id}`);
    if (w.error) return respond({ NOT_FOUND: 404, OWN_REQUEST: 403, ALREADY_DECIDED: 409, LAPSED: 409 }[w.error] || 502,
      { error: w.error, message: { OWN_REQUEST: 'Another administrator has to decide your own request.', ALREADY_DECIDED: 'Someone has already decided this.', LAPSED: 'This request lapsed after 3 days.' }[w.error] });
    await sendMail({ kind: 'break-glass-decision', to: decided.by, ...bgMail(decision === 'approve' ? 'approved' : 'declined', decided) });
    return respond(200, { request: decided });
  }
  return respond(405, { error: 'METHOD' });
}

/* =====================================================================================
 * ACTIVITY (relay request 9): GET /{project}/activity, platform administrators only. Every save of the account list,
 * turned into what changed (from the repository's own history: each version is read once and kept, since a commit
 * never changes), with View as, break glass and sign-in records beside it. Nothing new is stored.
 * ===================================================================================== */
const versionCache = new Map();
const LEVEL = r => ({ admin: 'Admin', staff: 'Edit', facilitator: 'Edit', view: 'View' }[r] || (r ? String(r) : ''));
function diffPeople(a, b) {
  const out = [], keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const e of keys) {
    const x = (a || {})[e], y = (b || {})[e], name = (y || x || {}).name || e;
    if (!x) { out.push({ person: e, name, change: 'added' }); continue; }
    if (!y) { out.push({ person: e, name, change: 'removed' }); continue; }
    for (const f of ['name', 'group', 'expires', 'platformAdmin']) if (JSON.stringify(x[f] ?? null) !== JSON.stringify(y[f] ?? null)) out.push({ person: e, name, field: f, before: x[f] ?? null, after: y[f] ?? null });
    const ax = x.access || {}, ay = y.access || {};
    for (const k of new Set([...Object.keys(ax), ...Object.keys(ay)])) if (LEVEL(ax[k]) !== LEVEL(ay[k])) out.push({ person: e, name, tool: k, before: LEVEL(ax[k]) || null, after: LEVEL(ay[k]) || null });
  }
  return out;
}
/* Relay request 10 (Perry, 13 Oct 2026): Activity reads side by side. The history lists, the records and every version
 * of the account list it needs are fetched together, a few at a time (ACTIVITY_READS_AT_ONCE, gentle on GitHub),
 * instead of one after another, which took 5 to 10 seconds on a cold relay. What it shows is unchanged. */
const ACTIVITY_READS_AT_ONCE = 8;
async function eachAtOnce(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const x = items[next++]; await fn(x); } }));
}
async function activity(event, who) {
  const pa = await isPlatformAdmin(lowerOf(who.email));
  if (!pa.ok) return respond(403, { error: pa.error || 'NOT_PLATFORM_ADMIN' });
  const loc = directoryLoc(); if (!loc.private) return respond(404, { error: 'NO_DIRECTORY' });
  const statePath = process.env.AUTH_STATE_PATH || 'auth-state.json';
  const [hist, log, bg, st] = await Promise.all([
    github('GET', `/repos/${loc.repo}/commits?path=${encodeURIComponent(loc.path)}&sha=${encodeURIComponent(loc.branch)}&per_page=25`),
    acctRead(LOG_PATH), acctRead(BG_PATH),
    github('GET', `/repos/${loc.repo}/commits?path=${encodeURIComponent(statePath)}&sha=${encodeURIComponent(loc.branch)}&per_page=40`)]);
  if (hist.status !== 200 || !Array.isArray(hist.json)) return respond(502, { error: 'HISTORY_UNREADABLE' });
  const at = async sha => { if (versionCache.has(sha)) return versionCache.get(sha);
    const f = await readFile(loc.repo, sha, loc.path); const v = f.status === 200 ? ((f.data && f.data.people) || {}) : (f.status === 404 ? {} : null);
    if (v) versionCache.set(sha, v); return v; };
  const parentOf = c => (c.parents && c.parents[0] ? c.parents[0].sha : null);
  const shas = [...new Set(hist.json.flatMap(c => [c.sha, parentOf(c)]).filter(Boolean))];
  const versions = new Map();
  await eachAtOnce(shas, ACTIVITY_READS_AT_ONCE, async sha => { versions.set(sha, await at(sha)); });
  const entries = [];
  for (const c of hist.json) {
    const msg = String(c.commit.message).split('\n')[0];
    /* Relay request 10 (Perry, 16 Oct 2026): a password change is saved in the account list as "Password changed
     * (name)" and changes nothing the list shows, so it was left out; it is listed with the sign-in events. */
    if (/^Password changed \(/.test(msg)) entries.push({ kind: 'Sign-in', at: c.commit.author.date, by: c.commit.author.name, message: msg });
    const now = versions.get(c.sha); if (!now) continue;
    const before = parentOf(c) ? versions.get(parentOf(c)) : {};
    const changes = diffPeople(before || {}, now);
    if (!changes.length) continue;
    entries.push({ kind: changes.some(x => x.change || x.field) ? 'Account' : 'Access', at: c.commit.author.date, by: c.commit.author.name, message: msg, changes });
  }
  for (const v of (log.data && Array.isArray(log.data.entries) ? log.data.entries : [])) entries.push({ kind: 'View as', at: v.at, by: v.by, as: v.as, until: v.until });
  for (const q of (bg.data && Array.isArray(bg.data.requests) ? bg.data.requests : [])) {
    entries.push({ kind: 'Break glass', at: q.at, by: q.by, event: 'requested', person: q.person, project: q.project, reason: q.reason, id: q.id });
    if (q.decidedAt) entries.push({ kind: 'Break glass', at: q.decidedAt, by: q.decidedBy, event: q.status === 'declined' ? 'declined' : 'approved', person: q.person, project: q.project, id: q.id });
    for (const o of (q.opened || [])) entries.push({ kind: 'Break glass', at: o, by: q.by, event: 'opened', person: q.person, project: q.project, id: q.id });
  }
  if (st.status === 200 && Array.isArray(st.json)) for (const c of st.json) {
    const msg = String(c.commit.message).split('\n')[0];
    if (/^(Locked|Reset requested|Password (set|changed)|Unlocked|Reset link|Set-password link)/i.test(msg)) entries.push({ kind: 'Sign-in', at: c.commit.author.date, by: c.commit.author.name, message: msg });
  }
  entries.sort((x, y) => String(y.at).localeCompare(String(x.at)));
  return respond(200, { entries: entries.slice(0, 200) });
}


/* =====================================================================================
 * SPENDING BY TOOL (relay request 9; Perry, 9 Oct 2026). Every Ask is counted against its tool: requests, and the
 * tokens Claude read and wrote (what Anthropic bills by), per tool, per model, per month, in ask-usage.json beside
 * the account list. Counts gather in this container and are written at most every ten minutes, and on the
 * five-minute keep-warm ping (/version), so a question doesn't mean a commit. GET /{project}/ask-usage shows them
 * to platform administrators, unwritten counts included. One key serves every tool; this is how spend splits.
 * ===================================================================================== */
const USAGE_PATH = 'ask-usage.json', USAGE_FLUSH_MS = 10 * 60_000;
const usagePending = new Map();
let usageFlushedAt = Date.now();
function recordUsage(project, model, inTok, outTok) {
  const k = `${new Date().toISOString().slice(0, 7)}|${project}|${model}`;
  const v = usagePending.get(k) || { requests: 0, in: 0, out: 0 };
  v.requests += 1; v.in += inTok || 0; v.out += outTok || 0; usagePending.set(k, v);
}
function addUsage(months, k, v) {
  const [month, project, model] = k.split('|');
  const p = ((months[month] = months[month] || {})[project] = months[month][project] || { requests: 0, in: 0, out: 0, models: {} });
  p.requests += v.requests; p.in += v.in; p.out += v.out;
  const m = (p.models[model] = p.models[model] || { requests: 0, in: 0, out: 0 });
  m.requests += v.requests; m.in += v.in; m.out += v.out;
}
async function flushUsage(force) {
  if (!usagePending.size || (!force && Date.now() - usageFlushedAt < USAGE_FLUSH_MS)) return;
  const pending = new Map(usagePending); usagePending.clear(); usageFlushedAt = Date.now();
  const n = [...pending.values()].reduce((s, v) => s + v.requests, 0);
  let w; try { w = await acctUpdate(USAGE_PATH, d => { d.months = d.months || {}; for (const [k, v] of pending) addUsage(d.months, k, v); return d; }, `Ask usage: ${n} request${n === 1 ? '' : 's'}`); } catch (e) { w = { error: 'THROWN' }; }
  if (w.error) for (const [k, v] of pending) {   /* not written: keep them for the next try */
    const c = usagePending.get(k) || { requests: 0, in: 0, out: 0 };
    usagePending.set(k, { requests: c.requests + v.requests, in: c.in + v.in, out: c.out + v.out });
  }
}
async function askUsage(who) {
  const pa = await isPlatformAdmin(lowerOf(who.email)); if (!pa.ok) return respond(403, { error: pa.error || 'NOT_PLATFORM_ADMIN' });
  const r = await acctRead(USAGE_PATH); if (r.error) return respond(502, { error: r.error });
  const months = JSON.parse(JSON.stringify(r.data.months || {}));
  for (const [k, v] of usagePending) addUsage(months, k, v);
  return respond(200, { months, unwritten: [...usagePending.values()].reduce((s, v) => s + v.requests, 0) });
}

/* Maps a GitHub write result to our response. */
function writeOutcome(status, json, hadSha) {
  // 409: the sha is stale. 422 with no sha: the file was created since the caller read a
  // 404. Both are the lock working; both go back as a conflict.
  if (status === 409 || (status === 422 && !hadSha)) return respond(409, { error: 'CONFLICT' });
  if (status === 422) return respond(422, { error: 'REJECTED', message: json?.message });
  if (status === 401 || status === 403) return respond(502, { error: 'TOKEN', message: "The relay's GitHub token was rejected. The site owner needs to check it." });
  if (status !== 200 && status !== 201) return respond(502, { error: 'GITHUB', status, message: json?.message });
  return null;
}

const authorFor = (name) => ({ name, email: `${name.replace(/\s+/g, '.').toLowerCase()}@facilitators.mismo-hub.invalid` });

/* =====================================================================================
 * SELF-SERVICE PASSWORDS (relay request 8, 30 Sept 2026)
 *
 * People choose their own passwords, reset them by email, and are locked after five wrong
 * guesses. Everything here is OFF until DIRECTORY_REPO names a PRIVATE repository: a
 * person-chosen password must never be hashed into a public file, where it could be guessed
 * offline with no lockout. Until then sign-in behaves exactly as before.
 *
 *   DIRECTORY_REPO     e.g. GitMISMO/GitMISMO-resources-accounts (private). The account list
 *                      (access.json) and the sign-in state (auth-state.json) live here.
 *   DIRECTORY_BRANCH   default main.   DIRECTORY_PATH default access.json.
 *   MAIL_FLOW_URL      a Power Automate "When an HTTP request is received" URL. Optional:
 *                      without it no email is sent, and an administrator is shown the
 *                      reset link to pass on instead.
 *   MAIL_FLOW_SECRET   sent with every email request; the flow checks it.
 *   PASSWORD_MIN_LENGTH default 13 (Perry, 30 Sept 2026).
 *
 * Moving the list: while DIRECTORY_REPO has no access.json yet, it is read from the old
 * public location, and the first save (an administrator's, or a password change) writes
 * it to the private repository. After that the public copy can be deleted.
 * ===================================================================================== */
const PASSWORD_MAX = 128;
const MAX_FAILED = 5;
const RESET_TTL_MS = 60 * 60_000;              // a reset link works for one hour
const INVITE_TTL_MS = 7 * 24 * 60 * 60_000;    // a "set your password" link for a new person, one week
const RESET_REQUESTS_PER_HOUR = 3;
const HISTORY_KEEP = 5;                        // not one of the last five passwords
const UNKNOWN_TTL_MS = 60 * 60_000;
const passwordMin = () => Math.max(8, Number(process.env.PASSWORD_MIN_LENGTH) || 13);
const selfServiceOn = () => !!process.env.DIRECTORY_REPO;

function directoryLoc() {
  if (process.env.DIRECTORY_REPO) return { repo: process.env.DIRECTORY_REPO, branch: process.env.DIRECTORY_BRANCH || 'main',
                                           path: process.env.DIRECTORY_PATH || 'access.json', private: true };
  return { repo: process.env.PROJECTS_REPO, branch: process.env.PROJECTS_BRANCH || 'main',
           path: process.env.ACCESS_PATH || ACCESS_PATH_DEFAULT, private: false };
}
function legacyLoc() {
  return { repo: process.env.PROJECTS_REPO, branch: process.env.PROJECTS_BRANCH || 'main', path: process.env.ACCESS_PATH || ACCESS_PATH_DEFAULT };
}
/* The account list as it stands, fresh, with where it came from. `source` is 'private' once
 * it lives in DIRECTORY_REPO, 'legacy' while it is still being read from the public file. */
async function readDirectory() {
  const loc = directoryLoc();
  if (!loc.repo) return { status: 500, error: 'NO_DIRECTORY' };
  let file = await readFile(loc.repo, loc.branch, loc.path);
  if (file.status === 404 && loc.private) {
    const old = legacyLoc();
    file = await readFile(old.repo, old.branch, old.path);
    if (file.status === 200) return { status: 200, people: file.data?.people || {}, sha: null, source: 'legacy' };
  }
  if (file.status !== 200) return { status: file.status, error: file.status === 404 ? 'NO_DIRECTORY' : 'DIRECTORY_UNREADABLE' };
  return { status: 200, people: file.data?.people || {}, sha: file.sha, source: loc.private ? 'private' : 'public' };
}
async function writeDirectory(people, sha, message, author) {
  const loc = directoryLoc();
  return github('PUT', `/repos/${loc.repo}/contents/${loc.path}`, {
    message, content: encodeBase64Utf8({ people }), branch: loc.branch, sha: sha || undefined, author: authorFor(author)
  });
}
/* Change one person in the list, re-reading and retrying if someone else saved first. */
async function updatePerson(email, change, message, author) {
  const id = String(email).toLowerCase();
  for (let tries = 0; tries < 4; tries++) {
    const dir = await readDirectory();
    if (dir.error) return { error: dir.error };
    const key = Object.keys(dir.people).find(k => k.toLowerCase() === id);
    if (!key) return { error: 'NO_ACCOUNT' };
    const people = { ...dir.people, [key]: change({ ...dir.people[key] }) };
    const { status, json } = await writeDirectory(people, dir.sha, message, author);
    if (status === 200 || status === 201) { __resetAccessCache(); return { ok: true, sha: json?.content?.sha }; }
    if (status !== 409 && status !== 422) return { error: 'GITHUB', status };
  }
  return { error: 'CONFLICT' };
}

/* ---------- the sign-in state: wrong guesses, locks, reset links, password history ----------
 * auth-state.json beside the account list:  { "accounts": { "<email>": {
 *     "failed": 2, "lastFailedAt": "...", "lockedAt": "...",
 *     "reset": { "hash": "<sha256 of the link's secret>", "expires": "...", "purpose": "reset" },
 *     "resetRequests": ["<iso>", ...], "history": ["pbkdf2$...", ...] } } }
 * The secret in a reset link is never stored, only its SHA-256, so the file cannot be used to
 * reset anyone's password. */
async function readState() {
  const loc = directoryLoc();
  const file = await readFile(loc.repo, loc.branch, process.env.AUTH_STATE_PATH || 'auth-state.json');
  if (file.status === 404) return { accounts: {}, sha: null };
  if (file.status !== 200) return { error: 'STATE_UNREADABLE' };
  const accounts = (file.data && typeof file.data.accounts === 'object' && file.data.accounts) || {};
  return { accounts, sha: file.sha };
}
async function updateState(email, change, message) {
  const id = String(email).toLowerCase(), loc = directoryLoc(), path = process.env.AUTH_STATE_PATH || 'auth-state.json';
  for (let tries = 0; tries < 4; tries++) {
    const st = await readState();
    if (st.error) return { error: st.error };
    const accounts = { ...st.accounts };
    const next = change({ ...(accounts[id] || {}) });
    if (next === null || (next && !Object.keys(next).length)) delete accounts[id]; else accounts[id] = next;
    const { status } = await github('PUT', `/repos/${loc.repo}/contents/${path}`, {
      message, content: encodeBase64Utf8({ accounts }), branch: loc.branch, sha: st.sha || undefined
    });
    if (status === 200 || status === 201) return { ok: true };
    if (status !== 409 && status !== 422) return { error: 'GITHUB', status };
  }
  return { error: 'CONFLICT' };
}

/* Small JSON records beside the account list (relay request 9): break-glass.json and access-log.json. Read fresh;
 * changed by re-reading and retrying if someone else wrote first, as updateState does. */
async function acctRead(path) {
  const loc = directoryLoc(); if (!loc.private) return { error: 'NO_DIRECTORY' };
  const file = await readFile(loc.repo, loc.branch, path);
  if (file.status === 404) return { data: {}, sha: null };
  if (file.status !== 200) return { error: 'RECORD_UNREADABLE' };
  return { data: (file.data && typeof file.data === 'object') ? file.data : {}, sha: file.sha };
}
async function acctUpdate(path, change, message) {
  const loc = directoryLoc(); if (!loc.private) return { error: 'NO_DIRECTORY' };
  for (let tries = 0; tries < 4; tries++) {
    const cur = await acctRead(path); if (cur.error) return cur;
    const next = change(JSON.parse(JSON.stringify(cur.data)));
    if (next && next.__error) return { error: next.__error, detail: next.__detail };
    const { status } = await github('PUT', `/repos/${loc.repo}/contents/${path}`, { message, content: encodeBase64Utf8(next), branch: loc.branch, sha: cur.sha || undefined });
    if (status === 200 || status === 201) return { ok: true, data: next };
    if (status !== 409 && status !== 422) return { error: 'GITHUB', status };
  }
  return { error: 'CONFLICT' };
}
const BG_PATH = 'break-glass.json', LOG_PATH = 'access-log.json';
const PREFS_PATH = 'prefs.json', PREFS_MAX_PINS = 60;   /* relay request 10: each person's pins */
const BOOKMARKS_MAX_TOOLS = 60, BOOKMARKS_MAX_FOLDERS = 20;   /* the sign-in menu's bookmarks (Jonna, 28 Nov 2026) */
/* A person's sign-in menu bookmarks, as the menu sends them: { same, items: [ {kind:'tool', key} | {kind:'folder', id,
 * name, open, items:[{kind:'tool', key}]} ] }. Folders hold only tools (no folders in folders); each tool appears once;
 * unknown kinds, bad keys and empty folders' names are dropped or defaulted; at most 60 tools and 20 folders. Returns
 * null when it isn't a bookmarks object at all. */
function cleanBookmarks(b){
  if (!b || typeof b !== 'object' || Array.isArray(b) || !Array.isArray(b.items)) return null;
  const seen = new Set(); let tools = 0, folders = 0;
  const tool = x => { const key = x && typeof x.key === 'string' ? x.key.trim().toLowerCase().slice(0, 60) : '';
    if (!x || x.kind !== 'tool' || !/^[a-z0-9][a-z0-9-]*$/.test(key) || seen.has(key) || tools >= BOOKMARKS_MAX_TOOLS) return null;
    seen.add(key); tools++; return { kind: 'tool', key }; };
  const items = [];
  for (const x of b.items.slice(0, 200)) {
    if (x && x.kind === 'folder') {
      if (folders >= BOOKMARKS_MAX_FOLDERS) continue;
      const id = typeof x.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(x.id) ? x.id : 'f' + (folders + 1);
      const name = (typeof x.name === 'string' ? x.name.replace(/\s+/g, ' ').trim() : '').slice(0, 40) || 'Folder';
      const kids = (Array.isArray(x.items) ? x.items.slice(0, 200) : []).map(tool).filter(Boolean);
      folders++; items.push({ kind: 'folder', id, name, open: x.open !== false, items: kids });
    } else { const t = tool(x); if (t) items.push(t); }
  }
  return { same: b.same === true, items };
}

/* Emails that match no account still count down and lock, in this container's memory, so the
 * warnings look the same whether or not an account exists and cannot be used to find out. */
const unknownTries = new Map();
function unknownFailure(email) {
  const id = String(email).toLowerCase(), now = Date.now();
  for (const [k, v] of unknownTries) if (now - v.at > UNKNOWN_TTL_MS) unknownTries.delete(k);
  const e = unknownTries.get(id) || { failed: 0, at: now };
  e.failed++; e.at = now; unknownTries.set(id, e);
  return e.failed >= MAX_FAILED ? lockedResponse() : failedResponse(MAX_FAILED - e.failed);
}
export function __resetUnknownTries() { unknownTries.clear(); }
function failedResponse(remaining) {
  return respond(401, { error: 'SIGNIN_FAILED', remaining,
    message: `That email and password do not match an account. ${remaining} ${remaining === 1 ? 'try' : 'tries'} left before the account is locked.` });
}
function lockedResponse() {
  return respond(423, { error: 'LOCKED',
    message: `This account is locked after ${MAX_FAILED} incorrect passwords. Reset your password to unlock it.` });
}

/* ---------- the password rules ----------
 * NIST SP 800-63B rev. 4: length, no composition rules, and a check against passwords already
 * known to attackers. The minimum is PASSWORD_MIN_LENGTH (13, Perry's choice; NIST's figure for
 * a password used alone is 15). The breached-password check asks Have I Been Pwned with only
 * the first five characters of the password's SHA-1 (k-anonymity): the password, and even its
 * full hash, never leave the relay. If that service can't be reached, a short local list of the
 * most common choices is checked instead. */
const COMMON = new Set(('password passw0rd password1 password12 password123 password1234 password12345 qwertyuiop qwerty123456 ' +
  '1234567890123 12345678910 123456789012 iloveyou12345 welcome12345 letmein12345 admin1234567 changeme12345 ' +
  'mismo1234567 mortgage12345 baseball12345 football12345 monkey1234567 dragon1234567 sunshine12345 princess12345').split(' '));
export async function checkNewPassword(pw, { name, email, history = [], current } = {}) {
  const problems = [];
  const p = String(pw || '');
  if (p.length < passwordMin()) problems.push(`Use at least ${passwordMin()} characters.`);
  if (p.length > PASSWORD_MAX) problems.push(`Use no more than ${PASSWORD_MAX} characters.`);
  const low = p.toLowerCase();
  const parts = [String(email || '').split('@')[0], ...String(name || '').split(/\s+/), 'mismo'].map(s => s.toLowerCase()).filter(s => s.length >= 3);
  if (parts.some(s => low.includes(s))) problems.push('Don\u2019t include your name, your email or \u201cMISMO\u201d.');
  if (/^(.)\1+$/.test(p) || /^(0123456789|1234567890|abcdefghij)/i.test(p)) problems.push('Avoid repeated or sequential characters.');
  if (current && verifyPassword(p, current)) problems.push('Choose a password you haven\u2019t used before.');
  else if (history.some(h => verifyPassword(p, h))) problems.push('Choose a password you haven\u2019t used before.');
  if (!problems.length && await breached(p)) problems.push('That password has appeared in a data breach. Choose another.');
  return problems;
}
async function breached(p) {
  if (COMMON.has(p.toLowerCase())) return true;
  const sha1 = createHash('sha1').update(p, 'utf8').digest('hex').toUpperCase();
  try {
    const res = await fetch('https://api.pwnedpasswords.com/range/' + sha1.slice(0, 5), {
      method: 'GET', headers: { 'Add-Padding': 'true', 'User-Agent': 'mismo-save-relay' }, signal: AbortSignal.timeout(3000) });
    if (res.status !== 200) return false;
    const text = await res.text();
    return text.split('\n').some(line => { const [suffix, count] = line.trim().split(':'); return suffix === sha1.slice(5) && Number(count) > 0; });
  } catch (e) { return false; }   // unreachable: the local list above was the fallback
}
export function hashNewPassword(pw) {
  const salt = randomBytes(16).toString('hex');
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt}$${pbkdf2Hex(pw, salt, PBKDF2_ITERATIONS)}`;
}

/* ---------- email, through Power Automate ---------- */
async function sendMail(msg) {
  const url = process.env.MAIL_FLOW_URL;
  if (!url) return { sent: false };
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: process.env.MAIL_FLOW_SECRET || '', ...msg }), signal: AbortSignal.timeout(8000) });
    if (res.status >= 200 && res.status < 300) return { sent: true };
    console.error('mail flow answered', res.status, 'for', msg.kind);   // never the link
    return { sent: false };
  } catch (e) { console.error('mail flow unreachable for', msg.kind); return { sent: false }; }
}
function linkFor(origin, email, secret) {
  return `${origin || 'https://resources.mismo.org'}/reset-password.html#e=${encodeURIComponent(email)}&t=${secret}`;
}
const EMAILS = {
  codeLocked: (name, link) => ({ subject: 'Your MISMO Resources account is locked',
    text: `Hello ${name},\n\nYour account was locked after ${CODE_MAX_WRONG} incorrect sign-in codes. Use this link to set a new password and unlock it. It works once, for one hour:\n\n${link}\n\nThe codes are only sent after the right password, so if this wasn\u2019t you, someone may know your password. Setting a new one with this link stops them. MISMO\u2019s administrators have been told.` }),
  codeLockAlert: (adminName, who) => ({ subject: `Account locked: ${who.name || who.email} entered ${CODE_MAX_WRONG} wrong sign-in codes`,
    text: `Hello ${adminName},\n\n${who.name || who.email} (${who.email}) was locked out of MISMO Resources after ${CODE_MAX_WRONG} incorrect sign-in codes. Codes are only sent after the right password, so this may mean someone else knows their password.\n\nThey have been emailed a link to set a new password, which unlocks the account. If they didn\u2019t expect this, check in with them. Activity in the admin console lists the lock:\n\nhttps://resources.mismo.org/admin.html` }),
  code: (name, code) => ({ subject: `${code} is your MISMO Resources sign-in code`,
    text: `Hello ${name},\n\nYour sign-in code for MISMO Resources is ${code}. It works once, for 10 minutes.\n\nIf you didn\u2019t just sign in, someone may know your password. Reset it at https://resources.mismo.org and let Perry Williams know.` }),
  reset: (name, link) => ({ subject: 'Reset your MISMO Resources password',
    text: `Hello ${name},\n\nUse this link to set a new password for MISMO Resources. It works once, for one hour:\n\n${link}\n\nIf you didn\u2019t ask for this, you can ignore this email; your password hasn\u2019t changed.\n\nMISMO Programs & Operations` }),
  invite: (name, link) => ({ subject: 'Set your MISMO Resources password',
    text: `Hello ${name},\n\nAn account has been set up for you on MISMO Resources. Use this link to choose your password. It works once, for one week:\n\n${link}\n\nMISMO Programs & Operations` }),
  locked: (name, link) => ({ subject: 'Your MISMO Resources account is locked',
    text: `Hello ${name},\n\nYour account was locked after ${MAX_FAILED} incorrect passwords. Use this link to set a new password and unlock it. It works once, for one hour:\n\n${link}\n\nIf this wasn\u2019t you, reset your password anyway and let Programs & Operations know.\n\nMISMO Programs & Operations` }),
  changed: (name) => ({ subject: 'Your MISMO Resources password was changed',
    text: `Hello ${name},\n\nThe password for your MISMO Resources account was just changed. If this was you, there\u2019s nothing to do.\n\nIf it wasn\u2019t, reset your password at https://resources.mismo.org and let Programs & Operations know right away.\n\nMISMO Programs & Operations` }),
};
const htmlOf = text => '<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#0f314c">' +
  text.split('\n').map(l => l.startsWith('https://') ? `<p><a href="${l}" style="color:#2C74A6">${l.split('#')[0]}</a></p>` : (l ? `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>` : '')).join('') + '</div>';
async function mailPerson(kind, email, name, link) {
  const m = EMAILS[kind](name || email, link);
  return sendMail({ kind, to: email, subject: m.subject, text: m.text, html: htmlOf(m.text) });
}
/* A new reset link: its secret goes into the email (or to the administrator), only its hash
 * into the state file. Requesting another replaces the last one. A link an administrator sends names them
 * (relay request 10: it shows in Activity as "Reset link for … (sent by …)" or "Set-password link for … (sent by …)");
 * the automatic ones, after a lock or a person's own request, keep the old wording, which Activity leaves out
 * because the lock or the request is already listed. */
async function issueLink(email, purpose, origin, by) {
  const secret = b64url(randomBytes(32));
  const message = by ? `${purpose === 'invite' ? 'Set-password' : 'Reset'} link for ${email} (sent by ${String(by).replace(/[\r\n]+/g, ' ').slice(0, 120)})`
    : `Password link for ${email}`;
  const r = await updateState(email, s => ({ ...s, reset: { hash: sha256hex(secret), purpose,
    expires: new Date(Date.now() + (purpose === 'invite' ? INVITE_TTL_MS : RESET_TTL_MS)).toISOString() } }), message);
  if (r.error) return { error: r.error };
  return { link: linkFor(origin, email, secret) };
}
/* After a password is set: the new hash in the list, the old one into the history, and the
 * failed count, lock and link cleared. passwordChangedAt also ends every session that began
 * before the change (see tokenIsStale). */
async function setPassword(person, pw) {
  const email = person.email, now = new Date().toISOString();
  const hash = hashNewPassword(pw);
  const w = await updatePerson(email, p => ({ ...p, hash, passwordChangedAt: now }), `Password changed (${person.name || email})`, person.name || email);
  if (w.error) return w;
  await updateState(email, s => { const history = [person.hash, ...(s.history || [])].filter(Boolean).slice(0, HISTORY_KEEP);
    const { failed, codeFailed, lastFailedAt, lockedAt, lockReason, reset, code, prevCode, ...rest } = s; return { ...rest, history }; }, `Sign-in state cleared for ${email}`);
  mailPerson('changed', email, person.name).catch(() => {});
  return { ok: true, changedAt: now };
}
function tokenIsStale(payload, person) {
  if (!person || !person.passwordChangedAt) return false;
  return (payload.iat || 0) * 1000 < Date.parse(person.passwordChangedAt) - 1000;
}
function personByEmail(people, email) {
  const id = String(email || '').toLowerCase();
  const key = Object.keys(people || {}).find(k => k.toLowerCase() === id);
  return key ? { email: key, ...people[key] } : null;
}
function signedInBody(person, now) {
  const access = {};
  for (const [proj, role] of Object.entries(person.access || {})) { const r = normaliseRole(role); if (r) access[proj] = r; }
  const token = signToken({ sub: person.email, name: person.name, iat: now, exp: now + TOKEN_TTL_SECONDS }, process.env.AUTH_SECRET);
  return { token, name: person.name, email: person.email, access, platformAdmin: person.platformAdmin === true, passwords: true,
           expiresAt: new Date((now + TOKEN_TTL_SECONDS) * 1000).toISOString() };
}

/* ---------- the routes: /{project}/auth/forgot, /auth/reset, /auth/password, /auth/admin-reset ---------- */
async function passwordRoutes(method, subPath, event, headers, proj) {
  if (method !== 'POST') return null;
  const route = { '/auth/forgot': 'forgot', '/auth/reset': 'reset', '/auth/password': 'password', '/auth/admin-reset': 'admin-reset' }[subPath];
  if (!route) return null;
  if (!proj) return respond(404, { error: 'UNKNOWN_PROJECT' });
  const origin = headers['origin'];
  if (origin && origin !== proj.origin) return respond(403, { error: 'ORIGIN', message: 'This relay does not serve that site.' });
  if (!selfServiceOn()) return respond(503, { error: 'PASSWORDS_OFF', message: 'Setting your own password isn\u2019t switched on yet. Ask an administrator to reset it.' });
  if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
  const parsed = parseBody(event);
  if (parsed.error) return parsed.error;
  const body = parsed.body || {};
  const dir = await readDirectory();
  if (dir.error) return respond(502, { error: dir.error });

  if (route === 'forgot') {
    /* Always the same answer, so it cannot be used to find out who has an account. */
    const same = respond(200, { ok: true, message: 'If there\u2019s an account for that email, a reset link is on its way.' });
    const person = personByEmail(dir.people, body.email);
    if (!person || isExpired(person) || !person.hash) return same;
    const st = await readState(); if (st.error) return same;
    const recent = ((st.accounts[person.email.toLowerCase()] || {}).resetRequests || []).filter(t => Date.now() - Date.parse(t) < 60 * 60_000);
    if (recent.length >= RESET_REQUESTS_PER_HOUR) return same;
    const link = await issueLink(person.email, 'reset', proj.origin);
    if (link.error) return same;
    await updateState(person.email, s => ({ ...s, resetRequests: [...recent, new Date().toISOString()] }), `Reset requested for ${person.email}`);
    await mailPerson('reset', person.email, person.name, link.link);
    return same;
  }

  if (route === 'reset') {
    const person = personByEmail(dir.people, body.email);
    const st = person ? await readState() : { accounts: {} };
    const s = person && !st.error ? (st.accounts[person.email.toLowerCase()] || {}) : {};
    const good = person && !isExpired(person) && s.reset && typeof body.token === 'string' && body.token.length >= 20 &&
      Date.parse(s.reset.expires) > Date.now() && hashesMatch(s.reset.hash, sha256hex(body.token));
    if (!good) return respond(400, { error: 'BAD_LINK', message: 'This link has expired or has already been used. Ask for a new one.' });
    const problems = await checkNewPassword(body.password, { name: person.name, email: person.email, history: s.history || [], current: person.hash });
    if (problems.length) return respond(400, { error: 'WEAK_PASSWORD', problems });
    const set = await setPassword(person, body.password);
    if (set.error) return respond(502, { error: set.error });
    const at = Math.floor(Date.now() / 1000) + 1;   /* the link proved the email: this browser is remembered (request 10) */
    return respond(200, { ...signedInBody(person, at), device: deviceToken(person, at) });
  }

  /* The last two need a signed-in person. */
  const auth = headers['authorization'] || '';
  const payload = auth.startsWith('Bearer ') ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'TOKEN_BAD' };
  if (payload.error) return respond(401, { error: payload.error });
  if (payload.va) return respond(403, { error: 'VIEW_AS_READ_ONLY', message: 'Viewing as someone else is read-only.' });   /* relay request 9 */
  const me = personByEmail(dir.people, payload.sub);
  if (!me || isExpired(me) || tokenIsStale(payload, me)) return respond(401, { error: 'TOKEN_STALE', message: 'Sign in again.' });

  if (route === 'password') {
    if (!verifyPassword(String(body.current || ''), me.hash)) return respond(400, { error: 'WRONG_PASSWORD', message: 'Your current password isn\u2019t right.' });
    const st = await readState();
    const problems = await checkNewPassword(body.password, { name: me.name, email: me.email, history: st.error ? [] : ((st.accounts[me.email.toLowerCase()] || {}).history || []), current: me.hash });
    if (problems.length) return respond(400, { error: 'WEAK_PASSWORD', problems });
    const set = await setPassword(me, body.password);
    if (set.error) return respond(502, { error: set.error });
    /* This session continues: a fresh token, issued after the change. */
    const at = Math.floor(Date.now() / 1000) + 1;   /* this browser stays remembered; every other one is forgotten (request 10) */
    return respond(200, { ok: true, changedAt: set.changedAt, ...signedInBody(me, at), device: deviceToken(me, at) });
  }

  if (route === 'admin-reset') {
    if (me.platformAdmin !== true) return respond(403, { error: 'NOT_PLATFORM_ADMIN' });
    const person = personByEmail(dir.people, body.email);
    if (!person) return respond(404, { error: 'NO_ACCOUNT' });
    const purpose = body.purpose === 'invite' ? 'invite' : 'reset';
    const link = await issueLink(person.email, purpose, proj.origin, me.name || me.email);
    if (link.error) return respond(502, { error: link.error });
    const mail = await mailPerson(purpose, person.email, person.name, link.link);
    /* Without an email flow the administrator passes the link on; it is shown once. */
    return respond(200, mail.sent ? { emailed: true } : { emailed: false, link: link.link });
  }
  return null;
}

/* One sign-in attempt, once self-service is on: one PBKDF2 whatever happens, the lock checked
 * before the password matters, five wrong guesses lock the account and email a reset link. */
/* =====================================================================================
 * TWO-STEP SIGN-IN (relay request 10, Perry, 16 Oct 2026). After the right password, a six-digit code is emailed and
 * must be entered, unless this browser was remembered within the last 30 days. Who needs it is set in sign-in.json
 * beside the account list, { "codes": "off" | "admins" | "everyone" } ("admins" = platform administrators); no file
 * means off. It can be changed on GitHub's own page, so a broken email flow can never lock everyone out for good.
 *   - The code works once, for 10 minutes; asking again replaces it; at most 3 are sent in 15 minutes.
 *   - Two wrong codes (CODE_MAX_WRONG, counted apart from wrong passwords) lock the account, email the person a
 *     reset link and email every other platform administrator. Only a complete sign-in clears the count, so knowing
 *     the password buys no more guesses. The code from an email that a newer one replaced is told apart and not
 *     counted, so asking for a second code and typing the first doesn't lock anyone out.
 *   - "Remembered" is a token the browser keeps, signed with a key of its own (never usable as a session, and a
 *     session never usable as one), naming the person, for 30 days, void once their password changes.
 *   - Signing in through a reset or set-password link proves the email too, so it remembers that browser.
 *   - Only an HMAC of the code is stored; the code itself is only in the email.
 * ===================================================================================== */
const CODE_TTL_MS = 10 * 60_000, CODE_SENDS_PER_15_MIN = 3, DEVICE_TTL_SECONDS = 30 * 24 * 60 * 60;
const CODE_MAX_WRONG = 2;   /* Perry, 16 Oct 2026: two wrong codes lock the account and tell every administrator */
const SIGNIN_SETTINGS_PATH = 'sign-in.json';
const keyFor = purpose => createHmac('sha256', String(process.env.AUTH_SECRET || '')).update('mismo-resources:' + purpose).digest('hex');
const codeHash = (nonce, code) => createHmac('sha256', keyFor('code')).update(nonce + ':' + code).digest('hex');
const deviceToken = (person, now) => signToken({ kind: 'device', sub: person.email, iat: now, exp: now + DEVICE_TTL_SECONDS }, keyFor('device'));
function deviceRemembered(token, person) {
  if (typeof token !== 'string' || !token) return false;
  const p = verifyToken(token, keyFor('device'));
  /* Strict, unlike a session's one-second allowance: any browser remembered before the password changed is forgotten;
   * the one the change was made in gets a new token dated just after it. */
  const changed = person.passwordChangedAt ? Date.parse(person.passwordChangedAt) : 0;
  return !p.error && p.kind === 'device' && String(p.sub || '').toLowerCase() === person.email.toLowerCase() && (p.iat || 0) * 1000 >= changed;
}
async function codesRequired(person) {
  const r = await acctRead(SIGNIN_SETTINGS_PATH);
  if (r.error === 'NO_DIRECTORY') return { required: false };
  if (r.error) return { error: r.error };
  const mode = String((r.data && r.data.codes) || 'off').toLowerCase();
  return { required: mode === 'everyone' || (mode === 'admins' && person.platformAdmin === true) };
}
async function sendCode(person, s) {
  const id = person.email.toLowerCase(), nowMs = Date.now();
  const recent = (Array.isArray(s.codeSends) ? s.codeSends : []).filter(t => nowMs - Date.parse(t) < 15 * 60_000);
  if (recent.length >= CODE_SENDS_PER_15_MIN) return respond(429, { error: 'TOO_MANY_CODES',
    message: 'Several codes were sent in the last few minutes. Use the newest one, or try again in 15 minutes.' });
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0'), nonce = b64url(randomBytes(12));
  const expires = new Date(nowMs + CODE_TTL_MS).toISOString();
  const w = await updateState(id, x => ({ ...x, code: { h: codeHash(nonce, code), n: nonce, expires }, prevCode: x.code || undefined, codeSends: [...recent, new Date(nowMs).toISOString()] }), `Sign-in code for ${id}`);
  if (w.error) return respond(502, { error: w.error });
  const mail = await mailPerson('code', person.email, person.name, code);
  if (!mail.sent) return respond(502, { error: 'CODE_NOT_SENT', message: 'Your sign-in code couldn\u2019t be emailed. Try again in a minute.' });
  const now = Math.floor(nowMs / 1000);
  const ticket = signToken({ kind: 'code', sub: person.email, n: nonce, iat: now, exp: now + CODE_TTL_MS / 1000 }, keyFor('code-ticket'));
  /* An older sign-in page shows only the message, so it says what to do. */
  return respond(200, { codeRequired: true, ticket, expiresAt: expires, message: 'A sign-in code was emailed to you. Reload this page to enter it.' });
}
async function recordSignIn(id, s) {
  const now = new Date().toISOString();
  const stale = !s.lastSignInAt || Date.parse(now) - Date.parse(s.lastSignInAt) > 3_600_000;
  if (s.failed || s.codeFailed || stale) await updateState(id, x => { const { failed, codeFailed, lastFailedAt, ...rest } = x; return { ...rest, lastSignInAt: now }; }, `Signed in: ${id}`);
}
async function codeRoute(event, proj) {
  const bad = () => respond(400, { error: 'CODE_EXPIRED', message: 'This code has expired or was replaced by a newer one. Sign in again for a new code.' });
  const parsed = parseBody(event);
  if (parsed.error) return parsed.error;
  const t = verifyToken(parsed.body?.ticket, keyFor('code-ticket'));
  if (t.error || t.kind !== 'code') return bad();
  const code = String(parsed.body?.code ?? '').replace(/\s+/g, '');
  const dir = await loadAccess();
  if (dir.error) return respond(502, { error: 'DIRECTORY_UNREADABLE' });
  const person = personByEmail(dir.people, t.sub);
  if (!person || isExpired(person)) return bad();
  const id = person.email.toLowerCase(), st = await readState();
  if (st.error) return respond(502, { error: 'DIRECTORY_UNREADABLE' });
  const s = st.accounts[id] || {};
  if (s.lockedAt) return lockedResponse();
  if (!s.code || s.code.n !== t.n || !(Date.parse(s.code.expires) > Date.now())) return bad();
  if (!/^\d{6}$/.test(code) || !hashesMatch(s.code.h, codeHash(t.n, code))) {
    const pc = s.prevCode;
    if (/^\d{6}$/.test(code) && pc && pc.h && Date.parse(pc.expires) > Date.now() && hashesMatch(pc.h, codeHash(pc.n, code)))
      return respond(400, { error: 'OLD_CODE', message: 'That\u2019s the code from an earlier email. Use the one in your newest email.' });
    const wrong = (s.codeFailed || 0) + 1, now = new Date().toISOString();
    if (wrong >= CODE_MAX_WRONG) {
      await updateState(id, x => { const { code, prevCode, ...rest } = x; return { ...rest, codeFailed: wrong, lastFailedAt: now, lockedAt: now, lockReason: 'codes' }; },
        `Locked ${id} after ${CODE_MAX_WRONG} incorrect sign-in codes`);
      const link = await issueLink(person.email, 'reset', proj.origin);
      if (!link.error) await mailPerson('codeLocked', person.email, person.name, link.link);
      for (const [e, a] of Object.entries(dir.people)) if (a.platformAdmin === true && e.toLowerCase() !== id && !isExpired(a)) {
        const m = EMAILS.codeLockAlert(a.name || e, person);
        await sendMail({ kind: 'code-lock-alert', to: e, subject: m.subject, text: m.text, html: htmlOf(m.text) });
      }
      return respond(423, { error: 'LOCKED', message: `This account is locked after ${CODE_MAX_WRONG} incorrect sign-in codes. Check your email for a link to set a new password.` });
    }
    await updateState(id, x => ({ ...x, codeFailed: wrong, lastFailedAt: now }), `Incorrect sign-in code for ${id}`);
    const left = CODE_MAX_WRONG - wrong;
    return respond(400, { error: 'WRONG_CODE', remaining: left, message: `That code isn\u2019t right. ${left} more wrong ${left === 1 ? 'code locks' : 'codes lock'} the account.` });
  }
  await updateState(id, x => { const { code, prevCode, failed, codeFailed, lastFailedAt, ...rest } = x; return { ...rest, lastSignInAt: new Date().toISOString() }; }, `Signed in with a code: ${id}`);
  const now = Math.floor(Date.now() / 1000);
  return respond(200, { ...signedInBody(person, now), device: deviceToken(person, now) });
}

/* =====================================================================================
* MISMO LINK MODEL EXPLORER SUBSCRIPTIONS (relay request 13; Jonna, 4 Dec 2026; CN-170)
* Four public routes on project mismo-link, no sign-in, from resources.mismo.org only:
*   POST /mismo-link/model-explorer/apply    the application form, resources.mismo.org/mismo-link/model-explorer/
*   POST /mismo-link/model-explorer/portal   what a company's portal shows (resources.mismo.org/mismo-link/portal/)
*   POST /mismo-link/model-explorer/invoice  the company's invoice PDF, for Download Invoice
*   POST /mismo-link/model-explorer/sign     the company signs the subscription agreement in its portal
* Records live in data/model-explorer.json of the PRIVATE mismo-link-data repository ({"docs":{"apps/MLME-00001":{...}}}),
* where MISMO Link HQ (Model Explorer) reads and works them. Staff attach the Aptify invoice in MISMO Link HQ; its PDF is
* kept in data/mefile<number>.json. The portal key is 32 random characters made here when the application comes in. It is
* kept only in the private repository; the portal page holds it after the # in its address (never sent to a server log)
* and sends it in the body of a POST. A wrong or archived key gets NOT_FOUND, and 20 wrong keys in an hour from one
* address are refused for the rest of the hour.
* It sends NO email: MISMO Link's own job in mismo-link-data (.github/workflows/model-explorer.yml) sends the notices
* from link@mismo.org once a record changes (new application to the invoicing team, portal link to the company, paid and
* signed to the person who sets up access).
* Against misuse, as for the help form: an Origin from the project's own site; the hidden field and at least 3 seconds
* on the page for apply and sign; Turnstile on apply and sign once the project has "turnstile": true; at most 5
* applications an hour from one address and 60 in all, 60 portal reads an hour from one address, 10 signatures an hour
* from one address; 32 kB at most; every field checked; the typed signature must match the signer's name. The IP address
* is kept with the application and the signature (the e-sign record), never shown in the portal.
* ===================================================================================== */
const ME_PROJECT = 'mismo-link', ME_PATH = 'data/model-explorer.json';
const ME_ROUTES = ['/model-explorer/apply', '/model-explorer/portal', '/model-explorer/invoice', '/model-explorer/sign'];
const ME_TURNSTILE = ['/model-explorer/apply', '/model-explorer/sign']; /* add these to TURNSTILE_ROUTES */
const ME_AGREEMENT = 'MISMO Link Model Explorer Subscription Agreement';
const ME_ACK = 'I understand that by submitting this application I will be sent a portal with my annual fee invoice and user agreement.';
const ME_MAX_BYTES = 32_000, ME_MIN_MS = 3000, ME_MAX_USERS = 50;
const ME_LIMITS = { apply: [5, 60], read: [60, 3000], sign: [10, 200], wrong: [20, 1000] };
const ME_VERSION = /^(Draft|\d{1,3}(\.\d{1,3}){0,3})( \(updated \d{2}\/\d{2}\/\d{4}\))?$/;
const meSeen = {};
function meAllowed(kind, ip, now) {
  const [perIp, all] = ME_LIMITS[kind], hour = now - 3_600_000, s = meSeen[kind] || (meSeen[kind] = { ip: new Map(), all: [] });
  s.all = s.all.filter(t => t > hour);
  for (const [k, v] of s.ip) { const keep = v.filter(t => t > hour); if (keep.length) s.ip.set(k, keep); else s.ip.delete(k); }
  const mine = s.ip.get(ip) || [];
  if (mine.length >= perIp || s.all.length >= all) return false;
  mine.push(now); s.ip.set(ip, mine); s.all.push(now); return true;
}
function meWrongCount(ip, now) { const s = meSeen.wrong; if (!s) return 0; return (s.ip.get(ip) || []).filter(t => t > now - 3_600_000).length; }
function meKey() {
  const b = new Uint8Array(24); globalThis.crypto.getRandomValues(b);
  return Buffer.from(b).toString('base64url'); /* 32 characters: A-Z a-z 0-9 - _ */
}
const meKeyOk = k => /^[A-Za-z0-9_-]{32}$/.test(String(k || ''));
function meText(v, max, one) {
  let t = [...String(v ?? '')].filter(ch => { const c = ch.charCodeAt(0); return c === 9 || c === 10 || c === 13 || (c >= 32 && c !== 127); }).join('').replace(/\r\n?/g, '\n');
  if (one) t = t.replace(/\s+/g, ' ');
  t = t.trim(); return t.length > max ? null : t;
}
const meEmail = e => /^[^\s@]{1,64}@[^\s@]+\.[A-Za-z]{2,}$/.test(e);
function meCleanApply(b) {
  const problems = [];
  const f = (key, max, need, say) => { const t = meText(b[key], max, true); if (t === null) { problems.push(say + ' is too long.'); return ''; } if (t.length < need) problems.push(say + ' is needed.'); return t; };
  const s = {
    company: f('company', 200, 2, 'Company name'), name: f('name', 120, 2, 'Your name'), email: f('email', 200, 0, 'Your email').toLowerCase(),
    member: f('member', 20, 1, 'Whether you are a MISMO member'), previous: f('previous', 20, 1, 'Whether you used MISMO Link Model Explorer before'),
    pageUrl: f('pageUrl', 300, 0, 'The page'), userAgent: f('userAgent', 400, 0, 'The browser')
  };
  if (!meEmail(s.email)) problems.push('A work email address is needed.');
  if (s.member && ['Yes', 'No', 'Not sure'].indexOf(s.member) < 0) problems.push('Please say whether you are a MISMO member.');
  if (s.previous && ['Yes', 'No'].indexOf(s.previous) < 0) problems.push('Please say whether you used MISMO Link Model Explorer before.');
  const list = Array.isArray(b.users) ? b.users : [];
  if (!list.length) problems.push('Please list who from your organization needs access.');
  if (list.length > ME_MAX_USERS) problems.push('Please list at most ' + ME_MAX_USERS + ' people; email link@mismo.org for more.');
  s.users = list.slice(0, ME_MAX_USERS).map((u, i) => {
    const name = meText(u && u.name, 120, true), email = String(meText(u && u.email, 200, true) || '').toLowerCase();
    if (!name || name.length < 2) problems.push('Person ' + (i + 1) + ' needs a name.');
    if (!meEmail(email)) problems.push('Person ' + (i + 1) + ' needs a work email.');
    return { name: name || '', email };
  });
  if (b.ack !== true) problems.push('Please confirm that you understand you will be sent a portal with your invoice and agreement.');
  return { s, problems };
}
function meCheckBody(event, proj, headers) {
  if (headers['origin'] !== proj.origin) return { error: respond(403, { error: 'ORIGIN', message: 'This page only works from MISMO’s own site.' }) };
  if (String(event.body || '').length > ME_MAX_BYTES) return { error: respond(413, { error: 'TOO_LARGE', message: 'That is more than the form sends.' }) };
  const parsed = parseBody(event); if (parsed.error) return { error: parsed.error };
  return { b: parsed.body || {} };
}
function meFind(d, key) {
  const docs = (d && d.docs) || {};
  for (const k of Object.keys(docs)) { const a = docs[k]; if (k.startsWith('apps/') && a && a.key === key && !a.archived) return a; }
  return null;
}
/* the portal sees only this: no IP, no key, no staff notes, no other company */
function meView(a) {
  const inv = a.invoice && a.invoice.file ? a.invoice : null;
  return {
    reference: a.id, company: a.company, name: a.name, email: a.email,
    users: (a.users || []).map(u => ({ name: u.name, email: u.email })),
    invoice: inv ? { number: inv.number || inv.orderId || '', orderId: inv.orderId || '', amount: inv.amount, term: inv.term || null, issuedOn: inv.issuedOn || '', fileName: inv.fileName || 'Invoice.pdf' } : null,
    agreement: { title: ME_AGREEMENT, signed: a.signed ? { name: a.signed.name, title: a.signed.title, at: a.signed.at, version: a.signed.version } : null },
    paid: a.paid ? { on: a.paid.on || '' } : null,
    active: !!a.setup
  };
}

async function meApply(event, proj, headers) {
  const c = meCheckBody(event, proj, headers); if (c.error) return c.error;
  const b = c.b, now = Date.now(), started = Number(b.startedAt);
  if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < ME_MIN_MS) return respond(200, { ok: true, reference: null }); /* a robot: as if accepted, kept nowhere */
  const ip = callerIp(event);
  const { s, problems } = meCleanApply(b);
  if (problems.length) return respond(400, { error: 'INVALID', problems });
  if (!meAllowed('apply', ip, now)) return respond(429, { error: 'TOO_MANY', message: 'A few applications have just come from here. Please try again in an hour, or email link@mismo.org.' });
  const at = new Date(now).toISOString(); let ref = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', ME_PATH, d => {
    d.docs = d.docs && typeof d.docs === 'object' ? d.docs : {};
    const n = Object.keys(d.docs).map(k => Number((k.match(/^apps\/MLME-(\d+)$/) || [])[1]) || 0).reduce((a, x) => Math.max(a, x), 0) + 1;
    ref = 'MLME-' + String(n).padStart(5, '0');
    d.docs['apps/' + ref] = { id: ref, at, source: 'Application form', ip, key: meKey(),
      company: s.company, name: s.name, email: s.email, member: s.member, previous: s.previous, users: s.users,
      ack: { at, text: ME_ACK }, pageUrl: s.pageUrl, userAgent: s.userAgent, log: [] };
    return d;
  }, 'Model Explorer application');
  if (w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your application couldn’t be saved just now. Please try again in a minute, or email link@mismo.org.' });
  return respond(200, { ok: true, reference: ref });
}

async function meLookup(event, proj, headers, kind) {
  const c = meCheckBody(event, proj, headers); if (c.error) return c;
  const now = Date.now(), ip = callerIp(event), key = String(c.b.key || '');
  if (meWrongCount(ip, now) >= ME_LIMITS.wrong[0]) return { error: respond(429, { error: 'TOO_MANY', message: 'Too many tries from here. Please try again in an hour, or email link@mismo.org.' }) };
  if (!meAllowed(kind, ip, now)) return { error: respond(429, { error: 'TOO_MANY', message: 'Please try again in a few minutes.' }) };
  const wrong = () => { meAllowed('wrong', ip, now); return { error: respond(404, { error: 'NOT_FOUND', message: 'This portal link isn’t working. Please check it, or email link@mismo.org.' }) }; };
  if (!meKeyOk(key)) return wrong();
  const r = await readFile(proj.repo, proj.branch || 'main', ME_PATH);
  if (r.status !== 200 && r.status !== 404) return { error: respond(502, { error: 'NOT_READ', message: 'Your portal couldn’t be opened just now. Please try again in a minute.' }) };
  const a = meFind(r.data, key); if (!a) return wrong();
  return { a, b: c.b, ip, now, key };
}
async function mePortal(event, proj, headers) {
  const l = await meLookup(event, proj, headers, 'read'); if (l.error) return l.error;
  return respond(200, { ok: true, portal: meView(l.a) });
}
async function meInvoice(event, proj, headers) {
  const l = await meLookup(event, proj, headers, 'read'); if (l.error) return l.error;
  const inv = l.a.invoice; if (!inv || !inv.file) return respond(404, { error: 'NO_INVOICE', message: 'Your invoice isn’t ready yet.' });
  const r = await readFile(proj.repo, proj.branch || 'main', 'data/' + inv.file + '.json');
  const f = r.data && (r.data.data ? r.data : (r.data.docs && r.data.docs.file));
  if (!f || !/^data:application\/pdf;base64,/.test(String(f.data || ''))) return respond(404, { error: 'NO_INVOICE', message: 'Your invoice isn’t ready yet.' });
  return respond(200, { ok: true, name: inv.fileName || f.name || 'Invoice.pdf', type: 'application/pdf', data: f.data });
}
async function meSign(event, proj, headers) {
  const l = await meLookup(event, proj, headers, 'sign'); if (l.error) return l.error;
  const b = l.b, started = Number(b.startedAt);
  if (String(b.website || '').trim() || !Number.isFinite(started) || l.now - started < ME_MIN_MS) return respond(200, { ok: true, signedAt: null });
  const problems = [];
  const t = (k, max, need, say) => { const v = meText(b[k], max, true); if (v === null || v.length < need) { problems.push(say + ' is needed.'); return ''; } return v; };
  const s = { name: t('name', 120, 2, 'Your name'), title: t('title', 120, 2, 'Your title'), email: String(t('email', 200, 0, 'Your email')).toLowerCase(),
    signature: t('signature', 120, 2, 'Your typed signature'), version: t('version', 60, 1, 'The agreement version'), agreement: t('agreement', 200, 1, 'The agreement') };
  if (!meEmail(s.email)) problems.push('A work email address is needed.');
  const norm = x => String(x).toLowerCase().replace(/[^a-z]/g, '');
  if (s.signature && s.name && norm(s.signature) !== norm(s.name)) problems.push('Please type your name exactly as your signature.');
  if (s.agreement && s.agreement !== ME_AGREEMENT) problems.push('That agreement isn’t one this portal signs.');
  if (s.version && !ME_VERSION.test(s.version)) problems.push('That agreement version isn’t recognized.');
  if (b.accepted !== true) problems.push('Please tick the box to agree.');
  s.fingerprint = /^[a-f0-9]{64}$/.test(String(b.fingerprint || '')) ? String(b.fingerprint) : ''; /* SHA-256 of the agreement text they saw */
  if (problems.length) return respond(400, { error: 'INVALID', problems });
  if (l.a.signed) return respond(200, { ok: true, signedAt: l.a.signed.at, already: true });
  const at = new Date(l.now).toISOString(); let done = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', ME_PATH, d => {
    const a = meFind(d, l.key); if (!a) return d;
    if (!a.signed) {
      a.signed = Object.assign({ at, ip: l.ip, userAgent: meText(b.userAgent, 400, true) || '' }, s);
      a.log = (a.log || []).concat([{ kind: 'signed', at, by: s.name, text: 'Signed the ' + ME_AGREEMENT + ' (' + s.version + ') in the portal.' }]);
    }
    done = a.signed.at; return d;
  }, 'Model Explorer agreement signed');
  if (w.error || !done) return respond(502, { error: 'NOT_SAVED', message: 'Your signature couldn’t be saved just now. Please try again in a minute, or email link@mismo.org.' });
  return respond(200, { ok: true, signedAt: done });
}

/* =====================================================================================
* MISMO LINK HELP DESK (relay request 12; Jonna, 20 Nov 2026)
* POST /mismo-link/helpdesk/submit, with no sign-in: the public help form at
* resources.mismo.org/mismo-link/help/. Built like AGREEMENTS (relay request 11): it only adds; nothing is
* read back through it. Each request becomes a ticket in data/helpdesk.json of the PRIVATE mismo-link-data
* repository ({"docs":{"tickets/MLHD-00054":{...}}}), numbered after the highest ticket already there, where
* MISMO Link HQ -> Help Desk reads it for people with MISMO Link access. An optional screenshot (image or PDF,
* 3 MB at most) is kept in its own file, data/hdfile<number>.json, and listed on the ticket.
* It sends NO email: Jonna's rule is that nothing goes out without a person sending it. The person sees their
* ticket number on screen; Kellie picks the ticket up in the Help Desk and replies from Outlook.
* Against misuse, as for ideas and agreements: an Origin from the project's own site; the hidden field; at least
* 3 seconds between opening the page and sending; at most 5 requests an hour from one address and 60 an hour in
* all (per running copy of the relay); 4.5 MB at most with a screenshot; every field checked.
* ===================================================================================== */
const HD_PROJECT = 'mismo-link', HD_PATH = 'data/helpdesk.json';
const HD_TYPES = ['Question', "Something's not working", 'Feedback'];
const HD_FILE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'];
const HD_PER_IP_HOUR = 5, HD_ALL_HOUR = 60, HD_MIN_MS = 3000, HD_MAX_BYTES = 4_500_000, HD_MAX_FILE = 3 * 1024 * 1024;
const hdSeen = { ip: new Map(), all: [] };
function hdAllowed(ip, now) {
const hour = now - 3_600_000;
hdSeen.all = hdSeen.all.filter(t => t > hour);
for (const [k, v] of hdSeen.ip) { const keep = v.filter(t => t > hour); if (keep.length) hdSeen.ip.set(k, keep); else hdSeen.ip.delete(k); }
const mine = hdSeen.ip.get(ip) || [];
if (mine.length >= HD_PER_IP_HOUR || hdSeen.all.length >= HD_ALL_HOUR) return false;
mine.push(now); hdSeen.ip.set(ip, mine); hdSeen.all.push(now); return true;
}
function cleanHelp(b) {
const problems = [], text = (v, max, one) => { let t = String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n?/g, '\n'); if (one) t = t.replace(/\s+/g, ' '); t = t.trim(); return t.length > max ? null : t; };
const f = (key, max, one, need, say) => { const t = text(b[key], max, one); if (t === null) { problems.push(say + ' is too long (' + max + ' characters at most).'); return ''; } if (need && t.length < need) problems.push(say + ' is needed.'); return t; };
const s = {
name: f('name', 120, true, 2, 'Your name'), email: f('email', 200, true, 0, 'Work email').toLowerCase(),
company: f('company', 200, true, 2, 'Company'), type: f('type', 40, true, 1, 'What you need'),
text: f('text', 8000, false, 5, 'Tell us about it'), pageUrl: f('pageUrl', 300, true, 0, 'The page'), userAgent: f('userAgent', 400, true, 0, 'The browser')
};
if (!/^[^\s@]{1,64}@[^\s@]+\.[A-Za-z]{2,}$/.test(s.email)) problems.push('A work email address is needed.');
if (s.type && !HD_TYPES.includes(s.type)) problems.push('Please choose what you need.');
let file = null;
if (b.file && typeof b.file === 'object') {
const name = text(b.file.name, 200, true) || 'screenshot', type = String(b.file.type || ''), data = String(b.file.data || '');
const m = data.match(/^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
const size = m ? Math.floor(m[2].length * 3 / 4) - (m[2].endsWith('==') ? 2 : m[2].endsWith('=') ? 1 : 0) : 0;
if (!m || !HD_FILE_TYPES.includes(m[1]) || (type && type !== m[1])) problems.push('The screenshot must be an image or a PDF.');
else if (size > HD_MAX_FILE) problems.push('The screenshot is over 3 MB.');
else file = { name, type: m[1], size, data };
}
return { s, file, problems };
}
async function helpdeskSubmit(event, proj, headers) {
if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN', message: 'This page only works from MISMO’s own site.' });
if (String(event.body || '').length > HD_MAX_BYTES) return respond(413, { error: 'TOO_LARGE', message: 'That is more than the form sends. Try a smaller screenshot, or email linksupport@mismo.org.' });
const parsed = parseBody(event); if (parsed.error) return parsed.error;
const b = parsed.body || {}, now = Date.now();
const started = Number(b.startedAt);
if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < HD_MIN_MS) return respond(200, { ok: true, reference: null }); /* a robot: as if accepted, kept nowhere */
const ip = callerIp(event);
const { s, file, problems } = cleanHelp(b);
if (problems.length) return respond(400, { error: 'INVALID', problems });
if (!hdAllowed(ip, now)) return respond(429, { error: 'TOO_MANY', message: 'A few requests have just come from here. Please try again in an hour, or email linksupport@mismo.org.' });
const at = new Date(now).toISOString(); let ref = null;
const w = await updateRepoJson(proj.repo, proj.branch || 'main', HD_PATH, d => {
d.docs = d.docs && typeof d.docs === 'object' ? d.docs : {};
const n = Object.keys(d.docs).map(k => Number((k.match(/^tickets\/MLHD-(\d+)$/) || [])[1]) || 0).reduce((a, x) => Math.max(a, x), 0) + 1;
ref = 'MLHD-' + String(n).padStart(5, '0');
d.docs['tickets/' + ref] = {
id: ref, at, source: 'Help form', status: 'New', ip,
name: s.name, email: s.email, company: s.company, type: s.type, text: s.text, pageUrl: s.pageUrl, userAgent: s.userAgent,
files: file ? [{ name: file.name, type: file.type, size: file.size, doc: 'hdfile' + ref.slice(5), at }] : [], log: []
};
return d;
}, 'Help desk request');
if (w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your request couldn’t be saved just now. Please try again in a minute, or email linksupport@mismo.org.' });
if (file) {
/* The ticket is already saved; a screenshot that fails to save is noted on the ticket rather than losing the request. */
const fw = await updateRepoJson(proj.repo, proj.branch || 'main', 'data/hdfile' + ref.slice(5) + '.json', () => ({ ...file, ticket: ref, at }), 'Help desk screenshot ' + ref);
if (fw.error) {
console.warn('helpdesk file:', ref, fw.error);
await updateRepoJson(proj.repo, proj.branch || 'main', HD_PATH, d => { const t = d.docs && d.docs['tickets/' + ref]; if (t) { t.files = []; t.log = (t.log || []).concat([{ kind: 'note', at, by: 'Help form', text: 'They attached ' + file.name + ' but it could not be saved. Ask them to email it.' }]); } return d; }, 'Help desk screenshot not saved').catch(() => {});
}
}
return respond(200, { ok: true, reference: ref });
}

/* =====================================================================================
 * MISMO LINK AI BETA AGREEMENTS (relay request 10; Jonna, 30 Oct 2026, sent as her request 11)
 * POST /mismo-link/agreements/submit, with no sign-in: the two public signing pages at
 * resources.mismo.org/mismo-link/sign/ (the company's SaaS Subscriber Agreement) and /user/ (each tester's
 * User SaaS Agreement). Built like IDEAS FROM THE PUBLIC FORM: it only adds; nothing is read back through it.
 * Each signature goes into data/signatures.json of the PRIVATE mismo-link-data repository, where MISMO Link HQ
 * (Who Has Signed, Testers and Access) reads it for people with MISMO Link access.
 * Emails: the signer gets a copy that repeats nothing they typed (the agreement, version, time and reference, and
 * what happens next). The version comes from the page, so the copy names it only when it is a plain version number
 * ("1.0" or "1.0 (updated 07/01/2026)"); anything else is left out of the email, never refused, so the copy can't
 * carry someone's own words to an address they typed, and a new version label on the pages can never stop a
 * signature (Perry, 30 Oct 2026). The record keeps what was sent. The beta team gets an alert with the details.
 * Who the beta team is lives in
 * data/settings.json of the same repository ({"notify":[{"name","email"}]}), edited in MISMO Link HQ, so changing
 * who is told is never a relay change. If that list is empty, MISMO Link administrators are told instead.
 *   Subscriber Agreement signed -> "schedule the kick-off call within 3 business days and send the User Agreement link"
 *   User Agreement signed       -> "set this person up within 3 business days"
 * Against misuse, as for ideas: an Origin from the project's own site; the hidden field; at least 3 seconds between
 * opening the page and signing; at most 5 signatures an hour from one address and 40 an hour in all (per running copy
 * of the relay); 32 kB at most; every field checked; the typed signature must match the signer's name; only the two
 * known agreements are accepted. The signer's IP address is kept with the signature as part of the e-sign record.
 * ===================================================================================== */
const AGR_PROJECT = 'mismo-link', AGR_PATH = 'data/signatures.json', AGR_SETTINGS = 'data/settings.json';
const AGR_KNOWN = {
  'MISMO Link AI SaaS Subscriber Agreement': 'subscriber',
  'MISMO Link AI User SaaS Agreement': 'user'
};
const AGR_PAGES = { subscriber: 'https://resources.mismo.org/mismo-link/sign/', user: 'https://resources.mismo.org/mismo-link/user/' };
const AGR_HQ = 'https://resources.mismo.org/mismo-link/';
const AGR_PER_IP_HOUR = 5, AGR_ALL_HOUR = 40, AGR_MIN_MS = 3000, AGR_MAX_BYTES = 32_000;
const AGR_VERSION = /^\d{1,3}(\.\d{1,3}){0,3}( \(updated \d{2}\/\d{2}\/\d{4}\))?$/;   /* "1.0", "1.0 (updated 07/01/2026)" */
const agrSeen = { ip: new Map(), all: [] };
function agrAllowed(ip, now) {
  const hour = now - 3_600_000;
  agrSeen.all = agrSeen.all.filter(t => t > hour);
  for (const [k, v] of agrSeen.ip) { const keep = v.filter(t => t > hour); if (keep.length) agrSeen.ip.set(k, keep); else agrSeen.ip.delete(k); }
  const mine = agrSeen.ip.get(ip) || [];
  if (mine.length >= AGR_PER_IP_HOUR || agrSeen.all.length >= AGR_ALL_HOUR) return false;
  mine.push(now); agrSeen.ip.set(ip, mine); agrSeen.all.push(now); return true;
}
/* n business days after today in Washington (weekends skipped; holidays aren't known here). */
function agrBusinessDays(nowMs, n) {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
  const d = new Date(ymd + 'T12:00:00Z'); let left = n;
  while (left) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) left--; }
  return d.toISOString().slice(0, 10);
}
const agrDay = ymd => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const agrStamp = ms => new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
function cleanAgreement(b) {
  const problems = [], text = (v, max, one) => { let t = String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n?/g, '\n'); if (one) t = t.replace(/\s+/g, ' '); t = t.trim(); return t.length > max ? null : t; };
  const f = (key, max, one, need, say) => { const t = text(b[key], max, one); if (t === null) { problems.push(`${say} is too long (${max} characters at most).`); return ''; } if (need && t.length < need) problems.push(`${say} is needed.`); return t; };
  const s = {
    agreementTitle: f('agreementTitle', 120, true, 1, 'The agreement'), agreementVersion: f('agreementVersion', 60, true, 1, 'The agreement version'),
    organization: f('organization', 200, true, 2, 'Company'), signerName: f('signerName', 120, true, 2, 'Full name'),
    signerTitle: f('signerTitle', 150, true, 2, 'Job title'), signerEmail: f('signerEmail', 200, true, 0, 'Work email'),
    signerPhone: f('signerPhone', 40, true, 0, 'Phone'), typedSignature: f('typedSignature', 120, true, 2, 'Your typed name'),
    acceptanceStatement: f('acceptanceStatement', 1000, true, 20, 'The acceptance statement'),
    signedOnLocal: f('signedOnLocal', 80, true, 0, 'The local time'), timeZone: f('timeZone', 60, true, 0, 'The time zone'),
    pageUrl: f('pageUrl', 300, true, 0, 'The page'), userAgent: f('userAgent', 400, true, 0, 'The browser')
  };
  s.kind = AGR_KNOWN[s.agreementTitle] || '';
  if (!s.kind && s.agreementTitle) problems.push('That is not one of the MISMO Link AI beta agreements.');
  if (!/^[^\s@]{1,64}@[^\s@]+\.[A-Za-z]{2,}$/.test(s.signerEmail)) problems.push('A work email address is needed.');
  const norm = v => String(v).toLowerCase().replace(/[^a-z]/g, '');
  if (s.typedSignature && s.signerName && norm(s.typedSignature) !== norm(s.signerName)) problems.push('The typed signature must match the full name.');
  if (b.readToEnd !== true) problems.push('The agreement must be read to the end before signing.');
  s.readToEnd = b.readToEnd === true;
  s.documentHash = /^[0-9a-f]{64}$/.test(String(b.documentHash || '')) ? String(b.documentHash) : '';
  return { s, problems };
}
async function agreementNotifyList(proj) {
  const set = await readFile(proj.repo, proj.branch || 'main', AGR_SETTINGS);
  const listed = set.status === 200 && set.data && Array.isArray(set.data.notify)
    ? set.data.notify.filter(p => p && /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(String(p.email || ''))).map(p => [String(p.email).toLowerCase(), { name: String(p.name || '') }])
    : [];
  if (listed.length) return listed;
  const dir = await loadAccess();
  return dir.error ? [] : Object.entries(dir.people).filter(([, x]) => !isExpired(x) && (x.platformAdmin === true || normaliseRole((x.access || {})[AGR_PROJECT]) === 'admin'));
}
async function agreementSubmit(event, proj, headers) {
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN', message: 'This page only works from MISMO’s own site.' });
  if (String(event.body || '').length > AGR_MAX_BYTES) return respond(413, { error: 'TOO_LARGE', message: 'That is more than the page sends. Reload it and try again.' });
  const parsed = parseBody(event); if (parsed.error) return parsed.error;
  const b = parsed.body || {}, now = Date.now();
  const started = Number(b.startedAt);
  if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < AGR_MIN_MS) return respond(200, { ok: true, reference: null });   /* a robot: as if accepted, kept nowhere */
  const ip = callerIp(event);
  const { s, problems } = cleanAgreement(b);
  if (problems.length) return respond(400, { error: 'INVALID', problems });
  if (!agrAllowed(ip, now)) return respond(429, { error: 'TOO_MANY', message: 'A few agreements have just been signed from here. Please try again in an hour, or email info@mismo.org.' });
  const at = new Date(now).toISOString(), followUpBy = agrBusinessDays(now, 3); let ref = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', AGR_PATH, d => {
    d.docs = d.docs && typeof d.docs === 'object' ? d.docs : {};
    const n = Object.keys(d.docs).map(k => Number((k.match(/^signatures\/SIG-(\d+)$/) || [])[1]) || 0).reduce((a, x) => Math.max(a, x), 0) + 1;
    ref = 'SIG-' + String(n).padStart(4, '0');
    d.docs['signatures/' + ref] = { id: ref, submittedAt: at, followUpBy, ip, via: 'public signing page', ...s };
    return d;
  }, s.kind === 'user' ? 'User Agreement signed' : 'Subscriber Agreement signed');
  if (w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your signature couldn’t be saved just now. Please try again in a minute.' });
  /* Emails: neither can undo the save, so a failure is only logged. */
  const when = agrStamp(now), due = agrDay(followUpBy);
  const next = s.kind === 'user'
    ? 'You will hear from a member of the team within 3 business days with instructions and credentials.'
    : 'You will hear from a member of the team to schedule a kick-off call within 3 business days.';
  const ver = AGR_VERSION.test(s.agreementVersion) ? `, Version ${s.agreementVersion},` : '';
  const copy = `Hello,\n\nThank you. This confirms that the ${s.agreementTitle}${ver} was signed electronically on ${when}.\n\nYour reference is ${ref}. You can read or print the agreement at any time at ${AGR_PAGES[s.kind]}\n\n${next}\n\nMISMO`;
  await sendMail({ kind: 'agreement-copy', to: s.signerEmail, subject: `Your signed ${s.agreementTitle} (${ref})`, text: copy, html: htmlOf(copy) }).catch(e => console.warn('agreement copy:', e && e.message));
  const team = await agreementNotifyList(proj).catch(() => []);
  const who = `${s.signerName}, ${s.signerTitle}\n${s.organization}\n${s.signerEmail}${s.signerPhone ? ' · ' + s.signerPhone : ''}`;
  for (const [email, x] of team) {
    const t = s.kind === 'user'
      ? `Hello ${x.name || email},\n\nA tester has signed the MISMO Link AI User Agreement:\n\n${who}\n\nSigned ${when} (${ref}).\n\nPlease set them up and send their instructions and credentials within 3 business days, by ${due}. Mark them Set Up in Testers and Access when done:\n${AGR_HQ}`
      : `Hello ${x.name || email},\n\n${s.organization} has signed the MISMO Link AI SaaS Subscriber Agreement:\n\n${who}\n\nSigned ${when} (${ref}).\n\nNext steps, by ${due} (3 business days):\n1. Schedule the kick-off call.\n2. Send them the User Agreement link for each person taking part in the beta: ${AGR_PAGES.user}\n\nTesters and Access has the company's people and Member 360 contacts, and a draft email for the User Agreement link:\n${AGR_HQ}`;
    const subject = s.kind === 'user' ? `User Agreement signed: ${s.signerName}, ${s.organization}` : `Subscriber Agreement signed: ${s.organization} - schedule the kick-off`;
    await sendMail({ kind: 'agreement-alert', to: email, subject, text: t, html: htmlOf(t) }).catch(e => console.warn('agreement alert:', e && e.message));
  }
  return respond(200, { ok: true, reference: ref, followUpBy });
}

/* =====================================================================================
 * IDEAS FROM THE PUBLIC FORM (relay request 10; Perry, 16 Oct 2026)
 * POST /hub-requests/ideas/submit, with no sign-in: the Submit an Idea form that MISMO's website links to. It only
 * adds; nothing is ever read back through it. Each idea goes into data/ideas.json in the PRIVATE Work Requests
 * repository, which only administrators of Work Requests and platform administrators can open (the Ideas Inbox; the
 * rule is in the /data route). The sender gets a receipt that repeats nothing they typed, so the form can't be used to
 * send anyone words of a stranger's choosing; the administrators get an alert with the details.
 * Against misuse: only from the project's own site, or since relay request 11 from a website listed in its formOrigins
 * (mismo.org's own Submit an Idea page), sending and attaching alike (an Origin header is required); a field people never see (filled
 * means a robot: answered as if accepted, kept nowhere, no email); at least 3 seconds between the form opening and
 * sending; at most 3 ideas an hour from one address and 30 an hour in all (per running copy of the relay); 24 kB at
 * most; every field checked, with line breaks taken out of the one-line fields.
 * ===================================================================================== */
const IDEA_PROJECT = 'hub-requests', IDEA_PATH = 'data/ideas.json';
const IDEA_WHO = ['Lenders', 'Servicers', 'Investors and GSEs', 'Technology providers', 'Settlement and title', 'Appraisal and valuation', 'Government agencies', 'Consumers'];
const IDEA_PER_IP_HOUR = 3, IDEA_ALL_HOUR = 30, IDEA_MIN_MS = 3000, IDEA_MAX_BYTES = 24_000;
const ideaSeen = { ip: new Map(), all: [] };
function ideaAllowed(ip, now) {
  const hour = now - 3_600_000;
  ideaSeen.all = ideaSeen.all.filter(t => t > hour);
  for (const [k, v] of ideaSeen.ip) { const keep = v.filter(t => t > hour); if (keep.length) ideaSeen.ip.set(k, keep); else ideaSeen.ip.delete(k); }
  const mine = ideaSeen.ip.get(ip) || [];
  if (mine.length >= IDEA_PER_IP_HOUR || ideaSeen.all.length >= IDEA_ALL_HOUR) return false;
  mine.push(now); ideaSeen.ip.set(ip, mine); ideaSeen.all.push(now); return true;
}
/* Two business days after today in Washington (weekends skipped; holidays aren't known here). */
function ideaReplyBy(nowMs) {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
  const d = new Date(ymd + 'T12:00:00Z'); let left = 2;
  while (left) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) left--; }
  return d.toISOString().slice(0, 10);
}
const ideaDay = ymd => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
function cleanIdea(b) {
  const problems = [], text = (v, max, one) => { let t = String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n?/g, '\n'); if (one) t = t.replace(/\s+/g, ' '); t = t.trim(); return t.length > max ? null : t; };
  const f = (key, max, one, need, say) => { const t = text(b[key], max, one); if (t === null) { problems.push(`${say} is too long (${max} characters at most).`); return ''; } if (need && t.length < need) problems.push(`${say} is needed.`); return t; };
  const idea = { title: f('title', 150, true, 3, 'A name for your idea'), idea: f('idea', 4000, false, 10, 'A description of the idea'), why: f('why', 4000, false, 0, 'Why it matters'),
    name: f('name', 100, true, 2, 'Your name'), company: f('company', 150, true, 2, 'Your company'), email: f('email', 200, true, 0, 'Email'), phone: f('phone', 40, true, 0, 'Phone'),
    whoOther: f('whoOther', 200, true, 0, 'Who else') };
  if (!/^[^\s@]{1,64}@[^\s@]+\.[A-Za-z]{2,}$/.test(idea.email)) problems.push('An email address we can reply to is needed.');
  if (idea.idea.length >= 10 && idea.idea.length < 40) problems.push('Tell us a little more about the idea: a few sentences, with enough detail for us to understand it.');
  idea.who = Array.isArray(b.who) ? [...new Set(b.who.map(String))].filter(x => IDEA_WHO.includes(x)) : [];
  idea.member = ['yes', 'no', 'unsure'].includes(b.member) ? b.member : '';
  return { idea, problems };
}
async function updateRepoJson(repo, branch, path, change, message) {
  if (mm18IsHot(repo, path)) return mm18Update(repo, branch, path, change);   /* relay request 18 */
  for (let tries = 0; tries < 4; tries++) {
    const cur = await readFile(repo, branch, path);
    if (cur.status !== 200 && cur.status !== 404) return { error: 'UNREADABLE' };
    const next = change(cur.status === 200 && cur.data && typeof cur.data === 'object' ? JSON.parse(JSON.stringify(cur.data)) : {});
    const { status } = await github('PUT', `/repos/${repo}/contents/${path}`, { message, content: encodeBase64Utf8(next), branch, sha: cur.sha || undefined });
    if (status === 200 || status === 201) return { ok: true, data: next };
    if (status !== 409 && status !== 422) return { error: 'GITHUB', status };
  }
  return { error: 'CONFLICT' };
}
async function ideaSubmit(event, proj, headers) {
  if (headers['origin'] !== proj.origin && !fromListedSite(proj, '/ideas/submit', headers['origin'])) return respond(403, { error: 'ORIGIN', message: 'This form only works from MISMO\u2019s own site.' });
  if (String(event.body || '').length > IDEA_MAX_BYTES) return respond(413, { error: 'TOO_LARGE', message: 'That is more than the form takes. Shorten the longer answers and try again.' });
  const parsed = parseBody(event); if (parsed.error) return parsed.error;
  const b = parsed.body || {}, now = Date.now();
  const started = Number(b.startedAt);
  if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < IDEA_MIN_MS) return respond(200, { ok: true, reference: null });   /* a robot: as if accepted, kept nowhere */
  const ip = callerIp(event);
  const { idea, problems } = cleanIdea(b);
  if (problems.length) return respond(400, { error: 'INVALID', problems });
  if (!ideaAllowed(ip, now)) return respond(429, { error: 'TOO_MANY', message: 'A few ideas have just been sent from here. Please try again in an hour, or email MISMO directly.' });
  const at = new Date(now).toISOString(), replyBy = ideaReplyBy(now); let ref = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', IDEA_PATH, d => {
    d.docs = d.docs && typeof d.docs === 'object' ? d.docs : {};
    const n = Object.keys(d.docs).map(k => Number((k.match(/^IDEA-(\d+)$/) || [])[1]) || 0).reduce((a, x) => Math.max(a, x), 0) + 1;
    ref = 'IDEA-' + String(n).padStart(4, '0');
    d.docs[ref] = { id: ref, at, replyBy, status: 'open', source: 'public form', ...idea };
    return d;
  }, 'A new idea from the public form');
  if (w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your idea couldn\u2019t be saved just now. Please try again in a minute.' });
  /* Emails: neither can undo the save, so a failure is only logged. */
  const due = ideaDay(replyBy);
  const receipt = `Hello,\n\nThank you for sharing an idea with MISMO. A MISMO staff member will reach out within two business days, by ${due}.\n\nYour reference is ${ref}. Mention it if you write to MISMO about this idea.\n\nMISMO`;
  await sendMail({ kind: 'idea-receipt', to: idea.email, subject: `Your idea for MISMO (${ref})`, text: receipt, html: htmlOf(receipt) }).catch(e => console.warn('idea receipt:', e && e.message));
  const dir = await loadAccess();
  const admins = dir.error ? [] : Object.entries(dir.people).filter(([, x]) => !isExpired(x) && (x.platformAdmin === true || normaliseRole((x.access || {})[IDEA_PROJECT]) === 'admin'));
  const who = [...idea.who, ...(idea.whoOther ? [idea.whoOther] : [])].join(', ') || 'not said';
  for (const [email, x] of admins) {
    const t = `Hello ${x.name || email},\n\nA new idea came in through the public form: ${idea.title}\n\nFrom ${idea.name}${idea.company ? ', ' + idea.company : ''} (${idea.email})\nWho's involved: ${who}\n\nReply by ${due} (two business days). It's in the Ideas Inbox:\nhttps://resources.mismo.org/initiative-hub/work-requests.html#ideas`;
    await sendMail({ kind: 'idea-alert', to: email, subject: `New idea (${ref}): ${idea.title}`, text: t, html: htmlOf(t) }).catch(e => console.warn('idea alert:', e && e.message));
  }
  return respond(200, { ok: true, reference: ref, replyBy, attach: ideaTicket(ref, Math.floor(now / 1000)) });   /* attachments follow, one by one */
}

/* Attachments to an idea (relay request 10; Perry, 18 Oct 2026). The public form sends the idea first; its answer carries
 * a ticket (signed with a key of its own, 30 minutes) that lets that one idea take files, one request each:
 * POST /hub-requests/ideas/attach { ticket, name, data (base64) }, no sign-in, from the project's own site.
 * At most 5 files of 4 MB (a request to the relay carries 6 MB, and base64 adds a third). Only PDF, Word, Excel,
 * PowerPoint, PNG, JPEG, text and CSV, and only when the file's first bytes are what that kind of file starts with
 * (text and CSV: no NUL bytes). Files go to data/idea-files/<IDEA>/ in the private Work Requests repository, and the
 * idea lists them; administrators of Work Requests and platform administrators download them through
 * GET /hub-requests/ideas/file?ref=&i= (signed in). Nothing is ever opened or run on the way. */
const IDEA_FILES_MAX = 5, IDEA_FILE_MAX_BYTES = 4 * 1024 * 1024, IDEA_FILE_BODY_MAX = 5_800_000, IDEA_TICKET_SECONDS = 30 * 60;
const IDEA_FILE_TYPES = { pdf:'application/pdf', doc:'application/msword', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls:'application/vnd.ms-excel', xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt:'application/vnd.ms-powerpoint',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation', csv:'text/csv', txt:'text/plain', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg' };
function fileLooksLike(ext, buf) {
  const hex = buf.subarray(0, 8).toString('hex');
  if (ext === 'pdf') return buf.subarray(0, 5).toString('latin1') === '%PDF-';
  if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx') return hex.startsWith('504b0304');
  if (ext === 'doc' || ext === 'xls' || ext === 'ppt') return hex === 'd0cf11e0a1b11ae1';
  if (ext === 'png') return hex === '89504e470d0a1a0a';
  if (ext === 'jpg' || ext === 'jpeg') return hex.startsWith('ffd8ff');
  return !buf.includes(0);   /* txt, csv */
}
const ideaTicket = (ref, now) => signToken({ kind:'idea-attach', sub: ref, iat: now, exp: now + IDEA_TICKET_SECONDS }, keyFor('idea-attach'));
async function ideaAttach(event, proj, headers) {
  if (headers['origin'] !== proj.origin && !fromListedSite(proj, '/ideas/attach', headers['origin'])) return respond(403, { error: 'ORIGIN', message: 'This form only works from MISMO\u2019s own site.' });
  if (String(event.body || '').length > IDEA_FILE_BODY_MAX) return respond(413, { error: 'TOO_LARGE', message: 'Files can be up to 4 MB each. Email a larger one to MISMO with your reference.' });
  const parsed = parseBody(event, IDEA_FILE_BODY_MAX); if (parsed.error) return parsed.error;   /* the usual 1 MB limit would stop files at about 750 KB */
  const b = parsed.body || {}, t = verifyToken(b.ticket, keyFor('idea-attach'));
  if (t.error || t.kind !== 'idea-attach' || !/^IDEA-\d{4,}$/.test(String(t.sub || ''))) return respond(403, { error: 'TICKET', message: 'The time to add files has run out. Email them to MISMO with your reference.' });
  const raw = String(b.name || '').replace(/[\\/\u0000-\u001f\u007f]/g, ' ').trim().slice(-120), ext = ((raw.match(/\.([A-Za-z0-9]{1,5})$/) || [])[1] || '').toLowerCase();
  if (!IDEA_FILE_TYPES[ext]) return respond(400, { error: 'TYPE', message: 'That kind of file can\u2019t be attached. PDF, Word, Excel, PowerPoint, PNG or JPEG images, text and CSV files can.' });
  const buf = Buffer.from(String(b.data || ''), 'base64');
  if (!buf.length) return respond(400, { error: 'EMPTY', message: 'That file is empty.' });
  if (buf.length > IDEA_FILE_MAX_BYTES) return respond(413, { error: 'TOO_LARGE', message: 'Files can be up to 4 MB each. Email a larger one to MISMO with your reference.' });
  if (!fileLooksLike(ext, buf)) return respond(400, { error: 'CONTENT', message: `That file doesn\u2019t look like a .${ext} file, so it wasn\u2019t attached.` });
  const branch = proj.branch || 'main', cur = await readFile(proj.repo, branch, IDEA_PATH);
  const doc = cur.status === 200 && cur.data && cur.data.docs ? cur.data.docs[t.sub] : null;
  if (!doc) return respond(404, { error: 'NO_IDEA' });
  const had = Array.isArray(doc.files) ? doc.files.length : 0;
  if (had >= IDEA_FILES_MAX) return respond(400, { error: 'TOO_MANY_FILES', message: `An idea can have up to ${IDEA_FILES_MAX} attachments.` });
  const safe = (raw.replace(/[^A-Za-z0-9._ ()-]/g, '_').replace(/\s+/g, ' ').replace(/^[.\s]+/, '') || 'file') .slice(-100);
  const path = `data/idea-files/${t.sub}/${had + 1}-${safe.replace(/[ ()]/g, '-')}`;
  const put = await github('PUT', `/repos/${proj.repo}/contents/${path}`, { message: `An attachment for ${t.sub}`, content: buf.toString('base64'), branch });
  if (put.status !== 201 && put.status !== 200) return respond(502, { error: 'NOT_SAVED', message: 'That file couldn\u2019t be saved just now. Email it to MISMO with your reference.' });
  const w = await updateRepoJson(proj.repo, branch, IDEA_PATH, d => { const x = d.docs && d.docs[t.sub];
    if (x) x.files = (Array.isArray(x.files) ? x.files : []).concat([{ name: safe, path, size: buf.length, type: IDEA_FILE_TYPES[ext], at: new Date().toISOString() }]); return d; }, `An attachment listed for ${t.sub}`);
  if (w.error) return respond(502, { error: 'NOT_SAVED', message: 'That file couldn\u2019t be saved just now. Email it to MISMO with your reference.' });
  return respond(200, { ok: true, name: safe });
}
async function ideaFile(event, proj, who) {
  const pa = who.role === 'admin' ? { ok: true } : await isPlatformAdmin(lowerOf(who.email));
  if (!pa.ok) return respond(403, { error: 'ADMINS_ONLY' });
  const q = new URLSearchParams(event.rawQueryString || ''), ref = q.get('ref'), i = Number(q.get('i'));
  const cur = await readFile(proj.repo, proj.branch || 'main', IDEA_PATH);
  const f = cur.status === 200 && cur.data && cur.data.docs && cur.data.docs[ref] && Array.isArray(cur.data.docs[ref].files) ? cur.data.docs[ref].files[i] : null;
  if (!f || !String(f.path).startsWith(`data/idea-files/${ref}/`)) return respond(404, { error: 'NO_FILE' });
  const r = await fetch(`${GITHUB_API}/repos/${proj.repo}/contents/${f.path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(proj.branch || 'main')}`,
    { headers: { Authorization: `Bearer ${env('GITHUB_TOKEN')}`, Accept: 'application/vnd.github.raw', 'User-Agent': 'mismo-initiative-hub-save-relay' } }).catch(() => null);
  if (!r || !r.ok) return respond(502, { error: 'UNREADABLE' });
  const buf = Buffer.from(await r.arrayBuffer());
  return respond(200, { name: f.name, type: f.type, size: buf.length, data: buf.toString('base64') });
}

/* =====================================================================================
 * SUGGESTIONS FOR THE BUSINESS GLOSSARY (relay request 10; Perry, 18 Oct 2026, from the glossary chat)
 * POST /glossary-data/suggestions/submit, with no sign-in: the public glossary's Suggest a Term form. Built like the ideas
 * route (IDEAS FROM THE PUBLIC FORM): it only adds, into data/suggestions.json of the private glossary-data repository
 * (SUG-0001 on), which only people with Edit or Admin on glossary-data and platform administrators can open through
 * /data (never View; the rule is in the /data route). The sender gets a receipt repeating nothing they typed; the glossary
 * console's administrators and the platform administrators get an alert.
 * Against misuse, as for ideas, with counters of its own: an Origin from the project's site, or since relay request 11
 * from a website listed in its formOrigins (mismo.org's own Glossary page); 16 kB at most; the hidden
 * field `website` filled, or under 3 seconds from opening, or no opening time: answered as if accepted, kept nowhere, no
 * email; 3 an hour from one address and 30 an hour in all; every field checked, line breaks out of one-line fields.
 * ===================================================================================== */
const SUG_PROJECT = 'glossary-data', SUG_PATH = 'data/suggestions.json', SUG_MAX_BYTES = 16_000;
const sugSeen = { ip: new Map(), all: [] };
function sugAllowed(ip, now) {
  const hour = now - 3_600_000;
  sugSeen.all = sugSeen.all.filter(t => t > hour);
  for (const [k, v] of sugSeen.ip) { const keep = v.filter(t => t > hour); if (keep.length) sugSeen.ip.set(k, keep); else sugSeen.ip.delete(k); }
  const mine = sugSeen.ip.get(ip) || [];
  if (mine.length >= IDEA_PER_IP_HOUR || sugSeen.all.length >= IDEA_ALL_HOUR) return false;
  mine.push(now); sugSeen.ip.set(ip, mine); sugSeen.all.push(now); return true;
}
function cleanSuggestion(b) {
  const problems = [], text = (v, max, one) => { let t = String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n?/g, '\n'); if (one) t = t.replace(/\s+/g, ' '); t = t.trim(); return t.length > max ? null : t; };
  const f = (key, max, one, need, say) => { const t = text(b[key], max, one); if (t === null) { problems.push(`${say} is too long (${max} characters at most).`); return ''; } if (need && t.length < need) problems.push(t.length ? `${say} is too short (${need} characters at least).` : `${say} is needed.`); return t; };
  const kind = b.kind === 'new' || b.kind === 'better' ? b.kind : '';
  if (!kind) problems.push('Choose whether this is a new term or an updated definition for an existing one.');
  const s = { kind, term: f('term', 150, true, 2, 'The term'), definition: f('definition', 4000, false, 10, 'The definition'), why: f('why', 2000, false, 0, 'Why'),
    sourceRef: f('sourceRef', 500, true, 0, 'The source or reference'), name: f('name', 120, true, 2, 'Your name'), email: f('email', 200, true, 0, 'Email'),
    organization: f('organization', 150, true, 2, 'Your organization') };
  if (!/^[^\s@]{1,64}@[^\s@]+\.[A-Za-z]{2,}$/.test(s.email)) problems.push('An email address we can reply to is needed.');
  const id = String(b.termId ?? '');
  if (kind === 'better' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) s.termId = id;   /* kept only when it's a real glossary ID */
  return { s, problems };
}
/* Who hears about a new suggestion (Perry, 2 Nov 2026: "routed to the group's facilitator, Kellie Stoll", not to him).
 * 1. The "notify" list in data/settings.json of the glossary-data repository ({"notify":[{"name","email"}]}), as MISMO
 *    Link does, so who is told changes without a deploy. Kellie Stoll today.
 * 2. If that is empty or missing: the glossary team, everyone with Edit or Admin on the glossary console who is not a
 *    platform administrator.
 * 3. If there is no one: the platform administrators, so a suggestion is never announced to nobody. */
const SUG_SETTINGS = 'data/settings.json';
async function suggestionNotifyList(proj) {
  const set = await readFile(proj.repo, proj.branch || 'main', SUG_SETTINGS);
  const listed = set.status === 200 && set.data && Array.isArray(set.data.notify)
    ? set.data.notify.filter(p => p && /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(String(p.email || ''))).map(p => [String(p.email).toLowerCase(), { name: String(p.name || '') }])
    : [];
  if (listed.length) return listed;
  const dir = await loadAccess();
  if (dir.error) return [];
  const live = Object.entries(dir.people).filter(([, x]) => !isExpired(x));
  const team = live.filter(([, x]) => x.platformAdmin !== true && ['admin', 'staff'].includes(normaliseRole((x.access || {}).glossary)));
  return team.length ? team : live.filter(([, x]) => x.platformAdmin === true);
}
async function suggestionSubmit(event, proj, headers) {
  if (headers['origin'] !== proj.origin && !fromListedSite(proj, '/suggestions/submit', headers['origin'])) return respond(403, { error: 'ORIGIN', message: 'This form only works from MISMO\u2019s own site.' });
  if (String(event.body || '').length > SUG_MAX_BYTES) return respond(413, { error: 'TOO_LARGE', message: 'That is more than the form takes. Shorten the longer answers and try again.' });
  const parsed = parseBody(event); if (parsed.error) return parsed.error;
  const b = parsed.body || {}, now = Date.now(), started = Number(b.startedAt);
  if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < IDEA_MIN_MS) return respond(200, { ok: true, reference: null });   /* a robot: as if accepted, kept nowhere */
  const ip = callerIp(event);
  const { s, problems } = cleanSuggestion(b);
  if (problems.length) return respond(400, { error: 'INVALID', problems });
  if (!sugAllowed(ip, now)) return respond(429, { error: 'TOO_MANY', message: 'A few suggestions have just been sent from here. Please try again in an hour, or email MISMO directly.' });
  const at = new Date(now).toISOString(); let ref = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', SUG_PATH, d => {
    d.docs = d.docs && typeof d.docs === 'object' ? d.docs : {};
    const n = Object.keys(d.docs).map(k => Number((k.match(/^SUG-(\d+)$/) || [])[1]) || 0).reduce((a, x) => Math.max(a, x), 0) + 1;
    ref = 'SUG-' + String(n).padStart(4, '0');
    d.docs[ref] = { id: ref, at, status: 'new', via: 'public form', ...s };
    return d;
  }, 'A new suggestion from the public glossary');
  if (w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your suggestion couldn\u2019t be saved just now. Please try again in a minute.' });
  const receipt = `Hello,\n\nThank you for suggesting a term for MISMO\u2019s Business Glossary. The glossary team reviews every suggestion.\n\nYour reference is ${ref}. Mention it if you write to MISMO about this suggestion.\n\nMISMO`;
  await sendMail({ kind: 'suggestion-receipt', to: s.email, subject: `Your suggestion for MISMO\u2019s Business Glossary (${ref})`, text: receipt, html: htmlOf(receipt) }).catch(e => console.warn('suggestion receipt:', e && e.message));
  const admins = await suggestionNotifyList(proj);   /* the glossary's facilitator, not the administrators (Perry, 2 Nov 2026) */
  const start = s.definition.length > 240 ? s.definition.slice(0, 240).replace(/\s+\S*$/, '') + '\u2026' : s.definition;
  for (const [email, x] of admins) {
    const t = `Hello ${x.name || email},\n\nA suggestion came in through the public glossary: ${s.term} (${s.kind === 'new' ? 'a new term' : 'an updated definition for an existing term'})\n\nFrom ${s.name}, ${s.organization} (${s.email})\n\n${start}\n\nIt's in the glossary console's Suggestions:\nhttps://resources.mismo.org/glossary/console/#open=suggestions`;
    await sendMail({ kind: 'suggestion-alert', to: email, subject: `New glossary suggestion (${ref}): ${s.term}`, text: t, html: htmlOf(t) }).catch(e => console.warn('suggestion alert:', e && e.message));
  }
  return respond(200, { ok: true, reference: ref, at });
}

async function attemptSignIn(email, password, origin) {
  const dir = await loadAccess();
  if (dir.error) return { error: dir.error };
  const person = personByEmail(dir.people, email);
  const ok = verifyPassword(password, person ? person.hash : DECOY_HASH);
  if (!person || isExpired(person)) return { response: unknownFailure(email) };
  const id = person.email.toLowerCase(), now = new Date().toISOString();
  const st = await readState();
  if (st.error) return { error: 'DIRECTORY_UNREADABLE' };
  const s = st.accounts[id] || {};
  if (s.lockedAt) return { response: lockedResponse() };
  if (!ok) {
    const failed = (s.failed || 0) + 1;
    if (failed >= MAX_FAILED) {
      await updateState(id, x => ({ ...x, failed, lastFailedAt: now, lockedAt: now }), `Locked ${id} after ${MAX_FAILED} incorrect passwords`);
      const link = await issueLink(person.email, 'reset', origin);
      if (!link.error) await mailPerson('locked', person.email, person.name, link.link);
      return { response: lockedResponse() };
    }
    await updateState(id, x => ({ ...x, failed, lastFailedAt: now }), `Incorrect password for ${id}`);
    return { response: failedResponse(MAX_FAILED - failed) };
  }
  /* The sign-in is recorded (relay request 9, at most once an hour) by the caller once it is complete: with two-step
   * sign-in (request 10) the right password alone no longer clears the count of wrong guesses. */
  return { found: person, id, state: s };
}

/* =====================================================================================
 * WORK REQUESTS: EACH PERSON'S OWN (relay request 8, 30 Sept 2026)
 *
 * Project hub-requests keeps two files through /data/{id}. The relay, not the page, decides
 * who sees what:
 *   requests  Administrators of Work Requests and platform administrators read and change
 *             every request. Everyone else reads only the requests they created
 *             (createdBy.email), and may only ADD new ones, recorded as theirs, with no
 *             decision on them: a submitted request is not edited by its requester.
 *   drafts    Always each person's own (by.email), administrators included.
 * The page saves the whole file it was shown, so for anyone who sees only part of it, the
 * relay merges: everyone else's entries are kept exactly as stored. A new request whose
 * number another person already holds gets the next free number, reported back in `ids`.
 * /file and /commit are refused for this project, so the files cannot be read or written
 * whole around these rules.
 * ===================================================================================== */
/* =====================================================================================
 * THE MMS: ADMIN-ONLY SETTINGS, DELETING WORK REQUESTS, AND EACH PERSON'S OWN EMAIL CHOICES
 * Relay request 11 (the MMS's Claude, 8 Nov 2026; Perry, 13 Nov 2026, before the MMS goes live on 20 Nov). Until now
 * the relay only knew View or Edit on project "mms"; who could change settings or delete was enforced only in the page,
 * so anyone with Edit, which includes every facilitator, could get round it from the browser. Now, for project mms:
 * - data/config.json: the documents config/people (People and Roles), config/notify (Notifications), config/process
 *   (Process) and config/digest (Daily Digest) change only for an MMS administrator. The page's other config documents
 *   (leaders, feed, digestLog, imauto), which it saves on its own as people work, stay open to Edit.
 * - data/tickets-<year>.json and tickets-other.json: taking a work request out (deleting it) only for an administrator.
 * - data/prefs.json: anyone else may change only their own document, prefs/<their email as the MMS files it>.
 * - POST /mms/commit can't write those files except for an administrator (the MMS itself never uses /commit).
 * An MMS administrator is Admin on the MMS in People & Access, or a platform administrator. Documents are compared with
 * their keys sorted, so a page writing the same content in another order isn't mistaken for a change. A save from a
 * stale copy gets 409 CONFLICT first, the answer GitHub would give, so the page re-reads and re-applies as it always
 * has rather than being refused for someone else's change. Refused: 403 MMS_ADMIN_ONLY or MMS_OWN_PREFS, nothing written.
 * ===================================================================================== */
const MMS_PROJECT = 'mms';
const MMS_ADMIN_DOCS = { 'config/people': 'People and Roles', 'config/notify': 'Notifications', 'config/process': 'Process', 'config/digest': 'the Daily Digest' };
const MMS_TICKETS = /^tickets-(\d{4}|other)$/;
const mmsGuarded = id => id === 'config' || id === 'prefs' || MMS_TICKETS.test(id);
const mmsGuardedPath = p => { const m = String(p).match(/^data\/([a-z0-9-]+)\.json$/); return !!m && mmsGuarded(m[1]); };
const mmsPrefKey = email => String(email || '').toLowerCase().replace(/[^a-z0-9_.-]/g, '_').slice(0, 80);   /* as the MMS files them */
const canonOf = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, key) => (o[key] = x[key], o), {}) : x);
async function mmsAdmin(who) { return who.role === 'admin' || (await isPlatformAdmin(lowerOf(who.email))).ok === true; }
async function mmsSaveCheck(id, body, who, repo, branch) {
  if (await mmsAdmin(who)) return null;
  const file = await readFile(repo, branch, `data/${id}.json`);
  if (file.status !== 200 && file.status !== 404) return respond(502, { error: 'GITHUB', status: file.status, message: file.message });
  if (file.corrupt) return respond(502, { error: 'CORRUPT', message: 'The committed data file is not valid JSON.' });
  if (file.status === 200 && (body.sha || null) !== file.sha) return respond(409, { error: 'CONFLICT' });
  const was = docsOf(file.status === 200 ? file.data : null), now = docsOf(body.content);
  if (id === 'config') {
    const k = Object.keys(MMS_ADMIN_DOCS).find(k => canonOf(was[k]) !== canonOf(now[k]));
    if (k) return respond(403, { error: 'MMS_ADMIN_ONLY', message: `Only MMS administrators can change ${MMS_ADMIN_DOCS[k]}.` });
  } else if (id === 'prefs') {
    const mine = 'prefs/' + mmsPrefKey(who.email);
    if ([...new Set([...Object.keys(was), ...Object.keys(now)])].some(k => k !== mine && canonOf(was[k]) !== canonOf(now[k])))
      return respond(403, { error: 'MMS_OWN_PREFS', message: 'You can change only your own email choices.' });
  } else if (Object.keys(was).some(k => k.startsWith('tickets/') && !Object.prototype.hasOwnProperty.call(now, k))) {
    return respond(403, { error: 'MMS_ADMIN_ONLY', message: 'Only MMS administrators can delete a work request.' });
  }
  return null;
}

/* =====================================================================================
 * THE CMS ACTIVITY LOG ONLY GROWS (relay request 13; Jonna, Nov 28, 2026; asked by the CMS on Nov 8)
 * data/db-activity.json in project cms is written from the browser, one entry added for each change. A save may add
 * entries; it may not change or remove one that is already there, for anyone (a platform administrator too: the log
 * is the record). The CMS only ever adds (activity.add, and My Approvals' logActivity), so nothing it does today is
 * refused. Entries are compared with their keys sorted. A save from a stale copy gets 409 CONFLICT first, the answer
 * GitHub would give, so the page re-reads and adds again as it always has. /cms/commit can't write the log.
 * Refused: 403 LOG_APPEND_ONLY, nothing written.
 * ===================================================================================== */
const CMS_PROJECT = 'cms', CMS_LOG = 'db-activity', CMS_LOG_PATH = 'data/db-activity.json';
async function cmsLogCheck(body, repo, branch) {
  const file = await readFile(repo, branch, CMS_LOG_PATH);
  if (file.status !== 200 && file.status !== 404) return respond(502, { error: 'GITHUB', status: file.status, message: file.message });
  if (file.corrupt) return respond(502, { error: 'CORRUPT', message: 'The committed data file is not valid JSON.' });
  if (file.status === 200 && (body.sha || null) !== file.sha) return respond(409, { error: 'CONFLICT' });
  const was = docsOf(file.status === 200 ? file.data : null), now = docsOf(body.content);
  const k = Object.keys(was).find(k => !Object.prototype.hasOwnProperty.call(now, k) || canonOf(was[k]) !== canonOf(now[k]));
  if (k) return respond(403, { error: 'LOG_APPEND_ONLY', id: k, message: 'The activity log only grows: an entry already in it can’t be changed or removed.' });
  return null;
}

/* =====================================================================================
 * WHO CHANGED WHAT, AND PUTTING A RECORD BACK (relay request 13; Jonna, Nov 28, 2026; asked by MISMO Media on Nov 8)
 * Every save through /data is already committed under the name of the person who saved it. These two read routes let
 * a page show that history and put an earlier version back:
 *   GET /{project}/history/<id>            the last 30 saves of data/<id>.json, newest first:
 *                                          { saves: [{ at: <commit sha>, when, by, message }] } (by = who saved)
 *   GET /{project}/history/<id>?at=<sha>   that file as it was after that save: { data, at }
 * Only for a project with "history": true in projects.json (MISMO Media: marketing-hq), and never for a members-only
 * file or a project whose files are each person's own. Anyone who can read the tool can read its history. Putting a
 * record back is an ordinary save through /data, so every save rule still applies to it.
 * ===================================================================================== */
const HISTORY_DEPTH = 30, COMMIT_SHA = /^[0-9a-f]{40}$/;
async function historyRoute(proj, id, event, repo, branch) {
  if (!proj.history) return respond(404, { error: 'NOT_FOUND' });
  if (!DASHBOARD_ID.test(id) || RESERVED_IDS.has(id)) return respond(400, { error: 'BAD_ID' });
  if (OWNED_FILES[proj.key] || (proj.membersOnly && Object.prototype.hasOwnProperty.call(proj.membersOnly, id)))
    return respond(403, { error: 'NOT_ALLOWED', message: 'That file’s history isn’t shown: it is read one person at a time.' });
  const path = `data/${id}.json`, at = String((event.queryStringParameters || {}).at || '');
  if (at) {
    if (!COMMIT_SHA.test(at)) return respond(400, { error: 'BAD_SHA' });
    const res = await github('GET', `/repos/${repo}/contents/${path}?ref=${at}`);
    if (res.status === 404 || res.status === 422) return respond(404, { error: 'NOT_FOUND' });
    if (res.status !== 200) return respond(502, { error: 'GITHUB', status: res.status });
    let content = res.json && res.json.content ? String(res.json.content) : null;
    if (!content && res.json && res.json.sha) {   /* over 1 MB: fetched as a blob */
      const blob = await github('GET', `/repos/${repo}/git/blobs/${res.json.sha}`);
      if (blob.status !== 200) return respond(502, { error: 'GITHUB', status: blob.status });
      content = String(blob.json.content || '');
    }
    try { return respond(200, { data: JSON.parse(decodeBase64Utf8(content.replace(/\s/g, ''))), at }); }
    catch { return respond(502, { error: 'CORRUPT', message: 'That version is not valid JSON.' }); }
  }
  const res = await github('GET', `/repos/${repo}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(branch)}&per_page=${HISTORY_DEPTH}`);
  if (res.status !== 200 || !Array.isArray(res.json)) return respond(502, { error: 'GITHUB', status: res.status });
  return respond(200, { saves: res.json.slice(0, HISTORY_DEPTH).map(c => ({ at: c.sha, when: c.commit && c.commit.author && c.commit.author.date || null,
    by: c.commit && c.commit.author && c.commit.author.name || null, message: c.commit && c.commit.message || '' })) });
}

/* =====================================================================================
 * SAVE AND EMAIL CHECKS FOR MEMBER 360, THE MEMBERSHIP DESK AND TEAM HQ (relay request 13; Jonna, Nov 28, 2026;
 * asked by Member 360 and Team HQ on Nov 8). Every rule uses the person from the sign-in, never a name the page sends.
 *
 * Member 360 (rules 1 and 3 were already in place: View can't save; savedBy and savedAt are stamped):
 *  2. Membership team accounts save in the Membership Desk, never in Member 360 (saves, commits and uploads). A
 *     membership team account has access to membership-desk, isn't in People & Access's Staff section and isn't a
 *     platform administrator.
 *  4. A new email batch in data/outbox.json only from someone on the senders list, settings/main › shared ›
 *     senderKeys in data/settings.json (a person's key is their email before the @).
 *  5. The relay sets queuedBy on every new batch to the signed-in person, "Name <email>", the way the page writes it.
 *  6. A batch's fromKey is the sender's own key. Not checked for internal notices (steps mention and health) or tests
 *     whose recipients are all @mismo.org or @mba.org, or for platform administrators, who send from colleagues'
 *     mailboxes by design (Send As).
 *  7. Only a platform administrator changes settings/main › shared.
 *  8. Ask Claude in Member 360 needs Edit, and has a daily limit per person (projects.json askPerDay, 60 by default;
 *     counted per running copy of the relay, like the hourly limit).
 * Team HQ (its admins are the see-all list on its expenses file in projects.json, today Jonna and Vanessa):
 *  T1. mail-<person>, act-done-<person> and outlook-done-<person> are read and saved by that person only (people.json
 *      gives each person's email). The Email and Outlook flows write to GitHub directly and aren't affected.
 *  T2. profiles.json: each person reads and saves only their own entry (filed under their sign-in email).
 *  T3. cal-<person>: everyone on Team HQ reads it; only the Outlook flows save it, so a save through the relay is refused.
 *  T4. An expense row of your own can be changed only until it's submitted.
 *  T5. receipts/<asset>-<name>: read only by those who can see the expense row it belongs to (its asset field).
 * 9. Every refusal is logged in that tool's data/relay-denied.json { docs: { <id>: { at, who, name, file, rule, what,
 *    enforced } } } (the last 500), which System Health reads through /data. Only the relay writes that file.
 * Mode, per project in projects.json, "checks": "log" (the default: nothing is refused and every would-be refusal is
 * logged; reads aren't filtered), "enforce" (refused with 403 or 429, and logged; reads filtered), or "off". The
 * roll-out: a week on "log", read the log on System Health, enforce the Membership Desk, then Member 360 and Team HQ;
 * setting "log" again turns it back.
 * ===================================================================================== */
const M360_PROJECT = 'member-360', DESK_PROJECT = 'membership-desk', TEAM_PROJECT = 'team-hq';
const CHECKED = new Set([M360_PROJECT, DESK_PROJECT, TEAM_PROJECT]);
const DENIED_ID = 'relay-denied', DENIED_PATH = 'data/relay-denied.json', DENIED_KEEP = 500;
const INSIDE = /@(mismo|mba)\.org$/i, TEAM_OWN = /^(mail|act-done|outlook-done)-([a-z0-9-]+)$/, TEAM_CAL = /^cal-[a-z0-9-]+$/;
const checksMode = proj => proj.checks || 'log';
const enforcing = proj => checksMode(proj) === 'enforce';
const keyOf = email => lowerOf(email).split('@')[0];
const stampOf = who => `${who.name || lowerOf(who.email)} <${lowerOf(who.email)}>`;
async function personOf(email) {
  const dir = await loadAccess(); if (dir.error) return null;
  return Object.entries(dir.people).find(([a]) => a.toLowerCase() === lowerOf(email))?.[1] || null;
}
async function logDenied(proj, who, file, rule, what, enforced) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const r = await updateRepoJson(proj.repo, proj.branch, DENIED_PATH, d => {
    const docs = { ...docsOf(d) };
    docs[id] = { at: new Date().toISOString(), who: lowerOf(who.email), name: who.name || '', file, rule: String(rule), what, enforced };
    const keys = Object.keys(docs); for (const k of keys.slice(0, Math.max(0, keys.length - DENIED_KEEP))) delete docs[k];
    return { docs };
  }, `Relay check ${rule} ${enforced ? 'refused' : 'would refuse (log only)'}: ${file} (${who.name || lowerOf(who.email)})`);
  if (r.error) console.warn('relay-denied:', r.error);
}
/* A rule broken: logged, and refused when the project enforces. Returns the refusal, or null to carry on. */
async function checkDeny(proj, who, file, rule, status, error, message) {
  const mode = checksMode(proj); if (mode === 'off') return null;
  await logDenied(proj, who, file, rule, message, mode === 'enforce');
  return mode === 'enforce' ? respond(status, { error, rule: String(rule), message }) : null;
}
async function membershipTeam(who) {
  const p = await personOf(who.email);
  return !!p && p.platformAdmin !== true && p.group !== 'staff' && !!normaliseRole((p.access || {})[DESK_PROJECT]);
}
const teamAdmins = proj => ((proj.membersOnly || {}).expenses || []);
const isTeamAdmin = (proj, who) => teamAdmins(proj).includes(lowerOf(who.email));
async function teamOwnerEmail(proj, personId) {
  const f = await readFile(proj.repo, proj.branch, 'data/people.json');
  const d = docsOf(f.status === 200 ? f.data : null)[personId];
  return d && d.email ? lowerOf(d.email) : null;
}

/* Saves through /data (and Team HQ's reads of its private files). Returns { refused } or { content } or {}. */
async function savesCheck(proj, id, method, body, who) {
  if (id === DENIED_ID) return method === 'GET' ? {} : { refused: respond(403, { error: 'RELAY_ONLY', message: 'Only the relay writes the refusal log.' }) };
  const file = `data/${id}.json`;
  if (proj.key === TEAM_PROJECT) {
    if (isTeamAdmin(proj, who)) return {};
    const own = id.match(TEAM_OWN);
    if (own) {
      const owner = await teamOwnerEmail(proj, own[2]);
      if (owner !== lowerOf(who.email)) {
        if (method === 'GET' && !enforcing(proj)) return {};   /* reads: refused only when enforcing, and not logged before */
        const r = await checkDeny(proj, who, file, 'T1', 403, 'OWNER_ONLY', 'That file is its owner’s only.'); return r ? { refused: r } : {};
      }
      return {};
    }
    if (TEAM_CAL.test(id) && method === 'PUT') {
      const r = await checkDeny(proj, who, file, 'T3', 403, 'FLOWS_ONLY', 'Calendars are saved by the Outlook flows only.'); return r ? { refused: r } : {};
    }
    if (id === 'profiles') {
      const me = lowerOf(who.email);
      if (method === 'GET') {
        if (!enforcing(proj)) return {};
        const f = await readFile(proj.repo, proj.branch, file);
        if (f.status !== 200 && f.status !== 404) return { refused: respond(502, { error: 'GITHUB', status: f.status }) };
        const docs = docsOf(f.status === 200 ? f.data : null);
        return { refused: respond(200, { data: { ...(f.data || {}), docs: docs[me] ? { [me]: docs[me] } : {} }, sha: f.sha || null, scope: 'own' }) };
      }
      const f = await readFile(proj.repo, proj.branch, file);
      if (f.status !== 200 && f.status !== 404) return { refused: respond(502, { error: 'GITHUB', status: f.status }) };
      const was = docsOf(f.status === 200 ? f.data : null), sent = docsOf(body && body.content);
      if (enforcing(proj)) {   /* the page sends only what it was given (its own entry): everyone else's stay as they are */
        if (Object.keys(sent).some(k => k !== me)) { const r = await checkDeny(proj, who, file, 'T2', 403, 'OWN_ENTRY_ONLY', 'You can change only your own board layout.'); if (r) return { refused: r }; }
        if (f.status === 200 && (body.sha || null) !== f.sha) return { refused: respond(409, { error: 'CONFLICT' }) };
        const docs = { ...was }; if (sent[me]) docs[me] = sent[me]; else delete docs[me];
        return { content: { ...body.content, docs } };
      }
      if ([...new Set([...Object.keys(was), ...Object.keys(sent)])].some(k => k !== me && canonOf(was[k]) !== canonOf(sent[k])))
        await checkDeny(proj, who, file, 'T2', 403, 'OWN_ENTRY_ONLY', 'You can change only your own board layout.');
      return {};
    }
    return {};
  }
  if (proj.key !== M360_PROJECT || method !== 'PUT') return {};
  if (await membershipTeam(who)) { const r = await checkDeny(proj, who, file, 2, 403, 'MEMBERSHIP_DESK_ONLY', 'Membership team accounts save in the Membership Desk, not Member 360.'); if (r) return { refused: r }; }
  if (id !== 'outbox' && id !== 'settings') return {};
  const cur = await readFile(proj.repo, proj.branch, file);
  if (cur.status !== 200 && cur.status !== 404) return { refused: respond(502, { error: 'GITHUB', status: cur.status, message: cur.message }) };
  if (cur.corrupt) return { refused: respond(502, { error: 'CORRUPT', message: 'The committed data file is not valid JSON.' }) };
  if (cur.status === 200 && (body.sha || null) !== cur.sha) return { refused: respond(409, { error: 'CONFLICT' }) };
  const was = docsOf(cur.status === 200 ? cur.data : null), now = docsOf(body.content);
  const admin = (await isPlatformAdmin(lowerOf(who.email))).ok === true;
  if (id === 'settings') {
    if (!admin && canonOf((was['settings/main'] || {}).shared) !== canonOf((now['settings/main'] || {}).shared)) {
      const r = await checkDeny(proj, who, file, 7, 403, 'ADMIN_ONLY', 'Only Jonna changes the Shared Rules.'); if (r) return { refused: r };
    }
    return {};
  }
  const fresh = Object.keys(now).filter(k => k.startsWith('outbox/') && !Object.prototype.hasOwnProperty.call(was, k));
  if (!fresh.length) return {};
  const set = await readFile(proj.repo, proj.branch, 'data/settings.json');
  const shared = (docsOf(set.status === 200 ? set.data : null)['settings/main'] || {}).shared || {};
  const senders = Array.isArray(shared.senderKeys) ? shared.senderKeys.map(lowerOf) : [];
  const mine = keyOf(who.email), stamp = stampOf(who);
  const content = JSON.parse(JSON.stringify(body.content)), docs = content.docs;
  for (const k of fresh) {
    const b = docs[k] && typeof docs[k] === 'object' ? docs[k] : {};
    const rec = Array.isArray(b.recipients) ? b.recipients : [];
    const inside = rec.length > 0 && rec.every(x => INSIDE.test(String((x && x.to) || '')));
    if (!(inside && (b.step === 'mention' || b.step === 'health' || b.test === true))) {
      if (!senders.includes(mine)) { const r = await checkDeny(proj, who, file, 4, 403, 'NOT_A_SENDER', 'Not set up to send from Member 360.'); if (r) return { refused: r }; }
      else if (!admin && lowerOf(b.fromKey) !== mine) { const r = await checkDeny(proj, who, file, 6, 403, 'NOT_YOUR_MAILBOX', 'An email batch goes out from your own mailbox.'); if (r) return { refused: r }; }
    }
    docs[k] = { ...b, queuedBy: stamp };
  }
  if (Array.isArray(content.list)) {
    const ids = new Set(fresh.map(k => k.split('/').pop()));
    content.list = content.list.map(x => x && ids.has(x.id) ? { ...x, queuedBy: stamp } : x);
  }
  return { content };
}

/* /commit can't be used to step around those checks. Returns a refusal, or null. */
async function commitCheck(proj, who, paths) {
  const norm = x => String(x || '').replace(/\\/g, '/').split('/').filter(seg => seg && seg !== '.').join('/');
  const ps = paths.map(norm);
  if (ps.includes(DENIED_PATH)) return respond(403, { error: 'RELAY_ONLY', message: 'Only the relay writes the refusal log.' });
  if (proj.key === M360_PROJECT) {
    if (await membershipTeam(who)) { const r = await checkDeny(proj, who, ps.join(', '), 2, 403, 'MEMBERSHIP_DESK_ONLY', 'Membership team accounts save in the Membership Desk, not Member 360.'); if (r) return r; }
    if (ps.includes('data/outbox.json')) { const r = await checkDeny(proj, who, 'data/outbox.json', 4, 403, 'DATA_ONLY', 'Email batches are queued through /data.'); if (r) return r; }
    if (ps.includes('data/settings.json')) { const r = await checkDeny(proj, who, 'data/settings.json', 7, 403, 'DATA_ONLY', 'Settings are saved through /data.'); if (r) return r; }
  }
  if (proj.key === TEAM_PROJECT && !isTeamAdmin(proj, who)) {
    const hit = ps.find(x => { const m = x.match(/^data\/([a-z0-9-]+)\.json$/); return m && (TEAM_OWN.test(m[1]) || TEAM_CAL.test(m[1]) || m[1] === 'profiles'); });
    if (hit) { const r = await checkDeny(proj, who, hit, 'T1', 403, 'DATA_ONLY', 'That file is saved through /data.'); if (r) return r; }
  }
  return null;
}

/* T4: your own expense rows, until submitted. Called from the members-only save. Returns a refusal, or null. */
async function teamExpenseCheck(proj, id, stored, sent, who) {
  if (proj.key !== TEAM_PROJECT || id !== 'expenses') return null;
  const me = lowerOf(who.email);
  for (const [k, old] of Object.entries(stored)) {
    if (!old || !old.submitted || !membersOf(old).includes(me)) continue;
    if (!Object.prototype.hasOwnProperty.call(sent, k) || canonOf(sent[k]) !== canonOf(old)) {
      const r = await checkDeny(proj, who, 'data/expenses.json', 'T4', 403, 'SUBMITTED', 'That expense has been submitted, so it can’t be changed here.');
      if (r) return r;
      break;
    }
  }
  return null;
}

/* T5: a receipt is read only by those who can see its expense row. Enforcing only. Returns a refusal, or null. */
async function teamReceiptCheck(proj, wanted, who) {
  if (proj.key !== TEAM_PROJECT || !enforcing(proj) || !/^receipts\//.test(wanted) || isTeamAdmin(proj, who)) return null;
  const asset = wanted.slice('receipts/'.length).split('-')[0], me = lowerOf(who.email);
  const f = await readFile(proj.repo, proj.branch, 'data/expenses.json');
  const rows = Object.values(docsOf(f.status === 200 ? f.data : null)).filter(r => r && r.asset === asset);
  if (rows.some(r => membersOf(r).includes(me))) return null;
  return checkDeny(proj, who, wanted, 'T5', 403, 'NOT_YOURS', 'That receipt belongs to someone else’s expense.');
}
/* rule 8: Ask Claude in Member 360 */
const askDay = new Map();
async function askCheck(proj, who) {
  if (proj.key !== M360_PROJECT) return null;
  if (who.role === 'view') { const r = await checkDeny(proj, who, '/ask', 8, 403, 'EDIT_ONLY', 'Asking Claude in Member 360 needs Edit access.'); if (r) return r; }
  const me = lowerOf(who.email), now = Date.now(), day = (askDay.get(me) || []).filter(t => now - t < 86_400_000);
  if (day.length >= proj.askPerDay) { const r = await checkDeny(proj, who, '/ask', 8, 429, 'DAILY_LIMIT', 'That’s today’s limit for asking Claude. It resets tomorrow.'); if (r) return r; }
  day.push(now); askDay.set(me, day);
  return null;
}

/* =====================================================================================
 * MISMO MEDIA'S PUBLIC FORMS, GUARDED (relay request 13; Jonna, Nov 28, 2026; asked by MISMO Media on Nov 8)
 * POST /marketing-hq/signups/submit, no sign-in: the subscribe, unsubscribe, request, Mic'd Up guest, Before You
 * Download and answer-feedback forms send here instead of straight to the "MISMO Matters Sign-Ups" flow, so the flow's
 * address comes out of the pages. The relay checks, then passes the form on unchanged to the flow
 * (MEDIA_SIGNUPS_FLOW_URL) with a header only the relay knows (x-mismo-relay: MEDIA_SIGNUPS_FLOW_KEY); the flow turns
 * away anything without it. Checks: from resources.mismo.org or a site in the project's formOrigins (www.mismo.org);
 * form one of the built-in forms (subscribe, mismo-matters-unsubscribe, media-request, micdup-guest,
 * work-product-download, ai-feedback, and since MBA Relay Request 16 webinar-signup, the webinar sign-up pop-up on
 * www.mismo.org: CN-399, CN-400, CN-406) or one the project adds in signupForms (projects.json; since Request 16 these
 * are added to the built-in ones, not in place of them, so a project list written before a form was built in still
 * takes it); the hidden field website empty and at least
 * 2 seconds on the page (startedAt), else answered as if accepted and passed on to no one; 20 an hour per address and
 * 600 an hour in all; 64 kB at most. Pictures keep their own flow ("MISMO Media - Request Files").
 * ===================================================================================== */
const SU_PROJECT = 'marketing-hq', SU_MAX_BYTES = 65_536, SU_MIN_MS = 2000, SU_PER_IP = 20, SU_ALL = 600;
const SU_FORMS = ['subscribe', 'mismo-matters-unsubscribe', 'media-request', 'micdup-guest', 'work-product-download', 'ai-feedback', 'webinar-signup'];
const suSeen = new Map(); let suAll = [];
async function signupsSubmit(event, proj, headers) {
  const origin = headers['origin'];
  if (origin !== proj.origin && !fromListedSite(proj, '/signups/submit', origin)) return respond(403, { error: 'ORIGIN', message: 'This form only works from MISMO’s own site.' });
  if (String(event.body || '').length > SU_MAX_BYTES) return respond(413, { error: 'TOO_LARGE' });
  const parsed = parseBody(event, SU_MAX_BYTES); if (parsed.error) return parsed.error;
  const b = parsed.body || {}, now = Date.now(), started = Number(b.startedAt);
  const forms = SU_FORMS.concat(proj.signupForms || []);
  if (typeof b.form !== 'string' || !forms.includes(b.form)) return respond(400, { error: 'FORM', message: 'That form isn’t one this takes.' });
  if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < SU_MIN_MS) return respond(200, { ok: true });   /* a robot: as if accepted, sent nowhere */
  const ip = callerIp(event);
  const mine = (suSeen.get(ip) || []).filter(t => now - t < 3_600_000); suAll = suAll.filter(t => now - t < 3_600_000);
  if (mine.length >= SU_PER_IP || suAll.length >= SU_ALL) return respond(429, { error: 'RATE_LIMITED', message: 'Too many just now. Please try again in a little while.' });
  mine.push(now); suSeen.set(ip, mine); suAll.push(now);
  const url = process.env.MEDIA_SIGNUPS_FLOW_URL, key = process.env.MEDIA_SIGNUPS_FLOW_KEY;
  if (!url || !key) return respond(503, { error: 'NOT_SET_UP', message: 'This form isn’t connected yet.' });
  const { website, startedAt, ...form } = b;
  let res;
  try { res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-mismo-relay': key }, body: JSON.stringify(form) }); }
  catch (e) { return respond(502, { error: 'NOT_SENT', message: 'That didn’t go through. Please try again in a minute.' }); }
  if (!res || res.status < 200 || res.status >= 300) return respond(502, { error: 'NOT_SENT', status: res && res.status, message: 'That didn’t go through. Please try again in a minute.' });
  return respond(200, { ok: true });
}

const OWNED_FILES = {
  'hub-requests': {
    requests: { owner: d => d && d.createdBy && d.createdBy.email, adminsSeeAll: true, addOnly: true, prefix: 'REQ-',
                decisionFields: ['wr', 'facilitator', 'assignedTo', 'potentialId', 'potentialName', 'decidedBy', 'decidedAt'] },
    drafts:   { owner: d => d && d.by && d.by.email, adminsSeeAll: false }
  }
};
const lowerOf = s => String(s || '').trim().toLowerCase();
/* Key order can change on a round trip through a browser; compare content, not text. */
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
async function seesAll(rule, who) {
  if (!rule.adminsSeeAll) return false;
  if (who.role === 'admin') return true;
  const pa = await isPlatformAdmin(who.email);
  return !pa.error;
}
function ownView(rule, docs, me) {
  const out = {};
  for (const [id, d] of Object.entries(docs || {})) if (lowerOf(rule.owner(d)) === me) out[id] = d;
  return out;
}
/* The merge for someone who sees only their own entries. Returns { docs, ids } or { error }.
 *   requests (addOnly): every stored request is kept exactly as stored, whatever was sent
 *     for it (a page may hold an older copy of one that has since been decided). Only entries
 *     that are new are taken, and each must be created as the person saving it.
 *   drafts: the person's own entries become what was sent (added, changed or removed);
 *     everyone else's are kept exactly as stored. */
function mergeOwn(rule, stored, sent, me) {
  const docs = { ...stored }, ids = {};
  const isMine = d => lowerOf(rule.owner(d)) === me;
  if (!rule.addOnly) for (const id of Object.keys(stored)) if (isMine(stored[id]) && !(id in sent)) delete docs[id];
  let n = 0;
  if (rule.prefix) for (const k of Object.keys(stored)) { const m = new RegExp('^' + rule.prefix + '(\\d+)$').exec(k); if (m) n = Math.max(n, +m[1]); }
  for (const [id, d] of Object.entries(sent)) {
    const existing = Object.prototype.hasOwnProperty.call(stored, id) ? stored[id] : undefined;
    if (existing !== undefined && isMine(existing)) {
      if (!rule.addOnly) { if (!isMine(d)) return { error: 'NOT_ALLOWED', message: 'Drafts stay with the person who started them.' }; docs[id] = d; }
      continue;                                                   // a submitted request stays as stored
    }
    if (existing !== undefined && canon(existing) === canon(d)) continue;   // someone else's, sent back unchanged
    if (!isMine(d)) return { error: 'NOT_ALLOWED', message: 'You can only add your own.' };
    let entry = d;
    if (rule.addOnly) {
      if (d.status && d.status !== 'new') return { error: 'NOT_ALLOWED', message: 'A new work request starts as new.' };
      entry = { ...d, status: 'new' };
      for (const f of rule.decisionFields || []) if (entry[f]) entry[f] = f === 'decidedBy' ? null : '';
    }
    let newId = id;
    if (existing !== undefined || newId in docs || !/^[A-Za-z0-9-]{1,40}$/.test(id)) {
      if (!rule.prefix) return { error: 'BAD_ID' };
      do { n++; newId = rule.prefix + String(n).padStart(4, '0'); } while (newId in docs);
      ids[id] = newId;
    }
    if (rule.prefix && entry.id && entry.id !== newId) entry = { ...entry, id: newId };
    docs[newId] = entry;
  }
  return { docs, ids };
}
async function ownedData(rule, method, id, event, who, repo, branch) {
  const filePath = `data/${id}.json`, me = lowerOf(who.email);
  const all = await seesAll(rule, who);
  if (method === 'GET') {
    const file = await readFile(repo, branch, filePath);
    if (file.status === 404) return respond(200, { data: null, sha: null });
    if (file.corrupt) return respond(502, { error: 'CORRUPT', message: 'The committed data file is not valid JSON.' });
    if (file.status !== 200) return respond(502, { error: 'GITHUB', status: file.status, message: file.message });
    const docs = (file.data && file.data.docs) || {};
    return respond(200, { data: { docs: all ? docs : ownView(rule, docs, me) }, sha: file.sha, scope: all ? 'all' : 'own' });
  }
  if (method !== 'PUT') return respond(405, { error: 'METHOD' });
  const { body, error } = parseBody(event);
  if (error) return error;
  if (!body || typeof body.content !== 'object' || body.content === null) return respond(400, { error: 'BAD_CONTENT' });
  const sent = (body.content.docs && typeof body.content.docs === 'object') ? body.content.docs : {};
  for (let tries = 0; tries < 4; tries++) {
    const file = await readFile(repo, branch, filePath);
    if (file.status !== 200 && file.status !== 404) return respond(502, { error: 'GITHUB', status: file.status });
    const stored = (file.data && file.data.docs) || {};
    /* Someone who sees everything saves as before, guarded by the version they read. */
    if (all && body.sha && file.sha && body.sha !== file.sha) return respond(409, { error: 'CONFLICT', message: 'Someone else saved first.' });
    const merged = all ? { docs: sent, ids: {} } : mergeOwn(rule, stored, sent, me);
    if (merged.error) return respond(403, { error: merged.error, message: merged.message });
    const payload = { docs: merged.docs, savedBy: who.name, savedAt: new Date().toISOString() };
    const { status, json } = await github('PUT', `/repos/${repo}/contents/${filePath}`, {
      message: `Update ${id} (saved by ${who.name})`, content: encodeBase64Utf8(payload), branch,
      sha: file.sha || undefined, author: authorFor(who.name)
    });
    if (status === 200 || status === 201) {
      return respond(200, { sha: json.content?.sha, savedBy: who.name, ids: merged.ids,
        data: { docs: all ? merged.docs : ownView(rule, merged.docs, me) } });
    }
    if (status !== 409 && status !== 422) return writeOutcome(status, json, true) || respond(502, { error: 'GITHUB', status });
    /* Someone saved in between: read again and merge again; their entries are kept. */
  }
  return respond(409, { error: 'CONFLICT', message: 'Too many saves at once. Try again.' });
}

/* =====================================================================================
 * THE SCHEDULER'S OUTSIDE GUESTS (relay request 10; Vanessa Rios, Oct 2026, sent as request 11)
 * Two routes with no sign-in, for respond.html: someone outside MISMO, sent a private link by a staff member,
 * marks which offered times work.
 *   POST /scheduler/poll/view   { r, g }                                        -> what that one guest needs to see
 *   POST /scheduler/poll/answer { r, g, yes[], maybe[], note, startedAt, website } -> saves their answer
 *   GET  /scheduler/poll/ready                                                  -> { ok: true }, so the staff page knows links work
 * r is the request id; g is "<guest id>.<code>". The code is 24 random characters made in the staff member's browser and kept
 * only in the PRIVATE scheduler-data repository (data/requests.json); it travels in the link's #fragment, never in an address
 * a server logs. A wrong code answers exactly as a missing request does (404 NOT_FOUND), so neither can be told apart.
 * view never returns another guest's name, email or answer, the MISMO attendees, the email that started the request, or the log.
 * answer only ever changes that one guest's own answer (and adds a line to the log); it cannot touch times, people or anything else.
 * Against misuse, as the ideas route: only from the project's own site (Origin required); a field people never see (filled means
 * a robot: answered as if accepted, kept nowhere); at least 2 seconds between the page opening and sending; per running copy,
 * 60 views and 10 answers an hour from one address and 300 answers an hour in all; 8 kB at most; every field checked.
 * The organizer is emailed (through the same Power Automate mail flow) when a guest answers. Nothing is ever emailed to a guest.
 * SWITCHED OFF until the scheduler entry in projects.json says "guestLinks": true (Perry, 30 Oct 2026); until then all three
 * answer 404 NOT_FOUND, as a relay without them does. Why: the staff page saves a whole request at a time and, after a
 * conflict, re-applies its own copy, so an answer that arrived since it last looked would be saved over. Turn the links on
 * only once the page keeps answers it hasn't seen.
 * ===================================================================================== */
const SCHED_PROJECT = 'scheduler', SCHED_PATH = 'data/requests.json';
const SCHED_VIEW_PER_IP = 60, SCHED_ANS_PER_IP = 10, SCHED_ANS_ALL = 300, SCHED_MIN_MS = 2000, SCHED_MAX_BYTES = 8_000;
const schedSeen = { view: new Map(), ans: new Map(), all: [] };
function schedAllowed(kind, ip, now) {
  const hour = now - 3_600_000, map = schedSeen[kind], cap = kind === 'view' ? SCHED_VIEW_PER_IP : SCHED_ANS_PER_IP;
  for (const [k, v] of map) { const keep = v.filter(t => t > hour); if (keep.length) map.set(k, keep); else map.delete(k); }
  if (kind === 'ans') { schedSeen.all = schedSeen.all.filter(t => t > hour); if (schedSeen.all.length >= SCHED_ANS_ALL) return false; }
  const mine = map.get(ip) || [];
  if (mine.length >= cap) return false;
  mine.push(now); map.set(ip, mine); if (kind === 'ans') schedSeen.all.push(now); return true;
}
const schedSame = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
/* the request and the guest a link names, or null; the code is compared in constant time */
function schedFind(file, r, g) {
  if (typeof r !== 'string' || !/^[a-z0-9]{6,24}$/.test(r) || typeof g !== 'string') return null;
  const m = /^([a-z0-9]{1,16})\.([A-Za-z0-9_-]{16,64})$/.exec(g); if (!m) return null;
  const req = file && file.docs && file.docs[r];
  if (!req || typeof req !== 'object' || !Array.isArray(req.guests)) return null;
  const guest = req.guests.find(x => x && x.id === m[1]);
  if (!guest || typeof guest.code !== 'string' || !schedSame(guest.code, m[2])) return null;
  return { req, guest };
}
function schedStatus(req) { return req.status === 'cancelled' ? 'cancelled' : req.status === 'booked' ? 'booked' : 'open'; }
const schedIp = event => callerIp(event);
function schedPre(event, proj, headers, kind) {
  if (headers['origin'] !== proj.origin) return { error: respond(403, { error: 'ORIGIN', message: 'This page only works from MISMO’s own site.' }) };
  if (String(event.body || '').length > SCHED_MAX_BYTES) return { error: respond(413, { error: 'TOO_LARGE' }) };
  const parsed = parseBody(event); if (parsed.error) return { error: parsed.error };
  if (!schedAllowed(kind, schedIp(event), Date.now())) return { error: respond(429, { error: 'TOO_MANY', message: 'Too many tries from here. Please wait a few minutes.' }) };
  return { body: parsed.body || {} };
}
async function schedView(event, proj, headers) {
  const pre = schedPre(event, proj, headers, 'view'); if (pre.error) return pre.error;
  const file = await readFile(proj.repo, proj.branch || 'main', SCHED_PATH);
  if (file.status !== 200 && file.status !== 404) return respond(502, { error: 'UNREADABLE', message: 'Your times couldn’t be loaded just now.' });
  const hit = schedFind(file.data, pre.body.r, pre.body.g);
  if (!hit) return respond(404, { error: 'NOT_FOUND' });
  const { req, guest } = hit, status = schedStatus(req), now = Date.now();
  const slots = (Array.isArray(req.slots) ? req.slots : []).filter(s => s && typeof s.id === 'string' && Number.isFinite(s.s) && Number.isFinite(s.e))
    .filter(s => status !== 'open' || s.e > now).map(s => ({ id: s.id, s: s.s, e: s.e }));
  const chosen = status === 'booked' ? slots.find(s => s.id === req.chosen) || null : null;
  const a = guest.answer && typeof guest.answer === 'object' ? guest.answer : null;
  return respond(200, {
    status, title: String(req.title || 'Meeting'), purpose: String(req.purpose || ''), organizer: String(req.ownerName || ''), organizerEmail: String(req.owner || ''),
    duration: Number(req.duration) || 30, where: String(req.where || ''), guest: String(guest.name || ''),
    slots: status === 'open' ? slots : [], chosen,
    answer: a ? { yes: Array.isArray(a.yes) ? a.yes : [], maybe: Array.isArray(a.maybe) ? a.maybe : [], note: String(a.note || ''), at: a.at || null } : null
  });
}
async function schedAnswer(event, proj, headers) {
  const pre = schedPre(event, proj, headers, 'ans'); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now(), started = Number(b.startedAt);
  if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < SCHED_MIN_MS) return respond(200, { ok: true });   /* a robot: as if accepted, kept nowhere */
  const ids = v => Array.isArray(v) ? [...new Set(v.filter(x => typeof x === 'string' && /^[a-z0-9]{1,16}$/.test(x)))].slice(0, 60) : [];
  const yes = ids(b.yes), maybe = ids(b.maybe).filter(x => !yes.includes(x));
  let note = String(b.note ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n?/g, '\n').trim();
  if (note.length > 1000) return respond(400, { error: 'INVALID', problems: ['The note is too long (1,000 characters at most).'] });
  let found = null, refused = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', SCHED_PATH, d => {
    const hit = schedFind(d, b.r, b.g);
    if (!hit) { refused = respond(404, { error: 'NOT_FOUND' }); throw new Error('stop'); }
    const st = schedStatus(hit.req);   /* CLOSED either way, which the live guest page knows; status and message say which */
    if (st !== 'open') { refused = respond(409, { error: 'CLOSED', status: st, message: st === 'cancelled' ? 'This meeting is no longer being scheduled, so nothing more is needed from you.' : 'This meeting is already booked.' }); throw new Error('stop'); }
    const known = new Set((hit.req.slots || []).map(s => s && s.id));
    const at = new Date(now).toISOString();
    hit.guest.answer = { yes: yes.filter(x => known.has(x)), maybe: maybe.filter(x => known.has(x)), note, at: now, via: 'link' };
    if (!hit.guest.sentAt) hit.guest.sentAt = now;
    hit.req.log = (Array.isArray(hit.req.log) ? hit.req.log : []).concat({ at: now, by: String(hit.guest.name || hit.guest.email || 'A guest'), what: 'Answered through their link' }).slice(-80);
    hit.req.updatedAt = now; hit.req.updatedBy = String(hit.guest.name || 'A guest');
    found = { req: JSON.parse(JSON.stringify(hit.req)), guest: JSON.parse(JSON.stringify(hit.guest)), at };
    return d;
  }, 'A guest answered through their Scheduler link').catch(e => { if (e && e.rateLimited) throw e; return refused ? { refused: true } : { error: 'THROWN' }; });
  if (refused) return refused;
  if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your answers couldn’t be saved just now. Please try again in a minute.' });
  /* the organizer hears about it; a failed email can't undo the save, so it is only logged */
  const { req, guest } = found, total = (req.slots || []).length, y = guest.answer.yes.length, mb = guest.answer.maybe.length;
  const waiting = (req.guests || []).filter(x => x && !x.answer).map(x => x.name || x.email);
  if (typeof req.owner === 'string' && /@/.test(req.owner)) {
    const t = `Hello ${String(req.ownerName || '').split(' ')[0] || 'there'},\n\n${guest.name || guest.email}${guest.org ? ' (' + guest.org + ')' : ''} marked the times for “${req.title}”: ${y} of ${total} work${mb ? ', ' + mb + ' maybe' : ''}.` +
      (guest.answer.note ? `\n\nTheir note: “${guest.answer.note}”` : '') +
      (waiting.length ? `\n\nStill waiting on: ${waiting.join(', ')}.` : '\n\nEveryone has answered. Time to pick the time and book it.') +
      `\n\nSee everyone’s answers in the Scheduler:\nhttps://resources.mismo.org/scheduler/#r=${b.r}`;
    await sendMail({ kind: 'scheduler-answer', to: req.owner, subject: `${guest.name || 'A guest'} answered: ${req.title}`, text: t, html: htmlOf(t) }).catch(e => console.warn('scheduler mail:', e && e.message));
  }
  return respond(200, { ok: true });
}


/* =====================================================================================
 * HUDDLE: DOODLE-STYLE GROUP POLLS (relay request 12; Jonna Critchley, Nov 2026)
 * MISMO's own replacement for Doodle, for facilitators and staff (resources.mismo.org/huddle/). The organizer
 * offers some times and sends the poll from their own Outlook; people mark which times work; the organizer picks one
 * and sends their own calendar invite. Nothing reads anyone's calendar, and nothing is ever emailed to a respondent.
 *
 * Three routes with no sign-in, for poll.html:
 *   GET  /huddle/group-poll/ready                                   -> { ok: true }, so the staff page knows links work
 *   POST /huddle/group-poll/view   { p, k?, i?, v? }                -> what a respondent needs to see
 *   POST /huddle/group-poll/answer { p, k?, i?, v?, name, email, answers, comment, startedAt, website }
 * and one behind the sign-in, for the staff page:
 *   GET  /huddle/group-poll/votes                                   -> the answers to the caller's own polls
 *
 * p is the poll id. A respondent gets in with ONE of:
 *   k  the poll's shared link code (anyone the organizer sent the shared link to; like Doodle's link),
 *   i  "<invitee id>.<code>", a personal link the organizer made for one named person,
 *   v  "<voter id>.<code>", handed back by /answer so the same person can change their answers later.
 * Every code is random, at least 16 characters, kept only in the PRIVATE data repository (a voter's code only as a
 * sha-256 hash), compared in constant time, and travels in the link's #fragment, never in an address a server logs.
 * A wrong code answers exactly as a missing poll does (404 NOT_FOUND).
 *
 * Where things live (the data repository named by the project):
 *   data/polls.json  {docs:{<id>:{...}}}   the polls, members-only (see MEMBERS-ONLY FILES): written by the staff page.
 *                                          Read here, never written here.
 *   votes/votes.json {docs:{<poll id>:{voters:{<voter id>:{...}}}}}   the answers. Written ONLY by /answer. Outside
 *                                          the project's writable and readable folders, so no page can read or write it
 *                                          except through these routes; the staff page reads it through /votes.
 * Keeping answers in their own file means a save from the staff page can never land on an answer it hasn't seen
 * (the reason the Scheduler's links shipped switched off).
 *
 * view never returns an email address, a code, the invitee list, the log or anything the organizer keeps for
 * themselves. In a hidden poll it returns no one else's name or answer at all, only which times are full.
 * answer only ever adds or changes that one respondent's own answer.
 * Against misuse, as the Scheduler's routes: only from the project's own site (Origin required); a field people never
 * see (filled means a robot: answered as if accepted, kept nowhere); at least 2 seconds between the page opening and
 * sending; per running copy, 120 views and 20 answers an hour from one address and 400 answers an hour in all;
 * 16 kB at most; every field checked.
 * The organizer is emailed (the same Power Automate mail flow) when someone answers, unless they turned that off.
 * SWITCHED OFF until the huddle entry in projects.json says "groupPolls": true; until then every route here
 * answers 404 NOT_FOUND, exactly as a relay without them does.
 * ===================================================================================== */
const GP_PROJECT = 'huddle', GP_POLLS = 'data/polls.json', GP_VOTES = 'votes/votes.json';
const GP_SITE = 'https://resources.mismo.org/huddle/';
const GP_VIEW_PER_IP = 120, GP_ANS_PER_IP = 20, GP_ANS_ALL = 400, GP_MIN_MS = 2000, GP_MAX_BYTES = 16_000;
const gpSeen = { view: new Map(), ans: new Map(), all: [] };
function gpAllowed(kind, ip, now) {
  const hour = now - 3_600_000, map = gpSeen[kind], cap = kind === 'view' ? GP_VIEW_PER_IP : GP_ANS_PER_IP;
  for (const [k, v] of map) { const keep = v.filter(t => t > hour); if (keep.length) map.set(k, keep); else map.delete(k); }
  if (kind === 'ans') { gpSeen.all = gpSeen.all.filter(t => t > hour); if (gpSeen.all.length >= GP_ANS_ALL) return false; }
  const mine = map.get(ip) || [];
  if (mine.length >= cap) return false;
  mine.push(now); map.set(ip, mine); if (kind === 'ans') gpSeen.all.push(now); return true;
}
export function __resetGroupPollLimits() { gpSeen.view.clear(); gpSeen.ans.clear(); gpSeen.all = []; }
const gpSame = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
const gpHash = s => createHash('sha256').update('huddle:' + String(s)).digest('hex');
const GP_CODE = /^[A-Za-z0-9_-]{16,64}$/, GP_PAIR = /^([a-z0-9]{1,16})\.([A-Za-z0-9_-]{16,64})$/;
const gpStr = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n?/g, '\n').trim().slice(0, max);
/* the poll's status as a respondent sees it: a passed deadline closes it */
function gpStatus(poll, now) {
  if (poll.archived) return 'gone';
  if (poll.status === 'scheduled') return 'scheduled';
  if (poll.status === 'closed') return 'closed';
  const dl = Number(poll.settings && poll.settings.deadline);
  if (Number.isFinite(dl) && dl > 0 && now > dl) return 'closed';
  return 'open';
}
/* which poll and which person a request names, or null. votes is the votes file (may be null for /view before reading). */
function gpFind(pollsFile, votesFile, b) {
  if (typeof b.p !== 'string' || !/^[a-z0-9]{6,24}$/.test(b.p)) return null;
  const poll = pollsFile && pollsFile.docs && pollsFile.docs[b.p];
  if (!poll || typeof poll !== 'object' || poll.archived) return null;
  const voters = (votesFile && votesFile.docs && votesFile.docs[b.p] && votesFile.docs[b.p].voters) || {};
  let voterId = null, inviteeId = null, ok = false;
  if (typeof b.v === 'string') {
    const m = GP_PAIR.exec(b.v); const vt = m && voters[m[1]];
    if (vt && typeof vt.codeHash === 'string' && gpSame(vt.codeHash, gpHash(m[2]))) { voterId = m[1]; ok = true; }
  }
  if (typeof b.i === 'string') {
    const m = GP_PAIR.exec(b.i); const inv = m && Array.isArray(poll.invitees) && poll.invitees.find(x => x && x.id === m[1] && !x.removed);
    if (inv && typeof inv.code === 'string' && gpSame(inv.code, m[2])) {
      inviteeId = inv.id; ok = true;
      if (!voterId) { const mine = Object.entries(voters).find(([, x]) => x && x.invitee === inv.id); if (mine) voterId = mine[0]; }
    }
  }
  if (!ok && typeof b.k === 'string' && GP_CODE.test(b.k) && typeof poll.code === 'string' && gpSame(poll.code, b.k)) ok = true;
  if (!ok) return null;
  return { poll, voters, voterId, inviteeId };
}
const gpIp = event => callerIp(event);
function gpPre(event, proj, headers, kind) {
  if (headers['origin'] !== proj.origin) return { error: respond(403, { error: 'ORIGIN', message: 'This page only works from MISMO’s own site.' }) };
  if (String(event.body || '').length > GP_MAX_BYTES) return { error: respond(413, { error: 'TOO_LARGE' }) };
  const parsed = parseBody(event); if (parsed.error) return { error: parsed.error };
  if (!gpAllowed(kind, gpIp(event), Date.now())) return { error: respond(429, { error: 'TOO_MANY', message: 'Too many tries from here. Please wait a few minutes.' }) };
  return { body: parsed.body || {} };
}
function gpOptions(poll) {
  return (Array.isArray(poll.options) ? poll.options : []).filter(o => o && typeof o.id === 'string' && /^[a-z0-9]{1,16}$/.test(o.id))
    .filter(o => (Number.isFinite(o.s) && Number.isFinite(o.e)) || (typeof o.d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.d)))
    .map(o => o.d ? { id: o.id, d: o.d } : { id: o.id, s: o.s, e: o.e });
}
/* everyone who has answered, as the organizer sees them: link answers plus any the organizer typed in, less the removed */
function gpEveryone(poll, voters) {
  const gone = new Set(Array.isArray(poll.hiddenVoters) ? poll.hiddenVoters : []);
  const out = [];
  for (const [id, x] of Object.entries(voters || {})) if (x && !gone.has(id)) out.push({ id, ...x });
  const manual = poll.manual && typeof poll.manual === 'object' ? poll.manual : {};
  for (const [id, x] of Object.entries(manual)) if (x && !gone.has(id)) out.push({ id, ...x, manual: true });
  return out;
}
const gpYes = (x, id, maybeCounts) => x && x.answers && (x.answers[id] === 'y' || (maybeCounts && x.answers[id] === 'm'));
function gpFull(poll, everyone, exceptId) {
  const limit = Number(poll.settings && poll.settings.limit);
  if (!Number.isFinite(limit) || limit < 1) return [];
  return gpOptions(poll).filter(o => everyone.filter(x => x.id !== exceptId && gpYes(x, o.id, true)).length >= limit).map(o => o.id);
}
async function gpRead(proj) {
  const [pf, vf] = await Promise.all([readFile(proj.repo, proj.branch || 'main', GP_POLLS), readFile(proj.repo, proj.branch || 'main', GP_VOTES)]);
  if ((pf.status !== 200 && pf.status !== 404) || (vf.status !== 200 && vf.status !== 404)) return { error: true };
  return { polls: pf.data, votes: vf.data };
}
async function gpView(event, proj, headers) {
  const pre = gpPre(event, proj, headers, 'view'); if (pre.error) return pre.error;
  const f = await gpRead(proj); if (f.error) return respond(502, { error: 'UNREADABLE', message: 'This poll couldn’t be loaded just now.' });
  const hit = gpFind(f.polls, f.votes, pre.body);
  if (!hit) return respond(404, { error: 'NOT_FOUND' });
  const { poll, voters, voterId, inviteeId } = hit, now = Date.now(), status = gpStatus(poll, now), s = poll.settings || {};
  const everyone = gpEveryone(poll, voters);
  const options = gpOptions(poll);
  const mine = voterId && voters[voterId] ? voters[voterId] : null;
  const inv = inviteeId ? poll.invitees.find(x => x.id === inviteeId) : null;
  return respond(200, {
    status, title: gpStr(poll.title, 200) || 'Meeting', about: gpStr(poll.about, 3000), where: gpStr(poll.where, 300),
    duration: Number(poll.duration) || 30, tz: gpStr(poll.tz, 60) || 'America/New_York',
    organizer: gpStr(poll.ownerName, 120), organizerEmail: gpStr(poll.owner, 200),
    settings: { ifNeedBe: s.ifNeedBe !== false, hidden: s.hidden === true, oneVote: s.oneVote === true, limit: Number(s.limit) > 0 ? Number(s.limit) : 0,
      askEmail: s.askEmail === 'off' ? 'off' : s.askEmail === 'optional' ? 'optional' : 'required', comments: s.comments !== false, deadline: Number(s.deadline) > 0 ? Number(s.deadline) : null },
    options, chosen: status === 'scheduled' ? options.find(o => o.id === poll.chosen) || null : null,
    /* other people: names and answers only, never emails; none at all in a hidden poll */
    people: s.hidden === true ? [] : everyone.filter(x => x.id !== voterId).map(x => ({ name: gpStr(x.name, 80), answers: x.answers || {}, comment: s.comments !== false ? gpStr(x.comment, 1000) : '' })),
    count: everyone.length,
    full: gpFull(poll, everyone, voterId),
    me: mine ? { name: gpStr(mine.name, 80), email: gpStr(mine.email, 200), answers: mine.answers || {}, comment: gpStr(mine.comment, 1000), at: mine.at || null }
      : inv ? { name: gpStr(inv.name, 80), email: gpStr(inv.email, 200), answers: null, comment: '', at: null } : null
  });
}
async function gpAnswer(event, proj, headers) {
  const pre = gpPre(event, proj, headers, 'ans'); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now(), started = Number(b.startedAt);
  if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < GP_MIN_MS) return respond(200, { ok: true });   /* a robot: as if accepted, kept nowhere */
  const name = gpStr(b.name, 80), email = gpStr(b.email, 200).toLowerCase(), comment = gpStr(b.comment, 1000);
  const problems = [];
  if (!name) problems.push('Please add your name.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) problems.push('That email address doesn’t look right.');
  if (String(b.comment ?? '').length > 1000) problems.push('The comment is too long (1,000 characters at most).');
  const raw = b.answers && typeof b.answers === 'object' && !Array.isArray(b.answers) ? b.answers : {};
  if (problems.length) return respond(400, { error: 'INVALID', problems });
  /* read the poll first, outside the write, so most refusals cost no write at all */
  const f = await gpRead(proj); if (f.error) return respond(502, { error: 'NOT_SAVED', message: 'Your answers couldn’t be saved just now. Please try again in a minute.' });
  const first = gpFind(f.polls, f.votes, b);
  if (!first) return respond(404, { error: 'NOT_FOUND' });
  const poll = first.poll, s = poll.settings || {}, st = gpStatus(poll, now);
  if (st !== 'open') return respond(409, { error: 'CLOSED', status: st, message: st === 'scheduled' ? 'A time has already been chosen for this meeting.' : 'This poll is closed.' });
  if (s.askEmail !== 'off' && s.askEmail !== 'optional' && !email) return respond(400, { error: 'INVALID', problems: ['Please add your email address.'] });
  const known = new Set(gpOptions(poll).map(o => o.id)), answers = {};
  for (const [id, a] of Object.entries(raw)) {
    if (!known.has(id)) continue;
    if (a === 'y' || a === 'n' || (a === 'm' && s.ifNeedBe !== false)) answers[id] = a;
  }
  if (s.oneVote === true && Object.values(answers).filter(a => a === 'y' || a === 'm').length > 1) return respond(400, { error: 'INVALID', problems: ['This poll takes one choice only.'] });
  if (!Object.values(answers).length) return respond(400, { error: 'INVALID', problems: ['Mark at least one time.'] });
  let result = null, refused = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', GP_VOTES, d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    const hit = gpFind(f.polls, d, b);                 /* the voter is looked up again in the copy being written */
    if (!hit) { refused = respond(404, { error: 'NOT_FOUND' }); throw new Error('stop'); }
    const doc = d.docs[b.p] = d.docs[b.p] && typeof d.docs[b.p] === 'object' ? d.docs[b.p] : {};
    doc.voters = doc.voters && typeof doc.voters === 'object' ? doc.voters : {};
    const everyone = gpEveryone(poll, doc.voters);
    const full = new Set(gpFull(poll, everyone, hit.voterId));
    const over = Object.entries(answers).filter(([id, a]) => (a === 'y' || a === 'm') && full.has(id)).map(([id]) => id);
    if (over.length) { refused = respond(409, { error: 'FULL', options: over, message: 'Someone just took the last place at that time. Pick another.' }); throw new Error('stop'); }
    let id = hit.voterId, code = null, isNew = false;
    if (!id) {
      do { id = randomBytes(6).toString('hex').slice(0, 10); } while (doc.voters[id] || (poll.manual && poll.manual[id]));
      code = randomBytes(18).toString('base64url'); isNew = true;
    }
    const prev = doc.voters[id] || {};
    doc.voters[id] = { name, email, answers, comment: s.comments === false ? '' : comment, at: now, created: prev.created || now,
      invitee: hit.inviteeId || prev.invitee || null, codeHash: code ? gpHash(code) : prev.codeHash };
    doc.updatedAt = now;
    result = { id, code, isNew, everyone: gpEveryone(poll, doc.voters) };
    return d;
  }, `Someone answered a Huddle poll (${b.p})`).catch(() => (refused ? { refused: true } : { error: 'THROWN' }));
  if (refused) return refused;
  if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your answers couldn’t be saved just now. Please try again in a minute.' });
  /* the organizer hears about it, unless they said not to; a failed email can't undo the save, so it is only logged */
  if (s.notify !== false && typeof poll.owner === 'string' && /@/.test(poll.owner)) {
    const opts = gpOptions(poll), yes = Object.values(answers).filter(a => a === 'y').length, mb = Object.values(answers).filter(a => a === 'm').length;
    const answeredInv = new Set(result.everyone.map(x => x.invitee).filter(Boolean));
    const waiting = (Array.isArray(poll.invitees) ? poll.invitees : []).filter(x => x && !x.removed && !answeredInv.has(x.id)).map(x => x.name || x.email);
    const t = `Hello ${String(poll.ownerName || '').split(' ')[0] || 'there'},\n\n${name}${result.isNew ? ' answered' : ' changed their answers to'} your poll “${poll.title}”: ${yes} of ${opts.length} work${mb ? ', ' + mb + ' if need be' : ''}.` +
      (comment && s.comments !== false ? `\n\nTheir comment: “${comment}”` : '') +
      `\n\n${result.everyone.length} ${result.everyone.length === 1 ? 'person has' : 'people have'} answered so far.` +
      (waiting.length ? ` Still waiting on: ${waiting.join(', ')}.` : '') +
      `\n\nSee everyone’s answers in Huddle:\n${GP_SITE}#p=${b.p}`;
    await sendMail({ kind: 'huddle-answer', to: poll.owner, subject: `${name} answered: ${poll.title}`, text: t, html: htmlOf(t) }).catch(e => console.warn('huddle mail:', e && e.message));
  }
  return respond(200, { ok: true, v: result.code ? `${result.id}.${result.code}` : null });
}
/* GET /huddle/group-poll/votes, signed in: the answers to every poll the caller is a member of (everything, for
 * someone on the polls file's see-all list). Never the codes. View as sees none, as members-only files. */
async function gpVotes(proj, who) {
  const me = lowerOf(who.email), all = ((proj.membersOnly || {}).polls || []).includes(me);
  if (who.viewAs) return respond(200, { docs: {}, hidden: true });
  const f = await gpRead(proj); if (f.error) return respond(502, { error: 'UNREADABLE' });
  const polls = docsOf(f.polls), votes = docsOf(f.votes), out = {};
  for (const [id, p] of Object.entries(polls)) {
    if (!all && !membersOf(p).includes(me)) continue;
    const v = votes[id] && votes[id].voters ? votes[id].voters : {};
    out[id] = { voters: Object.fromEntries(Object.entries(v).map(([k, x]) => { const { codeHash, ...rest } = x || {}; return [k, rest]; })), updatedAt: (votes[id] && votes[id].updatedAt) || null };
  }
  return respond(200, { docs: out });
}

/* =====================================================================================
 * MYMISMO: SUMMIT ATTENDEES (relay request 13; Jonna Critchley, Nov 2026)
 * MyMISMO (resources.mismo.org/mymismo/) is MISMO's own app, replacing the MBA Events app at MISMO's summits.
 * Its agenda, speakers and sponsors are public files. This adds what needs to know who someone is: a summit's
 * registered attendees sign in with their registration email and a one-time code, choose whether to be listed in
 * the attendee directory, see the others who chose to be listed, and message them in the app.
 *
 * Who may sign in: only the people on the attendee list Summit HQ publishes (the project's attendeeFeed, in Summit
 * HQ's PRIVATE data repository): { updated, summits: { <summit id>: { name, first, last,
 *   people: [{ e (email, lower case), first, last, company, title }] } } }.
 * Nobody else gets a code, and the answer never says whether an address is registered.
 *
 * Routes, none behind the staff sign-in (an attendee has no MISMO Resources account):
 *   GET  /mymismo/att/ready                           -> { ok, summits: [{ id, name }] } (the summits sign-in is open for)
 *   POST /mymismo/att/code    { email, summit, startedAt, website }   -> { ok: true } always (a code is emailed if listed)
 *   POST /mymismo/att/verify  { email, summit, code }   -> { token, me, expiresAt }
 * and, with that token (Authorization: Bearer):
 *   GET  /mymismo/att/me                              -> { me }
 *   PUT  /mymismo/att/profile { listed, title, company, about, linkedin }   -> { me }   (only the caller's own entry)
 *   GET  /mymismo/att/directory                       -> { people: [...] }   listed attendees only, never an email
 *   GET  /mymismo/att/messages                        -> { threads: [...] }  only the caller's own conversations
 *   POST /mymismo/att/message { to, text }            -> { ok, thread }
 *   POST /mymismo/att/block   { id, on }              -> { me }   a blocked person can no longer message the caller
 *
 * An attendee token is signed with a key derived from AUTH_SECRET for this purpose only, so it can never pass the staff
 * sign-in (authenticate), and a staff token can never pass here. It names the attendee's id and summit, and lasts until
 * three days after the summit's last day (45 days at most).
 *
 * Where things live (the project's own PRIVATE data repository, outside its writable and readable folders, so no page
 * can read or write them except through these routes):
 *   att/codes.json               { docs: { <attendee id>: { h (sha-256 of the code), exp, tries, sent: [times] } } }
 *   att/<summit>/people.json     { docs: { <attendee id>: { name, title, company, about, linkedin, listed, blocked, joined, at } } }
 *   att/<summit>/messages.json   { docs: { <thread id>: { p: [id, id], m: [{ f, t, at }], at } } }
 * An attendee id is the first 16 hex characters of sha-256("mymismo:<summit>:<email>"): no email is stored in
 * people.json or messages.json, and none is ever returned except the caller's own.
 *
 * Against misuse, as the other public routes: Origin must be the project's site; a hidden field and a 3-second minimum
 * on /code; per running copy, codes: 5 an hour from one address, 3 an hour to one email, 300 an hour in all; verify: 20
 * an hour from one address, and a code is spent after 5 wrong tries; messages: 60 an hour from one attendee, 1,000
 * characters each, and only to someone listed or already in a conversation with the sender who hasn't blocked them;
 * profile saves: 30 an hour; reads: 900 an hour each (the app checks for messages about once a minute while open).
 * The only email sent is the sign-in code, to the person who asked for it (kind mymismo-code, through the same Power
 * Automate mail flow). Nothing else is ever emailed.
 * SWITCHED OFF until the mymismo entry in projects.json says "attendees": true; until then every route here answers
 * 404 NOT_FOUND, exactly as a relay without them does.
 * ===================================================================================== */
const MM_PROJECT = 'mymismo', MM_CODES = 'att/codes.json';
const MM_SUMMIT = /^[a-z0-9][a-z0-9-]{0,30}$/, MM_ID = /^[0-9a-f]{16}$/;
const MM_CODE_TTL_MS = 15 * 60_000, MM_CODE_TRIES = 5, MM_MIN_MS = 3000, MM_MAX_BYTES = 16_000;
/* Per address limits are high because a whole hotel's Wi-Fi reaches the relay from one address (Jonna's load test, Nov 27,
 * 2026); each email address still gets only 3 codes an hour, and codeAll stays under what one Outlook mailbox sends
 * (30 a minute, 1,800 an hour). */
const MM_LIMITS = { code: 600, codeEmail: 3, codeAll: 1500, verify: 1500, msg: 60, profile: 30, read: 900 };
const mmSeen = new Map();   /* "<kind>:<who>" -> [times], per running copy */
function mmAllowed(kind, who, cap, now) {
  const hour = now - 3_600_000, key = kind + ':' + who, mine = (mmSeen.get(key) || []).filter(t => t > hour);
  if (mine.length >= cap) { mmSeen.set(key, mine); return false; }
  mine.push(now); mmSeen.set(key, mine);
  if (mmSeen.size > 20_000) for (const [k, v] of mmSeen) if (!v.some(t => t > hour)) mmSeen.delete(k);
  return true;
}
/* The mymismo entry in projects.json: 'attendees': true switches the routes on (only for this project), and
 * 'attendeeFeed' {repo, branch, path} names Summit HQ's attendee list, in a repository of the same owner, under data/,
 * ending .json. Off unless both are right. Read here rather than in projectConfig so this request touches nothing shared. */
async function mmConfig(proj) {
  if (!proj || proj.key !== MM_PROJECT) return null;
  const raw = (await projects())[MM_PROJECT];
  if (!raw || raw.attendees !== true) return null;
  const feed = feedOf(raw.attendeeFeed);
  return feed ? { ...proj, attendeeFeed: feed } : null;
}
/* where MyMISMO's attendee list is read from, or null */
function feedOf(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  if (typeof f.repo !== 'string' || !/^[^/]+\/[^/]+$/.test(f.repo) || !sameOwner(f.repo, process.env.PROJECTS_REPO)) return null;
  if (typeof f.path !== 'string' || !/^data\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*\.json$/.test(f.path) || f.path.includes('..')) return null;
  return { repo: f.repo, branch: typeof f.branch === 'string' && /^[A-Za-z0-9._\/-]{1,60}$/.test(f.branch) ? f.branch : 'main', path: f.path };
}

export function __resetMyMismoLimits() { mmSeen.clear(); mmFeedCache.at = 0; mmFeedCache.value = null; }
const mmSecret = () => createHmac('sha256', process.env.AUTH_SECRET || '').update('mymismo-attendee-token-v1').digest('hex');
const mmIdOf = (summit, email) => createHash('sha256').update(`mymismo:${summit}:${email}`).digest('hex').slice(0, 16);
const mmHash = code => createHash('sha256').update('mymismo-code:' + String(code)).digest('hex');
const mmStr = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const mmIp = event => callerIp(event);
const mmEmailOk = e => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e);
const mmPeoplePath = s => `att/${s}/people.json`, mmMsgPath = s => `att/${s}/messages.json`;
const mmThreadId = (a, b) => [a, b].sort().join('-');

/* Summit HQ's attendee list, cached for a minute so a burst of sign-ins costs one read */
const mmFeedCache = { at: 0, value: null };
async function mmFeed(proj) {
  const now = Date.now();
  if (mmFeedCache.value && now - mmFeedCache.at < 60_000) return mmFeedCache.value;
  const f = proj.attendeeFeed; if (!f) return { error: true };
  const r = await readFile(f.repo, f.branch, f.path);
  if (r.status !== 200 || !r.data || typeof r.data !== 'object') return mmFeedCache.value || { error: true };
  const summits = {};
  for (const [id, s] of Object.entries(r.data.summits || {})) {
    if (!MM_SUMMIT.test(id) || !s || typeof s !== 'object') continue;
    const people = new Map();
    for (const p of Array.isArray(s.people) ? s.people : []) {
      const e = mmStr(p && p.e, 254).toLowerCase(); if (!mmEmailOk(e)) continue;
      people.set(e, { first: mmStr(p.first, 60), last: mmStr(p.last, 60), company: mmStr(p.company, 120), title: mmStr(p.title, 120),
        reg: (Array.isArray(p.reg) ? p.reg : []).map(x => mmStr(x, 12)).filter(x => /^\d{4,12}$/.test(x)).slice(0, 5),   /* relay request 17: registration numbers (CN-055) */
        fmt: MM36_FMT.test(String(p.fmt || '')) ? String(p.fmt) : '' });   /* relay request 36 (MBA Relay Request 18): in person, virtual or both, from the registration */
    }
    /* Summit HQ's list has MISMO staff twice: their registration (with their title) and the staff roster (just "MISMO").
       The roster entry still signs in, as the same person as their registration, and isn't listed a second time. */
    const byName = new Map(), plain = p => /^mismo$/i.test(p.company.trim()) && !p.title.trim();
    for (const [e, p] of people) { const k = `${p.first} ${p.last}`.trim().toLowerCase(); if (k) (byName.get(k) || byName.set(k, []).get(k)).push(e); }
    for (const list of byName.values()) {
      const keep = list.length > 1 && list.find(e => !plain(people.get(e)));
      if (keep) for (const e of list) if (plain(people.get(e))) people.get(e).dir = keep;
    }
    const ids = new Map(); for (const [e, p] of people) if (!p.dir) ids.set(mmIdOf(id, e), p);   /* relay request 15: the whole registration list is the directory */
    const byReg = new Map(); for (const p of people.values()) for (const x of p.reg || []) if (!byReg.has(x)) byReg.set(x, p);   /* relay request 17: name tag lookups */
    /* relay request 36: each attendee id's registration type, the roster entry taking its registration's */
    for (const p of people.values()) if (p.dir && people.has(p.dir)) people.get(p.dir).fmt = mm36Join(people.get(p.dir).fmt, p.fmt);
    const fmtOf = new Map(); for (const [e, p] of people) if (!p.dir) fmtOf.set(mmIdOf(id, e), p.fmt);
    summits[id] = { name: mmStr(s.name, 120), first: mmStr(s.first, 10), last: mmStr(s.last, 10), people, ids, byReg, fmtOf };
  }
  mmFeedCache.at = now; mmFeedCache.value = { summits };
  return mmFeedCache.value;
}
/* sign-in is open for a summit from when it is listed until three days after its last day */
function mmOpen(s, now) {
  const end = Date.parse(s.last + 'T00:00:00Z');
  return !Number.isFinite(end) || now < end + 4 * 86_400_000;
}
function mmPre(event, proj, headers) {
  if (headers['origin'] !== proj.origin) return { error: respond(403, { error: 'ORIGIN', message: 'MyMISMO only works from MISMO’s own site.' }) };
  if (String(event.body || '').length > MM_MAX_BYTES) return { error: respond(413, { error: 'TOO_LARGE' }) };
  const parsed = parseBody(event, MM_MAX_BYTES); if (parsed.error) return { error: parsed.error };
  return { body: parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {} };
}
function mmWho(headers) {
  const auth = headers['authorization'] || headers['Authorization'] || '';
  if (!auth.startsWith('Bearer ') || !process.env.AUTH_SECRET) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' }) };
  const t = verifyToken(auth.slice(7).trim(), mmSecret());
  if (t.error || t.kind !== 'mymismo-attendee' || !MM_ID.test(String(t.sub)) || !MM_SUMMIT.test(String(t.s))) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' }) };
  return { id: t.sub, summit: t.s, email: t.e, name: t.n, review: t.rv === 1 };
}
/* relay request 36 (Amy Moses via Jonna, Dec 29, 2026: "can that please indicate where they are a virtual or in-person
   attendee?"): Summit HQ's attendee list says how each person registered, in person, virtual or both; the directory passes
   it on as `format`, and nothing else about the registration. */
const MM36_FMT = /^(in-person|virtual|both)$/;
/* one person on two registrations (a folded MISMO duplicate): in person and virtual make both */
const mm36Join = (x, y) => !x ? (y || '') : !y || x === y ? x : 'both';
function mmPublic(id, p) {
  return { id, name: mmStr(p.name, 120), title: mmStr(p.title, 120), company: mmStr(p.company, 120), about: mmStr(p.about, 600), linkedin: mmStr(p.linkedin, 200),
    website: mmStr(p.website, 200), phone: mmStr(p.phone, 30), email: p.showEmail === true ? mmStr(p.contactEmail, 254) : '', photo: Number(p.photo) || 0, joined: true };
}
/* relay request 15: everyone registered is in the directory unless they hide themselves (hidden: true); listed is kept for the app */
function mmMe(id, p, email) {
  return { ...mmPublic(id, p), email, showEmail: p.showEmail === true, listed: p.hidden !== true, hidden: p.hidden === true, blocked: Array.isArray(p.blocked) ? p.blocked.filter(x => MM_ID.test(x)) : [] };
}
async function mmReadPeople(proj, summit) {
  const r = await readFile(proj.repo, proj.branch || 'main', mmPeoplePath(summit));
  if (r.status !== 200 && r.status !== 404) return { error: true };
  return { docs: (r.data && r.data.docs && typeof r.data.docs === 'object') ? r.data.docs : {} };
}

async function mmCode(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now(), started = Number(b.startedAt);
  const fine = respond(200, { ok: true });
  if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < MM_MIN_MS) return fine;   /* a robot: as if sent, nothing sent */
  const email = mmStr(b.email, 254).toLowerCase(), summit = mmStr(b.summit, 31);
  if (!mmEmailOk(email)) return respond(400, { error: 'INVALID', problems: ['That email address doesn’t look right.'] });
  if (!MM_SUMMIT.test(summit)) return respond(400, { error: 'INVALID', problems: ['Pick the summit you’re registered for.'] });
  if (!mmAllowed('code', mmIp(event), MM_LIMITS.code, now) || !mmAllowed('codeAll', 'all', MM_LIMITS.codeAll, now))
    return respond(429, { error: 'TOO_MANY', message: 'Too many codes asked for from here. Please wait a few minutes.' });
  if (await mm15Review(email).catch(() => null)) return fine;   /* relay request 15: the reviewers' sign-in uses its fixed code */
  const feed = await mmFeed(proj); if (feed.error) return respond(502, { error: 'UNAVAILABLE', message: 'Sign-in is briefly unavailable. Please try again in a minute.' });
  const s = feed.summits[summit], person = s && s.people.get(email);
  if (!s || !person || !mmOpen(s, now)) return fine;   /* the same answer whether or not the address is registered */
  if (!mmAllowed('codeEmail', email, MM_LIMITS.codeEmail, now)) return fine;
  const id = mmIdOf(summit, email), code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', mm18Shard(proj.repo, MM_CODES, id), d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    for (const [k, v] of Object.entries(d.docs)) if (!v || !(v.exp > now - 86_400_000)) delete d.docs[k];   /* tidy: a day after expiry */
    d.docs[id] = { h: mmHash(code), exp: now + MM_CODE_TTL_MS, tries: 0, s: summit };
    return d;
  }, 'MyMISMO sign-in code');
  if (!w || w.error) return respond(502, { error: 'UNAVAILABLE', message: 'Sign-in is briefly unavailable. Please try again in a minute.' });
  const first = person.first || 'there';
  const t = `Hello ${first},\n\nYour MyMISMO sign-in code is ${code}. It works once, for 15 minutes.\n\nIf you didn’t ask for it, you can ignore this email.\n\nMISMO`;
  await sendMail({ kind: 'mymismo-code', to: email, subject: `${code} is your MyMISMO sign-in code`, text: t, html: htmlOf(t) }).catch(e => console.warn('mymismo code mail:', e && e.message));
  return fine;
}

/* --- relay request 26 (Jonna, Dec 8, 2026: "if i'm staff or contractor why do i still have to sign into my profile"):
 * MISMO staff, facilitators and contractors already signed in to MyMISMO (a MISMO Resources sign-in, or MyMISMO's own
 * staff session from request 23) who are registered for the summit get their attendee sign-in from that sign-in, with no
 * emailed code. The registration is matched the way an emailed code matches it (the staff roster address and its
 * registration are one person), and an @mismo.org address also matches the same name at @mba.org, and the reverse.
 * Not registered: 404 NOT_REGISTERED, and the app shows the attendee list as it does today. Nothing is emailed. */
async function mm26Session(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body || {}, now = Date.now(), summit = mmStr(b.summit, 31);
  if (!mmAllowed('verify', mmIp(event), MM_LIMITS.verify, now)) return respond(429, { error: 'TOO_MANY', message: 'Too many tries from here. Please wait a few minutes.' });
  const signIn = respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' });
  const auth = headers['authorization'] || headers['Authorization'] || '';
  if (!auth.startsWith('Bearer ') || !MM_SUMMIT.test(summit)) return signIn;
  let t = verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET);
  if (t.error || t.kind) t = mm23Session(headers) || t;
  if (t.error || !t.sub || t.kind) return signIn;
  const dir = await loadAccess(); if (dir.error) return respond(502, { error: 'UNAVAILABLE', message: 'Sign-in is briefly unavailable. Please try again in a minute.' });
  const staff = personByEmail(dir.people, t.sub);
  if (!staff || isExpired(staff) || tokenIsStale(t, staff)) return signIn;
  const feed = await mmFeed(proj); const s = !feed.error && feed.summits[summit];
  if (!s || !mmOpen(s, now)) return respond(404, { error: 'NOT_REGISTERED', message: 'Attendee sign-in isn’t open for this summit.' });
  const email = String(t.sub).toLowerCase(), m = /^([^@]+)@(mismo|mba)\.org$/.exec(email);
  const tries = [email].concat(m ? [m[1] + '@' + (m[2] === 'mismo' ? 'mba' : 'mismo') + '.org'] : []);
  let regEmail = '', person = null;
  for (const e of tries) { const x = s.people.get(e); if (x) { regEmail = e; person = x; break; } }
  if (!person) return respond(404, { error: 'NOT_REGISTERED', message: 'You’re not on the registration list for this summit.' });
  const pid = person.dir ? mmIdOf(summit, person.dir) : mmIdOf(summit, regEmail), reg = person.dir ? s.people.get(person.dir) : person;
  const p = await updateRepoJson(proj.repo, proj.branch || 'main', mmPeoplePath(summit), d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    if (!d.docs[pid] || d.docs[pid].deleted) d.docs[pid] = { name: `${reg.first} ${reg.last}`.trim(), title: reg.title, company: reg.company, about: '', linkedin: '', hidden: false, blocked: [], joined: now, at: now };
    return d;
  }, 'MyMISMO attendee signed in (from their MISMO staff sign-in)').catch(() => null);
  if (!p || p.error) return respond(502, { error: 'UNAVAILABLE', message: 'Sign-in is briefly unavailable. Please try again in a minute.' });
  const exp = Math.floor((now + MM23_ATT_DAYS * 86_400_000) / 1000), me = p.data.docs[pid];
  const token = signToken({ kind: 'mymismo-attendee', sub: pid, s: summit, e: regEmail, n: me.name, iat: Math.floor(now / 1000), exp }, mmSecret());
  return respond(200, { token, me: mmMe(pid, me, regEmail), expiresAt: new Date(exp * 1000).toISOString() });
}

async function mmVerify(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now();
  if (!mmAllowed('verify', mmIp(event), MM_LIMITS.verify, now)) return respond(429, { error: 'TOO_MANY', message: 'Too many tries from here. Please wait a few minutes.' });
  const email = mmStr(b.email, 254).toLowerCase(), summit = mmStr(b.summit, 31), code = mmStr(b.code, 12).replace(/\s+/g, '');
  const wrong = respond(401, { error: 'WRONG_CODE', message: 'That code isn’t right, or it has expired. Ask for a new one.' });
  if (!mmEmailOk(email) || !MM_SUMMIT.test(summit) || !/^\d{6}$/.test(code)) return wrong;
  const id = mmIdOf(summit, email);
  const rv = await mm15Review(email).catch(() => null);
  if (rv) {   /* relay request 15: the app reviewers' sign-in */
    const fd = await mmFeed(proj), rs = !fd.error && fd.summits[summit];
    if (!rs || !mmOpen(rs, now) || !mm15ReviewOk(rv, code)) return wrong;
    const pr = await updateRepoJson(proj.repo, proj.branch || 'main', mmPeoplePath(summit), d => {
      d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
      if (!d.docs[id] || d.docs[id].deleted) d.docs[id] = { name: 'App Review', title: 'App Reviewer', company: 'MISMO', about: '', linkedin: '', hidden: true, review: true, blocked: [], joined: now, at: now };
      d.docs[id].hidden = true; d.docs[id].review = true; return d;
    }, 'MyMISMO app review sign-in').catch(() => null);
    if (!pr || pr.error) return respond(502, { error: 'UNAVAILABLE', message: 'Sign-in is briefly unavailable. Please try again in a minute.' });
    const exp = Math.floor((now + 30 * 86_400_000) / 1000);
    const token = signToken({ kind: 'mymismo-attendee', sub: id, s: summit, e: email, n: 'App Review', rv: 1, iat: Math.floor(now / 1000), exp }, mmSecret());
    return respond(200, { token, me: mmMe(id, pr.data.docs[id], email), expiresAt: new Date(exp * 1000).toISOString() });
  }
  let good = false, refused = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', mm18Shard(proj.repo, MM_CODES, id), d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    const c = d.docs[id];
    if (!c || !(c.exp > now) || c.tries >= MM_CODE_TRIES || c.s !== summit) { refused = wrong; throw new Error('stop'); }
    if (hashesMatch(c.h, mmHash(code))) { good = true; delete d.docs[id]; }   /* a code works once */
    else c.tries = (c.tries || 0) + 1;
    return d;
  }, 'MyMISMO sign-in').catch(() => (refused ? { refused: true } : { error: 'THROWN' }));
  if (refused) return refused;
  if (!w || w.error) return respond(502, { error: 'UNAVAILABLE', message: 'Sign-in is briefly unavailable. Please try again in a minute.' });
  if (!good) return wrong;
  const feed = await mmFeed(proj); const s = !feed.error && feed.summits[summit], person = s && s.people.get(email);
  if (!person) return wrong;
  const pid = person.dir ? mmIdOf(summit, person.dir) : id, reg = person.dir ? s.people.get(person.dir) : person;   /* staff roster address: the same person as their registration */
  /* first sign-in makes their entry, from the registration; never listed until they say so */
  const p = await updateRepoJson(proj.repo, proj.branch || 'main', mmPeoplePath(summit), d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    if (!d.docs[pid] || d.docs[pid].deleted) d.docs[pid] = { name: `${reg.first} ${reg.last}`.trim(), title: reg.title, company: reg.company, about: '', linkedin: '', hidden: false, blocked: [], joined: now, at: now };
    return d;
  }, 'MyMISMO attendee signed in');
  if (!p || p.error) return respond(502, { error: 'UNAVAILABLE', message: 'Sign-in is briefly unavailable. Please try again in a minute.' });
  /* relay request 23 (Jonna, Dec 5, 2026): an attendee stays signed in like other phone apps: 90 days, renewed each time
     the app is opened (/att/renew), so only 90 days without opening MyMISMO, or signing out, ends it (was: 3 days after
     the summit's last day) */
  const exp = Math.floor((now + MM23_ATT_DAYS * 86_400_000) / 1000);
  const me = p.data.docs[pid];
  const token = signToken({ kind: 'mymismo-attendee', sub: pid, s: summit, e: email, n: me.name, iat: Math.floor(now / 1000), exp }, mmSecret());
  return respond(200, { token, me: mmMe(pid, me, email), expiresAt: new Date(exp * 1000).toISOString() });
}

async function mmSigned(method, subPath, event, proj, headers) {
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN', message: 'MyMISMO only works from MISMO’s own site.' });
  const who = mmWho(headers); if (who.error) return who.error;
  const now = Date.now(), branch = proj.branch || 'main';
  if (method === 'GET') {
    if (!mmAllowed('read', who.id, MM_LIMITS.read, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a minute.' });
    const ppl = await mmReadPeople(proj, who.summit); if (ppl.error) return respond(502, { error: 'UNAVAILABLE' });
    const mine = ppl.docs[who.id];
    if (!mine || mine.deleted) return respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' });
    if (subPath === '/att/me') return respond(200, { me: mmMe(who.id, mine, who.email) });
    if (subPath === '/att/directory') {   /* relay request 15: every registrant (name, title, company), with the profile they filled in if they did */
      const feed = await mmFeed(proj), s = !feed.error && feed.summits[who.summit], people = [], seen = new Set([who.id]);
      const fmt = id => (s && s.fmtOf && s.fmtOf.get(id)) || '';   /* relay request 36: in person, virtual or both */
      for (const [id, p] of Object.entries(ppl.docs)) { seen.add(id); if (p && p.hidden !== true && id !== who.id) people.push({ ...mmPublic(id, p), format: fmt(id) }); }
      if (s) for (const [id, p] of s.ids) if (!seen.has(id)) people.push({ id, name: `${p.first} ${p.last}`.trim(), title: p.title, company: p.company, about: '', linkedin: '', website: '', phone: '', email: '', photo: 0, joined: false, format: p.fmt || '' });
      if (who.review) {   /* the app reviewers only ever see MISMO's chosen contacts */
        const rv = await mm15Review().catch(() => null), ok = new Set((rv ? rv.contacts : []).map(e => mmIdOf(who.summit, e)));
        people.splice(0, people.length, ...people.filter(x => ok.has(x.id)));
      }
      people.sort((a, c) => a.name.localeCompare(c.name));
      return respond(200, { people, listed: mine.hidden !== true });
    }
    if (subPath === '/att/photo') {   /* relay request 15: a headshot, for signed-in attendees only */
      const id = String((event.queryStringParameters || {}).id || '');
      if (!MM_ID.test(id) || !ppl.docs[id] || ppl.docs[id].hidden === true || !ppl.docs[id].photo) return respond(404, { error: 'NOT_FOUND' });
      const r = await readFile(proj.repo, branch, `att/${who.summit}/photos/${id}.json`);
      if (r.status !== 200 || !r.data || !r.data.s) return respond(404, { error: 'NOT_FOUND' });
      return respond(200, { s: String(r.data.s), v: Number(r.data.v) || 0 });
    }
    if (subPath === '/att/messages') {
      const r = await readFile(proj.repo, branch, mmMsgPath(who.summit)); if (r.status !== 200 && r.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
      const docs = (r.data && r.data.docs) || {}, blocked = new Set(Array.isArray(mine.blocked) ? mine.blocked : []);
      const threads = [];
      for (const [tid, t] of Object.entries(docs)) {
        if (!t || !Array.isArray(t.p) || !t.p.includes(who.id)) continue;
        const other = t.p.find(x => x !== who.id); if (!other) continue;
        const op = ppl.docs[other] || {};
        threads.push({ id: tid, with: { ...mmPublic(other, op), blocked: blocked.has(other) }, at: t.at || 0,
          m: (Array.isArray(t.m) ? t.m : []).slice(-200).map(x => ({ mine: x.f === who.id, t: mmStr(x.t, 1000), at: x.at })) });
      }
      threads.sort((a, c) => c.at - a.at);
      return respond(200, { threads });
    }
    return respond(404, { error: 'NOT_FOUND' });
  }
  if (method === 'PUT' && subPath === '/att/my-photo') return mm15Photo(event, proj, headers, who, now);   /* relay request 15: larger body than the rest */
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body;
  if (method === 'POST' && (subPath === '/att/report' || subPath === '/att/delete')) return mm15AttExtra(subPath, proj, who, b, now);   /* relay request 15 */
  if ((subPath === '/att/message' || subPath === '/att/profile') && mm15Bad([b.text, b.about, b.title, b.company].filter(x => typeof x === 'string').join(' '), await mm15Words().catch(() => [])))
    return respond(400, { error: 'NOT_ALLOWED_WORDS', problems: ['Please keep it professional: that has words MyMISMO doesn’t allow.'] });   /* relay request 15: App Store rule 1.2 */
  if (method === 'PUT' && subPath === '/att/profile') {
    if (!mmAllowed('profile', who.id, MM_LIMITS.profile, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a few minutes.' });
    const linkedin = mmStr(b.linkedin, 200), website = mmStr(b.website, 200), phone = mmStr(b.phone, 30);
    if (linkedin && !/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/[^\s<>"']+$/i.test(linkedin)) return respond(400, { error: 'INVALID', problems: ['The LinkedIn address should start with https://www.linkedin.com/'] });
    if (website && !/^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/[^\s<>"']*)?$/i.test(website)) return respond(400, { error: 'INVALID', problems: ['The website should start with https://'] });
    if (phone && !/^[+0-9() .-]{7,30}$/.test(phone)) return respond(400, { error: 'INVALID', problems: ['The phone number should only have numbers, spaces and + ( ) - .'] });
    let out = null, gone = false;
    const w = await updateRepoJson(proj.repo, branch, mmPeoplePath(who.summit), d => {
      d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
      const p = d.docs[who.id]; if (!p || p.deleted) { gone = true; throw new Error('stop'); }
      if ('listed' in b) p.hidden = b.listed !== true;   /* relay request 15 */
      if ('hidden' in b) p.hidden = b.hidden === true;
      if ('website' in b) p.website = website;
      if ('phone' in b) p.phone = phone;
      if ('showEmail' in b) { p.showEmail = b.showEmail === true; p.contactEmail = p.showEmail ? who.email : ''; }
      if ('title' in b) p.title = mmStr(b.title, 120);
      if ('company' in b) p.company = mmStr(b.company, 120);
      if ('about' in b) p.about = mmStr(b.about, 600);
      if ('linkedin' in b) p.linkedin = linkedin;
      p.at = now; out = p; return d;
    }, 'MyMISMO attendee updated their profile').catch(() => (gone ? { gone: true } : { error: 'THROWN' }));
    if (gone) return respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' });
    if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your changes couldn’t be saved just now. Please try again.' });
    return respond(200, { me: mmMe(who.id, out, who.email) });
  }
  if (method === 'POST' && subPath === '/att/block') {
    if (!MM_ID.test(String(b.id)) || b.id === who.id) return respond(400, { error: 'INVALID' });
    let out = null;
    const w = await updateRepoJson(proj.repo, branch, mmPeoplePath(who.summit), d => {
      d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
      const p = d.docs[who.id]; if (!p || p.deleted) throw new Error('stop');
      const set = new Set(Array.isArray(p.blocked) ? p.blocked : []);
      if (b.on === false) set.delete(b.id); else set.add(b.id);
      p.blocked = [...set].slice(0, 500); out = p; return d;
    }, 'MyMISMO attendee blocked someone').catch(() => ({ error: 'THROWN' }));
    if (!w || w.error) return respond(502, { error: 'NOT_SAVED' });
    return respond(200, { me: mmMe(who.id, out, who.email) });
  }
  if (method === 'POST' && subPath === '/att/message') {
    const text = mmStr(b.text, 2000), to = String(b.to || '');
    if (!MM_ID.test(to) || to === who.id) return respond(400, { error: 'INVALID', problems: ['Pick who to message.'] });
    if (!text) return respond(400, { error: 'INVALID', problems: ['Write a message first.'] });
    if (text.length > 1000) return respond(400, { error: 'INVALID', problems: ['Messages are 1,000 characters at most.'] });
    if (!mmAllowed('msg', who.id, MM_LIMITS.msg, now)) return respond(429, { error: 'TOO_MANY', message: 'You’ve sent a lot of messages. Please wait a few minutes.' });
    const ppl = await mmReadPeople(proj, who.summit); if (ppl.error) return respond(502, { error: 'NOT_SENT', message: 'Your message couldn’t be sent just now. Please try again.' });
    const me = ppl.docs[who.id], them = ppl.docs[to];
    if (!me || me.deleted) return respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' });
    const tid = mmThreadId(who.id, to);
    const blockedByThem = them && Array.isArray(them.blocked) && them.blocked.includes(who.id);
    const blockedByMe = Array.isArray(me.blocked) && me.blocked.includes(to);
    if (who.review) { const rv = await mm15Review().catch(() => null); if (!rv || !rv.contacts.some(e => mmIdOf(who.summit, e) === to)) return respond(403, { error: 'CANT_MESSAGE', message: 'You can’t message this person.' }); }
    const feedNow = await mmFeed(proj), sNow = !feedNow.error && feedNow.summits[who.summit];
    const known = them ? !them.deleted : !!(sNow && sNow.ids.has(to));   /* relay request 15: hidden is checked below (an existing conversation can go on) */
    if (!known || blockedByThem || blockedByMe) return respond(403, { error: 'CANT_MESSAGE', message: 'You can’t message this person.' });
    let reply = null;
    const w = await updateRepoJson(proj.repo, branch, mmMsgPath(who.summit), d => {
      d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
      const t = d.docs[tid];
      if (!t && them && them.hidden === true) { reply = respond(403, { error: 'CANT_MESSAGE', message: 'You can’t message this person.' }); throw new Error('stop'); }
      const th = d.docs[tid] = t && typeof t === 'object' ? t : { p: [who.id, to].sort(), m: [] };
      th.m = Array.isArray(th.m) ? th.m : [];
      th.m.push({ f: who.id, t: text, at: now });
      if (th.m.length > 500) th.m = th.m.slice(-500);
      th.at = now; return d;
    }, 'MyMISMO message').catch(() => (reply ? { refused: true } : { error: 'THROWN' }));
    if (reply) return reply;
    if (!w || w.error) return respond(502, { error: 'NOT_SENT', message: 'Your message couldn’t be sent just now. Please try again.' });
    return respond(200, { ok: true, thread: tid });
  }
  return respond(404, { error: 'NOT_FOUND' });
}
async function mmReady(proj) {
  const feed = await mmFeed(proj), now = Date.now();
  const summits = feed.error ? [] : Object.entries(feed.summits).filter(([, s]) => mmOpen(s, now)).map(([id, s]) => ({ id, name: s.name, first: s.first, last: s.last }));
  return respond(200, { ok: true, summits });
}

/* =====================================================================================
 * MYMISMO: ALERTS AND PRESENTATION SLIDES (relay request 14; Jonna Critchley, Nov 25, 2026)
 * Builds on relay request 13 (the same mymismo entry in projects.json and the same private mymismo-data).
 *
 * ALERTS. People using MyMISMO can turn on alerts on their phone (Web Push; on iPhone once MyMISMO is on the Home
 * Screen). MISMO staff write an alert in Summit HQ and only the people named in the project's alertSenders can send it.
 *   GET  /mymismo/push/ready                          -> { ok, publicKey, summits: [ids] }   (no sign-in)
 *   POST /mymismo/push/subscribe   { summit?, news?, sub: { endpoint, keys: { p256dh, auth } } }   -> { ok }   (no sign-in;
 *                                                        a summit's alerts, MISMO news (request 16), or both; each keeps the other)
 *   POST /mymismo/push/unsubscribe { endpoint, what? } -> { ok }   (no sign-in; what: 'summit' or 'news' turns off just
 *                                                        that list (request 16); without it the phone is removed)
 *   GET  /mymismo/push/alerts?summit=<id>             -> { alerts: [{ id, title, body, session, at }] }   (no sign-in; the
 *                                                        same words everyone with alerts on already received)
 *   POST /mymismo/push/send  { summit, title, body, session }   (STAFF sign-in, alertSenders only)
 *                                                     -> { ok, id, sent, failed, removed }
 * A subscription is an address the phone's own push service gives out; it names no person. Kept in
 * push/subs.json { docs: { <sha-256 of endpoint, 16 hex>: { endpoint, keys, summit, at } } }; an address the push
 * service says is gone (404/410) is removed when the next alert is sent. Alerts sent are kept in push/alerts.json.
 * The push message is encrypted for each phone (RFC 8291, aes128gcm) and signed with the VAPID key pair in the
 * function's environment: MYMISMO_VAPID_PUBLIC (uncompressed P-256 point, base64url) and MYMISMO_VAPID_PRIVATE
 * (the private scalar d, base64url). No library is needed.
 *
 * SLIDES. Presentation slides for a session, uploaded by the MISMO team in Summit HQ, for signed-in attendees only.
 *   GET  /mymismo/slides/have?summit=<id>             -> { sessions: { <session id>: <count> } }   (no sign-in: counts only)
 *   GET  /mymismo/att/slides?session=<id>             -> { files: [{ n, name, type, size, parts }] }   (attendee token)
 *   GET  /mymismo/att/slide?session=<id>&n=<i>&part=<k>   -> { name, type, part, parts, s }   (attendee token; s is part k
 *                                                        of the file's data: URL, joined in order by the app)
 * Summit HQ publishes the list (the project's slidesFeed, in its PRIVATE data repository):
 *   { updated, summits: { <summit id>: { sessions: { <session id>: [{ name, type, size, file, parts }] } } } }
 * where file is the data/ path of the stored file (Summit HQ's chunked format: { chunked: { ver, n } } with parts at
 * <file>--<ver>-<i>.json each holding { s }). Only files listed there can be read, only by an attendee of that summit.
 *
 * SWITCHED OFF piece by piece in projects.json's mymismo entry: "push": true (plus alertSenders: [emails]) turns on
 * alerts, and "slidesFeed": { repo, branch, path } turns on slides; until then those routes answer 404 NOT_FOUND.
 * ===================================================================================== */
const MM14_SUBS = 'push/subs.json', MM14_ALERTS = 'push/alerts.json';
const MM14_PUSH_HOSTS = /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]*\.push\.apple\.com|web\.push\.apple\.com|[a-z0-9.-]*\.notify\.windows\.com|[a-z0-9.-]*\.push\.services\.mozilla\.com)\//;
/* relay request 24 (Jonna, Dec 5, 2026, load test): a summit's wifi is one address for hundreds of phones, so the per-address
   limits are sized for a whole room (was sub 600, have 600 an hour) */
const MM14_LIMITS = { sub: 6000, send: 30, have: 12000, slides: 600 };   /* sub: per address, and a hotel is one address */
const mm14b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const mm14unb64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const mm14key = endpoint => createHash('sha256').update('mymismo-push:' + endpoint).digest('hex').slice(0, 16);

/* --- Web Push, by hand: RFC 8291 (message encryption) and RFC 8292 (VAPID) --- */
export function mm14vapid() {
  const pub = process.env.MYMISMO_VAPID_PUBLIC || '';
  /* A private key whose first byte is 0 can come out 31 bytes (or fewer) long from the key command; it is the same key with
     the leading zero dropped, so put the zeros back (Dec 13, 2026: this switched push off in about 1 run in 100 of the tests,
     and may be why push stayed off after MBA Relay Request 14's setup). */
  let dk = mm14unb64u(process.env.MYMISMO_VAPID_PRIVATE || '');
  if (dk.length >= 28 && dk.length < 32) dk = Buffer.concat([Buffer.alloc(32 - dk.length), dk]);
  const d = mm14b64u(dk), p = mm14unb64u(pub);
  if (p.length !== 65 || p[0] !== 4 || dk.length !== 32) return null;
  return { pub, key: createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d, x: mm14b64u(p.subarray(1, 33)), y: mm14b64u(p.subarray(33)) }, format: 'jwk' }) };
}
function mm14jwt(audience, v, now) {
  const head = mm14b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = mm14b64u(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'mailto:jcritchley@mismo.org' }));
  const sig = cryptoSign('sha256', Buffer.from(head + '.' + body), { key: v.key, dsaEncoding: 'ieee-p1363' });
  return head + '.' + body + '.' + mm14b64u(sig);
}
const mm14hmac = (key, data) => createHmac('sha256', key).update(data).digest();
export function mm14encrypt(payload, p256dh, authSecret, salt = randomBytes(16), eph = null) {
  const ua = mm14unb64u(p256dh), auth = mm14unb64u(authSecret);
  const ecdh = eph || createECDH('prime256v1'); if (!eph) ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(ua);
  const prkKey = mm14hmac(auth, shared);
  const ikm = mm14hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub, Buffer.from([1])]));
  const prk = mm14hmac(salt, ikm);
  const cek = mm14hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = mm14hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([65]), asPub, ct]);
}
async function mm14push(sub, payload, v, now) {
  /* relay request 27 (Dec 8, 2026, MyMISMO's go-live test): a phone whose saved key can't be used (not a point on the curve)
   * used to stop the whole send with an error, so nobody got the alert, the news or the reminder. Now that one phone is
   * skipped and dropped from the list (410, like a phone that turned notifications off) and everyone else still gets it. */
  let aud, body;
  try { aud = new URL(sub.endpoint).origin; body = mm14encrypt(payload, sub.keys.p256dh, sub.keys.auth); } catch (e) { return 410; }
  try {
    const r = await fetch(sub.endpoint, { method: 'POST', body, headers: {
      Authorization: `vapid t=${mm14jwt(aud, v, now)}, k=${v.pub}`, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' } });
    return r.status;
  } catch (e) { return 0; }
}

function mm14pushOn(raw) { return raw && raw.push === true && !!mm14vapid(); }
async function mm14raw() { return (await projects())[MM_PROJECT] || null; }
async function mm14ready(proj) {
  const raw = await mm14raw(); if (!mm14pushOn(raw)) return respond(404, { error: 'NOT_FOUND' });
  const feed = await mmFeed(proj).catch(() => ({ error: true })), now = Date.now();
  const summits = feed.error ? [] : Object.entries(feed.summits).filter(([, s]) => mmOpen(s, now)).map(([id]) => id);
  return respond(200, { ok: true, publicKey: process.env.MYMISMO_VAPID_PUBLIC, summits, wgRemind: raw.wgRemind === true, sesRemind: raw.sesRemind === true });
}
async function mm14subscribe(event, proj, headers, on) {
  const raw = await mm14raw(); if (!mm14pushOn(raw)) return respond(404, { error: 'NOT_FOUND' });
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now();
  if (!mmAllowed('sub', mmIp(event), MM14_LIMITS.sub, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a few minutes.' });
  const endpoint = mmStr(on ? b.sub && b.sub.endpoint : b.endpoint, 1000);
  if (!MM14_PUSH_HOSTS.test(endpoint)) return respond(400, { error: 'INVALID', problems: ['That isn’t a push address this app can use.'] });
  let entry = null;
  if (on) {
    const k = b.sub.keys || {}, summit = b.summit == null || b.summit === '' ? '' : mmStr(b.summit, 31);
    const wg = Array.isArray(b.wg) ? [...new Set(b.wg.map(x => String(x)))] : null;   /* request 20: the workgroups this phone follows */
    if (wg && (wg.length > 80 || wg.some(x => !MM20_KEY.test(x)))) return respond(400, { error: 'INVALID' });
    const ses = mm29ses(b.ses, now); if (ses === false) return respond(400, { error: 'INVALID' });   /* request 29: the sessions this phone starred */
    if ((summit && !MM_SUMMIT.test(summit)) || (!summit && b.news !== true && !wg && !ses)) return respond(400, { error: 'INVALID' });   /* request 16: a summit, MISMO news, or both */
    if (!/^[A-Za-z0-9_-]{80,100}$/.test(String(k.p256dh || '')) || !/^[A-Za-z0-9_-]{16,32}$/.test(String(k.auth || ''))) return respond(400, { error: 'INVALID' });
    if (mm14unb64u(k.p256dh).length !== 65 || mm14unb64u(k.auth).length !== 16) return respond(400, { error: 'INVALID' });
    entry = { endpoint, keys: { p256dh: k.p256dh, auth: k.auth }, summit, news: b.news === true, ...(wg ? { wg } : {}), ...(ses ? { ses } : {}), at: now };
  }
  const what = !on && (b.what === 'summit' || b.what === 'news' || b.what === 'wg' || b.what === 'ses') ? b.what : '';   /* request 16: turn off one list, keep the other (request 20: or reminders) */
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', MM14_SUBS, d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    if (entry) {
      if (Object.keys(d.docs).length >= 20_000 && !d.docs[mm14key(endpoint)]) throw new Error('full');
      const had = d.docs[mm14key(endpoint)];
      if (had && !entry.summit) entry.summit = had.summit || '';
      if (had && had.news === true && b.news !== false) entry.news = true;
      if (had && Array.isArray(had.wg) && !entry.wg) entry.wg = had.wg;   /* request 20: a summit or news switch keeps the reminders */
      if (had && Array.isArray(had.ses) && !entry.ses) entry.ses = had.ses;   /* request 29: and the session reminders */
      d.docs[mm14key(endpoint)] = entry;
    } else if (what && d.docs[mm14key(endpoint)]) {
      const e = d.docs[mm14key(endpoint)];
      if (what === 'summit') e.summit = ''; else if (what === 'wg') delete e.wg; else if (what === 'ses') delete e.ses; else e.news = false;
      if (!e.summit && e.news !== true && !Array.isArray(e.wg) && !Array.isArray(e.ses)) delete d.docs[mm14key(endpoint)];
    } else delete d.docs[mm14key(endpoint)];
    return d;
  }, on ? 'MyMISMO: alerts turned on on a phone' : 'MyMISMO: alerts turned off on a phone').catch(() => ({ error: 'THROWN' }));
  if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'That couldn’t be saved just now. Please try again.' });
  return respond(200, { ok: true });
}
async function mm14alerts(event, proj, headers) {
  const raw = await mm14raw(); if (!mm14pushOn(raw)) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] && headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  if (!mmAllowed('have', mmIp(event), MM14_LIMITS.have, Date.now())) return respond(429, { error: 'TOO_MANY' });
  const summit = mmStr((event.queryStringParameters || {}).summit, 31); if (!MM_SUMMIT.test(summit)) return respond(400, { error: 'INVALID' });
  const r = await readFile(proj.repo, proj.branch || 'main', MM14_ALERTS); if (r.status !== 200 && r.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
  const alerts = ((r.data && r.data.alerts) || []).filter(a => a && a.summit === summit).slice(-100).reverse()
    .map(a => ({ id: a.id, title: mmStr(a.title, 80), body: mmStr(a.body, 300), session: mmStr(a.session, 60), msg: a.msg || null, at: a.at }));
  return respond(200, { alerts });
}
async function mm14send(event, proj, headers) {
  const raw = await mm14raw(); if (!mm14pushOn(raw)) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  const senders = (Array.isArray(raw.alertSenders) ? raw.alertSenders : []).map(x => String(x).toLowerCase());
  if (t.error || !t.sub || !senders.includes(String(t.sub).toLowerCase())) return respond(403, { error: 'NOT_ALLOWED', message: 'Only the people Jonna named can send MyMISMO alerts.' });
  const dir = await loadAccess();
  if (dir.error || !personByEmail(dir.people, t.sub) || tokenIsStale(t, personByEmail(dir.people, t.sub))) return respond(401, { error: 'SIGN_IN' });
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now();
  if (!mmAllowed('send', t.sub, MM14_LIMITS.send, now)) return respond(429, { error: 'TOO_MANY', message: 'That’s a lot of alerts in an hour. Please wait.' });
  const summit = mmStr(b.summit, 31), title = mmStr(b.title, 80), text = mmStr(b.body, 300), session = mmStr(b.session, 60);
  if (!MM_SUMMIT.test(summit) || !title || !text) return respond(400, { error: 'INVALID', problems: ['An alert needs a summit, a title and a message.'] });
  const mg = mm19msg(b.msg); if (mg.problems.length) return respond(400, { error: 'INVALID', problems: mg.problems });   /* request 19 */
  const v = mm14vapid();
  const subs = await readFile(proj.repo, proj.branch || 'main', MM14_SUBS); if (subs.status !== 200 && subs.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
  const list = Object.entries((subs.data && subs.data.docs) || {}).filter(([, s]) => s && s.summit === summit && MM14_PUSH_HOSTS.test(s.endpoint));
  const id = 'A' + now.toString(36);
  const payload = JSON.stringify({ id, kind: 'summit', title, body: text, url: '/mymismo/?page=home' + (session && !mg.msg ? '&open=' + encodeURIComponent(session) : '') + '&alert=' + id + (mg.msg ? '&msg=' + id : '') });
  let sent = 0, failed = 0; const gone = [];
  for (let i = 0; i < list.length; i += 50) {
    const res = await Promise.all(list.slice(i, i + 50).map(([k, s]) => mm14push(s, payload, v, now).then(st => [k, st])));
    for (const [k, st] of res) { if (st >= 200 && st < 300) sent++; else { failed++; if (st === 404 || st === 410) gone.push(k); } }
  }
  if (gone.length) await updateRepoJson(proj.repo, proj.branch || 'main', MM14_SUBS, d => { d.docs = d.docs || {}; gone.forEach(k => delete d.docs[k]); return d; }, 'MyMISMO: removed phones that turned alerts off').catch(() => null);
  await updateRepoJson(proj.repo, proj.branch || 'main', MM14_ALERTS, d => {
    d.alerts = Array.isArray(d.alerts) ? d.alerts : [];
    d.alerts.push({ id, summit, title, body: text, session, ...(mg.msg ? { msg: mg.msg } : {}), at: now, by: String(t.sub).toLowerCase(), sent, failed });
    if (d.alerts.length > 1000) d.alerts = d.alerts.slice(-1000);
    return d;
  }, 'MyMISMO alert sent').catch(() => null);
  return respond(200, { ok: true, id, sent, failed, removed: gone.length });
}

/* --- relay request 19: messages (Jonna, Nov 28, 2026) ------------------------------------------------------------
 * An alert (/push/send) or a MISMO news push (/push/news) may carry a message: the full, email-style page MyMISMO
 * opens when the notification is tapped, and keeps in its Notifications list. MISMO Media writes it from blocks (never
 * raw HTML), so it always looks like MISMO and can carry nothing harmful:
 *   msg: { color?: 'navy'|'sky'|'orange'|'gold'|'green'|'magenta', image?: <https picture>, blocks: [
 *     { t: 'h', text }                 a heading (120)
 *     { t: 'p', text }                 a paragraph (3,000); **bold** and [words](https://...) links; blank line = new paragraph
 *     { t: 'img', src, alt }           a picture (alt required, 200)
 *     { t: 'btn', label, url }         a button to a web page (label 40; https only)
 *     { t: 'go', label, page }         a button to a place in the app: dash, home, agenda, mine, people, explore, webinars,
 *                                      news, matters, micdup, groups, certs, trivia, sponsors, map, survey-sessions, survey-experience
 *     { t: 'list', items: [text] }     a bulleted list (12 items, 300 each)
 *     { t: 'quote', text, by? }        a pull quote (600; by 80)
 *     { t: 'hr' } ] }                  a divider
 * Pictures come only from MISMO's own sites (resources.mismo.org, www.mismo.org, the website's Higher Logic picture
 * store) or YouTube thumbnails. At most 40 blocks and 30,000 characters in all.
 * News gains a third kind, 'update' (year-round news from the MISMO team: webinars, standards, membership), sent to the
 * same opt-in list as MISMO Matters and Mic'd Up. */
const MM19_IMG = /^https:\/\/(resources\.mismo\.org|www\.mismo\.org|higherlogicdownload\.s3\.amazonaws\.com|i\.ytimg\.com)\/[^\s"'<>()]*$/;
const MM19_HTTPS = /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/[^\s"'<>]*)?$/i;
const MM19_COLORS = ['navy', 'sky', 'orange', 'gold', 'green', 'magenta'];
const MM19_PAGES = ['dash', 'home', 'agenda', 'mine', 'people', 'explore', 'webinars', 'news', 'matters', 'micdup', 'groups', 'certs', 'trivia', 'sponsors', 'map', 'survey-sessions', 'survey-experience'];
export function mm19msg(m) {
  if (m == null || m === '') return { msg: null, problems: [] };
  const problems = [], out = { blocks: [] };
  if (typeof m !== 'object' || Array.isArray(m) || !Array.isArray(m.blocks)) return { msg: null, problems: ['The message must have blocks.'] };
  if (m.color != null && m.color !== '') { if (!MM19_COLORS.includes(m.color)) problems.push('Unknown message color.'); else out.color = m.color; }
  if (m.image != null && m.image !== '') { const u = mmStr(m.image, 600); if (!MM19_IMG.test(u)) problems.push('The header picture must be on MISMO\'s own sites.'); else out.image = u; }
  if (!m.blocks.length) problems.push('The message is empty.');
  if (m.blocks.length > 40) problems.push('A message can have at most 40 blocks.');
  m.blocks.slice(0, 40).forEach((b, i) => {
    const n = 'Block ' + (i + 1) + ': ', t = b && typeof b === 'object' ? b.t : '';
    const txt = (v, max) => { const x = typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : ''; return x.length > max ? null : x; };
    if (t === 'h') { const x = txt(b.text, 120); if (!x) problems.push(n + 'a heading needs words (120 at most).'); else out.blocks.push({ t, text: x }); }
    else if (t === 'p') {
      const x = txt(b.text, 3000); if (!x) { problems.push(n + 'a paragraph needs words (3,000 at most).'); return; }
      const bad = [...x.matchAll(/\]\(([^)\s]*)\)/g)].map(z => z[1]).filter(u => !MM19_HTTPS.test(u));
      if (bad.length) problems.push(n + 'links must start with https://.'); else out.blocks.push({ t, text: x });
    }
    else if (t === 'img') { const src = mmStr(b.src, 600), alt = txt(b.alt, 200); if (!MM19_IMG.test(src)) problems.push(n + 'pictures must be on MISMO\'s own sites.'); else if (!alt) problems.push(n + 'a picture needs a description (200 at most).'); else out.blocks.push({ t, src, alt }); }
    else if (t === 'btn') { const label = txt(b.label, 40), url = mmStr(b.url, 600); if (!label) problems.push(n + 'a button needs words (40 at most).'); else if (!MM19_HTTPS.test(url)) problems.push(n + 'a button\'s link must start with https://.'); else out.blocks.push({ t, label, url }); }
    else if (t === 'go') { const label = txt(b.label, 40); if (!label) problems.push(n + 'a button needs words (40 at most).'); else if (!MM19_PAGES.includes(b.page)) problems.push(n + 'unknown place in the app.'); else out.blocks.push({ t, label, page: b.page }); }
    else if (t === 'list') { const items = Array.isArray(b.items) ? b.items.map(v => txt(v, 300)) : []; if (!items.length || items.length > 12 || items.some(v => !v)) problems.push(n + 'a list needs 1 to 12 items (300 each).'); else out.blocks.push({ t, items }); }
    else if (t === 'quote') { const x = txt(b.text, 600), by = b.by == null ? '' : txt(b.by, 80); if (!x || by === null) problems.push(n + 'a quote needs words (600 at most; who said it 80).'); else out.blocks.push(by ? { t, text: x, by } : { t, text: x }); }
    else if (t === 'hr') out.blocks.push({ t });
    else problems.push(n + 'unknown kind of block.');
  });
  if (JSON.stringify(out).length > 30000) problems.push('The message is too long (30,000 characters at most).');
  return problems.length ? { msg: null, problems } : { msg: out, problems };
}

/* --- relay request 16: MISMO Matters and Mic'd Up notifications ---------------------------------------------------
 * A separate, opt-in list from summit alerts: a phone turns on "MISMO Matters and Mic'd Up" in MyMISMO's Settings
 * (POST /push/subscribe with news: true). MISMO Media's "Push to MyMISMO" button sends one notification for a new
 * edition or episode, only when a person presses it (STAFF sign-in, alertSenders only):
 *   POST /mymismo/push/news { kind: 'matters'|'micdup', ref, title, body, url?, video?, again? }
 *        -> { ok, id, sent, failed, removed }, or 409 ALREADY_SENT { at } if that edition or episode was pushed before
 *           (send again: again: true)
 *   GET  /mymismo/push/news -> { items: [{ id, kind, ref, title, body, url, video, at }] }   (no sign-in; newest 20;
 *        the app adds a pushed Mic'd Up episode to its list right away, before the website's 3-hourly job catches up)
 * Kept in push/news.json { items: [...] } (last 200, with who sent it and how many got it). */
const MM16_NEWS = 'push/news.json';
const MM16_URL = /^https:\/\/(www\.mismo\.org|resources\.mismo\.org)\/[^\s"<>]*$/;
const MM16_VIDEO = /^[A-Za-z0-9_-]{11}$/;
async function mm16newsList(event, proj, headers) {
  const raw = await mm14raw(); if (!mm14pushOn(raw)) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] && headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  if (!mmAllowed('have', mmIp(event), MM14_LIMITS.have, Date.now())) return respond(429, { error: 'TOO_MANY' });
  const r = await readFile(proj.repo, proj.branch || 'main', MM16_NEWS); if (r.status !== 200 && r.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
  const items = ((r.data && r.data.items) || []).slice(-20).reverse()
    .map(a => ({ id: a.id, kind: a.kind, ref: a.ref, title: a.title, body: a.body, url: a.url || null, video: a.video || null, msg: a.msg || null, at: a.at }));
  return respond(200, { items });
}
async function mm16news(event, proj, headers) {
  const raw = await mm14raw(); if (!mm14pushOn(raw)) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  const senders = (Array.isArray(raw.alertSenders) ? raw.alertSenders : []).map(x => String(x).toLowerCase());
  if (t.error || !t.sub || !senders.includes(String(t.sub).toLowerCase())) return respond(403, { error: 'NOT_ALLOWED', message: 'Only the people Jonna named can push to MyMISMO.' });
  const dir = await loadAccess();
  if (dir.error || !personByEmail(dir.people, t.sub) || tokenIsStale(t, personByEmail(dir.people, t.sub))) return respond(401, { error: 'SIGN_IN' });
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now();
  const kind = b.kind === 'matters' || b.kind === 'micdup' || b.kind === 'update' ? b.kind : '', ref = mmStr(b.ref, 80), title = mmStr(b.title, 80), text = mmStr(b.body, 300);
  const url = b.url == null || b.url === '' ? null : mmStr(b.url, 400);
  const problems = [];
  if (!kind) problems.push('kind must be matters, micdup or update.');
  const mg = mm19msg(b.msg); problems.push(...mg.problems);   /* request 19 */
  if (!ref || !title || !text) problems.push('A push needs a ref, a title and a message.');
  if (url && !MM16_URL.test(url)) problems.push('The link must be on www.mismo.org or resources.mismo.org.');
  let video = null;
  if (kind === 'micdup') {
    const v = b.video || {};
    if (!MM16_VIDEO.test(String(v.id || '')) || String(v.id) !== ref) problems.push('A Mic\'d Up push needs video.id (the YouTube id), the same as ref.');
    else video = { id: String(v.id), title: mmStr(v.title, 200) || title, published: /^\d{4}-\d{2}-\d{2}/.test(String(v.published || '')) ? mmStr(v.published, 40) : new Date(now).toISOString(), duration: mmStr(v.duration, 20) };
  }
  if (problems.length) return respond(400, { error: 'INVALID', problems });
  const prev = await readFile(proj.repo, proj.branch || 'main', MM16_NEWS); if (prev.status !== 200 && prev.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
  const done = ((prev.data && prev.data.items) || []).filter(a => a && a.kind === kind && a.ref === ref).pop();
  if (done && b.again !== true) return respond(409, { error: 'ALREADY_SENT', at: done.at, message: 'This was already pushed to MyMISMO.' });
  if (!mmAllowed('send', t.sub, MM14_LIMITS.send, now)) return respond(429, { error: 'TOO_MANY', message: 'That’s a lot of pushes in an hour. Please wait.' });
  const v = mm14vapid();
  const subs = await readFile(proj.repo, proj.branch || 'main', MM14_SUBS); if (subs.status !== 200 && subs.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
  const list = Object.entries((subs.data && subs.data.docs) || {}).filter(([, s]) => s && s.news === true && MM14_PUSH_HOSTS.test(s.endpoint));
  const id = 'N' + now.toString(36);
  const payload = JSON.stringify({ id, kind, title, body: text, url: '/mymismo/?page=dash&news=' + id + (mg.msg ? '&msg=' + id : '') });
  let sent = 0, failed = 0; const gone = [];
  for (let i = 0; i < list.length; i += 50) {
    const res = await Promise.all(list.slice(i, i + 50).map(([k, s]) => mm14push(s, payload, v, now).then(st => [k, st])));
    for (const [k, st] of res) { if (st >= 200 && st < 300) sent++; else { failed++; if (st === 404 || st === 410) gone.push(k); } }
  }
  if (gone.length) await updateRepoJson(proj.repo, proj.branch || 'main', MM14_SUBS, d => { d.docs = d.docs || {}; gone.forEach(k => delete d.docs[k]); return d; }, 'MyMISMO: removed phones that turned notifications off').catch(() => null);
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', MM16_NEWS, d => {
    d.items = Array.isArray(d.items) ? d.items : [];
    d.items.push({ id, kind, ref, title, body: text, url, video, ...(mg.msg ? { msg: mg.msg } : {}), at: now, by: String(t.sub).toLowerCase(), sent, failed });
    if (d.items.length > 200) d.items = d.items.slice(-200);
    return d;
  }, kind === 'matters' ? 'MyMISMO: MISMO Matters pushed' : kind === 'update' ? 'MyMISMO: MISMO update pushed' : 'MyMISMO: Mic\'d Up episode pushed').catch(() => null);
  if (!w || w.error) return respond(200, { ok: true, id, sent, failed, removed: gone.length, warning: 'Sent, but the record couldn’t be saved, so the app won’t list it.' });
  return respond(200, { ok: true, id, sent, failed, removed: gone.length });
}

/* --- relay request 20: Workgroup Meeting Reminders (Jonna, Nov 28, 2026) ------------------------------------------
 * A third opt-in on the same phone address: "Workgroup Meeting Reminders". The phone sends the workgroups it follows
 * (POST /push/subscribe { wg: [group keys], sub }); every 5 minutes (EventBridge, input {"mymismoWgRemind": true}) the
 * relay reads Meeting Trackers' public schedule (the project's wgSchedule, on resources.mismo.org) and, 15 minutes before
 * a followed group's meeting, sends "<Group> starts in 15 minutes". A cancelled meeting, a group on hold or a phone that
 * follows nothing gets nothing. Each meeting is sent once (push/wg-sent.json). Switched on with "wgRemind": true.
 * The group key and the meeting rules are the same as the app's (wgRule, wgOn, wgTimes, gkey). */
const MM20_KEY = /^wg[a-z0-9-]{1,90}$/, MM20_LEAD = 15, MM20_SENT = 'push/wg-sent.json';
const MM20_SCHED = /^https:\/\/resources\.mismo\.org\/[^\s"<>]+\.json$/;
const MM20_DOW = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MM20_MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MM20_ORD = { '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5, first: 1, second: 2, third: 3, fourth: 4, last: -1 };
export function mm20key(name) {
  const k = String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/community of practice/g, 'cop').replace(/development work ?group/g, 'dwg');
  return 'wg' + k.replace(/[^a-z0-9]+/g, ' ').trim().replace(/ /g, '-');
}
export function mm20rule(c) {
  c = String(c || '');
  if (/hold/i.test(c)) return { hold: true };
  const one = /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})/i.exec(c);
  if (one) return { once: one[3] + '-' + String(MM20_MON.indexOf(one[1].slice(0, 3).toLowerCase()) + 1).padStart(2, '0') + '-' + String(+one[2]).padStart(2, '0') };
  const dw = /(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)/i.exec(c); if (!dw) return {};
  const dow = MM20_DOW.indexOf(dw[1].toLowerCase());
  if (/every\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)/i.test(c)) return { dow, every: true };
  const ords = (c.match(/\b(1st|2nd|3rd|4th|5th|first|second|third|fourth|last)\b/gi) || []).map(o => MM20_ORD[o.toLowerCase()]);
  return ords.length ? { dow, nth: ords } : {};
}
export function mm20on(r, iso) {
  if (r.once) return iso === r.once;
  if (r.dow == null) return false;
  const [y, m, d] = iso.split('-').map(Number), dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCDay() !== r.dow) return false; if (r.every) return true;
  const n = Math.ceil(d / 7), dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return r.nth.some(k => k === n || (k === -1 && d + 7 > dim));
}
export function mm20times(t) {
  const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*[–-]\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(t || ''); if (!m) return null;
  const to = (h, mi, ap) => { h = +h % 12; if (/pm/i.test(ap)) h += 12; return h * 60 + (+mi || 0); };
  const eap = m[6], sap = m[3] || (+m[1] === 12 ? 'pm' : (/pm/i.test(eap) && +m[4] === 12 && +m[1] < 12 ? 'am' : (+m[1] > +m[4] && +m[4] !== 12 ? 'am' : eap)));
  return { a: to(m[1], m[2], sap), b: to(m[4], m[5], eap) };
}
export function mm20et(ms) {   /* Eastern date and minute of the day */
  const o = {}; new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).forEach(p => { o[p.type] = p.value; });
  return { date: o.year + '-' + o.month + '-' + o.day, min: (+o.hour) * 60 + (+o.minute) };
}
/* the meetings starting within the next 15 minutes, from the schedule's groups */
export function mm20due(groups, nowMs) {
  const now = mm20et(nowMs), out = [];
  for (const g of Array.isArray(groups) ? groups : []) {
    if (!g || !g.name) continue;
    const r = mm20rule(g.cadence), t = mm20times(g.time);
    if (r.hold || !t || !mm20on(r, now.date) || (Array.isArray(g.cancelled) && g.cancelled.includes(now.date))) continue;
    const left = t.a - now.min;
    if (left > 0 && left <= MM20_LEAD) out.push({ key: mm20key(g.name), name: mmStr(g.name, 120), time: mmStr(g.time, 40), date: now.date, left });
  }
  return out;
}
async function mm20Remind(nowMs = Date.now()) {
  const raw = await mm14raw(); if (!mm14pushOn(raw) || raw.wgRemind !== true) return { ok: true, skipped: 'off' };
  const proj = await projectConfig(MM_PROJECT).catch(() => null); if (!proj || !proj.repo) return { ok: false, error: 'NO_PROJECT' };
  if (process.env.MYMISMO_BUCKET) { mm18Repo = proj.repo; MM_OWN_REPOS.add('/repos/' + proj.repo + '/'); }
  const src = MM20_SCHED.test(String(raw.wgSchedule || '')) ? raw.wgSchedule : 'https://resources.mismo.org/meeting-trackers/schedule.json';
  let sched; try { const r = await fetch(src, { headers: { 'Cache-Control': 'no-cache' } }); if (!r.ok) return { ok: false, error: 'NO_SCHEDULE' }; sched = await r.json(); } catch (e) { return { ok: false, error: 'NO_SCHEDULE' }; }
  const due = mm20due(sched && sched.groups, nowMs); if (!due.length) return { ok: true, due: 0 };
  const branch = proj.branch || 'main', sentFile = await readFile(proj.repo, branch, MM20_SENT);
  const already = (sentFile.data && sentFile.data.sent) || {}, todo = due.filter(m => !already[m.key + ':' + m.date]);
  if (!todo.length) return { ok: true, due: due.length, sent: 0 };
  const subs = await readFile(proj.repo, branch, MM14_SUBS); if (subs.status !== 200 && subs.status !== 404) return { ok: false, error: 'UNAVAILABLE' };
  const all = Object.entries((subs.data && subs.data.docs) || {}).filter(([, s]) => s && Array.isArray(s.wg) && s.wg.length && MM14_PUSH_HOSTS.test(s.endpoint));
  const v = mm14vapid(); let sent = 0, failed = 0; const gone = [], done = {};
  for (const m of todo) {
    const list = all.filter(([, s]) => s.wg.includes(m.key));
    const payload = JSON.stringify({ id: 'W' + m.key.slice(2, 40) + '-' + m.date, kind: 'workgroup', title: m.name + ' starts in ' + m.left + ' minute' + (m.left === 1 ? '' : 's'),
      body: (m.time ? m.time.replace(/\s*ET$/i, '') + ' ET. ' : '') + 'Tap to see the group and join.', url: '/mymismo/?page=dash&wg=' + encodeURIComponent(m.key) });
    for (let i = 0; i < list.length; i += 50) {
      const res = await Promise.all(list.slice(i, i + 50).map(([k, s]) => mm14push(s, payload, v, nowMs).then(st => [k, st])));
      for (const [k, st] of res) { if (st >= 200 && st < 300) sent++; else { failed++; if (st === 404 || st === 410) gone.push(k); } }
    }
    done[m.key + ':' + m.date] = nowMs;
  }
  if (gone.length) await updateRepoJson(proj.repo, branch, MM14_SUBS, d => { d.docs = d.docs || {}; gone.forEach(k => delete d.docs[k]); return d; }, 'MyMISMO: removed phones that turned notifications off').catch(() => null);
  await updateRepoJson(proj.repo, branch, MM20_SENT, d => {
    d.sent = d.sent && typeof d.sent === 'object' ? d.sent : {}; Object.assign(d.sent, done);
    for (const [k, at] of Object.entries(d.sent)) if (nowMs - at > 3 * 864e5) delete d.sent[k];
    return d;
  }, 'MyMISMO: workgroup meeting reminders sent').catch(() => null);
  return { ok: true, due: due.length, meetings: todo.length, sent, failed, removed: gone.length };
}
export const __mm20Remind = mm20Remind;

/* --- relay request 29: Session Reminders (Jonna, Dec 8, 2026) ----------------------------------------------------------
 * "Shouldn't there be a slider for session reminders": a phone that turns on Session Reminders sends the sessions it
 * starred with POST /push/subscribe { ses: [{ id, at, t, room? }], sub } (at: the start, in milliseconds; t: the title;
 * up to 60, sent again whenever the person stars or unstars). The same 5-minute run as workgroup reminders
 * ({"mymismoWgRemind": true}, no new schedule) sends each one once, 10 minutes before it starts, to that phone only.
 * Switched on with "sesRemind": true on the mymismo project. Turned off with POST /push/unsubscribe { endpoint, what: 'ses' }.
 * The sent record (push/ses-sent.json) holds only a hash of the phone, the session id and the time. */
const MM29_LEAD = 10, MM29_SENT = 'push/ses-sent.json', MM29_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
function mm29ses(v, now) {
  if (v == null) return null; if (!Array.isArray(v) || v.length > 60) return false;
  const out = [], seen = new Set();
  for (const x of v) {
    if (!x || typeof x !== 'object' || !MM29_ID.test(String(x.id || '')) || seen.has(String(x.id))) return false;
    const at = Number(x.at), t = mmStr(x.t, 120);
    if (!Number.isSafeInteger(at) || at < now - 2 * 864e5 || at > now + 400 * 864e5 || !t) return false;
    seen.add(String(x.id)); out.push({ id: String(x.id), at, t, ...(x.room ? { room: mmStr(x.room, 60) } : {}) });
  }
  return out;
}
async function mm29Remind(nowMs = Date.now()) {
  const raw = await mm14raw(); if (!mm14pushOn(raw) || raw.sesRemind !== true) return { ok: true, skipped: 'off' };
  const proj = await projectConfig(MM_PROJECT).catch(() => null); if (!proj || !proj.repo) return { ok: false, error: 'NO_PROJECT' };
  if (process.env.MYMISMO_BUCKET) { mm18Repo = proj.repo; MM_OWN_REPOS.add('/repos/' + proj.repo + '/'); }
  const branch = proj.branch || 'main', subs = await readFile(proj.repo, branch, MM14_SUBS);
  if (subs.status !== 200 && subs.status !== 404) return { ok: false, error: 'UNAVAILABLE' };
  const due = [];
  for (const [k, s] of Object.entries((subs.data && subs.data.docs) || {})) {
    if (!s || !Array.isArray(s.ses) || !MM14_PUSH_HOSTS.test(s.endpoint)) continue;
    for (const x of s.ses) { const left = Math.ceil((x.at - nowMs) / 60000); if (left > 0 && left <= MM29_LEAD) due.push({ k, s, x, left }); }
  }
  if (!due.length) return { ok: true, due: 0 };
  const sentFile = await readFile(proj.repo, branch, MM29_SENT), already = (sentFile.data && sentFile.data.sent) || {};
  const todo = due.filter(d => !already[d.k + ':' + d.x.id + ':' + d.x.at]); if (!todo.length) return { ok: true, due: due.length, sent: 0 };
  const v = mm14vapid(); let sent = 0, failed = 0; const gone = new Set(), done = {};
  for (let i = 0; i < todo.length; i += 50) {
    const res = await Promise.all(todo.slice(i, i + 50).map(d => mm14push(d.s, JSON.stringify({ id: 'S' + createHash('sha256').update(d.x.id).digest('hex').slice(0, 12) + '-' + d.x.at, kind: 'session',
      title: d.x.t + ' starts in ' + d.left + ' minute' + (d.left === 1 ? '' : 's'), body: (d.x.room ? d.x.room + '. ' : '') + 'Tap to see the session.',
      url: '/mymismo/?page=agenda&ses=' + encodeURIComponent(d.x.id) }), v, nowMs).then(st => [d, st])));
    for (const [d, st] of res) { done[d.k + ':' + d.x.id + ':' + d.x.at] = nowMs; if (st >= 200 && st < 300) sent++; else { failed++; if (st === 404 || st === 410) gone.add(d.k); } }
  }
  if (gone.size) await updateRepoJson(proj.repo, branch, MM14_SUBS, d => { d.docs = d.docs || {}; gone.forEach(k => delete d.docs[k]); return d; }, 'MyMISMO: removed phones that turned notifications off').catch(() => null);
  await updateRepoJson(proj.repo, branch, MM29_SENT, d => {
    d.sent = d.sent && typeof d.sent === 'object' ? d.sent : {}; Object.assign(d.sent, done);
    for (const [k, at] of Object.entries(d.sent)) if (nowMs - at > 3 * 864e5) delete d.sent[k];
    return d;
  }, 'MyMISMO: session reminders sent').catch(() => null);
  return { ok: true, due: due.length, sent, failed, removed: gone.size };
}
export const __mm29Remind = mm29Remind;

/* --- relay request 32: Summit survey alerts at their approved time (Jonna, Dec 11, 2026; CN-460) ------------------------
 * MISMO Media's MyMISMO › Summit Survey › Emails and Alerts publishes each summit's two survey messages in
 * GitMISMO/marketing-hq-data data/feed-survey-mail.json ({updated, summits:{<id>:{sessions|experience:{sendAt, approved,
 * alert:{title, body, page}, sig}}}}). Jonna approves each one ahead of time, so it goes out on time with nobody pressing
 * Send to Phones. The same 5-minute run as the reminders ({"mymismoWgRemind": true}, no new schedule) sends each APPROVED
 * alert once, at or after its sendAt and no more than 2 hours late, to the phones that turned on that summit's alerts, and
 * adds it to the summit's alert list like Send to Phones does. Never sent again once sent (push/survey-sent.json), even if
 * the wording changes. On whenever push is on; "surveyPush": false on the mymismo project turns it off. The feed's place
 * can be changed with "surveyFeed": {repo, path}. */
const MM32_SENT = 'push/survey-sent.json', MM32_LATE = 2 * 3600e3, MM32_PAGES = { sessions: 'survey-sessions', experience: 'survey-experience' };
export function mm32due(feed, sentMap, nowMs) {
  const out = [], f = feed && typeof feed.doc === 'object' && feed.doc ? feed.doc : feed;
  for (const [sid, sm] of Object.entries((f && f.summits) || {})) {
    if (!MM_SUMMIT.test(sid) || !sm || typeof sm !== 'object') continue;
    for (const k of ['sessions', 'experience']) {
      const m = sm[k], a = m && m.alert;
      if (!m || m.approved !== true || !a || sentMap[sid + ':' + k]) continue;
      const at = Date.parse(m.sendAt || ''), title = mmStr(a.title, 80), body = mmStr(a.body, 300);
      if (isNaN(at) || nowMs < at || nowMs > at + MM32_LATE || !title || !body) continue;
      out.push({ sid, k, title, body, page: MM32_PAGES[k], sig: mmStr(m.sig, 80) });
    }
  }
  return out;
}
async function mm32SurveyPush(nowMs = Date.now()) {
  const raw = await mm14raw(); if (!mm14pushOn(raw) || raw.surveyPush === false) return { ok: true, skipped: 'off' };
  const proj = await projectConfig(MM_PROJECT).catch(() => null); if (!proj || !proj.repo) return { ok: false, error: 'NO_PROJECT' };
  if (process.env.MYMISMO_BUCKET) { mm18Repo = proj.repo; MM_OWN_REPOS.add('/repos/' + proj.repo + '/'); }
  const sf = raw.surveyFeed && typeof raw.surveyFeed === 'object' ? raw.surveyFeed : {};
  const fRepo = /^GitMISMO\/[A-Za-z0-9._-]+$|^Org\/[A-Za-z0-9._-]+$/.test(String(sf.repo || '')) ? sf.repo : 'GitMISMO/marketing-hq-data';
  const fPath = /^data\/[A-Za-z0-9._-]+\.json$/.test(String(sf.path || '')) ? sf.path : 'data/feed-survey-mail.json';
  const fr = await readFile(fRepo, 'main', fPath); if (fr.status === 404) return { ok: true, due: 0 }; if (fr.status !== 200) return { ok: false, error: 'NO_FEED' };
  const branch = proj.branch || 'main', sentFile = await readFile(proj.repo, branch, MM32_SENT);
  const due = mm32due(fr.data, (sentFile.data && sentFile.data.sent) || {}, nowMs); if (!due.length) return { ok: true, due: 0 };
  const subs = await readFile(proj.repo, branch, MM14_SUBS); if (subs.status !== 200 && subs.status !== 404) return { ok: false, error: 'UNAVAILABLE' };
  const all = Object.entries((subs.data && subs.data.docs) || {}).filter(([, s]) => s && MM14_PUSH_HOSTS.test(s.endpoint));
  const v = mm14vapid(); let sent = 0, failed = 0; const gone = new Set(), done = {}, alerts = [];
  for (const m of due) {
    const list = all.filter(([, s]) => s.summit === m.sid), id = 'V' + nowMs.toString(36) + m.k.slice(0, 1);
    const payload = JSON.stringify({ id, kind: 'summit', title: m.title, body: m.body, url: '/mymismo/?page=' + m.page + '&alert=' + id });
    let s1 = 0, f1 = 0;
    for (let i = 0; i < list.length; i += 50) {
      const res = await Promise.all(list.slice(i, i + 50).map(([k, s]) => mm14push(s, payload, v, nowMs).then(st => [k, st])));
      for (const [k, st] of res) { if (st >= 200 && st < 300) s1++; else { f1++; if (st === 404 || st === 410) gone.add(k); } }
    }
    sent += s1; failed += f1;
    done[m.sid + ':' + m.k] = { at: nowMs, sig: m.sig, sent: s1, failed: f1 };
    alerts.push({ id, summit: m.sid, title: m.title, body: m.body, session: '', at: nowMs, by: 'scheduled (MISMO Media survey)', sent: s1, failed: f1 });
  }
  /* the sent record first, so a failure below can't send twice */
  const w = await updateRepoJson(proj.repo, branch, MM32_SENT, d => { d.sent = d.sent && typeof d.sent === 'object' ? d.sent : {}; Object.assign(d.sent, done); return d; }, 'MyMISMO: survey alerts sent at their time').catch(() => null);
  if (gone.size) await updateRepoJson(proj.repo, branch, MM14_SUBS, d => { d.docs = d.docs || {}; gone.forEach(k => delete d.docs[k]); return d; }, 'MyMISMO: removed phones that turned alerts off').catch(() => null);
  await updateRepoJson(proj.repo, branch, MM14_ALERTS, d => {
    d.alerts = Array.isArray(d.alerts) ? d.alerts : []; d.alerts.push(...alerts); if (d.alerts.length > 1000) d.alerts = d.alerts.slice(-1000); return d;
  }, 'MyMISMO alert sent (survey, at its time)').catch(() => null);
  return { ok: !!w, alerts: due.length, sent, failed, removed: gone.size };
}
export const __mm32SurveyPush = mm32SurveyPush;

/* --- relay request 33: what MISMO Media can read back about survey alerts (Jonna, Dec 12, 2026; CN-471) ---------------
 *   GET /mymismo/push/survey-sent -> { summits: { <summit>: { sessions|experience: { at, count, failed } } } }
 * Read only, for the people on the mymismo entry's alertSenders (the same people who may send alerts), with their own
 * MISMO Resources sign-in, from MISMO's own site. Answers NOT_FOUND while push is off. */
async function mm33surveySent(event, proj, headers) {
  const raw = await mm14raw(); if (!mm14pushOn(raw)) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  const senders = (Array.isArray(raw.alertSenders) ? raw.alertSenders : []).map(x => String(x).toLowerCase());
  if (t.error || !t.sub || !senders.includes(String(t.sub).toLowerCase())) return respond(403, { error: 'NOT_ALLOWED' });
  const dir = await loadAccess();
  if (dir.error || !personByEmail(dir.people, t.sub) || tokenIsStale(t, personByEmail(dir.people, t.sub))) return respond(401, { error: 'SIGN_IN' });
  const f = await readFile(proj.repo, proj.branch || 'main', MM32_SENT);
  if (f.status !== 200 && f.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
  const out = {};
  for (const [k, v] of Object.entries((f.data && f.data.sent) || {})) {
    const [sid, kind] = k.split(':'); if (!MM_SUMMIT.test(sid) || !MM32_PAGES[kind] || !v) continue;
    (out[sid] ||= {})[kind] = { at: new Date(+v.at || 0).toISOString(), count: +v.sent || 0, failed: +v.failed || 0 };
  }
  return respond(200, { summits: out });
}

/* --- relay request 34: MyMISMO page errors reach its health report (Jonna, Dec 12, 2026; CN-488) -------------------------
 *   POST /mymismo/errors { page, msg, src, line, col, ver } -> { ok }
 * No sign-in (attendees' phones), from MISMO's own site only, at most 30 an hour per address. Kept in GitMISMO/mymismo-data
 * health/errors.json { errors: [{ sig, page, msg, src, line, col, ver, first, last, count }] }: one row per kind of error,
 * counted, kept 14 days and at most 300 rows. A kind already written in the last hour is only counted in memory, so a
 * broken page on 200 phones is a handful of saves, not 200. Nothing that names a person is kept: email addresses and long
 * numbers in the message are blanked, and no address, device or account is stored. "pageErrors": false on the mymismo
 * project turns it off. */
const MM34_FILE = 'health/errors.json', MM34_DAYS = 14, MM34_MAX = 300, mm34recent = new Map();
export function mm34clean(b) {
  const tidy = (v, n) => mmStr(String(v == null ? '' : v).replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]').replace(/\d{6,}/g, '[number]'), n);
  const page = tidy(b.page, 60), msg = tidy(b.msg, 200), src = tidy(String(b.src || '').replace(/[?#].*$/, ''), 120), ver = mmStr(String(b.ver == null ? '' : b.ver).replace(/[^A-Za-z0-9._-]/g, ''), 40);
  const line = Math.max(0, Math.min(1e7, parseInt(b.line, 10) || 0)), col = Math.max(0, Math.min(1e6, parseInt(b.col, 10) || 0));
  if (!msg) return null;
  const sig = createHash('sha256').update([page, msg, src, line].join('|')).digest('hex').slice(0, 16);
  return { sig, page, msg, src, line, col, ver };
}
async function mm34error(event, proj, headers) {
  const raw = await mm14raw(); if (!raw || raw.pageErrors === false) return respond(404, { error: 'NOT_FOUND' });
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const now = Date.now();
  if (!mmAllowed('err', mmIp(event), 30, now)) return respond(429, { error: 'TOO_MANY' });
  const e = mm34clean(pre.body); if (!e) return respond(400, { error: 'INVALID' });
  const seen = mm34recent.get(e.sig);
  if (seen && now - seen < 3_600_000) return respond(200, { ok: true });
  mm34recent.set(e.sig, now); if (mm34recent.size > 2000) mm34recent.clear();
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', MM34_FILE, d => {
    const keep = now - MM34_DAYS * 864e5;
    d.errors = (Array.isArray(d.errors) ? d.errors : []).filter(x => x && Date.parse(x.last) > keep);
    const row = d.errors.find(x => x.sig === e.sig), iso = new Date(now).toISOString();
    if (row) { row.last = iso; row.count = (+row.count || 0) + 1; row.ver = e.ver || row.ver; }
    else d.errors.push({ ...e, first: iso, last: iso, count: 1 });
    d.errors.sort((a, b) => String(b.last).localeCompare(String(a.last))); d.errors = d.errors.slice(0, MM34_MAX); d.updated = iso;
    return d;
  }, 'MyMISMO: a page error').catch(() => null);
  if (!w) mm34recent.delete(e.sig);
  return respond(w ? 200 : 502, w ? { ok: true } : { error: 'UNAVAILABLE' });
}

/* Relay request 35 (Jonna, Dec 13, 2026, CN-496 and CN-501: "why are these not being done automatically?"; the same as
 * MyMISMO's page errors, request 34, for every other tool): POST /<project>/errors { page, msg, src, line, col, ver }, no
 * sign-in, from the project's own origin only, 30 an hour per address. Saved to that project's own repository,
 * health/errors.json { updated, errors: [{ sig, page, msg, src, line, col, ver, first, last, count }] }, cleaned the same
 * way (emails and long numbers blanked, no query strings, no address or device kept), 14 days, 300 rows, a kind seen in
 * the last hour only counted in memory. Off unless the project says "pageErrors": true in projects.json. MyMISMO keeps
 * its own route (request 34). */
const pe35recent = new Map();
async function pe35error(event, proj, headers) {
  const raw = (await projects())[proj.key]; if (!raw || raw.pageErrors !== true) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  if (String(event.body || '').length > 4096) return respond(413, { error: 'TOO_LARGE' });
  const parsed = parseBody(event, 4096); if (parsed.error) return parsed.error;
  const b = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {};
  const now = Date.now();
  if (!mmAllowed('err:' + proj.key, mmIp(event), 30, now)) return respond(429, { error: 'TOO_MANY' });
  const e = mm34clean(b); if (!e) return respond(400, { error: 'INVALID' });
  const k = proj.key + ':' + e.sig, seen = pe35recent.get(k);
  if (seen && now - seen < 3_600_000) return respond(200, { ok: true });
  pe35recent.set(k, now); if (pe35recent.size > 4000) pe35recent.clear();
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', MM34_FILE, d => {
    const keep = now - MM34_DAYS * 864e5;
    d.errors = (Array.isArray(d.errors) ? d.errors : []).filter(x => x && Date.parse(x.last) > keep);
    const row = d.errors.find(x => x.sig === e.sig), iso = new Date(now).toISOString();
    if (row) { row.last = iso; row.count = (+row.count || 0) + 1; row.ver = e.ver || row.ver; }
    else d.errors.push({ ...e, first: iso, last: iso, count: 1 });
    d.errors.sort((a, b2) => String(b2.last).localeCompare(String(a.last))); d.errors = d.errors.slice(0, MM34_MAX); d.updated = iso;
    return d;
  }, 'Page error (' + proj.key + ')').catch(() => null);
  if (!w) pe35recent.delete(k);
  return respond(w ? 200 : 502, w ? { ok: true } : { error: 'UNAVAILABLE' });
}

/* Relay request 29, part 2: starred-session counts for the MISMO team (Jonna, Dec 8, 2026: "I'd like to see in the stats
 * on sessions that are starred, who've had the most, who had the least").
 *   POST /mymismo/stars { summit, device, ids }   (no sign-in) -> { ok }
 *        device: the same random id the phone uses for the survey; ids: the sessions starred on that phone (up to 200).
 *        Sending again replaces that phone's list. Nothing about the person is kept: the file holds a hash of the phone.
 *   GET  /mymismo/staff/stars?summit=<id>   (MISMO staff and facilitators, as Attendance Now) -> { counts, phones, now }
 * Kept in survey/stars-<summit>.json (the S3 bucket, like the survey answers). Switched on with "survey": true. */
async function mm29Stars(event, proj, headers) {
  const raw = (await projects())[MM_PROJECT]; if (!raw || raw.survey !== true) return respond(404, { error: 'NOT_FOUND' });
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now(), summit = mmStr(b.summit, 31), device = String(b.device || '');
  if (!MM_SUMMIT.test(summit) || !MM21_DEVICE.test(device) || !Array.isArray(b.ids) || b.ids.length > 200) return respond(400, { error: 'INVALID' });
  const ids = [...new Set(b.ids.map(x => String(x)))]; if (ids.some(x => !MM29_ID.test(x))) return respond(400, { error: 'INVALID' });
  if (!mmAllowed('stars', mmIp(event), 6000, now) || !mmAllowed('stars-dev', device, 60, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a few minutes.' });
  const feed = await mmFeed(proj); if (feed.error) return respond(502, { error: 'UNAVAILABLE' });
  const s = feed.summits[summit]; if (!s) return respond(404, { error: 'NO_SUMMIT' });
  const last = Date.parse(s.last + 'T00:00:00Z'); if (Number.isFinite(last) && now > last + 15 * 864e5) return respond(409, { error: 'CLOSED' });
  const key = createHash('sha256').update('mymismo-stars:' + summit + ':' + device).digest('hex').slice(0, 20);
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', 'survey/stars-' + summit + '.json', d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    if (!ids.length) delete d.docs[key];
    else { if (!d.docs[key] && Object.keys(d.docs).length >= 10000) throw new Error('full'); d.docs[key] = { ids, at: now }; }
    return d;
  }, 'MyMISMO: starred sessions').catch(() => ({ error: 'THROWN' }));
  if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'That couldn’t be saved just now.' });
  return respond(200, { ok: true });
}
async function mm29StarCounts(event, proj, headers) {
  const who = await mm17Staff(headers); if (who.error) return who.error;
  if (!who.role) return respond(403, { error: 'NOT_ALLOWED', message: 'Session stats are for MISMO staff and facilitators.' });
  const q = event.queryStringParameters || {}, summit = mm17Summit(q.summit); if (!summit) return respond(400, { error: 'INVALID' });
  const r = await readFile(proj.repo, proj.branch || 'main', 'survey/stars-' + summit + '.json');
  if (r.status !== 200 && r.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
  const counts = {}, docs = (r.data && r.data.docs) || {};
  for (const d of Object.values(docs)) for (const id of (d && Array.isArray(d.ids) ? d.ids : [])) counts[id] = (counts[id] || 0) + 1;
  return respond(200, { counts, phones: Object.keys(docs).length, now: Date.now() });
}

/* --- relay request 21: the summit survey in MyMISMO (Jonna, Nov 28, 2026) -----------------------------------------
 * Replaces the SurveyMonkey surveys. Two surveys a summit, the questions MISMO has asked since 2026 (MyMISMO shows them):
 * 'sessions' (Tuesday's General Sessions, Top 3) and 'experience' (the summit overall, in person or virtual).
 * Switched on with "survey": true on the mymismo project.
 *   POST /mymismo/survey/answer { summit, survey, device, answers, drawing? }   (no sign-in) -> { ok }
 *        device: a random id the phone keeps, so one phone has one answer per survey (sending again replaces it).
 *        answers: { <question id>: text (2,000) | choice (120) | [up to 3 choices] | { <row>: 1-5 or 'NA' } }, 30 at most.
 *        drawing: an email, only if the person ticked the $50 gift card drawing; kept apart from the answers.
 *        Open from the summit's first day to 14 days after its last day.
 *   GET  /mymismo/staff/survey?summit=<id>   (STAFF, alertSenders) -> { summit, sessions: { count, responses },
 *        experience: { count, responses }, drawing: [emails] }   for MISMO Media's results.
 * Answers name no one: no email, name or IP is kept with them. */
const MM21_SURVEYS = ['sessions', 'experience'], MM21_DEVICE = /^[A-Za-z0-9_-]{16,40}$/, MM21_QID = /^[a-z][a-z0-9_]{0,30}$/;
const mm21Path = (s, v) => `survey/${s}/${v}.json`, mm21Draw = s => `survey/${s}/drawing.json`;
export function mm21clean(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { error: 'Answers must be a list of questions.' };
  const out = {}, keys = Object.keys(a);
  if (!keys.length || keys.length > 30) return { error: 'An answer needs 1 to 30 questions.' };
  for (const k of keys) {
    if (!MM21_QID.test(k)) return { error: 'Unknown question.' };
    const v = a[k];
    if (typeof v === 'string') { const x = mmStr(v, 2000); if (x) out[k] = x; }
    else if (Array.isArray(v)) { if (v.length > 3 || v.some(x => typeof x !== 'string')) return { error: 'Pick up to 3.' }; const x = v.map(y => mmStr(y, 200)).filter(Boolean); if (x.length) out[k] = x; }
    else if (v && typeof v === 'object') {
      const rows = Object.keys(v); if (rows.length > 12) return { error: 'Too many ratings.' };
      const r = {}; for (const row of rows) { const n = v[row]; if (!(n === 'NA' || (Number.isInteger(n) && n >= 1 && n <= 5))) return { error: 'Ratings are 1 to 5 or NA.' }; r[mmStr(row, 80)] = n; }
      if (Object.keys(r).length) out[k] = r;
    } else if (v != null) return { error: 'Unknown answer.' };
  }
  return Object.keys(out).length ? { answers: out } : { error: 'The survey is empty.' };
}
async function mm21Answer(event, proj, headers) {
  const raw = (await projects())[MM_PROJECT]; if (!raw || raw.survey !== true) return respond(404, { error: 'NOT_FOUND' });
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now();
  const summit = mmStr(b.summit, 31), survey = MM21_SURVEYS.includes(b.survey) ? b.survey : '', device = String(b.device || '');
  if (!MM_SUMMIT.test(summit) || !survey || !MM21_DEVICE.test(device)) return respond(400, { error: 'INVALID' });
  /* relay request 24 (load test): a whole room sends the survey from one wifi address, so the address may send many
     (was 120 an hour, which turned away 80 of 200 people); each phone may send 10 an hour */
  if (!mmAllowed('survey', mmIp(event), 6000, now) || !mmAllowed('survey-dev', device, 10, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a few minutes.' });
  const feed = await mmFeed(proj); if (feed.error) return respond(502, { error: 'UNAVAILABLE' });
  const s = feed.summits[summit]; if (!s) return respond(404, { error: 'NO_SUMMIT' });
  const first = Date.parse(s.first + 'T00:00:00Z'), last = Date.parse(s.last + 'T00:00:00Z');
  if ((Number.isFinite(first) && now < first - 86_400_000) || (Number.isFinite(last) && now > last + 15 * 86_400_000)) return respond(409, { error: 'CLOSED', message: 'This survey is closed.' });
  const def = await mm28Load(proj, summit); if (def.error) return respond(502, { error: 'UNAVAILABLE' });   /* relay request 28 */
  const c = def.stored ? mm28Valid(def.surveys[survey], b.answers) : mm21clean(b.answers); if (c.error) return respond(400, { error: 'INVALID', problems: [c.error] });
  const draw = b.drawing == null || b.drawing === '' ? '' : mmStr(b.drawing, 254).toLowerCase();
  if (draw && !mmEmailOk(draw)) return respond(400, { error: 'INVALID', problems: ['That email doesn’t look right.'] });
  const key = createHash('sha256').update('mymismo-survey:' + summit + ':' + device).digest('hex').slice(0, 20), branch = proj.branch || 'main';
  const w = await updateRepoJson(proj.repo, branch, mm21Path(summit, survey), d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    if (!d.docs[key] && Object.keys(d.docs).length >= 5000) throw new Error('full');
    d.docs[key] = { answers: c.answers, at: now }; return d;
  }, 'MyMISMO: a summit survey answer').catch(() => ({ error: 'THROWN' }));
  if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'That couldn’t be sent just now. Please try again.' });
  if (draw) await updateRepoJson(proj.repo, branch, mm21Draw(summit), d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {}; d.docs[key] = { email: draw, at: now }; return d;
  }, 'MyMISMO: a gift card drawing entry').catch(() => null);
  return respond(200, { ok: true });
}
async function mm21Results(event, proj, headers) {
  const raw = (await projects().catch(() => ({})))[MM_PROJECT]; if (!raw || raw.survey !== true) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  const staff = (Array.isArray(raw.alertSenders) ? raw.alertSenders : []).map(x => String(x).toLowerCase());
  if (t.error || !t.sub || t.kind || !staff.includes(String(t.sub).toLowerCase())) return respond(403, { error: 'NOT_ALLOWED' });
  const dir = await loadAccess();
  if (dir.error || !personByEmail(dir.people, t.sub) || tokenIsStale(t, personByEmail(dir.people, t.sub))) return respond(401, { error: 'SIGN_IN' });
  const summit = mmStr((event.queryStringParameters || {}).summit, 31); if (!MM_SUMMIT.test(summit)) return respond(400, { error: 'INVALID' });
  const branch = proj.branch || 'main', out = { summit };
  for (const v of MM21_SURVEYS) {
    const r = await readFile(proj.repo, branch, mm21Path(summit, v)); if (r.status !== 200 && r.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
    const docs = Object.values((r.data && r.data.docs) || {}).sort((a, b) => a.at - b.at);
    out[v] = { count: docs.length, responses: docs.map(d => ({ answers: d.answers, at: d.at })) };
  }
  const def = await mm28Load(proj, summit); if (def.error) return respond(502, { error: 'UNAVAILABLE' });   /* relay request 28: the questions travel with the answers */
  { const feed = await mmFeed(proj), sm = !feed.error && feed.summits[summit]; out.questions = mm28Named(def.surveys, sm && sm.name); out.edited = def.at; }
  const dr = await readFile(proj.repo, branch, mm21Draw(summit));
  out.drawing = Object.values((dr.data && dr.data.docs) || {}).map(d => d.email).filter(Boolean);
  return respond(200, out);
}

/* --- relay request 28: the summit surveys' questions become data the MISMO team edits (Jonna, Dec 8, 2026) -------------
 * Each summit keeps its own copy of both surveys in GitMISMO/mymismo-data at survey-def/<summit>.json (GitHub, not S3:
 * edits are rare and GitHub keeps every earlier version). A summit with no copy yet uses MM28_DEFAULT, the questions MISMO
 * asked at the Winter and Fall 2026 Summits, word for word, so editing one summit never changes another.
 *   GET  /mymismo/survey/questions?summit=<id>           (no sign-in) -> { summit, edited, surveys }   for the app
 *   GET  /mymismo/staff/survey/questions?summit=<id>     (alertSenders) -> the same, plus { locked: { sessions, experience } }
 *   POST /mymismo/staff/survey/questions { summit, survey, title, lead, qs }   (alertSenders) -> { ok, surveys }
 * Question kinds: one (pick one), several (pick several, up to max), yesno, rate (1 to 5 per row, or N/A), text, top3
 * (Tuesday's General Sessions, from the agenda: the app fills the choices), draw (the gift card drawing, at most one).
 * Choices and rating rows carry ids; answers name the ids, so a wording fix never changes what earlier answers meant.
 * when: [question id, choice id] shows a question only after that answer (e.g. only to virtual attendees).
 * Locked once a survey has its first answer: after that only wording (title, lead, question text, choice and row labels)
 * can change; questions can't be added, removed, reordered or changed in kind, choices, required or when.
 * The staff results (GET /mymismo/staff/survey) now carry questions: { sessions, experience } with the answers. */
const MM28_KINDS = ['one', 'several', 'yesno', 'rate', 'text', 'top3', 'draw'], MM28_OPT = /^[a-z0-9_]{1,20}$/;
const mm28Def = s => `survey-def/${s}.json`;
const mm28o = list => list.map((t, i) => ({ id: String.fromCharCode(97 + i), t }));
function MM28_DEFAULT() {
  return {
    sessions: { title: 'Rate Tuesday\u2019s General Sessions', lead: 'MISMO is "for the industry, by the industry." Share your "Top 3" favorites from Tuesday\u2019s sessions and the content you\u2019d like next time.', qs: [
      { id: 'q1', kind: 'top3', req: true, q: 'Please select the "Top 3" Sessions from Tuesday that you found most valuable.' },
      { id: 'q2', kind: 'one', req: true, q: 'How well did the event meet your expectations?', opts: mm28o(['Exceeded Expectations', 'Met Expectations', 'Fell Short of Expectations']) },
      { id: 'q3', kind: 'one', req: true, q: 'Did you gain actionable insights or ideas you can use in your work?', opts: mm28o(['Yes', 'Somewhat', 'No']) },
      { id: 'q4', kind: 'text', req: false, q: 'If you could suggest a panel session for the Next Summit, what would it be?' }] },
    experience: { title: 'Share Your Summit Experience', lead: 'Your opinion really matters to us. The MISMO Summits are meant to serve you and your needs, so let us know how.', qs: [
      { id: 'mode', kind: 'one', req: true, q: 'How did you attend?', opts: [{ id: 'in_person', t: 'In Person' }, { id: 'virtual', t: 'Virtually' }] },
      { id: 'q1', kind: 'one', req: true, q: 'Overall, how satisfied were you with the {summit}?', opts: mm28o(['Very Satisfied', 'Satisfied', 'Neutral', 'Dissatisfied', 'Very Dissatisfied']) },
      { id: 'q2', kind: 'yesno', req: true, q: 'Would you recommend the event to a colleague?', opts: [{ id: 'yes', t: 'Yes' }, { id: 'no', t: 'No' }] },
      { id: 'q2why', kind: 'text', req: false, q: 'If not, why?', when: ['q2', 'no'] },
      { id: 'q3', kind: 'text', req: false, q: 'How was the virtual experience? Please note pros/cons', when: ['mode', 'virtual'] },
      { id: 'q4', kind: 'rate', req: false, q: 'Please rate the value of each Summit component using a scale of 1\u20135 (1 = Not valuable, 5 = Extremely valuable):', rows: mm28o(['Panels', 'Workgroups', 'Networking opportunities', 'Collaboration with industry partners', 'Workshops']) },
      { id: 'q5', kind: 'text', req: false, q: 'Which topic or workgroup is most relevant to you and the work you do for your organization?' },
      { id: 'q6', kind: 'text', req: false, q: 'What could we improve for future events?' },
      { id: 'draw', kind: 'draw', req: false, q: 'Enter me in the drawing for a $50 gift card, awarded to a random survey respondent.' }] }
  };
}
/* one survey's questions, checked and cleaned; { error } when something is wrong */
export function mm28Check(v) {
  if (!v || typeof v !== 'object') return { error: 'The survey is missing.' };
  const title = mmStr(v.title, 120), lead = mmStr(v.lead, 400), qs = Array.isArray(v.qs) ? v.qs : null;
  if (!title) return { error: 'The survey needs a title.' };
  if (!qs || !qs.length || qs.length > 30) return { error: 'A survey has 1 to 30 questions.' };
  const out = [], ids = new Set(); let draws = 0;
  for (const [i, q] of qs.entries()) {
    const n = 'Question ' + (i + 1) + ': ';
    if (!q || typeof q !== 'object') return { error: n + 'missing.' };
    const id = String(q.id || ''), kind = String(q.kind || ''), text = mmStr(q.q, 300);
    if (!MM21_QID.test(id) || ids.has(id)) return { error: n + 'its id must be short, lowercase and unique.' };
    if (!MM28_KINDS.includes(kind)) return { error: n + 'unknown kind.' };
    if (!text) return { error: n + 'the question needs wording.' };
    const c = { id, kind, req: kind !== 'draw' && q.req === true, q: text };
    if (kind === 'one' || kind === 'several' || kind === 'yesno') {
      const opts = Array.isArray(q.opts) ? q.opts : [], seen = new Set();
      if (opts.length < 2 || opts.length > 20) return { error: n + 'needs 2 to 20 choices.' };
      c.opts = [];
      for (const o of opts) { const oid = String((o && o.id) || ''), t = mmStr(o && o.t, 120); if (!MM28_OPT.test(oid) || seen.has(oid) || !t) return { error: n + 'each choice needs a unique id and wording.' }; seen.add(oid); c.opts.push({ id: oid, t }); }
      if (kind === 'yesno' && (c.opts.length !== 2 || c.opts[0].id !== 'yes' || c.opts[1].id !== 'no')) return { error: n + 'Yes/No has the choices yes and no.' };
      if (kind === 'several') { const m = Number(q.max); c.max = Number.isInteger(m) && m >= 1 && m <= c.opts.length ? m : c.opts.length; }
    }
    if (kind === 'rate') {
      const rows = Array.isArray(q.rows) ? q.rows : [], seen = new Set();
      if (!rows.length || rows.length > 12) return { error: n + 'needs 1 to 12 things to rate.' };
      c.rows = [];
      for (const o of rows) { const oid = String((o && o.id) || ''), t = mmStr(o && o.t, 80); if (!MM28_OPT.test(oid) || seen.has(oid) || !t) return { error: n + 'each row needs a unique id and wording.' }; seen.add(oid); c.rows.push({ id: oid, t }); }
    }
    if (kind === 'draw' && ++draws > 1) return { error: 'Only one gift card drawing question.' };
    if (q.when != null) {
      const w = Array.isArray(q.when) ? q.when.map(String) : [], src = out.find(x => x.id === w[0]);
      if (w.length !== 2 || !src || !src.opts || !src.opts.some(o => o.id === w[1])) return { error: n + '"show only when" must name an earlier pick-one or Yes/No question and one of its choices.' };
      c.when = w;
    }
    ids.add(id); out.push(c);
  }
  return { survey: { title, lead, qs: out } };
}
/* what can't change once answers come in: everything but the wording */
const mm28Shape = v => JSON.stringify(v.qs.map(q => [q.id, q.kind, q.req, q.when || null, q.max || null, (q.opts || []).map(o => o.id), (q.rows || []).map(o => o.id)]));
async function mm28Load(proj, summit) {
  const r = await readFile(proj.repo, proj.branch || 'main', mm28Def(summit));
  if (r.status === 200 && r.data && r.data.surveys) return { stored: true, at: r.data.at || null, by: r.data.by || '', surveys: r.data.surveys };
  if (r.status === 404) return { stored: false, at: null, by: '', surveys: MM28_DEFAULT() };
  return { error: true };
}
async function mm28Answered(proj, summit) {
  const out = {};
  for (const v of MM21_SURVEYS) { const r = await readFile(proj.repo, proj.branch || 'main', mm21Path(summit, v)); if (r.status !== 200 && r.status !== 404) return null; out[v] = Object.keys((r.data && r.data.docs) || {}).length; }
  return out;
}
const mm28Named = (surveys, name) => JSON.parse(JSON.stringify(surveys).replace(/\{summit\}/g, String(name || 'Summit').replace(/["\\]/g, '')));
/* answers checked against a summit's own questions (only once that summit has its own copy) */
export function mm28Valid(v, answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return { error: 'Answers must be a list of questions.' };
  const out = {}, byId = new Map(v.qs.map(q => [q.id, q]));
  for (const [k, a] of Object.entries(answers)) {
    const q = byId.get(k); if (!q || q.kind === 'draw') return { error: 'Unknown question.' };
    if (q.kind === 'one' || q.kind === 'yesno') { if (typeof a !== 'string' || !q.opts.some(o => o.id === a)) return { error: 'Unknown choice.' }; out[k] = a; }
    else if (q.kind === 'several') { if (!Array.isArray(a) || a.length > q.max || new Set(a).size !== a.length || a.some(x => !q.opts.some(o => o.id === x))) return { error: 'Unknown choices.' }; if (a.length) out[k] = a; }
    else if (q.kind === 'top3') { if (!Array.isArray(a) || a.length > 3 || a.some(x => typeof x !== 'string')) return { error: 'Pick up to 3.' }; const x = a.map(y => mmStr(y, 200)).filter(Boolean); if (x.length) out[k] = x; }
    else if (q.kind === 'rate') { if (!a || typeof a !== 'object' || Array.isArray(a)) return { error: 'Unknown rating.' }; const r = {};
      for (const [row, n] of Object.entries(a)) { if (!q.rows.some(o => o.id === row) || !(n === 'NA' || (Number.isInteger(n) && n >= 1 && n <= 5))) return { error: 'Ratings are 1 to 5 or NA.' }; r[row] = n; }
      if (Object.keys(r).length) out[k] = r; }
    else if (q.kind === 'text') { if (typeof a !== 'string') return { error: 'Unknown answer.' }; const x = mmStr(a, 2000); if (x) out[k] = x; }
  }
  return Object.keys(out).length ? { answers: out } : { error: 'The survey is empty.' };
}
async function mm28Staff(proj, headers) {
  const raw = (await projects().catch(() => ({})))[MM_PROJECT]; if (!raw || raw.survey !== true) return { error: respond(404, { error: 'NOT_FOUND' }) };
  if (headers['origin'] !== proj.origin) return { error: respond(403, { error: 'ORIGIN' }) };
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  const staff = (Array.isArray(raw.alertSenders) ? raw.alertSenders : []).map(x => String(x).toLowerCase());
  if (t.error || !t.sub || t.kind || !staff.includes(String(t.sub).toLowerCase())) return { error: respond(403, { error: 'NOT_ALLOWED' }) };
  const dir = await loadAccess(), person = !dir.error && personByEmail(dir.people, t.sub);
  if (!person || isExpired(person) || tokenIsStale(t, person)) return { error: respond(401, { error: 'SIGN_IN' }) };
  return { email: String(t.sub).toLowerCase(), name: person.name || '' };
}
async function mm28Questions(event, proj, headers, staffView) {
  const raw = (await projects().catch(() => ({})))[MM_PROJECT]; if (!raw || raw.survey !== true) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] && headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  let who = null; if (staffView) { const s = await mm28Staff(proj, headers); if (s.error) return s.error; who = s; }
  else if (!mmAllowed('have', mmIp(event), MM14_LIMITS.have, Date.now())) return respond(429, { error: 'TOO_MANY' });
  const summit = mmStr((event.queryStringParameters || {}).summit, 31); if (!MM_SUMMIT.test(summit)) return respond(400, { error: 'INVALID' });
  const d = await mm28Load(proj, summit); if (d.error) return respond(502, { error: 'UNAVAILABLE' });
  if (!staffView) { const feed = await mmFeed(proj), s = !feed.error && feed.summits[summit]; return respond(200, { summit, edited: d.at, surveys: mm28Named(d.surveys, s && s.name) }); }
  const n = await mm28Answered(proj, summit); if (!n) return respond(502, { error: 'UNAVAILABLE' });
  return respond(200, { summit, edited: d.at, by: d.by, stored: d.stored, surveys: d.surveys, answers: n, locked: { sessions: n.sessions > 0, experience: n.experience > 0 } });
}
async function mm28Save(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const who = await mm28Staff(proj, headers); if (who.error) return who.error;
  const b = pre.body || {}, summit = mmStr(b.summit, 31), survey = MM21_SURVEYS.includes(b.survey) ? b.survey : '';
  if (!MM_SUMMIT.test(summit) || !survey) return respond(400, { error: 'INVALID' });
  const n = await mm28Answered(proj, summit); if (!n) return respond(502, { error: 'UNAVAILABLE' });
  const locked = respond(409, { error: 'LOCKED', message: 'This survey has answers, so only the wording can change: no adding, removing or reordering questions, and no changing choices, kinds or required.' });
  const c = mm28Check(b); if (c.error) return n[survey] > 0 ? locked : respond(400, { error: 'INVALID', problems: [c.error] });
  let refused = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', mm28Def(summit), d => {
    const cur = d && d.surveys ? d.surveys : MM28_DEFAULT();
    if (n[survey] > 0 && mm28Shape(cur[survey]) !== mm28Shape(c.survey)) { refused = locked; throw new Error('locked'); }
    return { summit, at: Date.now(), by: who.email, surveys: { ...cur, [survey]: c.survey } };
  }, `MyMISMO: ${survey} survey questions for ${summit} edited by ${who.name || who.email}`).catch(() => (refused ? { refused } : { error: 'THROWN' }));
  if (refused) return refused;
  if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'That couldn\u2019t be saved just now. Please try again.' });
  return respond(200, { ok: true, surveys: w.data.surveys });
}

/* --- relay request 17: name tag scanning and Summit Photos (Jonna, Nov 27, 2026) ------------------------------------
 * Switched on in the mymismo entry of projects.json: scan: true for /scan/*, photos: true for /photos/*. Both need the
 * attendee list (attendeeFeed) carrying each person's registration numbers (reg, CN-055).
 *
 * Who can scan (a MISMO Resources sign-in, MyMISMO or Meeting Trackers given in People & Access at admin or staff level,
 * or a platform administrator; an @mba.org address only if it is a platform administrator: other MBA colleagues are members in
 * MyMISMO and check people in only through a helper link). Platform administrators scan as staff, everyone else as a
 * facilitator:
 *   staff        a platform administrator: check-in, Who I Met, Log a Touchpoint
 *   facilitator  everyone else allowed: check-in, Who I Met
 * No email address ever leaves here: a lookup gives name, title and company only.
 *
 *   GET  /mymismo/scan/me                                   -> { role, name }
 *   POST /mymismo/scan/lookup   { summit, regs: [..50] }     -> { people: { <reg>: { name, title, company } } }
 *   POST /mymismo/scan/checkins { summit, items: [..200] }   -> { ok, saved, have }
 *        item { id (made on the phone, so a retry after the Wi-Fi drops isn't counted twice), ses, reg | name, title,
 *               company, manual, at }
 *   GET  /mymismo/scan/checkins?summit=<id>[&since=<ms>]     -> { items: [{ id, ses, reg, name, company, at }], now }
 *        everyone's, for Attendance Now; Meeting Trackers reads the files in scan/<summit>/checkins/ in place of TrackPod's
 *        exports. Each scanner (or helper) has its own file there, so thirty scanners at thirty doors never write over
 *        each other (load test, Nov 27, 2026: with one shared file, 11 of 15 simultaneous scanners had to retry).
 *   POST /mymismo/scan/checkins/send { summit, ses, date, ids } -> { ok, sent }   a session's reviewed check-ins, from its own day
 *        on, to scan/<summit>/sent/<session>.json for Meeting Trackers;  GET /mymismo/scan/checkins/sent?summit= -> { items }
 *   POST /mymismo/scan/checkins/remove { summit, ids: [..100] } -> { ok, removed }   staff: anyone's; others: their own;
 *        taken out of the scanner's file and kept in scan/<summit>/removed-checkins.json (Jonna, Dec 11, 2026)
 *   POST /mymismo/scan/notes    { summit, items: [..100] }   -> { ok, saved }
 *        item { id, kind: 'met' | 'touch' (staff only), reg, name, title, company, rate, note, email, at, deleted }
 *   GET  /mymismo/scan/notes?summit=<id>                     -> { items } (only your own)
 *        touchpoints are also kept together in scan/<summit>/touchpoints.json for Member 360 (a Change Notice follows)
 *   POST /mymismo/scan/touchpic { summit, id, data (JPEG data: URL, 700 KB) | remove: true }  -> { ok }
 *        staff only, for a touchpoint of their own that has already been sent (409 NOT_YET until then): the picture
 *        taken with the person goes with the touchpoint to Member 360 (Jonna, Nov 28, 2026). Kept in
 *        scan/<summit>/touchpics/<id>.json; the touchpoint gets pic: true. Removing it, or deleting the touchpoint, blanks it.
 * For Member 360 (anyone with Member 360 at Staff or Admin, read only; Jonna, Nov 28, 2026):
 *   GET  /mymismo/scan/touchpoints[?summit=<id>]           -> { items: [{ id, summit, reg, name, title, company, rate,
 *        note, email, at, by, byName, saved, pic }], summits }   every summit MyMISMO knows, or one
 *   GET  /mymismo/scan/touchpic?summit=<id>&id=<touchpoint>  -> { s } (the picture as a JPEG data: URL)
 *
 * Summit Photos:
 *   POST /mymismo/photos        { summit, data (JPEG data: URL, 2 MB), caption, challenge, tags, consent }
 *        a signed-in attendee (consent must be true) or anyone with a MISMO Resources sign-in and MyMISMO  -> { ok, id }
 *   For the people in mediaReviewers (staff sign-in):
 *   GET  /mymismo/photos/list?summit=<id>                    -> { items: [...] } (no picture data), newest first
 *   GET  /mymismo/photos/one?summit=<id>&id=<photo>          -> { s }
 *   POST /mymismo/photos/review { summit, id, status: 'new' | 'picked' | 'passed', note }  -> { ok }
 *   POST /mymismo/photos/send   { summit }                    -> { ok, batch, count }
 *        only when the reviewer presses Send: each picked photo goes to MISMO Media's mediaInbox {repo, branch, dir} as
 *        <dir>/<summit>/<batch>/<id>.jpg, with <dir>/<summit>/<batch>.json listing them (CN-057). Nothing is posted. */
const MM17_LIMITS = { lookup: 600, checkins: 600, notes: 300, read: 900, photo: 30, review: 600, send: 20 };
const MM17_ID = /^[A-Za-z0-9_-]{6,40}$/, MM17_SES = /^[A-Za-z0-9:_.@-]{1,60}$/, MM17_REG = /^\d{4,12}$/;
const MM17_PHOTO_MAX = 2_200_000;
async function mm17Raw() { return (await projects())[MM_PROJECT] || null; }
const mm17Hash = e => createHash('sha256').update('mymismo-scan:' + String(e).toLowerCase()).digest('hex').slice(0, 20);
/* a staff sign-in that may scan: role 'staff' or 'facilitator', or an error response */
async function mm17Staff(headers) {
  const auth = headers['authorization'] || headers['Authorization'] || '';
  let t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  if (t.error || t.kind) t = mm23Session(headers) || t;   /* relay request 23: MyMISMO's own staff session */
  if (t.error || !t.sub || t.kind) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' }) };
  const dir = await loadAccess(); if (dir.error) return { error: respond(502, { error: 'UNAVAILABLE' }) };
  const person = personByEmail(dir.people, t.sub);
  if (!person || isExpired(person) || tokenIsStale(t, person)) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' }) };
  const acc = person.access || {}, admin = person.platformAdmin === true;
  const can = k => admin || ['admin', 'staff'].includes(normaliseRole(acc[k]));
  /* Jonna, Nov 28, 2026: only MISMO staff and facilitators scan; MBA colleagues (an @mba.org sign-in) are treated as members
     in MyMISMO (Who I Met stays on their phone), and can still check people in through a helper link.
     Jonna, Dec 2, 2026: MISMO staff are the platform administrators (Perry among them, though his address is @mba.org);
     everyone else with MyMISMO or Meeting Trackers at admin or staff level is a facilitator. Only staff log touchpoints. */
  if (!(can(MM_PROJECT) || can('meeting-trackers')) || (!admin && /@mba\.org$/i.test(String(t.sub).trim()))) return { error: respond(403, { error: 'NOT_ALLOWED', message: 'Scanning is for MISMO staff and facilitators.' }) };
  const role = admin ? 'staff' : 'facilitator';
  return { email: String(t.sub).toLowerCase(), name: mmStr(person.name || t.sub, 120), role };
}
/* =====================================================================================
 * Relay request 23 (Jonna, Dec 5, 2026): staying signed in to MyMISMO, the way other phone apps do.
 *
 * MISMO staff and facilitators: a MISMO Resources sign-in still lasts 8 hours everywhere. In MyMISMO only, a full
 * sign-in can be kept on the phone as a "MyMISMO pass" (POST /mymismo/staff/keep, with that sign-in). When the 8 hours
 * are up, the app trades the pass for a MyMISMO-only staff session (POST /mymismo/staff/resume), without a password.
 *   - The pass lasts 30 days from the last time it was used, and never more than 90 days after the password was typed:
 *     then the full sign-in is asked for again.
 *   - The pass and the MyMISMO staff session are signed with keys of their own (keyFor), so neither can open any other
 *     tool, any /auth route or any route that checks a MISMO Resources sign-in. They are accepted only by MyMISMO's
 *     scanning routes (mm17Staff), the two Summit HQ lists MyMISMO reads (/staff/feed) and the desk code (/staff/code).
 *   - Every use re-reads People & Access: an archived or expired account, lost access, or a password changed since the
 *     pass's sign-in (which is also what unlocking a locked account does) ends it at once.
 * Attendees: an attendee sign-in lasts 90 days and the app renews it each time it's opened (POST /mymismo/att/renew), so
 * it ends only after 90 days without opening MyMISMO, or by signing out.
 * The registration desk: staff with Summit HQ (edit) or platform administrators can make a sign-in code for a registered
 * attendee whose email didn't arrive (POST /mymismo/staff/code). The code is shown to the staff member to read out; it is
 * stored hashed like an emailed one, works once, for 15 minutes; nothing is emailed.
 * ===================================================================================== */
const MM23_PASS_DAYS = 30, MM23_PASS_MAX_DAYS = 90, MM23_SESSION_S = 8 * 60 * 60, MM23_ATT_DAYS = 90;
const MM23_LIMITS = { keep: 60, resume: 120, feed: 240, code: 60, renew: 120 };
const mm23PassKey = () => keyFor('mymismo-staff-pass'), mm23SesKey = () => keyFor('mymismo-staff-session');
function mm23Eligible(person) {
  if (person.platformAdmin === true) return true;
  const acc = person.access || {};
  return [MM_PROJECT, 'meeting-trackers', 'summit-hq'].some(k => !!normaliseRole(acc[k]));
}
function mm23Me(person) {
  const access = {};
  for (const [proj, role] of Object.entries(person.access || {})) { const r = normaliseRole(role); if (r) access[proj] = r; }
  return { name: person.name || person.email, email: person.email, platformAdmin: person.platformAdmin === true, access };
}
function mm23Pass(email, signedInAt, nowS) {
  const exp = Math.min(nowS + MM23_PASS_DAYS * 86_400, signedInAt + MM23_PASS_MAX_DAYS * 86_400);
  return { pass: signToken({ kind: 'mymismo-pass', sub: email, a: signedInAt, iat: nowS, exp }, mm23PassKey()), passExpiresAt: new Date(exp * 1000).toISOString() };
}
/* a MyMISMO staff session from the Authorization header, as { sub, iat } (iat = when the password was typed), or null */
function mm23Session(headers) {
  const auth = headers['authorization'] || headers['Authorization'] || '';
  if (!auth.startsWith('Bearer ') || !process.env.AUTH_SECRET) return null;
  const t = verifyToken(auth.slice(7).trim(), mm23SesKey());
  if (t.error || t.kind !== 'mymismo-staff' || !t.sub || !Number.isFinite(t.a)) return null;
  return { sub: t.sub, iat: t.a, name: t.name };
}
/* who is calling, from a full MISMO Resources sign-in or a MyMISMO staff session; checked against People & Access now */
async function mm23Caller(headers) {
  const auth = headers['authorization'] || headers['Authorization'] || '';
  let t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  if (t.error || t.kind) t = mm23Session(headers) || t;
  if (t.error || !t.sub || t.kind || t.va) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' }) };
  const dir = await loadAccess(); if (dir.error) return { error: respond(502, { error: 'UNAVAILABLE' }) };
  const person = personByEmail(dir.people, t.sub);
  if (!person || isExpired(person) || tokenIsStale(t, person) || !mm23Eligible(person)) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' }) };
  return { person, iat: t.iat };
}
async function mm23Keep(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  if (t.error || !t.sub || t.kind || t.va) return respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' });   /* only a full sign-in makes a pass */
  const now = Date.now();
  if (!mmAllowed('mm23keep', String(t.sub).toLowerCase(), MM23_LIMITS.keep, now)) return respond(429, { error: 'TOO_MANY' });
  const dir = await loadAccess(); if (dir.error) return respond(502, { error: 'UNAVAILABLE' });
  const person = personByEmail(dir.people, t.sub);
  if (!person || isExpired(person) || tokenIsStale(t, person)) return respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' });
  if (!mm23Eligible(person)) return respond(403, { error: 'NOT_ALLOWED' });
  return respond(200, mm23Pass(person.email, Number(t.iat) || Math.floor(now / 1000), Math.floor(now / 1000)));
}
async function mm23Resume(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const now = Date.now(), nowS = Math.floor(now / 1000);
  if (!mmAllowed('mm23resume', mmIp(event), MM23_LIMITS.resume * 10, now)) return respond(429, { error: 'TOO_MANY' });
  const gone = respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' });
  const p = verifyToken(String(pre.body.pass || ''), mm23PassKey());
  if (p.error || p.kind !== 'mymismo-pass' || !p.sub || !Number.isFinite(p.a)) return gone;
  if (!mmAllowed('mm23resume', String(p.sub).toLowerCase(), MM23_LIMITS.resume, now)) return respond(429, { error: 'TOO_MANY' });
  if (p.a + MM23_PASS_MAX_DAYS * 86_400 <= nowS) return gone;
  const dir = await loadAccess(); if (dir.error) return respond(502, { error: 'UNAVAILABLE' });
  const person = personByEmail(dir.people, p.sub);
  if (!person || isExpired(person) || tokenIsStale({ iat: p.a }, person) || !mm23Eligible(person)) return gone;
  const exp = Math.min(nowS + MM23_SESSION_S, p.a + MM23_PASS_MAX_DAYS * 86_400);
  const token = signToken({ kind: 'mymismo-staff', sub: person.email, name: person.name, a: p.a, iat: nowS, exp }, mm23SesKey());
  return respond(200, { token, expiresAt: new Date(exp * 1000).toISOString(), me: mm23Me(person), ...mm23Pass(person.email, p.a, nowS) });
}
/* the two Summit HQ lists MyMISMO's staff screens read: the same answer as /summit-hq/file/<path> ({ content: base64 }) */
async function mm23Feed(event, proj, headers) {
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const who = await mm23Caller(headers); if (who.error) return who.error;
  const now = Date.now(), person = who.person;
  if (!(person.platformAdmin === true || normaliseRole((person.access || {})['summit-hq']))) return respond(403, { error: 'NOT_ALLOWED' });
  if (!mmAllowed('mm23feed', String(person.email).toLowerCase(), MM23_LIMITS.feed, now)) return respond(429, { error: 'TOO_MANY' });
  const which = String((event.queryStringParameters || {}).f || '');
  const f = proj.attendeeFeed;
  const path = which === 'attendees' ? f.path : which === 'checkin' ? f.path.replace(/[^/]+$/, 'feed-mymismo-checkin.json') : '';
  if (!path) return respond(404, { error: 'NOT_FOUND' });
  const r = await readFile(f.repo, f.branch, path);
  if (r.status === 404) return respond(404, { error: 'NOT_FOUND' });
  if (r.status !== 200 || !r.data) return respond(502, { error: 'UNAVAILABLE' });
  return respond(200, { content: Buffer.from(JSON.stringify(r.data), 'utf8').toString('base64') });
}
/* the registration desk: a sign-in code for a registered attendee, shown to the staff member, never emailed */
async function mm23Code(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const who = await mm23Caller(headers); if (who.error) return who.error;
  const person = who.person, now = Date.now();
  if (!(person.platformAdmin === true || ['admin', 'staff'].includes(normaliseRole((person.access || {})['summit-hq'])))) return respond(403, { error: 'NOT_ALLOWED', message: 'Sign-in codes at the desk are for MISMO staff.' });
  if (!mmAllowed('mm23code', String(person.email).toLowerCase(), MM23_LIMITS.code, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a few minutes.' });
  const email = mmStr(pre.body.email, 254).toLowerCase(), summit = mmStr(pre.body.summit, 31);
  if (!mmEmailOk(email) || !MM_SUMMIT.test(summit)) return respond(400, { error: 'INVALID', message: 'Check the email address.' });
  const feed = await mmFeed(proj); if (feed.error) return respond(502, { error: 'UNAVAILABLE' });
  const s = feed.summits[summit], reg = s && s.people.get(email);
  if (!s || !mmOpen(s, now)) return respond(404, { error: 'NOT_OPEN', message: 'Sign-in for this summit isn’t open.' });
  if (!reg) return respond(404, { error: 'NOT_REGISTERED', message: 'That email isn’t on the summit’s registration list. Check how it was registered.' });
  const id = mmIdOf(summit, email), code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', mm18Shard(proj.repo, MM_CODES, id), d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    d.docs[id] = { h: mmHash(code), exp: now + MM_CODE_TTL_MS, tries: 0, s: summit, desk: true };
    return d;
  }, 'MyMISMO sign-in code (registration desk)');
  if (!w || w.error) return respond(502, { error: 'UNAVAILABLE' });
  return respond(200, { code, name: `${reg.first} ${reg.last}`.trim(), expiresAt: new Date(now + MM_CODE_TTL_MS).toISOString() });
}
/* an attendee's sign-in, renewed for another 90 days each time the app is opened */
async function mm23Renew(event, proj, headers) {
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const who = mmWho(headers); if (who.error) return who.error;
  const now = Date.now();
  if (!mmAllowed('mm23renew', who.id, MM23_LIMITS.renew, now)) return respond(429, { error: 'TOO_MANY' });
  if (who.review) return respond(200, { renewed: false });   /* the app reviewers' sign-in keeps its own 30 days */
  const ppl = await mmReadPeople(proj, who.summit); if (ppl.error) return respond(502, { error: 'UNAVAILABLE' });
  const mine = ppl.docs[who.id];
  if (!mine || mine.deleted) return respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' });
  const exp = Math.floor((now + MM23_ATT_DAYS * 86_400_000) / 1000);
  const token = signToken({ kind: 'mymismo-attendee', sub: who.id, s: who.summit, e: who.email, n: who.name, iat: Math.floor(now / 1000), exp }, mmSecret());
  return respond(200, { renewed: true, token, expiresAt: new Date(exp * 1000).toISOString() });
}

function mm17Summit(v) { const s = mmStr(v, 31); return MM_SUMMIT.test(s) ? s : ''; }
function mm17Person(feed, summit, reg) {
  const s = feed.summits && feed.summits[summit]; const p = s && s.byReg && s.byReg.get(reg);
  return p ? { name: `${p.first} ${p.last}`.trim(), title: p.title, company: p.company } : null;
}
/* Attendees' Who I Met (Jonna, Nov 27, 2026): a signed-in attendee scans someone's name tag to remember them. The relay
 * gives the name, title and company on that person's tag, for this attendee's own summit only, a few at a time, and
 * nothing for anyone who has hidden themselves from the directory. Never an email. What they save stays on their phone. */
async function mm17AttLookup(event, proj, att) {
  const pb = parseBody(event, MM_MAX_BYTES); if (pb.error) return pb.error;
  const b = pb.body || {}, now = Date.now();
  if (mmStr(b.summit, 31) !== att.summit) return respond(403, { error: 'NOT_ALLOWED' });
  if (!mmAllowed('att-lookup', att.id, 300, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a few minutes.' });
  const regs = (Array.isArray(b.regs) ? b.regs : []).map(x => mmStr(x, 12)).filter(x => MM17_REG.test(x)).slice(0, 5);
  const feed = await mmFeed(proj); if (feed.error) return respond(502, { error: 'UNAVAILABLE' });
  const s = feed.summits[att.summit]; if (!s) return respond(200, { people: {} });
  const ppl = await mmReadPeople(proj, att.summit); if (ppl.error) return respond(502, { error: 'UNAVAILABLE' });
  const idOf = new Map(); for (const [id, p] of s.ids) idOf.set(p, id);
  const people = {};
  for (const x of regs) {
    const p = s.byReg && s.byReg.get(x); if (!p) continue;
    const id = idOf.get(p.dir ? s.people.get(p.dir) : p), me = id && ppl.docs[id];
    if (!id || (me && (me.hidden === true || me.deleted))) continue;   /* hidden from the directory: nothing */
    people[x] = mm17Person(feed, att.summit, x);
  }
  return respond(200, { people });
}
async function mm17Route(method, subPath, event, proj, headers) {
  const raw = await mm17Raw();
  const photos = subPath === '/photos' || subPath.startsWith('/photos/');
  if (!raw || (photos ? raw.photos !== true : raw.scan !== true)) return respond(404, { error: 'NOT_FOUND' });
  const mm = await mmConfig(proj).catch(() => null); if (!mm) return respond(404, { error: 'NOT_FOUND' });
  proj = mm;
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN', message: 'MyMISMO only works from MISMO’s own site.' });
  if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
  return photos ? mm17Photos(method, subPath, event, proj, headers, raw) : mm17Scan(method, subPath, event, proj, headers);
}
/* Helpers (Jonna, Nov 27, 2026): staff or a facilitator can let someone else check people in to one session for a few
 * hours (a big workshop, or a chair who likes to scan): POST /scan/helper { summit, ses, name, hours (1-12) } gives a
 * link token. With it, /scan/me, /scan/lookup and /scan/checkins work for that session only; nothing else. */
const mm17HelperSecret = () => createHmac('sha256', process.env.AUTH_SECRET || '').update('mymismo-scan-helper-v1').digest('hex');
function mm17Helper(headers) {
  const auth = headers['authorization'] || headers['Authorization'] || '';
  if (!auth.startsWith('Bearer ') || !process.env.AUTH_SECRET) return null;
  const t = verifyToken(auth.slice(7).trim(), mm17HelperSecret());
  if (t.error || t.kind !== 'mymismo-helper' || !MM_SUMMIT.test(String(t.s)) || !MM17_SES.test(String(t.ses))) return null;
  return { role: 'helper', email: 'helper:' + mmStr(t.n, 60) + ' via ' + mmStr(t.by, 254), name: mmStr(t.n, 60), summit: t.s, ses: t.ses };
}
async function mm17Scan(method, subPath, event, proj, headers) {
  const want = { '/scan/me': 'GET', '/scan/lookup': 'POST', '/scan/helper': 'POST', '/scan/checkins': method === 'GET' ? 'GET' : 'POST', '/scan/checkins/remove': 'POST', '/scan/checkins/send': 'POST', '/scan/checkins/sent': 'GET', '/scan/notes': method === 'GET' ? 'GET' : 'POST',
    '/scan/touchpoints': 'GET', '/scan/touchpic': method === 'GET' ? 'GET' : 'POST' }[subPath];
  if (!want) return respond(404, { error: 'NOT_FOUND' });
  if (method !== want) return respond(405, { error: 'METHOD' });
  /* Member 360 reads MyMISMO's touchpoints and their pictures with its own people's sign-in */
  if (subPath === '/scan/touchpoints' || (subPath === '/scan/touchpic' && method === 'GET')) return mm17ForM360(subPath, event, proj, headers);
  const helper = mm17Helper(headers);
  if (subPath === '/scan/lookup' && !helper) { const att = mmWho(headers); if (!att.error) return mm17AttLookup(event, proj, att); }   /* attendees' Who I Met */
  const who = helper || await mm17Staff(headers); if (who.error) return who.error;
  if (!who.role) return respond(403, { error: 'NOT_ALLOWED', message: 'Scanning is for MISMO staff and facilitators.' });
  if (helper && !['/scan/me', '/scan/lookup', '/scan/checkins'].includes(subPath)) return respond(403, { error: 'NOT_ALLOWED' });
  if (helper && method === 'GET' && subPath !== '/scan/me') return respond(403, { error: 'NOT_ALLOWED' });
  const now = Date.now(), branch = proj.branch || 'main', q = event.queryStringParameters || {};
  if (subPath === '/scan/me') return respond(200, { role: who.role, name: who.name, ...(helper ? { summit: helper.summit, ses: helper.ses } : {}) });
  if (method === 'GET') {
    if (!mmAllowed('scanread', who.email, MM17_LIMITS.read, now)) return respond(429, { error: 'TOO_MANY' });
    const summit = mm17Summit(q.summit); if (!summit) return respond(400, { error: 'INVALID' });
    if (subPath === '/scan/checkins/sent') {   /* which sessions have been sent to Meeting Trackers, by whom and when */
      const ls = await mm18ListDir(proj.repo, branch, `scan/${summit}/sent`); if (!ls) return respond(200, { items: [] });
      const items = [];
      for (const f of ls.filter(f => f && /^[a-z0-9_-]{1,80}\.json$/.test(f.name || ''))) {
        const r = await readFile(proj.repo, branch, `scan/${summit}/sent/${f.name}`); if (r.status !== 200 || !r.data) continue;
        items.push({ ses: r.data.ses, date: r.data.date, at: r.data.at, byName: r.data.byName || '', n: (r.data.people || []).length, ids: (r.data.people || []).map(p => p.id) });
      }
      return respond(200, { items });
    }
    if (subPath === '/scan/checkins') {
      const ls = await mm18ListDir(proj.repo, branch, `scan/${summit}/checkins`);
      if (!ls) return respond(502, { error: 'UNAVAILABLE' });
      /* one listing call, then only the scanners' files that changed since last time (the listing gives each file's
       * version), read side by side: dozens of people watching Attendance Now cost about one GitHub read each */
      const docs = {}, files = ls.filter(f => f && /^[a-f0-9]{20}\.json$/.test(f.name || ''));
      await Promise.all(files.map(async f => {
        const key = proj.repo + ':' + summit + ':' + f.name, hit = MM17_CI.get(key);
        if (hit && f.sha && hit.sha === f.sha) return;
        const r = await readFile(proj.repo, branch, `scan/${summit}/checkins/${f.name}`); if (r.status !== 200) return;
        MM17_CI.set(key, { sha: f.sha || r.sha, docs: (r.data && r.data.docs) || {} });
      }));
      for (const f of files) { const hit = MM17_CI.get(proj.repo + ':' + summit + ':' + f.name); if (hit) Object.assign(docs, hit.docs); }
      const since = Number(q.since) || 0, feed = await mmFeed(proj);
      const items = Object.entries(docs).filter(([, c]) => c && (c.saved || 0) > since).map(([id, c]) => {
        const p = c.reg && !feed.error ? mm17Person(feed, summit, c.reg) : null;
        return { id, ses: c.ses, reg: c.reg || '', name: (p && p.name) || c.name || '', company: (p && p.company) || c.company || '', manual: c.manual === true, at: c.at };
      });
      return respond(200, { items, now });
    }
    const r = await readFile(proj.repo, branch, `scan/${summit}/notes/${mm17Hash(who.email)}.json`); if (r.status !== 200 && r.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
    return respond(200, { items: Object.entries((r.data && r.data.docs) || {}).map(([id, n]) => ({ id, ...n })) });
  }
  if (subPath === '/scan/touchpic') return mm17TouchPic(event, proj, who, now);
  if (String(event.body || '').length > 64_000) return respond(413, { error: 'TOO_LARGE' });   /* a batch of check-ins is bigger than MyMISMO's usual 16 KB */
  const parsed = parseBody(event, 64_000); if (parsed.error) return parsed.error;
  const b = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {}, summit = mm17Summit(b.summit); if (!summit) return respond(400, { error: 'INVALID', problems: ['Which summit?'] });
  if (helper && summit !== helper.summit) return respond(403, { error: 'NOT_ALLOWED' });
  if (subPath === '/scan/helper') {
    const ses = mmStr(b.ses, 60), name = mmStr(b.name, 60), hours = Math.max(1, Math.min(12, Math.round(Number(b.hours) || 4)));
    if (!MM17_SES.test(ses) || !name) return respond(400, { error: 'INVALID', problems: ['A helper needs a name and a session.'] });
    if (!mmAllowed('helper', who.email, 30, now)) return respond(429, { error: 'TOO_MANY' });
    const exp = Math.floor(now / 1000) + hours * 3600;
    return respond(200, { token: signToken({ kind: 'mymismo-helper', s: summit, ses, n: name, by: who.email, iat: Math.floor(now / 1000), exp }, mm17HelperSecret()), exp });
  }
  if (subPath === '/scan/lookup') {
    if (!mmAllowed('lookup', who.email, MM17_LIMITS.lookup, now)) return respond(429, { error: 'TOO_MANY' });
    const regs = (Array.isArray(b.regs) ? b.regs : []).map(x => mmStr(x, 12)).filter(x => MM17_REG.test(x)).slice(0, 50);
    const feed = await mmFeed(proj); if (feed.error) return respond(502, { error: 'UNAVAILABLE' });
    const people = {}; regs.forEach(x => { const p = mm17Person(feed, summit, x); if (p) people[x] = p; });
    return respond(200, { people });
  }
  if (subPath === '/scan/checkins') {
    if (!mmAllowed('checkins', who.email, MM17_LIMITS.checkins, now)) return respond(429, { error: 'TOO_MANY' });
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 200).map(c => c && typeof c === 'object' ? {
      id: mmStr(c.id, 40), ses: mmStr(c.ses, 60), reg: MM17_REG.test(mmStr(c.reg, 12)) ? mmStr(c.reg, 12) : '',
      name: mmStr(c.name, 120), title: mmStr(c.title, 120), company: mmStr(c.company, 120), manual: c.manual === true,
      at: Number.isFinite(Number(c.at)) ? Math.min(Number(c.at), now) : now } : null)
      .filter(c => c && MM17_ID.test(c.id) && MM17_SES.test(c.ses) && (c.reg || c.name) && (!helper || c.ses === helper.ses));
    if (!items.length) return respond(400, { error: 'INVALID', problems: ['Nothing to check in.'] });
    let saved = 0, have = 0;
    const w = await updateRepoJson(proj.repo, proj.branch || 'main', `scan/${summit}/checkins/${mm17Hash(who.email)}.json`, d => {
      d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {}; saved = 0;
      for (const c of items) { if (d.docs[c.id]) continue; const { id, ...rest } = c; d.docs[id] = { ...rest, by: who.email, saved: now }; saved++; }
      have = Object.keys(d.docs).length; return d;
    }, 'MyMISMO check-ins').catch(() => null);
    if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'Kept on this phone; it’ll send when it can.' });
    return respond(200, { ok: true, saved, have });
  }
  /* Jonna, Dec 11, 2026 ("how do i delete scans we need the ability"): take check-ins out. MISMO staff (platform
   * administrators) can remove anyone's; everyone else only their own. Each is taken out of its scanner's file (so Meeting
   * Trackers and Member 360 never see it) and kept in scan/<summit>/removed-checkins.json with who removed it and when. */
  /* Jonna, Dec 11, 2026: facilitators review a session's check-ins in MyMISMO, take out bad or duplicate scans, then send the
   * list to Meeting Trackers themselves. Only check-ins scanned from the session's own day on are sent, so scans made
   * before the summit (tests) never reach Meeting Trackers. Kept in scan/<summit>/sent/<session>.json, copied to GitHub
   * with the rest of scan/; sending again replaces the list, and each send is kept in its history. */
  if (subPath === '/scan/checkins/send') {
    if (!mmAllowed('checkins', who.email, MM17_LIMITS.checkins, now)) return respond(429, { error: 'TOO_MANY' });
    const ses = mmStr(b.ses, 60), date = mmStr(b.date, 10), ids = new Set((Array.isArray(b.ids) ? b.ids : []).map(x => mmStr(x, 40)).filter(x => MM17_ID.test(x)).slice(0, 1000));
    if (!MM17_SES.test(ses) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return respond(400, { error: 'INVALID', problems: ['Which session, and on what day?'] });
    const from = Date.parse(date + 'T00:00:00Z') - 12 * 3600_000;   /* the session's day, in any US time zone */
    const branch2 = proj.branch || 'main', dir = `scan/${summit}/checkins`, ls = await mm18ListDir(proj.repo, branch2, dir); if (!ls) return respond(502, { error: 'UNAVAILABLE' });
    const feed = await mmFeed(proj), seen = {}, people = [];
    for (const f of ls.filter(f => f && /^[a-f0-9]{20}\.json$/.test(f.name || ''))) {
      const r = await readFile(proj.repo, branch2, `${dir}/${f.name}`); if (r.status !== 200) return respond(502, { error: 'UNAVAILABLE' });
      for (const [id, c] of Object.entries((r.data && r.data.docs) || {})) {
        if (!ids.has(id) || !c || c.ses !== ses || !(c.at >= from)) continue;
        const p = c.reg && !feed.error ? mm17Person(feed, summit, c.reg) : null, key = c.reg || 'n:' + String(c.name || '').toLowerCase() + '|' + String(c.company || '').toLowerCase();
        if (seen[key]) continue; seen[key] = 1;   /* one entry per person */
        people.push({ id, reg: c.reg || '', name: (p && p.name) || c.name || '', title: (p && p.title) || c.title || '', company: (p && p.company) || c.company || '', manual: c.manual === true, at: c.at });
      }
    }
    const safe = ses.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 80);
    const w = await updateRepoJson(proj.repo, branch2, `scan/${summit}/sent/${safe}.json`, d => {
      const history = Array.isArray(d.history) ? d.history.slice(-49) : [];
      history.push({ at: now, by: who.email, n: people.length });
      return { ses, date, summit, at: now, by: who.email, byName: who.name || '', people, history };
    }, 'MyMISMO attendance sent to Meeting Trackers').catch(() => null);
    if (!w || w.error) return respond(502, { error: 'NOT_SAVED' });
    return respond(200, { ok: true, sent: people.length });
  }
  if (subPath === '/scan/checkins/remove') {
    if (!mmAllowed('checkins', who.email, MM17_LIMITS.checkins, now)) return respond(429, { error: 'TOO_MANY' });
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(x => mmStr(x, 40)).filter(x => MM17_ID.test(x)))].slice(0, 100);
    if (!ids.length) return respond(400, { error: 'INVALID', problems: ['Which check-ins?'] });
    const branch2 = proj.branch || 'main', dir = `scan/${summit}/checkins`;
    let names = [mm17Hash(who.email) + '.json'];
    if (who.role === 'staff') {
      const ls = await mm18ListDir(proj.repo, branch2, dir); if (!ls) return respond(502, { error: 'UNAVAILABLE' });
      names = ls.map(f => f && f.name).filter(n => /^[a-f0-9]{20}\.json$/.test(n || ''));
    }
    const gone = [];
    for (const name of names) {
      const r = await readFile(proj.repo, branch2, `${dir}/${name}`); if (r.status === 404) continue; if (r.status !== 200) return respond(502, { error: 'UNAVAILABLE' });
      const had = (r.data && r.data.docs) || {}; if (!ids.some(id => had[id])) continue;
      const w = await updateRepoJson(proj.repo, branch2, `${dir}/${name}`, d => {
        d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
        for (const id of ids) if (d.docs[id]) { gone.push({ id, ...d.docs[id], removed: now, removedBy: who.email }); delete d.docs[id]; }
        return d;
      }, 'MyMISMO check-ins removed').catch(() => null);
      if (!w || w.error) return respond(502, { error: 'NOT_SAVED' });
      MM17_CI.delete(proj.repo + ':' + summit + ':' + name);
    }
    if (gone.length) await updateRepoJson(proj.repo, branch2, `scan/${summit}/removed-checkins.json`, d => {
      d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
      for (const { id, ...rest } of gone) d.docs[id] = rest;
      return d;
    }, 'MyMISMO removed check-ins kept').catch(() => null);
    return respond(200, { ok: true, removed: gone.length });
  }
  /* /scan/notes: Who I Met and Log a Touchpoint */
  if (!mmAllowed('notes', who.email, MM17_LIMITS.notes, now)) return respond(429, { error: 'TOO_MANY' });
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 100).map(n => n && typeof n === 'object' ? {
    id: mmStr(n.id, 40), kind: n.kind === 'touch' ? 'touch' : n.kind === 'met' ? 'met' : '', reg: MM17_REG.test(mmStr(n.reg, 12)) ? mmStr(n.reg, 12) : '',
    name: mmStr(n.name, 120), title: mmStr(n.title, 120), company: mmStr(n.company, 120), rate: ['Hot', 'Warm', 'Cold'].includes(n.rate) ? n.rate : '',
    note: mmStr(n.note, 1000), email: mmEmailOk(mmStr(n.email, 254)) ? mmStr(n.email, 254) : '', at: Number.isFinite(Number(n.at)) ? Math.min(Number(n.at), now) : now, deleted: n.deleted === true } : null)
    .filter(n => n && MM17_ID.test(n.id) && n.kind && (n.reg || n.name || n.deleted));
  if (items.some(n => n.kind === 'touch') && who.role !== 'staff') return respond(403, { error: 'NOT_ALLOWED', message: 'Touchpoints are for MISMO staff.' });
  if (!items.length) return respond(400, { error: 'INVALID', problems: ['Nothing to save.'] });
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', `scan/${summit}/notes/${mm17Hash(who.email)}.json`, d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {}; d.by = who.email;
    for (const n of items) { const { id, deleted, ...rest } = n; if (deleted) delete d.docs[id]; else d.docs[id] = { ...rest, saved: now }; }
    return d;
  }, 'MyMISMO scans').catch(() => null);
  if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'Kept on this phone; it’ll send when it can.' });
  const touch = items.filter(n => n.kind === 'touch' || n.deleted), gone = [];
  if (touch.length) {
    const t = await updateRepoJson(proj.repo, proj.branch || 'main', `scan/${summit}/touchpoints.json`, d => {
      d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
      for (const n of touch) { const { id, deleted, kind, ...rest } = n; const had = d.docs[id];
        if (deleted || kind !== 'touch') { if (had && had.by === who.email) { if (had.pic) gone.push(id); delete d.docs[id]; } }
        else d.docs[id] = { ...rest, by: who.email, byName: who.name, saved: now, ...(had && had.by === who.email && had.pic ? { pic: true } : {}) }; }
      return d;
    }, 'MyMISMO touchpoints').catch(() => null);
    /* a deleted touchpoint's picture is blanked, not left behind */
    for (const id of gone) await updateRepoJson(proj.repo, proj.branch || 'main', `scan/${summit}/touchpics/${id}.json`, () => ({ s: '', removed: now, by: who.email }), 'MyMISMO touchpoint picture removed').catch(() => null);
    if (!t || t.error) return respond(200, { ok: true, saved: items.length, warning: 'Saved, but the touchpoint list for Member 360 couldn’t be updated. It will be next time.' });
  }
  return respond(200, { ok: true, saved: items.length });
}
/* GET /mymismo/staff/stats[?summit=]  (Jonna, Nov 27, 2026: everything about MyMISMO lives in MISMO Media, with its
 * numbers on the Results page). Counts only: no names, emails or message text. The same people as Attendee Reports and
 * MISMO Trivia (alertSenders). With no summit, every summit in the attendee list. Trivia's numbers come from
 * /staff/trivia, which MISMO Media already reads for its MISMO Trivia tab.
 *   -> { at, phones: { summitAlerts, newsAlerts }, summits: [{ summit, signedIn, conversations, messages, alertsSent,
 *        alertsDelivered, checkins, sessions, scanners, met, touchpoints, photos: { submitted, picked, passed, sent },
 *        reports: { total, open } }] } */
async function mm17Stats(event, proj, headers) {
  const raw = (await projects().catch(() => ({})))[MM_PROJECT]; if (!raw) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  const staff = (Array.isArray(raw.alertSenders) ? raw.alertSenders : []).map(x => String(x).toLowerCase());
  if (t.error || !t.sub || t.kind || !staff.includes(String(t.sub).toLowerCase())) return respond(403, { error: 'NOT_ALLOWED' });
  const dir = await loadAccess();
  if (dir.error || !personByEmail(dir.people, t.sub) || tokenIsStale(t, personByEmail(dir.people, t.sub))) return respond(401, { error: 'SIGN_IN' });
  const branch = proj.branch || 'main', q = mmStr((event.queryStringParameters || {}).summit, 31);
  let ids = [q];
  if (!q) { const feed = await mmFeed(proj); if (feed.error) return respond(502, { error: 'UNAVAILABLE' }); ids = Object.keys(feed.summits); }
  else if (!MM_SUMMIT.test(q)) return respond(400, { error: 'INVALID' });
  const docsOf = r => (r.status === 200 && r.data && r.data.docs && typeof r.data.docs === 'object' && !Array.isArray(r.data.docs)) ? r.data.docs : {};
  const listDir = async path => ((await mm18ListDir(proj.repo, branch, path)) || []).filter(f => f && /^[a-f0-9]{20}\.json$/.test(f.name || '')).map(f => f.name);
  const [subs, alerts] = await Promise.all([readFile(proj.repo, branch, MM14_SUBS), readFile(proj.repo, branch, MM14_ALERTS)]);
  if ([subs, alerts].some(r => r.status !== 200 && r.status !== 404)) return respond(502, { error: 'UNAVAILABLE' });
  const subList = Object.values(docsOf(subs)), sent = (alerts.status === 200 && alerts.data && Array.isArray(alerts.data.alerts)) ? alerts.data.alerts : [];
  const out = [];
  for (const summit of ids) {
    const [ppl, msg, rep, ph, tp] = await Promise.all([mmPeoplePath(summit), mmMsgPath(summit), `att/${summit}/reports.json`, `photos/${summit}/index.json`, `scan/${summit}/touchpoints.json`].map(x => readFile(proj.repo, branch, x)));
    if ([ppl, msg, rep, ph, tp].some(r => r.status !== 200 && r.status !== 404)) return respond(502, { error: 'UNAVAILABLE' });
    const people = Object.values(docsOf(ppl)).filter(x => x && !x.deleted && !x.review);
    const threads = Object.values(docsOf(msg)).filter(x => x && Array.isArray(x.m));
    const reports = (rep.status === 200 && rep.data && Array.isArray(rep.data.reports)) ? rep.data.reports : [];
    const photos = Object.values(docsOf(ph)), count = st => photos.filter(x => x && x.status === st).length;
    const ci = {}; for (const f of await listDir(`scan/${summit}/checkins`)) { const r = await readFile(proj.repo, branch, `scan/${summit}/checkins/${f}`); Object.assign(ci, docsOf(r)); }
    const cis = Object.values(ci);
    let met = 0; for (const f of await listDir(`scan/${summit}/notes`)) { const r = await readFile(proj.repo, branch, `scan/${summit}/notes/${f}`); met += Object.values(docsOf(r)).filter(x => x && !x.deleted && x.kind === 'met').length; }
    const mine = sent.filter(a => a && a.summit === summit);
    out.push({ summit, signedIn: people.length, conversations: threads.length, messages: threads.reduce((n, x) => n + x.m.length, 0),
      alertsSent: mine.length, alertsDelivered: mine.reduce((n, a) => n + (Number(a.sent) || 0), 0),
      checkins: cis.length, sessions: new Set(cis.map(c => c && c.ses)).size, scanners: new Set(cis.map(c => c && c.by)).size,
      met, touchpoints: Object.values(docsOf(tp)).filter(x => x && !x.deleted).length,
      photos: { submitted: photos.length, picked: count('picked'), passed: count('passed'), sent: count('sent') },
      reports: { total: reports.length, open: reports.filter(x => x && x.status === 'open').length } });
  }
  return respond(200, { at: Date.now(), phones: { summitAlerts: subList.filter(x => x && x.summit).length, newsAlerts: subList.filter(x => x && x.news === true).length }, summits: out });
}
/* A touchpoint's picture (Jonna, Nov 28, 2026): MyMISMO sends it after the touchpoint itself, so Member 360 shows it */
const MM17_TOUCHPIC_MAX = 700_000;
async function mm17TouchPic(event, proj, who, now) {
  if (who.role !== 'staff') return respond(403, { error: 'NOT_ALLOWED', message: 'Touchpoints are for MISMO staff.' });
  if (String(event.body || '').length > MM17_TOUCHPIC_MAX + 2000) return respond(413, { error: 'TOO_LARGE', message: 'That picture is too large.' });
  const parsed = parseBody(event, MM17_TOUCHPIC_MAX + 2000); if (parsed.error) return parsed.error;
  const b = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {};
  const summit = mm17Summit(b.summit), id = mmStr(b.id, 40), remove = b.remove === true, data = String(b.data || '');
  if (!summit || !MM17_ID.test(id)) return respond(400, { error: 'INVALID', problems: ['Which touchpoint?'] });
  if (!remove && !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]{1000,700000}$/.test(data)) return respond(400, { error: 'INVALID', problems: ['That picture couldn’t be used.'] });
  if (!mmAllowed('touchpic', who.email, 120, now)) return respond(429, { error: 'TOO_MANY' });
  const branch = proj.branch || 'main', path = `scan/${summit}/touchpoints.json`;
  const tp = await readFile(proj.repo, branch, path); if (tp.status !== 200 && tp.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
  const doc = tp.data && tp.data.docs && tp.data.docs[id];
  if (!doc || doc.by !== who.email) return respond(409, { error: 'NOT_YET', message: 'The touchpoint goes first; the picture follows.' });
  const p1 = await updateRepoJson(proj.repo, branch, `scan/${summit}/touchpics/${id}.json`, () => remove ? { s: '', removed: now, by: who.email } : { s: data, by: who.email, at: now }, remove ? 'MyMISMO touchpoint picture removed' : 'MyMISMO touchpoint picture').catch(() => null);
  if (!p1 || p1.error) return respond(502, { error: 'NOT_SAVED', message: 'Kept on this phone; it’ll send when it can.' });
  const p2 = await updateRepoJson(proj.repo, branch, path, d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    const t = d.docs[id]; if (t && t.by === who.email) { if (remove) delete t.pic; else t.pic = true; }
    return d;
  }, 'MyMISMO touchpoints').catch(() => null);
  if (!p2 || p2.error) return respond(502, { error: 'NOT_SAVED', message: 'Kept on this phone; it’ll send when it can.' });
  return respond(200, { ok: true });
}
/* Member 360's people (Staff or Admin on Member 360) read MyMISMO's touchpoints, never write them */
async function mm17M360Who(headers) {
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  if (t.error || !t.sub || t.kind) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' }) };
  const dir = await loadAccess(); if (dir.error) return { error: respond(502, { error: 'UNAVAILABLE' }) };
  const person = personByEmail(dir.people, t.sub);
  if (!person || isExpired(person) || tokenIsStale(t, person)) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' }) };
  const ok = person.platformAdmin === true || ['admin', 'staff'].includes(normaliseRole((person.access || {})['member-360']));
  if (!ok) return { error: respond(403, { error: 'NOT_ALLOWED', message: 'For Member 360’s people.' }) };
  return { email: String(t.sub).toLowerCase() };
}
async function mm17ForM360(subPath, event, proj, headers) {
  const who = await mm17M360Who(headers); if (who.error) return who.error;
  const now = Date.now(), branch = proj.branch || 'main', q = event.queryStringParameters || {};
  if (!mmAllowed('m360read', who.email, MM17_LIMITS.read, now)) return respond(429, { error: 'TOO_MANY' });
  if (subPath === '/scan/touchpic') {
    const summit = mm17Summit(q.summit), id = mmStr(q.id, 40);
    if (!summit || !MM17_ID.test(id)) return respond(400, { error: 'INVALID' });
    const r = await readFile(proj.repo, branch, `scan/${summit}/touchpics/${id}.json`);
    if (r.status !== 200 || !r.data || !r.data.s) return respond(404, { error: 'NOT_FOUND' });
    return respond(200, { s: String(r.data.s) });
  }
  let summits; const feed = await mmFeed(proj);
  if (q.summit) { const one = mm17Summit(q.summit); if (!one) return respond(400, { error: 'INVALID' }); summits = [one]; }
  else {
    /* the summits in the attendee list, and any older one that still has a scan/ folder */
    const ls = await mm18ListDir(proj.repo, branch, 'scan').catch(() => null);
    if (feed.error && !ls) return respond(502, { error: 'UNAVAILABLE' });
    summits = [...new Set(Object.keys((!feed.error && feed.summits) || {}).concat((ls || []).map(f => String((f && f.name) || '').replace(/\/$/, ''))))].filter(x => MM_SUMMIT.test(x));
  }
  const items = []; let failed = 0;
  await Promise.all(summits.map(async s => {
    const r = await readFile(proj.repo, branch, `scan/${s}/touchpoints.json`);
    if (r.status === 404) return; if (r.status !== 200) { failed++; return; }
    for (const [id, t] of Object.entries((r.data && r.data.docs) || {})) if (t && typeof t === 'object' && !t.deleted) {
      /* what the phone left blank comes from the name tag's registration */
      const tag = t.reg && !feed.error ? mm17Person(feed, s, t.reg) || {} : {};
      items.push({ id, summit: s, reg: t.reg || '', name: t.name || tag.name || '', title: t.title || tag.title || '', company: t.company || tag.company || '', rate: t.rate || '', note: t.note || '',
        email: t.email || '', at: t.at || 0, by: t.by || '', byName: t.byName || '', saved: t.saved || 0, pic: t.pic === true });
    }
  }));
  if (failed && !items.length) return respond(502, { error: 'UNAVAILABLE' });
  items.sort((a, b) => (b.at || 0) - (a.at || 0));
  return respond(200, { items, summits, ...(failed ? { partial: true } : {}) });
}
async function mm17Photos(method, subPath, event, proj, headers, raw) {
  const now = Date.now(), branch = proj.branch || 'main', q = event.queryStringParameters || {};
  if (subPath === '/photos') {
    if (method !== 'POST') return respond(405, { error: 'METHOD' });
    if (String(event.body || '').length > MM17_PHOTO_MAX + 4000) return respond(413, { error: 'TOO_LARGE', message: 'That photo is too large.' });
    /* who: a signed-in attendee, or anyone with a MISMO Resources sign-in and MyMISMO */
    let by = null;
    const auth = headers['authorization'] || headers['Authorization'] || '';
    const at = auth.startsWith('Bearer ') ? verifyToken(auth.slice(7).trim(), mmSecret()) : { error: 'NO' };
    if (!at.error && at.kind === 'mymismo-attendee') { const w = mmWho(headers); if (w.error) return w.error; by = { kind: 'attendee', who: w.id, name: mmStr(w.name, 120), summit: w.summit }; }
    else { const s = await mm17Staff(headers); if (s.error) return s.error; by = { kind: 'staff', who: s.email, name: s.name }; }
    const parsed = parseBody(event, MM17_PHOTO_MAX + 4000); if (parsed.error) return parsed.error;
    const b = parsed.body && typeof parsed.body === 'object' ? parsed.body : {};
    const summit = mm17Summit(b.summit), data = String(b.data || '');
    const problems = [];
    if (!summit || (by.summit && by.summit !== summit)) problems.push('Which summit?');
    if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]{1000,2200000}$/.test(data)) problems.push('That photo couldn’t be used.');
    if (by.kind === 'attendee' && b.consent !== true) problems.push('Please check the box saying MISMO may use the photo.');
    if (problems.length) return respond(400, { error: 'INVALID', problems });
    if (!mmAllowed('photo', by.who, MM17_LIMITS.photo, now)) return respond(429, { error: 'TOO_MANY', message: 'That’s a lot of photos in an hour. Please wait a little.' });
    const id = 'P' + now.toString(36) + randomBytes(3).toString('hex');
    const p1 = await updateRepoJson(proj.repo, branch, `photos/${summit}/${id}.json`, () => ({ s: data }), 'MyMISMO summit photo').catch(() => null);
    if (!p1 || p1.error) return respond(502, { error: 'NOT_SAVED', message: 'Your photo couldn’t be sent just now. It’s still on your phone.' });
    const tags = (Array.isArray(b.tags) ? b.tags : []).map(x => mmStr(x, 80)).filter(Boolean).slice(0, 12);
    const p2 = await updateRepoJson(proj.repo, branch, `photos/${summit}/index.json`, d => {
      d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
      d.docs[id] = { by: by.kind, who: by.who, name: by.name, caption: mmStr(b.caption, 120), challenge: mmStr(b.challenge, 80), tags, consent: by.kind === 'attendee' ? true : b.consent === true, at: now, status: 'new' };
      return d;
    }, 'MyMISMO summit photo').catch(() => null);
    if (!p2 || p2.error) return respond(502, { error: 'NOT_SAVED', message: 'Your photo couldn’t be sent just now. It’s still on your phone.' });
    return respond(200, { ok: true, id });
  }
  /* reviewers only */
  const want = { '/photos/list': 'GET', '/photos/one': 'GET', '/photos/review': 'POST', '/photos/send': 'POST' }[subPath];
  if (!want) return respond(404, { error: 'NOT_FOUND' });
  if (method !== want) return respond(405, { error: 'METHOD' });
  const s = await mm17Staff(headers); if (s.error) return s.error;
  const reviewers = (Array.isArray(raw.mediaReviewers) ? raw.mediaReviewers : []).map(x => String(x).toLowerCase());
  if (!reviewers.includes(s.email)) return respond(403, { error: 'NOT_ALLOWED', message: 'Only the people Jonna named can review summit photos.' });
  if (!mmAllowed(method === 'GET' ? 'scanread' : 'review', s.email, method === 'GET' ? MM17_LIMITS.read : MM17_LIMITS.review, now)) return respond(429, { error: 'TOO_MANY' });
  if (method === 'GET') {
    const summit = mm17Summit(q.summit); if (!summit) return respond(400, { error: 'INVALID' });
    if (subPath === '/photos/one') {
      const id = mmStr(q.id, 40); if (!/^P[a-z0-9]{6,20}$/.test(id)) return respond(400, { error: 'INVALID' });
      const r = await readFile(proj.repo, branch, `photos/${summit}/${id}.json`); if (r.status !== 200 || !r.data || !r.data.s) return respond(404, { error: 'NOT_FOUND' });
      return respond(200, { s: String(r.data.s) });
    }
    const r = await readFile(proj.repo, branch, `photos/${summit}/index.json`); if (r.status !== 200 && r.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
    const items = Object.entries((r.data && r.data.docs) || {}).map(([id, p]) => ({ id, ...p, who: p.by === 'staff' ? p.who : undefined })).sort((a, c) => c.at - a.at);
    return respond(200, { items });
  }
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, summit = mm17Summit(b.summit); if (!summit) return respond(400, { error: 'INVALID' });
  if (subPath === '/photos/review') {
    const id = mmStr(b.id, 40), status = ['new', 'picked', 'passed'].includes(b.status) ? b.status : '';
    if (!/^P[a-z0-9]{6,20}$/.test(id) || !status) return respond(400, { error: 'INVALID' });
    let found = false;
    const w = await updateRepoJson(proj.repo, branch, `photos/${summit}/index.json`, d => {
      const p = d.docs && d.docs[id]; if (!p || p.status === 'sent') throw new Error('stop'); found = true;
      p.status = status; p.note = mmStr(b.note, 500); p.reviewedBy = s.email; p.reviewedAt = now; return d;
    }, 'MyMISMO summit photo reviewed').catch(() => null);
    if (!found) return respond(404, { error: 'NOT_FOUND' });
    if (!w || w.error) return respond(502, { error: 'NOT_SAVED' });
    return respond(200, { ok: true });
  }
  /* /photos/send: the picks to MISMO Media, only when a reviewer presses Send */
  if (!mmAllowed('send', s.email, MM17_LIMITS.send, now)) return respond(429, { error: 'TOO_MANY' });
  const inbox = mm17Inbox(raw.mediaInbox); if (!inbox) return respond(503, { error: 'NOT_SET_UP', message: 'MISMO Media’s inbox isn’t set up yet.' });
  MM_OWN_REPOS.add('/repos/' + inbox.repo + '/contents/' + String(inbox.dir).replace(/^\/+|\/+$/g, '') + '/');   /* the photos go to MISMO Media on MyMISMO's own GitHub budget */
  const r = await readFile(proj.repo, branch, `photos/${summit}/index.json`); if (r.status !== 200 && r.status !== 404) return respond(502, { error: 'UNAVAILABLE' });
  const picks = Object.entries((r.data && r.data.docs) || {}).filter(([, p]) => p && p.status === 'picked');
  if (!picks.length) return respond(400, { error: 'NOTHING_PICKED', message: 'Pick some photos first.' });
  const batch = new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + randomBytes(2).toString('hex'), sent = [];
  for (const [id, p] of picks) {
    const f = await readFile(proj.repo, branch, `photos/${summit}/${id}.json`); if (f.status !== 200 || !f.data || !f.data.s) continue;
    const b64 = String(f.data.s).replace(/^data:image\/jpeg;base64,/, '');
    const { status } = await github('PUT', `/repos/${inbox.repo}/contents/${inbox.dir}/${summit}/${batch}/${id}.jpg`, { message: 'Summit photo from MyMISMO', content: b64, branch: inbox.branch });
    if (status !== 200 && status !== 201) return respond(502, { error: 'NOT_SENT', message: 'The photos couldn’t be sent to MISMO Media just now. Please try again.' });
    sent.push({ id, file: `${batch}/${id}.jpg`, by: p.by, name: p.name, caption: p.caption || '', challenge: p.challenge || '', tags: p.tags || [], note: p.note || '', consent: p.consent === true, at: p.at });
  }
  if (!sent.length) return respond(502, { error: 'NOT_SENT' });
  const idx = await updateRepoJson(inbox.repo, inbox.branch, `${inbox.dir}/${summit}/${batch}.json`, () => ({ summit, sentBy: s.email, sentByName: s.name, sentAt: new Date(now).toISOString(), photos: sent }), 'Summit photos from MyMISMO').catch(() => null);
  if (!idx || idx.error) return respond(502, { error: 'NOT_SENT', message: 'The photos couldn’t be sent to MISMO Media just now. Please try again.' });
  await updateRepoJson(proj.repo, branch, `photos/${summit}/index.json`, d => {
    for (const x of sent) if (d.docs && d.docs[x.id]) { d.docs[x.id].status = 'sent'; d.docs[x.id].batch = batch; d.docs[x.id].sentAt = now; d.docs[x.id].sentBy = s.email; }
    return d;
  }, 'MyMISMO summit photos sent to MISMO Media').catch(() => null);
  return respond(200, { ok: true, batch, count: sent.length });
}
/* where MISMO Media's incoming photos go: a repository of the same owner, a plain folder path */
function mm17Inbox(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  if (typeof f.repo !== 'string' || !/^[^/]+\/[^/]+$/.test(f.repo) || !sameOwner(f.repo, process.env.PROJECTS_REPO)) return null;
  if (typeof f.dir !== 'string' || !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(f.dir) || f.dir.includes('..')) return null;
  return { repo: f.repo, branch: typeof f.branch === 'string' && /^[A-Za-z0-9._\/-]{1,60}$/.test(f.branch) ? f.branch : 'main', dir: f.dir };
}

/* --- slides --- */
function mm14slidesFeed(raw) { return raw ? feedOf(raw.slidesFeed) : null; }
const mm14slideCache = { at: 0, value: null };
async function mm14slideList(raw) {
  const f = mm14slidesFeed(raw); if (!f) return null;
  const now = Date.now(); if (mm14slideCache.value && now - mm14slideCache.at < 60_000) return mm14slideCache.value;
  const r = await readFile(f.repo, f.branch, f.path);
  if (r.status !== 200 || !r.data) return mm14slideCache.value || { error: true };
  mm14slideCache.at = now; mm14slideCache.value = { repo: f.repo, branch: f.branch, summits: r.data.summits || {} };
  return mm14slideCache.value;
}
const mm14files = (list, summit, session) => {
  const s = list.summits[summit]; const arr = s && s.sessions && Array.isArray(s.sessions[session]) ? s.sessions[session] : [];
  return arr.filter(x => x && typeof x.file === 'string' && /^data\/[A-Za-z0-9._-]+\.json$/.test(x.file) && !x.file.includes('..'));
};
async function mm14have(event, proj, headers) {
  const raw = await mm14raw(), list = await mm14slideList(raw); if (!list) return respond(404, { error: 'NOT_FOUND' });
  if (list.error) return respond(502, { error: 'UNAVAILABLE' });
  if (headers['origin'] && headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  if (!mmAllowed('have', mmIp(event), MM14_LIMITS.have, Date.now())) return respond(429, { error: 'TOO_MANY' });
  const summit = mmStr((event.queryStringParameters || {}).summit, 31); if (!MM_SUMMIT.test(summit)) return respond(400, { error: 'INVALID' });
  const out = {}, s = list.summits[summit];
  if (s && s.sessions) for (const id of Object.keys(s.sessions)) { const n = mm14files(list, summit, id).length; if (n) out[mmStr(id, 60)] = n; }
  return respond(200, { sessions: out });
}
async function mm14slides(event, proj, headers, subPath) {
  const raw = await mm14raw(), list = await mm14slideList(raw); if (!list) return respond(404, { error: 'NOT_FOUND' });
  if (list.error) return respond(502, { error: 'UNAVAILABLE' });
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const who = mmWho(headers); if (who.error) return who.error;
  if (!mmAllowed('slides', who.id, MM14_LIMITS.slides, Date.now())) return respond(429, { error: 'TOO_MANY' });
  const q = event.queryStringParameters || {}, session = mmStr(q.session, 60);
  const files = mm14files(list, who.summit, session);
  if (subPath === '/att/slides') return respond(200, { files: files.map((x, n) => ({ n, name: mmStr(x.name, 160), type: mmStr(x.type, 80), size: Number(x.size) || 0, parts: Number(x.parts) || 1 })) });
  const n = Number(q.n), part = Number(q.part || 0), x = files[n];
  if (!x || !Number.isInteger(part) || part < 0) return respond(404, { error: 'NOT_FOUND' });
  const head = await readFile(list.repo, list.branch, x.file);
  if (head.status !== 200 || !head.data) return respond(502, { error: 'UNAVAILABLE' });
  const c = head.data.chunked;
  if (!c) { if (part !== 0) return respond(404, { error: 'NOT_FOUND' }); return respond(200, { name: x.name, type: x.type, part: 0, parts: 1, s: String(head.data.s || head.data.src || '') }); }
  if (!/^[A-Za-z0-9]{1,20}$/.test(String(c.ver)) || !(part < Number(c.n))) return respond(404, { error: 'NOT_FOUND' });
  const p = await readFile(list.repo, list.branch, x.file.replace(/\.json$/, '') + '--' + c.ver + '-' + part + '.json');
  if (p.status !== 200 || !p.data) return respond(502, { error: 'UNAVAILABLE' });
  return respond(200, { name: mmStr(x.name, 160), type: mmStr(x.type, 80), part, parts: Number(c.n), s: String(p.data.s || '') });
}
export function __resetMyMismo14() { mm14slideCache.at = 0; mm14slideCache.value = null; }

/* =====================================================================================
 * MYMISMO TRIVIA: MONTHLY LEADERBOARD AND QUARTERLY CHAMPIONSHIP (relay request 15; Jonna Critchley, Nov 25, 2026)
 * Builds on relay requests 13 and 14 (the same mymismo entry in projects.json and the same private mymismo-data).
 *
 * Rules Jonna decided (Nov 25, 2026):
 *  - The leaderboard starts over on the 1st of every month (Eastern time). It ranks each player's single best round,
 *    and only Hard rounds of Mixed questions count.
 *  - Each quarter the three monthly champions play a Championship Board. If someone wins two months of the quarter,
 *    the later month's next-highest player takes the spot.
 *  - Finalists play on their own phone during a set window. Once they start, a set time runs on the server: one try,
 *    no pausing, no restarting.
 *  - Anyone can sign in to play with a six-digit code emailed to them (Jonna, Nov 25, 2026). The board shows the name
 *    they give as first name and last initial.
 *
 * The answers never leave the relay until a question is answered: the bank (with answers) is in the PRIVATE
 * mymismo-data, questions are handed out one at a time with the choices shuffled here, and every answer is timed here.
 *
 *   GET  /mymismo/trivia/ready                       -> { ok, month, quarter, secs, champ }          (no sign-in)
 *   POST /mymismo/trivia/code    { email, startedAt, website }   -> { ok }   (emails a sign-in code; same answer always)
 *   POST /mymismo/trivia/verify  { email, code, first, last }    -> { token, me: { id, name }, expiresAt }
 *   POST /mymismo/trivia/round                       -> { round, count: 10, secs: 15 }              (player)
 *   POST /mymismo/trivia/next    { round }           -> { n, cat, q, choices, secs }               (player)
 *   POST /mymismo/trivia/answer  { round, n, choice } -> { right, answer, points, streak, total, done, best }   (player)
 *   GET  /mymismo/trivia/board?month=YYYY-MM          -> { month, rows: [{ rank, name, score, right }], me? }
 *   GET  /mymismo/trivia/champ                        -> { quarter, opens, closes, minutes, open, finalists, standings? }
 *   POST /mymismo/trivia/champ/start                  -> { cats, values, deadline }                 (finalist, once)
 *   POST /mymismo/trivia/champ/pick   { cell }        -> { cell, cat, value, q, choices, left }     (finalist)
 *   POST /mymismo/trivia/champ/answer { cell, choice } -> { right, answer, points, total, left, done } (finalist)
 *   POST /mymismo/trivia/delete                       -> { ok }   (player: removes their name, every score they ever
 *                                                        posted and their question history; the app stores need this for
 *                                                        any app that lets people make an account)
 *
 * Where things live (mymismo-data, outside its writable and readable folders):
 *   trivia/questions.json      { questions: [{ id, cat, q, choices[4], answer, level, source, champ? }] }  (the approved set)
 *   trivia/codes.json          { docs: { <player id>: { h, exp, tries } } }
 *   trivia/players.json        { docs: { <player id>: { name, joined, at } } }   (no email is kept)
 *   trivia/rounds.json         { docs: { <round>: { p, ids[], perm[], at[], right[], pts[], streak, total, started } } }
 *   trivia/seen.json           { docs: { <player id>: [question ids, newest last, 400 at most] } }
 *   trivia/board-YYYY-MM.json  { docs: { <player id>: { name, best, right, at, rounds } } }
 *   trivia/champ-YYYY-Qn.json  { finalists: [{ p, name, month }], docs: { <player id>: { start, deadline, cells, open, total } } }
 * A player id is the first 16 hex characters of sha-256("mymismo-player:<email>").
 *
 * Settings, in projects.json's mymismo entry: "trivia": true switches every route on (404 NOT_FOUND until then), and
 * "triviaChamp": { "quarter": "2027-Q1", "opens": ISO time, "closes": ISO time, "minutes": 15 } sets the championship.
 * Limits per running copy: codes 5 an hour from one address, 3 an hour to one email, 300 an hour in all; verify 20 an
 * hour from one address (a code is spent after 5 wrong tries); rounds 30 an hour and answers 600 an hour per player;
 * board and champ reads 600 an hour from one address. The only email sent is the sign-in code, to the person who
 * asked for it (kind mymismo-trivia-code, through the same mail flow).
 * ===================================================================================== */
const MM15 = { plays: 'trivia/plays.json', codes: 'trivia/codes.json', players: 'trivia/players.json', bank: 'trivia/questions.json', seen: 'trivia/seen.json' };
const MM15_LIMITS = { code: 600, codeEmail: 3, codeAll: 1500, verify: 1500, round: 30, answer: 600, read: 600, champ: 120, readAddr: 12000 };   /* relay request 24: readAddr, the leaderboard per address (a room on one wifi) */   /* per address: see MM_LIMITS */
/* Jonna, Nov 25-26, 2026: Hard is played on the Board; the monthly leaderboard and Head to Head are both the Board */
const MM15_NET_MS = 1000, MM15_PLAY_SECS = 20, MM15_PLAY_STALE = 86_400_000;
/* relay request 16 (Jonna, Nov 26, 2026): a 3-minute round clock on the Board, then the Final Square: the category,
   a wager up to the player's total (up to 1,000 at zero or below), the answer, 30 seconds to type the question. */
const MM16_ROUND_MS = 2 * 60_000 + 3_000, MM16_FINAL_SECS = 30, MM16_FINAL_MAX_LOW = 1000;
const MM15_VALUES = [200, 400, 600, 800, 1000];
const mm15Secret = () => createHmac('sha256', process.env.AUTH_SECRET || '').update('mymismo-player-token-v1').digest('hex');
const mm15IdOf = email => createHash('sha256').update('mymismo-player:' + email).digest('hex').slice(0, 16);
const mm15Hash = code => createHash('sha256').update('mymismo-trivia-code:' + String(code)).digest('hex');
const mm15Board = m => `trivia/board-${m}.json`, mm15ChampPath = q => `trivia/champ-${q}.json`;
const MM15_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/, MM15_QUARTER = /^\d{4}-Q[1-4]$/;
/* the month and quarter, in Eastern time */
function mm15Month(now) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit' }).formatToParts(new Date(now));
  return p.find(x => x.type === 'year').value + '-' + p.find(x => x.type === 'month').value;
}
const mm15QuarterOf = m => m.slice(0, 4) + '-Q' + Math.ceil(Number(m.slice(5)) / 3);
const mm15MonthsOf = q => { const y = q.slice(0, 4), k = Number(q.slice(6)); return [1, 2, 3].map(i => y + '-' + String((k - 1) * 3 + i).padStart(2, '0')); };
const mm15Show = (first, last) => (mmStr(first, 40) + (mmStr(last, 40) ? ' ' + mmStr(last, 40)[0].toUpperCase() + '.' : '')).trim();
function mm15Shuffle(n) { const a = [...Array(n).keys()]; for (let i = n - 1; i > 0; i--) { const j = randomInt(0, i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }

async function mm15Raw() { const raw = (await projects())[MM_PROJECT]; return raw && raw.trivia === true ? raw : null; }
function mm15ChampCfg(raw) {
  const c = raw && raw.triviaChamp; if (!c || typeof c !== 'object') return null;
  const opens = Date.parse(c.opens), closes = Date.parse(c.closes), minutes = Number(c.minutes);
  if (!MM15_QUARTER.test(String(c.quarter)) || !Number.isFinite(opens) || !(closes > opens) || !(minutes >= 1 && minutes <= 120)) return null;
  return { quarter: c.quarter, opens, closes, minutes };
}
const mm15BankCache = { at: 0, value: null };
async function mm15Bank(proj) {
  const now = Date.now(); if (mm15BankCache.value && now - mm15BankCache.at < 300_000) return mm15BankCache.value;
  const r = await readFile(proj.repo, proj.branch || 'main', MM15.bank);
  if (r.status !== 200 || !r.data) return mm15BankCache.value || { error: true };
  const qs = (Array.isArray(r.data.questions) ? r.data.questions : []).filter(q => q && typeof q.id === 'string' && typeof q.q === 'string' && typeof q.cat === 'string'
    && Array.isArray(q.choices) && q.choices.length === 4 && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < 4);
  const finals = (Array.isArray(r.data.finals) ? r.data.finals : []).filter(f => f && typeof f.id === 'string' && typeof f.cat === 'string' && typeof f.clue === 'string'
    && Array.isArray(f.answers) && f.answers.length && typeof f.response === 'string');
  mm15BankCache.at = now; mm15BankCache.value = { qs, byId: new Map(qs.map(q => [q.id, q])), finals, finalById: new Map(finals.map(f => [f.id, f])) };
  return mm15BankCache.value;
}
function mm15Who(headers) {
  const auth = headers['authorization'] || headers['Authorization'] || '';
  if (!auth.startsWith('Bearer ') || !process.env.AUTH_SECRET) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in to play.' }) };
  const t = verifyToken(auth.slice(7).trim(), mm15Secret());
  if (t.error || t.kind !== 'mymismo-player' || !MM_ID.test(String(t.sub))) return { error: respond(401, { error: 'SIGN_IN', message: 'Please sign in to play.' }) };
  return { id: t.sub, name: mmStr(t.n, 60), review: t.rv === 1 };
}
const mm15Docs = d => { d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {}; return d.docs; };
const mm15Busy = () => respond(502, { error: 'UNAVAILABLE', message: 'Trivia is briefly unavailable. Please try again in a minute.' });

/* --- sign-in: an emailed six-digit code, for anyone --- */
async function mm15Code(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now(), started = Number(b.startedAt), fine = respond(200, { ok: true });
  if (String(b.website || '').trim() || !Number.isFinite(started) || now - started < MM_MIN_MS) return fine;
  const email = mmStr(b.email, 254).toLowerCase();
  if (!mmEmailOk(email)) return respond(400, { error: 'INVALID', problems: ['That email address doesn’t look right.'] });
  if (!mmAllowed('t-code', mmIp(event), MM15_LIMITS.code, now) || !mmAllowed('t-codeAll', 'all', MM15_LIMITS.codeAll, now))
    return respond(429, { error: 'TOO_MANY', message: 'Too many codes asked for from here. Please wait a few minutes.' });
  if (!mmAllowed('t-codeEmail', email, MM15_LIMITS.codeEmail, now)) return fine;
  if (await mm15Review(email).catch(() => null)) return fine;   /* the app reviewers' sign-in uses its fixed code */
  const id = mm15IdOf(email), code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', mm18Shard(proj.repo, MM15.codes, id), d => {
    const docs = mm15Docs(d);
    for (const [k, v] of Object.entries(docs)) if (!v || !(v.exp > now - 86_400_000)) delete docs[k];
    docs[id] = { h: mm15Hash(code), exp: now + MM_CODE_TTL_MS, tries: 0 };
    return d;
  }, 'MyMISMO Trivia sign-in code').catch(() => null);
  if (!w || w.error) return mm15Busy();
  const t = `Hello,\n\nYour MyMISMO Trivia sign-in code is ${code}. It works once, for 15 minutes.\n\nIf you didn’t ask for it, you can ignore this email.\n\nMISMO`;
  await sendMail({ kind: 'mymismo-trivia-code', to: email, subject: `${code} is your MyMISMO Trivia sign-in code`, text: t, html: htmlOf(t) }).catch(e => console.warn('trivia code mail:', e && e.message));
  return fine;
}
async function mm15Verify(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, now = Date.now();
  if (!mmAllowed('t-verify', mmIp(event), MM15_LIMITS.verify, now)) return respond(429, { error: 'TOO_MANY', message: 'Too many tries from here. Please wait a few minutes.' });
  const email = mmStr(b.email, 254).toLowerCase(), code = mmStr(b.code, 12).replace(/\s+/g, ''), name = mm15Show(b.first, b.last);
  if (mm15Bad(name, await mm15Words().catch(() => []))) return respond(400, { error: 'NOT_ALLOWED_WORDS', problems: ['Please use your real name.'] });
  const wrong = respond(401, { error: 'WRONG_CODE', message: 'That code isn’t right, or it has expired. Ask for a new one.' });
  if (!mmEmailOk(email) || !/^\d{6}$/.test(code)) return wrong;
  const id = mm15IdOf(email);
  let good = false, refused = false;
  const rv = await mm15Review(email).catch(() => null);
  if (rv) { if (!mm15ReviewOk(rv, code)) return wrong; good = true; }
  else {
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', mm18Shard(proj.repo, MM15.codes, id), d => {
    const docs = mm15Docs(d), c = docs[id];
    if (!c || !(c.exp > now) || c.tries >= MM_CODE_TRIES) { refused = true; throw new Error('stop'); }
    if (hashesMatch(c.h, mm15Hash(code))) { good = true; delete docs[id]; } else c.tries = (c.tries || 0) + 1;
    return d;
  }, 'MyMISMO Trivia sign-in').catch(() => (refused ? { refused: true } : { error: 'THROWN' }));
  if (refused) return wrong;
  if (!w || w.error) return mm15Busy();
  }
  if (!good) return wrong;
  const p = await updateRepoJson(proj.repo, proj.branch || 'main', MM15.players, d => {
    const docs = mm15Docs(d), cur = docs[id];
    docs[id] = { name: rv ? 'App Review' : (name || (cur && cur.name) || 'Player'), joined: (cur && cur.joined) || now, at: now, ...(rv ? { review: true } : {}) };
    return d;
  }, 'MyMISMO Trivia player signed in').catch(() => null);
  if (!p || p.error) return mm15Busy();
  const me = p.data.docs[id], exp = Math.floor((now + 180 * 86_400_000) / 1000);
  const token = signToken({ kind: 'mymismo-player', sub: id, n: me.name, ...(rv ? { rv: 1 } : {}), iat: Math.floor(now / 1000), exp }, mm15Secret());
  return respond(200, { token, me: { id, name: me.name }, expiresAt: new Date(exp * 1000).toISOString() });
}

/* --- relay request 25 (Jonna, Dec 7, 2026: "why would i have to sign in again for the trivia if i'm already signed in"):
 * someone already signed in to MyMISMO, as a summit attendee (the emailed attendee code) or as MISMO staff, a facilitator
 * or a contractor (MISMO Resources, or MyMISMO's own staff session from request 23), gets a Trivia player token straight
 * from that sign-in, with no second code. The player is the same one an emailed Trivia code for that address gives
 * (mm15IdOf(email)), so scores, Head to Head games and contacts carry over. No email is sent. */
async function mm25Session(event, proj, headers) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body || {}, now = Date.now();
  if (!mmAllowed('t-verify', mmIp(event), MM15_LIMITS.verify, now)) return respond(429, { error: 'TOO_MANY', message: 'Too many tries from here. Please wait a few minutes.' });
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const signIn = respond(401, { error: 'SIGN_IN', message: 'Please sign in again.' });
  if (!auth.startsWith('Bearer ')) return signIn;
  const raw = auth.slice(7).trim();
  let email = '', full = '';
  const at = verifyToken(raw, mmSecret());
  if (!at.error && at.kind === 'mymismo-attendee') {
    const w = mmWho(headers); if (w.error) return w.error;
    if (w.review) return respond(403, { error: 'NOT_ALLOWED', message: 'Use the Trivia sign-in.' });
    email = String(w.email || '').toLowerCase(); full = mmStr(w.name, 120);
  } else {
    let t = verifyToken(raw, process.env.AUTH_SECRET);
    if (t.error || t.kind) t = mm23Session(headers) || t;
    if (t.error || !t.sub || t.kind) return signIn;
    const dir = await loadAccess(); if (dir.error) return mm15Busy();
    const person = personByEmail(dir.people, t.sub);
    if (!person || isExpired(person) || tokenIsStale(t, person)) return signIn;
    email = String(t.sub).toLowerCase(); full = mmStr(person.name || '', 120);
  }
  if (!mmEmailOk(email)) return signIn;
  const words = String(full).trim().split(/\s+/).filter(Boolean);
  const name = mm15Show(b.first || words[0] || '', b.last || (words.length > 1 ? words[words.length - 1] : ''));
  if (name && mm15Bad(name, await mm15Words().catch(() => []))) return respond(400, { error: 'NOT_ALLOWED_WORDS', problems: ['Please use your real name.'] });
  const id = mm15IdOf(email);
  const p = await updateRepoJson(proj.repo, proj.branch || 'main', MM15.players, d => {
    const docs = mm15Docs(d), cur = docs[id];
    docs[id] = { name: (cur && cur.name && !b.first) ? cur.name : (name || (cur && cur.name) || 'Player'), joined: (cur && cur.joined) || now, at: now };
    return d;
  }, 'MyMISMO Trivia player signed in (from their MyMISMO sign-in)').catch(() => null);
  if (!p || p.error) return mm15Busy();
  const me = p.data.docs[id], exp = Math.floor((now + 180 * 86_400_000) / 1000);
  const token = signToken({ kind: 'mymismo-player', sub: id, n: me.name, iat: Math.floor(now / 1000), exp }, mm15Secret());
  return respond(200, { token, me: { id, name: me.name }, expiresAt: new Date(exp * 1000).toISOString() });
}

/* --- the ranked Board (Jonna, Nov 25, 2026): the monthly leaderboard is each player's best Board ---------------------
 * Six categories, five squares (200 to 1,000; 200 and 400 lean on Medium questions, 600 up on Hard). A right answer adds
 * the square's value, a wrong one takes it away, and letting the 20-second clock run out costs nothing. One hidden square
 * of 600 or more counts double. The board ends when every square is played or the player ends it; its score goes on
 * the month's board (the month it was started) if it's their best. One board at a time per player, kept in
 * trivia/plays.json; starting a new board scores an unfinished one first. The clock runs on the server. */
function mm15PlayBoard(qs, seen, finals) {
  const have = new Set(seen), pool = qs.filter(q => !q.champ), want = [[1, 2, 3], [2, 1, 3], [2, 3, 1], [3, 2, 1], [3, 2, 1]];   /* Jonna, Nov 27, 2026: 200 easy, up to 1,000 hard */
  const cats = [...new Set(pool.map(q => q.cat))].filter(c => pool.filter(q => q.cat === c).length >= MM15_VALUES.length).slice(0, 6);
  if (cats.length < 6) return null;
  const used = new Set(), cells = {};
  cats.forEach((c, i) => MM15_VALUES.forEach((v, j) => {
    let q = null;
    for (const fresh of [true, false]) { for (const w of want[j]) {
      const fits = pool.filter(x => x.cat === c && Number(x.level || 2) === w && !used.has(x.id) && have.has(x.id) !== fresh);
      if (fits.length) { q = fits[randomInt(0, fits.length)]; break; } } if (q) break; }
    used.add(q.id); cells[i + '-' + j] = { id: q.id, perm: mm15Shuffle(4), value: v };
  }));
  const big = Object.keys(cells).filter(k => cells[k].value >= 600); cells[big[randomInt(0, big.length)]].dbl = true;
  const fs = Array.isArray(finals) ? finals : [], fresh = fs.filter(f => !have.has(f.id));
  const final = (fresh.length ? fresh : fs)[randomInt(0, Math.max(1, (fresh.length ? fresh : fs).length))];
  return { cats, cells, ...(final ? { final: final.id } : {}) };
}
const mm15PlayLeft = (pl, now) => Math.max(0, MM15_PLAY_SECS * 1000 - (now - pl.openAt));
function mm15PlayView(pl, now) {
  const played = {}; for (const [k, x] of Object.entries(pl.picked)) played[k] = { right: x.right, points: x.points };
  return { active: true, cats: pl.cats, values: MM15_VALUES, secs: MM15_PLAY_SECS, total: pl.total, right: pl.right, played, open: pl.open, left: pl.open ? mm15PlayLeft(pl, now) : 0, squares: Object.keys(pl.cells).length,
    roundLeft: pl.roundEnds ? Math.max(0, pl.roundEnds - now) : null, phase: pl.phase || 'board', ...(pl.phase === 'final' ? { final: mm16FinalView(pl, now) } : {}) };
}
/* an open square whose clock ran out counts as no answer (0) */
function mm16FinalMax(pl) { return pl.total > 0 ? pl.total : MM16_FINAL_MAX_LOW; }
function mm16FinalView(pl, now) { return { cat: pl.finalCat || null, max: mm16FinalMax(pl), wager: pl.wager === undefined ? null : pl.wager, left: pl.finalAt ? Math.max(0, MM16_FINAL_SECS * 1000 - (now - pl.finalAt)) : null }; }
/* the board part is over (every square, End Game or the round clock): on to the Final Square, if there's one to play */
function mm16ToFinal(pl, bank) {
  const f = pl.final && bank.finalById && bank.finalById.get(pl.final);
  if (!f || !Object.keys(pl.picked).length) return false;
  pl.phase = 'final'; pl.finalCat = f.cat; return true;
}
/* the typed question: "What is" and "the" optional, punctuation ignored, a small slip in a longer answer counts, numbers exact */
function mm16Norm(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/%/g, ' percent ')
    .replace(/[^a-z0-9 ]+/g, ' ').replace(/^\s*(what|who|where|when|which)\s*(s|is|are|was|were)?\b/, ' ').replace(/\b(the|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();
}
function mm16Lev(a, b) { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length]; }
export function mm16FinalRight(typed, answers) {
  const t = mm16Norm(typed); if (!t) return false;
  return (answers || []).some(a0 => {
    const a = mm16Norm(a0); if (!a) return false; if (t === a) return true;
    if (/^\d/.test(a)) return (' ' + t + ' ').includes(' ' + a + ' ') && t.replace(/\D/g, '') === a.replace(/\D/g, '');
    if (a.length >= 4 && (' ' + t + ' ').includes(' ' + a + ' ')) return true;
    const slack = a.length >= 12 ? 2 : a.length >= 6 ? 1 : 0;
    return slack > 0 && mm16Lev(t, a) <= slack;
  });
}
function mm15PlayLapse(pl, now) { if (pl.open && now - pl.openAt > MM15_PLAY_SECS * 1000 + MM15_NET_MS) { pl.picked[pl.open] = { right: false, points: 0, late: true, at: now }; pl.open = null; pl.ms = (pl.ms || 0) + MM15_PLAY_SECS * 1000; } }
/* a fresh play of a board; Head to Head games hand both players the same board */
async function mm15PlayCreate(proj, key, board, now) {
  let view = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', mm18Shard(proj.repo, MM15.plays, String(key).split(':')[0]), d => {
    const docs = mm15Docs(d); docs[key] = { start: now, cats: board.cats, cells: board.cells, picked: {}, open: null, openAt: 0, total: 0, right: 0, ms: 0, roundEnds: now + MM16_ROUND_MS, ...(board.final ? { final: board.final } : {}) };
    view = mm15PlayView(docs[key], now); return d;
  }, 'MyMISMO Trivia Head to Head board started').catch(() => null);
  return w && !w.error ? view : null;
}
/* a finished (or ended, or replaced) board: on the month's leaderboard if it's the player's best, and its questions remembered */
async function mm15PlayRecord(proj, who, pl, now) {
  const ids = Object.keys(pl.picked).map(k => pl.cells[k] && pl.cells[k].id).filter(Boolean);
  if (ids.length) await updateRepoJson(proj.repo, proj.branch || 'main', MM15.seen, d => {
    const docs = mm15Docs(d), list = Array.isArray(docs[who.id]) ? docs[who.id].filter(x => !ids.includes(x)) : [];
    docs[who.id] = [...list, ...ids].slice(-400); return d;
  }, 'MyMISMO Trivia questions seen').catch(() => null);
  if (who.review || !ids.length) return { saved: false };   /* the app reviewers never go on the board; an untouched board isn't a game */
  const month = mm15Month(pl.start); let best = 0;
  const bw = await updateRepoJson(proj.repo, proj.branch || 'main', mm15Board(month), d => {
    const docs = mm15Docs(d), cur = docs[who.id] || { best: 0, right: 0, rounds: 0 };
    cur.rounds = (cur.rounds || 0) + 1; cur.name = who.name || cur.name || 'Player';
    if (pl.total > (cur.best || 0)) { cur.best = pl.total; cur.right = pl.right; cur.at = now; }
    best = cur.best; docs[who.id] = cur; return d;
  }, 'MyMISMO Trivia Board finished').catch(() => null);
  await updateRepoJson(proj.repo, proj.branch || 'main', MM15.players, d => {   /* the months played, so deleting an account finds every board */
    const p = mm15Docs(d)[who.id]; if (p) p.months = [...new Set([...(Array.isArray(p.months) ? p.months : []), month])].filter(m => MM15_MONTH.test(m)).slice(-120); return d;
  }, 'MyMISMO Trivia month played').catch(() => null);
  if (!bw || bw.error) return { saved: false, month };
  return { saved: true, month, best, newBest: pl.total >= best && pl.total > 0 };
}
/* A Head to Head game is played the same way, with { game } on each call: that player's board for that game is kept
   under "<player>:<game>", and when it's finished (or ended) its score goes to the game, never the leaderboard. */
async function mm15Play(method, step, event, proj, headers, who) {
  const now = Date.now(), branch = proj.branch || 'main';
  const pb = method === 'GET' ? null : parseBody(event, MM_MAX_BYTES);
  const game = mmStr(method === 'GET' ? (event.queryStringParameters || {}).game : (pb && !pb.error && pb.body && pb.body.game), 24);
  if (game && !MM16_GAME.test(game)) return respond(400, { error: 'INVALID' });
  if (game && step === 'start') return respond(400, { error: 'INVALID', message: 'A Head to Head board starts from the game.' });
  const key = game ? who.id + ':' + game : who.id;
  if (method === 'GET') {   /* pick up where you left off */
    if (!mmAllowed('t-read', who.id, MM15_LIMITS.read, now)) return respond(429, { error: 'TOO_MANY' });
    const r = await readFile(proj.repo, branch, mm18Shard(proj.repo, MM15.plays, who.id)); if (r.status !== 200 && r.status !== 404) return mm15Busy();
    const pl = r.data && r.data.docs && r.data.docs[key];
    if (!pl || now - pl.start > MM15_PLAY_STALE) return respond(200, { active: false });
    const copy = JSON.parse(JSON.stringify(pl)); mm15PlayLapse(copy, now);
    return respond(200, mm15PlayView(copy, now));
  }
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  if (!mmAllowed(step === 'start' ? 't-round' : 't-answer', who.id, step === 'start' ? MM15_LIMITS.round : MM15_LIMITS.answer, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a bit.' });
  const bank = await mm15Bank(proj); if (bank.error) return mm15Busy();
  const b = pre.body, cell = mmStr(b.cell, 5), choice = b.choice === null || b.choice === undefined ? -1 : Number(b.choice);
  if ((step === 'pick' || step === 'answer') && !/^[0-5]-[0-4]$/.test(cell)) return respond(400, { error: 'INVALID' });
  const wager = Number(b.wager), typed = mmStr(b.text, 120);
  if (step === 'wager' && (!Number.isFinite(wager) || wager < 0)) return respond(400, { error: 'INVALID', message: 'Pick a wager.' });
  if (step === 'answer' && (!Number.isInteger(choice) || choice < -1 || choice > 3)) return respond(400, { error: 'INVALID' });
  let board = null;
  if (step === 'start') {
    const picks = await readFile(proj.repo, branch, MM15.seen); if (picks.status !== 200 && picks.status !== 404) return mm15Busy();
    board = mm15PlayBoard(bank.qs, (picks.data && picks.data.docs && picks.data.docs[who.id]) || [], bank.finals);
    if (!board) return respond(503, { error: 'NOT_READY', message: 'The Board opens once there are enough questions in six categories.' });
  }
  let out = null, stop = null, finished = null;
  const no = (status, error, message) => { stop = respond(status, { error, message }); throw new Error('stop'); };
  const w = await updateRepoJson(proj.repo, branch, mm18Shard(proj.repo, MM15.plays, who.id), d => {
    const docs = mm15Docs(d);
    for (const [k, v] of Object.entries(docs)) if (!v || now - v.start > MM15_PLAY_STALE * 7) delete docs[k];   /* long-abandoned boards */
    const pl = docs[key];
    if (step === 'start') {
      if (pl) { mm15PlayLapse(pl, now); finished = pl; }   /* an unfinished board is scored before the new one */
      docs[who.id] = { start: now, cats: board.cats, cells: board.cells, picked: {}, open: null, openAt: 0, total: 0, right: 0, roundEnds: now + MM16_ROUND_MS, ...(board.final ? { final: board.final } : {}) };
      out = mm15PlayView(docs[who.id], now); return d;
    }
    if (!pl) no(409, 'NOT_STARTED', 'Start a board first.');
    if (!(step === 'answer' && pl.open === cell)) mm15PlayLapse(pl, now);   /* a late answer to the open square is scored below, as 0 */
    /* the Final Square (relay request 16) */
    if (pl.phase === 'final') {
      const f = bank.finalById.get(pl.final);
      if (step === 'skip' || step === 'end' || !f) { finished = pl; delete docs[key]; out = { done: true, total: pl.total, right: pl.right, finalSkipped: true }; return d; }
      if (step === 'wager') {
        if (pl.wager !== undefined) no(409, 'ALREADY', 'Your wager is locked in.');
        pl.wager = Math.min(Math.floor(wager), mm16FinalMax(pl)); pl.finalAt = now;
        out = { final: true, cat: f.cat, clue: f.clue, wager: pl.wager, secs: MM16_FINAL_SECS }; return d;
      }
      if (step === 'say') {
        if (pl.wager === undefined) no(409, 'NO_WAGER', 'Lock in a wager first.');
        const late = now - pl.finalAt > MM16_FINAL_SECS * 1000 + MM15_NET_MS, right = !late && mm16FinalRight(typed, f.answers);
        const points = right ? pl.wager : -pl.wager;   /* no answer, or too late, counts as wrong */
        pl.total += points; pl.finalRight = right; finished = pl; delete docs[key];
        out = { final: true, right, late, points, total: pl.total, response: mmStr(f.response, 200), done: true, source: mmStr(f.source, 300) }; return d;
      }
      no(409, 'FINAL', 'It’s the Final Square now.');
    }
    if (step === 'wager' || step === 'say' || step === 'skip') no(409, 'NOT_FINAL', 'The Final Square comes after the board.');
    if (step === 'end') {
      if (mm16ToFinal(pl, bank)) { out = { done: false, final: mm16FinalView(pl, now), total: pl.total }; return d; }
      finished = pl; delete docs[key]; out = { done: true, total: pl.total, right: pl.right }; return d;
    }
    if (step === 'pick' && !pl.open && pl.roundEnds && now > pl.roundEnds) {   /* the round clock ran out: no new squares */
      if (mm16ToFinal(pl, bank)) { out = { roundOver: true, done: false, final: mm16FinalView(pl, now), total: pl.total }; return d; }
      finished = pl; delete docs[key]; out = { roundOver: true, done: true, total: pl.total, right: pl.right }; return d;
    }
    const x = pl.cells[cell]; if (!x) no(400, 'INVALID');
    if (pl.picked[cell]) no(409, 'ALREADY', 'That square was already played.');
    const q = bank.byId.get(x.id); if (!q) no(502, 'UNAVAILABLE');
    const value = x.dbl ? x.value * 2 : x.value;
    if (step === 'pick') {
      if (pl.open && pl.open !== cell) no(409, 'OPEN', 'Answer the square you opened first.');
      if (!pl.open) { pl.open = cell; pl.openAt = now; }   /* opening it again never restarts the clock */
      out = { cell, cat: pl.cats[Number(cell[0])], value, double: !!x.dbl, q: q.q, choices: x.perm.map(i => q.choices[i]), secs: MM15_PLAY_SECS, left: mm15PlayLeft(pl, now) };
      /* relay request 16 (Jonna, Nov 26, 2026): the Board shows the answer and players pick the question */
      if (typeof q.clue === 'string' && Array.isArray(q.responses) && q.responses.length === q.choices.length) { out.clue = q.clue; out.responses = x.perm.map(i => String(q.responses[i])); }
      return d;
    }
    if (pl.open !== cell) no(409, 'NOT_OPEN', 'Open that square first.');
    const late = now - pl.openAt > MM15_PLAY_SECS * 1000 + MM15_NET_MS, right = !late && choice >= 0 && x.perm[choice] === q.answer;
    const points = right ? value : (late || choice < 0 ? 0 : -value);
    pl.picked[cell] = { right, points, at: now }; pl.open = null; pl.total += points; if (right) pl.right++;
    pl.ms = (pl.ms || 0) + Math.min(now - pl.openAt, MM15_PLAY_SECS * 1000);   /* time spent answering: a Head to Head tie-break */
    const done = Object.keys(pl.picked).length >= Object.keys(pl.cells).length;
    out = { right, answer: x.perm.indexOf(q.answer), points, late, total: pl.total, done, source: mmStr(q.source, 300) };
    const over = pl.roundEnds && now > pl.roundEnds;   /* the last square can be finished after the round clock runs out */
    if ((done || over) && mm16ToFinal(pl, bank)) { out.done = false; out.roundOver = !!over; out.final = mm16FinalView(pl, now); return d; }
    if (done || over) { out.done = true; out.roundOver = !!over; finished = pl; delete docs[key]; }
    return d;
  }, 'MyMISMO Trivia Board ' + step).catch(() => (stop ? { stop: true } : null));
  if (stop) return stop;
  if (!w || w.error) return mm15Busy();
  if (finished && game) { const view = await mm16Record(proj, who, game, finished, now); out = { ...out, done: true, h2h: true, saved: !!view, game: view }; }
  else if (finished) { const rec = await mm15PlayRecord(proj, who, finished, now); if (step !== 'start') out = { ...out, ...rec }; }
  return respond(200, out);
}
function mm15Rank(docs) {
  return Object.entries(docs || {}).filter(([, v]) => v && v.best > 0)
    .sort((a, b) => b[1].best - a[1].best || (a[1].at || 0) - (b[1].at || 0))   /* a tie goes to whoever got there first */
    .map(([p, v], i) => ({ p, rank: i + 1, name: mmStr(v.name, 60), score: v.best, right: v.right || 0 }));
}
async function mm15BoardRead(event, proj, headers) {
  if (headers['origin'] && headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  if (!mmAllowed('t-read-addr', mmIp(event), MM15_LIMITS.readAddr, Date.now())) return respond(429, { error: 'TOO_MANY' });
  const q = event.queryStringParameters || {}, month = q.month ? mmStr(q.month, 7) : mm15Month(Date.now());
  if (!MM15_MONTH.test(month)) return respond(400, { error: 'INVALID' });
  const r = await readFile(proj.repo, proj.branch || 'main', mm15Board(month)); if (r.status !== 200 && r.status !== 404) return mm15Busy();
  const all = mm15Rank(r.data && r.data.docs), out = { month, players: all.length, rows: all.slice(0, 25).map(({ p, ...x }) => x) };
  const auth = headers['authorization'] || headers['Authorization'] || '';
  if (auth) { const who = mm15Who(headers); if (!who.error) { const m = all.find(x => x.p === who.id); out.me = m ? { rank: m.rank, score: m.score } : null; } }
  return respond(200, out);
}

/* --- the quarterly championship --- */
async function mm15Finalists(proj, quarter) {
  const ranks = [];
  for (const m of mm15MonthsOf(quarter)) {
    const r = await readFile(proj.repo, proj.branch || 'main', mm15Board(m)); if (r.status !== 200 && r.status !== 404) return null;
    ranks.push([m, mm15Rank(r.data && r.data.docs)]);
  }
  const out = [], taken = new Set();
  for (const [month, rows] of ranks) { const x = rows.find(y => !taken.has(y.p)); if (x) { taken.add(x.p); out.push({ p: x.p, name: x.name, month }); } }
  return out;
}
async function mm15Champ(event, proj, headers, raw) {
  if (headers['origin'] && headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  if (!mmAllowed('t-read-addr', mmIp(event), MM15_LIMITS.readAddr, Date.now())) return respond(429, { error: 'TOO_MANY' });
  const c = mm15ChampCfg(raw), now = Date.now(); if (!c) return respond(200, { set: false });
  const r = await readFile(proj.repo, proj.branch || 'main', mm15ChampPath(c.quarter)); if (r.status !== 200 && r.status !== 404) return mm15Busy();
  const fin = (r.data && Array.isArray(r.data.finalists)) ? r.data.finalists : await mm15Finalists(proj, c.quarter);
  if (!fin) return mm15Busy();
  const out = { set: true, quarter: c.quarter, opens: new Date(c.opens).toISOString(), closes: new Date(c.closes).toISOString(), minutes: c.minutes,
    open: now >= c.opens && now < c.closes, finalists: fin.map(f => ({ name: f.name, month: f.month })) };
  const who = (headers['authorization'] || headers['Authorization']) ? mm15Who(headers) : { error: true };
  if (!who.error) { const mine = fin.find(f => f.p === who.id), st = r.data && r.data.docs && r.data.docs[who.id]; out.me = { finalist: !!mine, started: !!st, total: st ? st.total : 0 }; }
  if (now >= c.closes) {
    const docs = (r.data && r.data.docs) || {};
    out.standings = fin.map(f => ({ name: f.name, total: (docs[f.p] && docs[f.p].total) || 0, played: !!docs[f.p] }))
      .sort((a, b) => b.total - a.total).map((x, i) => ({ rank: i + 1, ...x }));
  }
  return respond(200, out);
}
function mm15BoardFor(qs) {
  const pool = qs.filter(q => q.champ === true), base = pool.length >= 30 ? pool : qs.filter(q => Number(q.level) === 3);
  const cats = [...new Set(base.map(q => q.cat))].filter(c => base.filter(q => q.cat === c).length >= MM15_VALUES.length).slice(0, 6);
  if (cats.length < 6) return null;
  const cells = {};
  cats.forEach((c, i) => { const list = base.filter(q => q.cat === c), order = mm15Shuffle(list.length);
    MM15_VALUES.forEach((v, j) => { cells[i + '-' + j] = { id: list[order[j]].id, perm: mm15Shuffle(4), value: v }; }); });
  return { cats, cells };
}
async function mm15ChampPlay(event, proj, headers, raw, who, step) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const c = mm15ChampCfg(raw), now = Date.now(); if (!c) return respond(404, { error: 'NOT_FOUND' });
  if (!mmAllowed('t-champ', who.id, MM15_LIMITS.champ, now)) return respond(429, { error: 'TOO_MANY' });
  const bank = await mm15Bank(proj); if (bank.error) return mm15Busy();
  const fin = step === 'start' ? await mm15Finalists(proj, c.quarter) : null;
  if (step === 'start' && !fin) return mm15Busy();
  const b = pre.body, cell = mmStr(b.cell, 5), choice = b.choice === null || b.choice === undefined ? -1 : Number(b.choice);
  if (step !== 'start' && !/^[0-5]-[0-4]$/.test(cell)) return respond(400, { error: 'INVALID' });
  if (step === 'answer' && (!Number.isInteger(choice) || choice < -1 || choice > 3)) return respond(400, { error: 'INVALID' });
  let out = null, stop = null;
  const no = (status, error, message) => { stop = respond(status, { error, message }); throw new Error('stop'); };
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', mm15ChampPath(c.quarter), d => {
    const docs = mm15Docs(d);
    if (!Array.isArray(d.finalists)) { if (!fin) no(409, 'NOT_STARTED', 'Start the championship first.'); d.finalists = fin; }   /* fixed at the first start */
    const me = d.finalists.find(f => f.p === who.id); if (!me) no(403, 'NOT_A_FINALIST', 'The championship is for this quarter’s three finalists.');
    const st = docs[who.id];
    if (step === 'start') {
      if (now < c.opens) no(409, 'NOT_OPEN', 'The championship hasn’t opened yet.');
      if (now >= c.closes) no(409, 'CLOSED', 'The championship window has closed.');
      if (st) no(409, 'ALREADY', 'You’ve already played the championship.');
      const board = mm15BoardFor(bank.qs); if (!board) no(503, 'NOT_READY', 'The Championship Board isn’t ready yet.');
      const deadline = Math.min(now + c.minutes * 60_000, c.closes);
      docs[who.id] = { start: now, deadline, cats: board.cats, cells: board.cells, picked: {}, open: null, total: 0 };
      out = { cats: board.cats, values: MM15_VALUES, deadline: new Date(deadline).toISOString(), left: deadline - now };
      return d;
    }
    if (!st) no(409, 'NOT_STARTED', 'Start the championship first.');
    if (now > st.deadline + MM15_NET_MS) no(409, 'TIME', 'Time’s up. Your score is in.');
    const x = st.cells[cell]; if (!x) no(400, 'INVALID');
    const q = bank.byId.get(x.id); if (!q) no(502, 'UNAVAILABLE');
    if (step === 'pick') {
      if (st.picked[cell]) no(409, 'ALREADY', 'That square was already played.');
      if (st.open && st.open !== cell) no(409, 'OPEN', 'Answer the square you opened first.');
      st.open = cell;
      out = { cell, cat: st.cats[Number(cell[0])], value: x.value, q: q.q, choices: x.perm.map(i => q.choices[i]), left: st.deadline - now };
      return d;
    }
    if (st.open !== cell) no(409, 'NOT_OPEN', 'Open that square first.');
    const right = choice >= 0 && x.perm[choice] === q.answer, points = right ? x.value : 0;
    st.picked[cell] = { right, points, at: now }; st.open = null; st.total += points;
    out = { right, answer: x.perm.indexOf(q.answer), points, total: st.total, left: st.deadline - now, done: Object.keys(st.picked).length >= 30 };
    return d;
  }, 'MyMISMO Trivia championship ' + step).catch(() => (stop ? { stop: true } : null));
  if (stop) return stop;
  if (!w || w.error) return mm15Busy();
  return respond(200, out);
}

async function mm15Delete(event, proj, headers, who) {
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const now = Date.now(), branch = proj.branch || 'main';
  if (!mmAllowed('t-round', who.id, MM15_LIMITS.round, now)) return respond(429, { error: 'TOO_MANY' });
  const drop = async (path, msg) => {
    const r = await readFile(proj.repo, branch, path); if (r.status === 404) return true; if (r.status !== 200) return false;
    if (!(r.data && r.data.docs && r.data.docs[who.id])) return true;
    const w = await updateRepoJson(proj.repo, branch, path, d => { delete mm15Docs(d)[who.id]; return d; }, msg).catch(() => null);
    return !!(w && !w.error);
  };
  const pr = await readFile(proj.repo, branch, MM15.players), played = pr.data && pr.data.docs && pr.data.docs[who.id] && pr.data.docs[who.id].months;
  const months = Array.isArray(played) ? played.filter(m => MM15_MONTH.test(m)) : []; for (let i = 0; i < 12; i++) { const t = new Date(now); t.setUTCDate(15); t.setUTCMonth(t.getUTCMonth() - i); const m = mm15Month(t.getTime()); if (!months.includes(m)) months.push(m); }
  /* boards go first and the player record last, so a retry after a failure still knows every month */
  let ok = true;
  for (const m of months) ok = (await drop(mm15Board(m), 'MyMISMO Trivia player deleted their account')) && ok;
  ok = ok && await mm16Forget(proj, who.id);   /* their Head to Head games */
  ok = ok && await drop(MM15.seen, 'MyMISMO Trivia player deleted their account') && await drop(MM15.players, 'MyMISMO Trivia player deleted their account');
  const r = await updateRepoJson(proj.repo, branch, mm18Shard(proj.repo, MM15.plays, who.id), d => { const docs = mm15Docs(d); for (const k of Object.keys(docs)) if (k === who.id || k.startsWith(who.id + ':')) delete docs[k]; return d; }, 'MyMISMO Trivia player deleted their account').catch(() => null);
  if (!ok || !r || r.error) return mm15Busy();
  return respond(200, { ok: true });
}

async function mm15Ready(raw) {
  const now = Date.now(), m = mm15Month(now), c = mm15ChampCfg(raw);
  return respond(200, { ok: true, month: m, quarter: mm15QuarterOf(m), board: { secs: MM15_PLAY_SECS, values: MM15_VALUES },
    champ: c ? { quarter: c.quarter, opens: new Date(c.opens).toISOString(), closes: new Date(c.closes).toISOString(), minutes: c.minutes, open: now >= c.opens && now < c.closes } : null });
}
/* The championship dates the MISMO team sets in Team HQ (trivia/settings.json) win over projects.json's triviaChamp. */
const mm15SetCache = { at: 0, value: null };
async function mm15Settings(proj, fresh) {
  const now = Date.now(); if (!fresh && mm15SetCache.value && now - mm15SetCache.at < 60_000) return mm15SetCache.value;
  const r = await readFile(proj.repo, proj.branch || 'main', 'trivia/settings.json');
  if (r.status !== 200 && r.status !== 404) return mm15SetCache.value || {};
  mm15SetCache.at = now; mm15SetCache.value = (r.data && typeof r.data === 'object') ? r.data : {}; return mm15SetCache.value;
}
async function mm15RawWithSettings(proj) {
  const raw = await mm15Raw().catch(() => null); if (!raw) return null;
  const st = await mm15Settings(proj).catch(() => ({}));
  return st && st.champ ? { ...raw, triviaChamp: st.champ } : raw;
}
/* --- Team HQ: MISMO Trivia for the MISMO team (staff sign-in, the people in alertSenders) ---
 *   GET  /mymismo/staff/trivia  -> { month, quarter, boards: [{ month, players, top: [{ rank, name, score, right }] }] (this month
 *        and the three before, top 10 each), champ: { quarter, opens, closes, minutes, open } | null,
 *        quarters: [{ quarter, finalists: [{ name, month }], standings? }] (this quarter and the last) }
 *   POST /mymismo/staff/trivia  { champ: { quarter, opens, closes, minutes } }  -> { ok, champ }   (sets the championship;
 *        champ: null clears it). Kept in trivia/settings.json with who set it. */
async function mm15StaffTrivia(method, event, proj, headers) {
  const raw = await mm15Raw().catch(() => null); if (!raw) return respond(404, { error: 'NOT_FOUND' });
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  const staff = (Array.isArray(raw.alertSenders) ? raw.alertSenders : []).map(x => String(x).toLowerCase());
  if (t.error || !t.sub || t.kind || !staff.includes(String(t.sub).toLowerCase())) return respond(403, { error: 'NOT_ALLOWED' });
  const dir = await loadAccess();
  if (dir.error || !personByEmail(dir.people, t.sub) || tokenIsStale(t, personByEmail(dir.people, t.sub))) return respond(401, { error: 'SIGN_IN' });
  const branch = proj.branch || 'main', now = Date.now();
  if (method === 'POST') {
    const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
    const c = pre.body.champ;
    if (c !== null) {
      const cfg = mm15ChampCfg({ triviaChamp: c });
      if (!cfg) return respond(400, { error: 'INVALID', problems: ['A championship needs a quarter like 2027-Q1, an opening and closing time (closing after opening) and 1 to 120 minutes.'] });
    }
    const w = await updateRepoJson(proj.repo, branch, 'trivia/settings.json', d => {
      if (c === null) delete d.champ; else d.champ = { quarter: c.quarter, opens: new Date(Date.parse(c.opens)).toISOString(), closes: new Date(Date.parse(c.closes)).toISOString(), minutes: Number(c.minutes) };
      d.setBy = String(t.sub).toLowerCase(); d.at = now; return d;
    }, 'MyMISMO Trivia championship set in Team HQ').catch(() => null);
    if (!w || w.error) return respond(502, { error: 'NOT_SAVED' });
    await mm15Settings(proj, true).catch(() => null);
    return respond(200, { ok: true, champ: w.data.champ || null });
  }
  const month = mm15Month(now), boards = [];
  for (let i = 0; i < 4; i++) {
    const d = new Date(now); d.setUTCDate(15); d.setUTCMonth(d.getUTCMonth() - i); const m = mm15Month(d.getTime());
    const r = await readFile(proj.repo, branch, mm15Board(m)); if (r.status !== 200 && r.status !== 404) return mm15Busy();
    const all = mm15Rank(r.data && r.data.docs);
    boards.push({ month: m, players: all.length, top: all.slice(0, 10).map(({ p, ...x }) => x) });
  }
  const q = mm15QuarterOf(month), y = Number(q.slice(0, 4)), k = Number(q.slice(6)), prev = k === 1 ? (y - 1) + '-Q4' : y + '-Q' + (k - 1);
  const quarters = [];
  for (const qq of [q, prev]) {
    const r = await readFile(proj.repo, branch, mm15ChampPath(qq));
    const fin = (r.data && Array.isArray(r.data.finalists)) ? r.data.finalists : await mm15Finalists(proj, qq);
    if (!fin) return mm15Busy();
    const docs = (r.data && r.data.docs) || {};
    quarters.push({ quarter: qq, finalists: fin.map(f => ({ name: f.name, month: f.month })),
      standings: Object.keys(docs).length ? fin.map(f => ({ name: f.name, total: (docs[f.p] && docs[f.p].total) || 0, played: !!docs[f.p] })).sort((a, b) => b.total - a.total) : null });
  }
  const st = await mm15Settings(proj, true).catch(() => ({})), c = mm15ChampCfg(st && st.champ ? { triviaChamp: st.champ } : raw);
  return respond(200, { month, quarter: q, boards, quarters,
    champ: c ? { quarter: c.quarter, opens: new Date(c.opens).toISOString(), closes: new Date(c.closes).toISOString(), minutes: c.minutes, open: now >= c.opens && now < c.closes } : null });
}
async function mm15Route(method, subPath, event, proj, headers) {
  if (!proj || proj.key !== MM_PROJECT) return respond(404, { error: 'NOT_FOUND' });
  const raw = await mm15RawWithSettings(proj).catch(() => null); if (!raw) return respond(404, { error: 'NOT_FOUND' });
  if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
  const want = { '/trivia/ready': 'GET', '/trivia/board': 'GET', '/trivia/champ': 'GET', '/trivia/code': 'POST', '/trivia/verify': 'POST', '/trivia/session': 'POST',
    '/trivia/play': 'GET', '/trivia/play/start': 'POST', '/trivia/play/pick': 'POST', '/trivia/play/answer': 'POST', '/trivia/play/end': 'POST', '/trivia/play/wager': 'POST', '/trivia/play/say': 'POST', '/trivia/play/skip': 'POST',
    '/trivia/champ/start': 'POST', '/trivia/champ/pick': 'POST', '/trivia/champ/answer': 'POST', '/trivia/delete': 'POST',
    '/trivia/h2h': 'GET', '/trivia/h2h/players': 'GET', '/trivia/h2h/challenge': 'POST', '/trivia/h2h/find': 'POST', '/trivia/h2h/play': 'POST', '/trivia/h2h/decline': 'POST', '/trivia/h2h/cancel': 'POST', '/trivia/h2h/contact': 'POST' }[subPath];
  if (!want) return respond(404, { error: 'NOT_FOUND' });
  if (method !== want) return respond(405, { error: 'METHOD' });
  if (subPath === '/trivia/ready') return mm15Ready(raw);
  if (subPath === '/trivia/board') return mm15BoardRead(event, proj, headers);
  if (subPath === '/trivia/champ') return mm15Champ(event, proj, headers, raw);
  if (subPath === '/trivia/code') return mm15Code(event, proj, headers);
  if (subPath === '/trivia/verify') return mm15Verify(event, proj, headers);
  if (subPath === '/trivia/session') return mm25Session(event, proj, headers);   /* relay request 25 */
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN', message: 'MyMISMO only works from MISMO’s own site.' });
  const who = mm15Who(headers); if (who.error) return who.error;
  if (subPath === '/trivia/play' || subPath.startsWith('/trivia/play/')) return mm15Play(method, subPath === '/trivia/play' ? '' : subPath.slice('/trivia/play/'.length), event, proj, headers, who);
  if (subPath === '/trivia/delete') return mm15Delete(event, proj, headers, who);
  if (subPath.startsWith('/trivia/h2h')) return mm16Route(subPath, event, proj, headers, who);   /* Head to Head */
  return mm15ChampPlay(event, proj, headers, raw, who, subPath.slice('/trivia/champ/'.length));
}
/* --- Head to Head (relay request 15; Jonna, Nov 25, 2026) ------------------------------------------------------------
 * Jonna, Nov 26, 2026: Head to Head is Hard only, so it's played on the Board. Two players, the same board (the same 30
 * squares, the same questions, the same Double square), highest score wins (a tie goes to whoever spent less time answering).
 * Nobody waits for the other: the one who starts plays first, then the other plays the same questions when they're ready.
 * Two ways to start, the player's choice:
 *   Challenge Someone      pick one of your Trivia contacts. Once you've played, it's theirs to accept and play, or
 *                          decline. No deadline: the Board's own 20-second clock on each square is the only timer
 *                          (Jonna, Nov 26, 2026).
 *   Find Me an Opponent    if someone else's open game is waiting, you play its questions against their score; if not,
 *                          you play first and the next person who asks gets your game. It waits until someone does.
 * Trivia contacts (Jonna, Nov 26, 2026): find a player by name and add them; once they accept, you can challenge each
 * other. POST /trivia/h2h/contact { to, action: 'add'|'accept'|'decline'|'remove' }. GET /trivia/h2h lists them.
 * Kept in trivia/contacts.json: { docs: { <player id>: { <other id>: { s: 'sent'|'got'|'ok', at } } } }.
 * No computer opponent. Head to Head games never count for the monthly leaderboard. Nothing is emailed or pushed: the
 * app shows Your Turn when it next asks. Kept in trivia/h2h.json, by game id:
 *   { a, aName, b, bName, mode: 'pick'|'open', board: { cats, cells }, made, sent, exp, aScore, bScore, status }
 * Each player's board is played with /trivia/play/pick, /answer and /end and { game } (see the ranked Board).
 *   status: 'first' (the starter is playing), 'theirs' (waiting for b), 'open' (waiting for anyone), 'done', 'declined',
 *   'expired', 'cancelled' (the starter pressed Stop Waiting: POST /trivia/h2h/cancel { game }, MBA Relay Request 17, CN-447). A score is { total, right, ms, at }.
 * The app reviewers' account plays only against reviewAccount.contacts (MISMO staff) and is never offered to anyone else. */
const MM16 = { games: 'trivia/h2h.json', contacts: 'trivia/contacts.json' };
const MM16_MAX_WAITING = 10, MM16_KEEP = 30 * 86_400_000, MM16_MAX_CONTACTS = 300, MM16_MAX_ASKS = 50;
const MM16_GAME = /^H[0-9a-z]{6,20}$/;
function mm16Tidy(docs, now) {   /* no deadlines (Jonna, Nov 26, 2026); finished games are dropped after 30 days */
  for (const [k, g] of Object.entries(docs)) {
    if (!g || typeof g !== 'object') { delete docs[k]; continue; }
    if (['done', 'declined', 'expired', 'cancelled'].includes(g.status) && now - (g.ended || g.made) > MM16_KEEP) delete docs[k];
  }
  return docs;
}
function mm16ContactOf(all, me, them) { return all && all[me] && all[me][them] ? all[me][them].s : ''; }
/* the contacts screen: accepted contacts, requests waiting for you, and the ones you sent */
function mm16ContactLists(all, players, me) {
  const out = { contacts: [], requests: [], sent: [] }, mine = (all && all[me]) || {};
  for (const [id, c] of Object.entries(mine)) {
    const p = players[id]; if (!p) continue;
    const row = { id, name: mmStr(p.name, 60) };
    if (c.s === 'ok') out.contacts.push(row); else if (c.s === 'got') out.requests.push(row); else if (c.s === 'sent') out.sent.push(row);
  }
  for (const k of Object.keys(out)) out[k].sort((x, y) => x.name.localeCompare(y.name));
  return out;
}
function mm16View(id, g, me) {
  const mine = g.a === me, other = mine ? { id: g.b, name: g.bName } : { id: g.a, name: g.aName };
  const myScore = mine ? g.aScore : g.bScore, theirScore = mine ? g.bScore : g.aScore;
  let state = g.status;
  if (g.status === 'theirs') state = mine ? 'waiting' : 'your-turn';
  if (g.status === 'open') state = 'waiting';
  if (g.status === 'first') state = mine ? 'playing' : 'waiting';
  const out = { id, mode: g.mode, state, opponent: other.name || null, made: new Date(g.made).toISOString(), expires: null,
    you: myScore ? { total: myScore.total, right: myScore.right } : null };
  if (g.status === 'done') { out.them = theirScore ? { total: theirScore.total, right: theirScore.right } : null; out.result = g.winner === 'tie' ? 'tie' : (g.winner === (mine ? 'a' : 'b') ? 'won' : 'lost'); }
  return out;   /* their score shows only once both have played */
}
async function mm16Contacts(who) {
  if (!who.review) return null;
  const rv = await mm15Review().catch(() => null);
  return new Set((rv ? rv.contacts : []).map(e => mm15IdOf(String(e).toLowerCase())));
}
async function mm16Route(subPath, event, proj, headers, who) {
  const now = Date.now(), branch = proj.branch || 'main';
  if (subPath === '/trivia/h2h' || subPath === '/trivia/h2h/players') {
    if (!mmAllowed('t-read', who.id, MM15_LIMITS.read, now)) return respond(429, { error: 'TOO_MANY' });
    if (subPath === '/trivia/h2h/players') {   /* search players by name to challenge (shown as on the leaderboard: first name and last initial) */
      const q = mmStr((event.queryStringParameters || {}).q, 40).trim().toLowerCase(); if (q.length < 2) return respond(200, { players: [] });
      const pr = await readFile(proj.repo, branch, MM15.players); if (pr.status !== 200 && pr.status !== 404) return mm15Busy();
      const only = await mm16Contacts(who);
      const players = Object.entries((pr.data && pr.data.docs) || {}).filter(([id, p]) => p && id !== who.id && !p.review && (!only || only.has(id))
        && String(p.name || '').toLowerCase().includes(q)).slice(0, 10).map(([id, p]) => ({ id, name: mmStr(p.name, 60) }));
      return respond(200, { players });
    }
    const r = await readFile(proj.repo, branch, MM16.games); if (r.status !== 200 && r.status !== 404) return mm15Busy();
    const docs = mm16Tidy(JSON.parse(JSON.stringify((r.data && r.data.docs) || {})), now), only = await mm16Contacts(who);
    const games = Object.entries(docs).filter(([, g]) => g.status !== 'cancelled' && (g.a === who.id || (g.b === who.id && g.status !== 'first'))).sort((x, y) => y[1].made - x[1].made).map(([id, g]) => mm16View(id, g, who.id));
    const tally = { won: 0, lost: 0, tied: 0 }; games.forEach(g => { if (g.result === 'won') tally.won++; if (g.result === 'lost') tally.lost++; if (g.result === 'tie') tally.tied++; });
    const openNow = Object.values(docs).filter(g => g.status === 'open' && g.a !== who.id && (only ? only.has(g.a) : !g.review)).length;
    const [cr, pr2] = await Promise.all([readFile(proj.repo, branch, MM16.contacts), readFile(proj.repo, branch, MM15.players)]);
    if ((cr.status !== 200 && cr.status !== 404) || (pr2.status !== 200 && pr2.status !== 404)) return mm15Busy();
    const lists = mm16ContactLists((cr.data && cr.data.docs) || {}, (pr2.data && pr2.data.docs) || {}, who.id);
    return respond(200, { games, tally, openGames: openNow, yourTurn: games.filter(g => g.state === 'your-turn').length, ...lists });
  }
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  if (!mmAllowed('t-round', who.id, MM15_LIMITS.round, now)) return respond(429, { error: 'TOO_MANY', message: 'That’s a lot of games in an hour. Please wait a bit.' });
  const bank = await mm15Bank(proj); if (bank.error) return mm15Busy();
  const b = pre.body, gameId = mmStr(b.game, 24);
  let stop = null, play = null;
  const no = (status, error, message) => { stop = respond(status, { error, message }); throw new Error('stop'); };

  if (subPath === '/trivia/h2h/contact') {   /* add a Trivia contact, accept or decline a request, or remove one */
    const to = mmStr(b.to, 20), action = ['add', 'accept', 'decline', 'remove'].includes(b.action) ? b.action : '';
    if (!MM_ID.test(to) || to === who.id || !action) return respond(400, { error: 'INVALID', message: 'Pick a player.' });
    const pr = await readFile(proj.repo, branch, MM15.players); if (pr.status !== 200 && pr.status !== 404) return mm15Busy();
    const players = (pr.data && pr.data.docs) || {};
    if (action === 'add' && (!players[to] || players[to].review)) return respond(404, { error: 'NO_PLAYER', message: 'That player isn’t playing MISMO Trivia.' });
    let state = '';
    const w = await updateRepoJson(proj.repo, branch, MM16.contacts, d => {
      const all = mm15Docs(d), me = all[who.id] = all[who.id] || {}, them = all[to] = all[to] || {}, cur = me[to] ? me[to].s : '';
      if (action === 'add') {
        if (cur === 'ok' || cur === 'sent') { state = cur; return d; }
        if (cur === 'got') { me[to] = { s: 'ok', at: now }; them[who.id] = { s: 'ok', at: now }; state = 'ok'; return d; }   /* they had asked you: now you're contacts */
        if (Object.keys(me).length >= MM16_MAX_CONTACTS) no(429, 'TOO_MANY_CONTACTS', 'That’s the most Trivia contacts you can have.');
        if (Object.values(me).filter(c => c.s === 'sent').length >= MM16_MAX_ASKS) no(429, 'TOO_MANY_ASKS', 'You have a lot of requests waiting. Try again once some are answered.');
        me[to] = { s: 'sent', at: now }; them[who.id] = { s: 'got', at: now }; state = 'sent'; return d;
      }
      if (action === 'accept') {
        if (cur !== 'got') no(409, 'NO_REQUEST', 'There’s no request from that player.');
        me[to] = { s: 'ok', at: now }; them[who.id] = { s: 'ok', at: now }; state = 'ok'; return d;
      }
      delete me[to]; delete them[who.id]; state = ''; return d;   /* decline or remove: gone for both, quietly */
    }, 'MyMISMO Trivia contacts').catch(() => (stop ? { stop: true } : null));
    if (stop) return stop;
    if (!w || w.error) return mm15Busy();
    return respond(200, { ok: true, state });
  }
  if (subPath === '/trivia/h2h/challenge' || subPath === '/trivia/h2h/find') {
    const to = mmStr(b.to, 20), pick = subPath === '/trivia/h2h/challenge';
    if (pick && (!MM_ID.test(to) || to === who.id)) return respond(400, { error: 'INVALID', message: 'Pick someone to challenge.' });
    const pr = await readFile(proj.repo, branch, MM15.players); if (pr.status !== 200 && pr.status !== 404) return mm15Busy();
    const players = (pr.data && pr.data.docs) || {}, only = await mm16Contacts(who);
    if (pick && (!players[to] || players[to].review || (only && !only.has(to)))) return respond(404, { error: 'NO_PLAYER', message: 'That player isn’t playing MISMO Trivia.' });
    if (pick && !only) {   /* Jonna, Nov 26, 2026: you can challenge your Trivia contacts, once they've accepted */
      const cr = await readFile(proj.repo, branch, MM16.contacts); if (cr.status !== 200 && cr.status !== 404) return mm15Busy();
      if (mm16ContactOf((cr.data && cr.data.docs) || {}, who.id, to) !== 'ok') return respond(403, { error: 'NOT_A_CONTACT', message: 'Add them as a Trivia contact first. Once they accept, you can challenge them.' });
    }
    const sr = await readFile(proj.repo, branch, MM15.seen); if (sr.status !== 200 && sr.status !== 404) return mm15Busy();
    const fresh = mm15PlayBoard(bank.qs, (sr.data && sr.data.docs && sr.data.docs[who.id]) || [], bank.finals);
    if (!fresh) return respond(503, { error: 'NOT_READY', message: 'Head to Head opens once there are enough questions in six categories.' });
    const w = await updateRepoJson(proj.repo, branch, MM16.games, d => {
      const docs = mm16Tidy(mm15Docs(d), now);
      if (Object.values(docs).filter(g => g.a === who.id && ['first', 'theirs', 'open'].includes(g.status)).length >= MM16_MAX_WAITING)
        no(429, 'TOO_MANY_WAITING', 'You have 10 games waiting on other players. Play again once some finish.');
      if (!pick) {   /* someone else's open game first: the one that's waited longest */
        const take = Object.entries(docs).filter(([, g]) => g.status === 'open' && g.a !== who.id && (only ? only.has(g.a) : !g.review)).sort((x, y) => x[1].made - y[1].made)[0];
        if (take) { const [id, g] = take; g.b = who.id; g.bName = who.name || 'Player'; g.status = 'theirs'; g.exp = null; g.bStarted = now; play = { id, board: g.board, as: 'b', vs: g.aName, theirs: true }; return d; }
      }
      const id = 'H' + now.toString(36) + randomInt(0, 1_296).toString(36);
      docs[id] = { a: who.id, aName: who.name || 'Player', b: pick ? to : null, bName: pick ? mmStr(players[to].name, 60) : null, mode: pick ? 'pick' : 'open',
        board: fresh, made: now, exp: null, aScore: null, bScore: null, status: 'first', ...(who.review ? { review: true } : {}) };
      play = { id, board: fresh, as: 'a', vs: pick ? docs[id].bName : null, theirs: false };
      return d;
    }, pick ? 'MyMISMO Trivia Head to Head challenge' : 'MyMISMO Trivia Head to Head find an opponent').catch(() => (stop ? { stop: true } : null));
    if (stop) return stop;
    if (!w || w.error) return mm15Busy();
  } else if (subPath === '/trivia/h2h/cancel') {   /* Stop Waiting: the starter ends their own game nobody has taken (CN-447) */
    if (!MM16_GAME.test(gameId)) return respond(400, { error: 'INVALID' });
    const w = await updateRepoJson(proj.repo, branch, MM16.games, d => {
      const docs = mm16Tidy(mm15Docs(d), now), g = docs[gameId];
      if (!g || g.a !== who.id) no(404, 'NO_GAME', 'That game isn’t there any more.');
      if (g.status === 'cancelled') return d;   /* already stopped: nothing more to do */
      if (g.status !== 'open' && g.status !== 'first') no(409, 'NOT_WAITING', 'Someone just took this game.');
      g.status = 'cancelled'; g.ended = now; return d;
    }, 'MyMISMO Trivia Head to Head stopped waiting').catch(() => (stop ? { stop: true } : null));
    if (stop) return stop;
    if (!w || w.error) return mm15Busy();
    return respond(200, { ok: true });
  } else {
    if (!MM16_GAME.test(gameId)) return respond(400, { error: 'INVALID' });
    const w = await updateRepoJson(proj.repo, branch, MM16.games, d => {
      const docs = mm16Tidy(mm15Docs(d), now), g = docs[gameId];
      if (!g || g.b !== who.id) no(404, 'NO_GAME', 'That game isn’t there any more.');
      if (g.status !== 'theirs' || g.bScore || (subPath === '/trivia/h2h/play' && g.bStarted)) no(409, 'NOT_YOUR_TURN', g.status === 'expired' ? 'That challenge ran out of time.' : g.bStarted && !g.bScore ? 'You’ve already started this game. Pick up where you left off.' : 'That game isn’t waiting for you.');
      if (subPath === '/trivia/h2h/decline') { g.status = 'declined'; g.ended = now; return d; }
      g.bStarted = g.bStarted || now; play = { id: gameId, board: g.board, as: 'b', vs: g.aName, theirs: true };
      return d;
    }, subPath === '/trivia/h2h/decline' ? 'MyMISMO Trivia Head to Head declined' : 'MyMISMO Trivia Head to Head your turn').catch(() => (stop ? { stop: true } : null));
    if (stop) return stop;
    if (!w || w.error) return mm15Busy();
    if (subPath === '/trivia/h2h/decline') return respond(200, { ok: true });
  }
  const view = await mm15PlayCreate(proj, who.id + ':' + play.id, play.board, now); if (!view) return mm15Busy();
  return respond(200, { game: play.id, opponent: play.vs, second: play.theirs, ...view });
}
/* a player's Head to Head board is done (or ended): record the score; once both have played, the higher total wins */
async function mm16Record(proj, who, gameId, pl, now) {
  const score = { total: pl.total, right: pl.right, ms: pl.ms || 0, at: now };
  let view = null;
  const w = await updateRepoJson(proj.repo, proj.branch || 'main', MM16.games, d => {
    const docs = mm15Docs(d), g = docs[gameId]; if (!g) return d;
    if (g.a === who.id && g.status === 'first') {
      g.aScore = score;
      g.status = g.mode === 'pick' ? 'theirs' : 'open'; g.exp = null;   /* no deadline */
      g.sent = now;
    } else if (g.b === who.id && g.status === 'theirs' && !g.bScore) {
      g.bScore = score; g.status = 'done'; g.ended = now;
      const A = g.aScore || { total: 0, ms: 0 };
      g.winner = A.total !== score.total ? (A.total > score.total ? 'a' : 'b') : (A.ms !== score.ms ? (A.ms < score.ms ? 'a' : 'b') : 'tie');
    }
    view = mm16View(gameId, g, who.id); return d;
  }, 'MyMISMO Trivia Head to Head board finished').catch(() => null);
  const ids = Object.keys(pl.picked).map(k => pl.cells[k] && pl.cells[k].id).filter(Boolean);
  if (ids.length) await updateRepoJson(proj.repo, proj.branch || 'main', MM15.seen, d => {
    const docs = mm15Docs(d), list = Array.isArray(docs[who.id]) ? docs[who.id].filter(x => !ids.includes(x)) : [];
    docs[who.id] = [...list, ...ids].slice(-400); return d;
  }, 'MyMISMO Trivia questions seen').catch(() => null);
  return w && !w.error ? view : null;
}
/* deleting a trivia account: their open games go, and they're left out of finished ones (shown as "a former player") */
async function mm16Forget(proj, id) {
  const br = proj.branch || 'main';
  const r = await readFile(proj.repo, br, MM16.games); if (r.status !== 200 && r.status !== 404) return false;
  if (r.status === 200 && Object.values((r.data && r.data.docs) || {}).some(g => g && (g.a === id || g.b === id))) {
    const w = await updateRepoJson(proj.repo, br, MM16.games, d => {
      const docs = mm15Docs(d);
      for (const [k, g] of Object.entries(docs)) {
        if (!g || (g.a !== id && g.b !== id)) continue;
        if (g.status !== 'done' && g.status !== 'declined' && g.status !== 'expired') { delete docs[k]; continue; }
        if (g.a === id) { g.a = null; g.aName = 'A former player'; } else { g.b = null; g.bName = 'A former player'; }
      }
      return d;
    }, 'MyMISMO Trivia player deleted their account').catch(() => null);
    if (!w || w.error) return false;
  }
  const cr = await readFile(proj.repo, br, MM16.contacts); if (cr.status === 404) return true; if (cr.status !== 200) return false;
  const all0 = (cr.data && cr.data.docs) || {};
  if (!all0[id] && !Object.values(all0).some(m => m && m[id])) return true;
  const c = await updateRepoJson(proj.repo, br, MM16.contacts, d => {   /* and they're off everyone's Trivia contacts */
    const all = mm15Docs(d); delete all[id]; for (const k of Object.keys(all)) if (all[k]) delete all[k][id]; return d;
  }, 'MyMISMO Trivia player deleted their account: contacts').catch(() => null);
  return !!(c && !c.error);
}
/* --- A sign-in for Apple's and Google's app reviewers (relay request 15; Jonna approved Nov 25, 2026) ---
 * Reviewers must be able to try every sign-in feature but can't read a MISMO inbox, so projects.json's mymismo entry can
 * hold "reviewAccount": { "email": "<an address MISMO controls>", "codeSha256": "<sha-256 hex of 'mymismo-review:' + a
 * six-digit code>", "contacts": ["<emails of MISMO staff the reviewer may see and message>"] }. The code itself goes only
 * in App Store Connect's and Play Console's review notes, never in a repository. For that one address: no email is sent,
 * the fixed code works for any open summit, the reviewer is hidden from everyone, and sees and can message only the
 * contacts (so reviewers never see or reach real attendees). Delete the entry to turn it off. */
async function mm15Review(email) {
  const raw = (await projects())[MM_PROJECT] || {}, r = raw.reviewAccount;
  if (!r || typeof r !== 'object' || !mmEmailOk(String(r.email || '').toLowerCase()) || !/^[0-9a-f]{64}$/.test(String(r.codeSha256 || ''))) return null;
  if (email && String(r.email).toLowerCase() !== email) return null;
  return { email: String(r.email).toLowerCase(), hash: String(r.codeSha256), contacts: (Array.isArray(r.contacts) ? r.contacts : []).map(x => String(x).toLowerCase()).filter(mmEmailOk) };
}
const mm15ReviewOk = (rv, code) => hashesMatch(rv.hash, createHash('sha256').update('mymismo-review:' + code).digest('hex'));
/* --- App store rules for the attendee features (relay request 15, Nov 25, 2026) ---
 * Apple (App Review Guideline 1.2 and 5.1.1(v)) and Google Play require, for any app where people make an account and
 * can message each other: a way to delete the account inside the app, a way to report offensive content, a way to block
 * (request 13 has it) and a filter that keeps objectionable words out.
 *   POST /mymismo/att/delete                          -> { ok }   (attendee: removes their directory entry and every
 *                                                        conversation they were in, for that summit)
 *   POST /mymismo/att/report { id, reason, note }     -> { ok }   (attendee: kept in att/<summit>/reports.json for the
 *                                                        MISMO team, who see it in Summit HQ; reason is one of
 *                                                        harassment, spam, inappropriate, other)
 * The filter: messages and profile words are checked against a short built-in list of profanity, plus any words in
 * projects.json's mymismo entry "blockedWords": [...] (MISMO adds its own there without a code change). */
const MM15_WORDS = ['fuck', 'fucking', 'shit', 'bullshit', 'cunt', 'bitch', 'asshole', 'motherfucker', 'dickhead', 'bastard', 'whore', 'slut', 'retard'];
const MM15_REASONS = ['harassment', 'spam', 'inappropriate', 'other'];
function mm15Bad(text, extra) {
  const words = MM15_WORDS.concat((Array.isArray(extra) ? extra : []).map(w => String(w).toLowerCase().trim()).filter(w => /^[a-z0-9' -]{2,40}$/.test(w)));
  const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ') + ' ';
  return words.some(w => t.includes(' ' + w + ' ') || t.includes(' ' + w + 's '));
}
async function mm15Words() { const raw = (await projects())[MM_PROJECT]; return raw && Array.isArray(raw.blockedWords) ? raw.blockedWords : []; }
async function mm15AttExtra(subPath, proj, who, b, now) {
  const branch = proj.branch || 'main';
  if (subPath === '/att/report') {
    if (!MM_ID.test(String(b.id)) || b.id === who.id) return respond(400, { error: 'INVALID' });
    const reason = MM15_REASONS.includes(b.reason) ? b.reason : 'other', note = mmStr(b.note, 500);
    if (!mmAllowed('report', who.id, 20, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a few minutes.' });
    const w = await updateRepoJson(proj.repo, branch, `att/${who.summit}/reports.json`, d => {
      d.reports = Array.isArray(d.reports) ? d.reports : [];
      d.reports.push({ id: 'RP' + now.toString(36), about: b.id, by: who.id, reason, note, at: now, status: 'open' });
      if (d.reports.length > 2000) d.reports = d.reports.slice(-2000);
      return d;
    }, 'MyMISMO: an attendee reported someone').catch(() => null);
    if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your report couldn’t be sent just now. Please try again.' });
    return respond(200, { ok: true });
  }
  /* delete: the directory entry, every conversation they were in, and blocks that name them */
  if (!mmAllowed('profile', who.id, MM_LIMITS.profile, now)) return respond(429, { error: 'TOO_MANY' });
  const a = await updateRepoJson(proj.repo, branch, mmPeoplePath(who.summit), d => {
    const docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {}; d.docs = docs;
    docs[who.id] = { hidden: true, deleted: true, at: now };   /* nothing about them is kept; this only stops their registration row showing again */
    for (const p of Object.values(docs)) if (p && Array.isArray(p.blocked)) p.blocked = p.blocked.filter(x => x !== who.id);
    return d;
  }, 'MyMISMO: an attendee deleted their account').catch(() => null);
  const m = await updateRepoJson(proj.repo, branch, mmMsgPath(who.summit), d => {
    const docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {}; d.docs = docs;
    for (const [k, t] of Object.entries(docs)) if (!t || !Array.isArray(t.p) || t.p.includes(who.id)) delete docs[k];
    return d;
  }, 'MyMISMO: an attendee deleted their account').catch(() => null);
  const ph = await readFile(proj.repo, branch, `att/${who.summit}/photos/${who.id}.json`);
  const pw = ph.status === 200 ? await updateRepoJson(proj.repo, branch, `att/${who.summit}/photos/${who.id}.json`, () => ({ s: '', v: 0 }), 'MyMISMO: an attendee deleted their account').catch(() => null) : { ok: true };
  if (!a || a.error || !m || m.error || !pw || pw.error) return respond(502, { error: 'NOT_SAVED', message: 'That couldn’t be finished just now. Please try again.' });
  return respond(200, { ok: true });
}
/* PUT /mymismo/att/my-photo { data } -> { me }: a square headshot the app has already shrunk (a JPEG or PNG data: URL, 150 KB at
 * most); data '' removes it. Kept at att/<summit>/photos/<id>.json; the directory says only whether there is one (and its version). */
async function mm15Photo(event, proj, headers, who, now) {
  if (String(event.body || '').length > 160_000) return respond(413, { error: 'TOO_LARGE', message: 'That picture is too large.' });
  const parsed = parseBody(event, 160_000); if (parsed.error) return parsed.error;
  const data = String((parsed.body && parsed.body.data) || '');
  if (data && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]{100,153000}$/.test(data)) return respond(400, { error: 'INVALID', problems: ['That picture couldn’t be used. Try a JPEG or PNG.'] });
  if (!mmAllowed('profile', who.id, MM_LIMITS.profile, now)) return respond(429, { error: 'TOO_MANY', message: 'Please wait a few minutes.' });
  const branch = proj.branch || 'main', v = data ? now : 0;
  const w = await updateRepoJson(proj.repo, branch, `att/${who.summit}/photos/${who.id}.json`, () => ({ s: data, v }), 'MyMISMO attendee headshot').catch(() => null);
  if (!w || w.error) return respond(502, { error: 'NOT_SAVED', message: 'Your picture couldn’t be saved just now. Please try again.' });
  let out = null;
  const p = await updateRepoJson(proj.repo, branch, mmPeoplePath(who.summit), d => {
    d.docs = d.docs && typeof d.docs === 'object' && !Array.isArray(d.docs) ? d.docs : {};
    const me = d.docs[who.id]; if (!me || me.deleted) throw new Error('stop'); me.photo = v; me.at = now; out = me; return d;
  }, 'MyMISMO attendee headshot').catch(() => null);
  if (!p || p.error) return respond(502, { error: 'NOT_SAVED', message: 'Your picture couldn’t be saved just now. Please try again.' });
  return respond(200, { me: mmMe(who.id, out, who.email) });
}
/* For the MISMO team (staff sign-in, the people in alertSenders): the reports, newest first, with names, and closing one.
 *   GET  /mymismo/staff/reports[?summit=<id>]   -> { reports: [{ summit, id, about, aboutName, byName, reason, note, at, status, action }], open }
 *   POST /mymismo/staff/reports { summit, id, status: 'closed' | 'open', action }   -> { ok }
 * Team HQ shows these (CN-041). Leave out summit to get every summit's. Nothing is emailed. */
async function mm15Staff(method, event, proj, headers) {
  const raw = (await projects())[MM_PROJECT] || {};
  if (headers['origin'] !== proj.origin) return respond(403, { error: 'ORIGIN' });
  const auth = headers['authorization'] || headers['Authorization'] || '';
  const t = auth.startsWith('Bearer ') && process.env.AUTH_SECRET ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'NO' };
  const staff = (Array.isArray(raw.alertSenders) ? raw.alertSenders : []).map(x => String(x).toLowerCase());
  if (t.error || !t.sub || t.kind || !staff.includes(String(t.sub).toLowerCase())) return respond(403, { error: 'NOT_ALLOWED' });
  const dir = await loadAccess();
  if (dir.error || !personByEmail(dir.people, t.sub) || tokenIsStale(t, personByEmail(dir.people, t.sub))) return respond(401, { error: 'SIGN_IN' });
  const branch = proj.branch || 'main';
  if (method === 'GET') {   /* one summit, or with no summit given every summit in the attendee list (for Team HQ) */
    const q = mmStr((event.queryStringParameters || {}).summit, 31);
    let ids = [q];
    if (!q) { const feed = await mmFeed(proj); if (feed.error) return respond(502, { error: 'UNAVAILABLE' }); ids = Object.keys(feed.summits); }
    else if (!MM_SUMMIT.test(q)) return respond(400, { error: 'INVALID' });
    const reports = [];
    for (const summit of ids) {
      const r = await readFile(proj.repo, branch, `att/${summit}/reports.json`); if (r.status === 404) continue;
      const ppl = await mmReadPeople(proj, summit);
      if (r.status !== 200 || ppl.error) return respond(502, { error: 'UNAVAILABLE' });
      const name = id => (ppl.docs[id] && mmStr(ppl.docs[id].name, 120)) || 'Deleted account';
      for (const x of (r.data && r.data.reports) || []) reports.push({ summit, id: x.id, about: x.about, aboutName: name(x.about), byName: name(x.by), reason: x.reason, note: mmStr(x.note, 500), at: x.at, status: x.status === 'closed' ? 'closed' : 'open', action: mmStr(x.action, 300) });
    }
    reports.sort((x, y) => y.at - x.at);
    return respond(200, { reports, open: reports.filter(x => x.status === 'open').length });
  }
  const pre = mmPre(event, proj, headers); if (pre.error) return pre.error;
  const b = pre.body, summit = mmStr(b.summit, 31), id = mmStr(b.id, 20);
  if (!MM_SUMMIT.test(summit) || !/^RP[0-9a-z]+$/.test(id)) return respond(400, { error: 'INVALID' });
  const w = await updateRepoJson(proj.repo, branch, `att/${summit}/reports.json`, d => {
    const x = (Array.isArray(d.reports) ? d.reports : []).find(y => y.id === id); if (!x) throw new Error('none');
    x.status = b.status === 'open' ? 'open' : 'closed'; x.action = mmStr(b.action, 300); x.by_staff = String(t.sub).toLowerCase(); x.closedAt = Date.now(); return d;
  }, 'MyMISMO: the MISMO team handled a report').catch(() => null);
  if (!w || w.error) return respond(502, { error: 'NOT_SAVED' });
  return respond(200, { ok: true });
}
export function __resetMyMismo15() { mm15BankCache.at = 0; mm15BankCache.value = null; mm15SetCache.at = 0; mm15SetCache.value = null; }



/* ---- CLOUDFLARE IN FRONT (relay request 12, Jonna, Dec 3, 2026; Marlon Dyer, MBA IT) -------------------------------
 * The relay gets its own mismo.org address behind MBA's Cloudflare (rate limits, bot protection). Cloudflare adds
 * X-MISMO-Edge (the value IT also puts in EDGE_SECRET) and X-Client-IP (the caller's real address) to every request.
 * Jonna's order (Nov 30): IT sets up the address; the relay LOGS what did not come through Cloudflare without refusing
 * it; the apps move to the new address; once the log is quiet, IT sets EDGE_ENFORCE=1 and the old AWS address refuses
 * everything but /version (which reveals nothing and is what the health check and the Monday report read).
 *   EDGE_SECRET       unset: nothing here changes anything. Set: requests carrying it are "through the edge".
 *   EDGE_ENFORCE      "1": refuse requests that are not through the edge (403 EDGE). Anything else: log only.
 *   TURNSTILE_SECRET_KEY  Cloudflare Turnstile's secret key, which IT set on Nov 30 under this name (Marlon Dyer; the
 *                     older name TURNSTILE_SECRET is still read). The token must also come back for one of
 *                     TURNSTILE_HOSTNAMES (default resources.mismo.org and www.mismo.org: IT limited the site key to the first on
 *                     Nov 30, and MBA Relay Request 16 asks IT to add www.mismo.org for the Teach Boot Camp page and the
 *                     webinar sign-up, CN-406). A public form checks the token only when its
 *                     project in projects.json says "turnstile": true, so each form is switched on once it shows the
 *                     widget, never before. /ideas/attach needs no token: it takes the one-time ticket /ideas/submit gives.
 * The real caller address matters: the public forms allow a few sends an hour per address and MyMISMO 600 an hour, and
 * the help desk and agreements keep the address. Behind Cloudflare every caller would otherwise look like Cloudflare.
 * X-Client-IP is believed only when the edge header matches, so nobody can choose their own address by sending it. */
let currentEdge = false;   // set per request in route()
function edgeState(headers) {
  const want = process.env.EDGE_SECRET || '';
  if (!want) return 'off';
  const got = String(headers['x-mismo-edge'] || '');
  if (!got) return 'direct';
  const a = createHash('sha256').update(got).digest(), b = createHash('sha256').update(want).digest();
  return timingSafeEqual(a, b) ? 'edge' : 'direct';
}
function callerIp(event) {
  const direct = (event && event.requestContext && event.requestContext.http && event.requestContext.http.sourceIp) || 'unknown';
  if (!currentEdge) return direct;
  const h = (event && event.headers) || {};
  const v = String(h['x-client-ip'] || h['X-Client-IP'] || h['X-Client-Ip'] || '').trim();
  return /^[0-9a-fA-F:.]{3,45}$/.test(v) ? v : direct;
}
const TURNSTILE_ROUTES = ['/suggestions/submit', '/helpdesk/submit', '/agreements/submit', '/ideas/submit', '/signups/submit', '/model-explorer/apply', '/model-explorer/sign', '/forms/pass'];
async function turnstileCheck(event, proj, subPath, headers) {
  const secret = process.env.TURNSTILE_SECRET_KEY || process.env.TURNSTILE_SECRET || '';
  if (!secret || !proj || proj.turnstile !== true || TURNSTILE_ROUTES.indexOf(subPath) < 0) return null;
  const token = String(headers['x-turnstile-token'] || '');
  if (!token || token.length > 2048) return respond(403, { error: 'CHECK_NEEDED', message: 'Please finish the quick check on the form, then send it again.' });
  try {
    const body = new URLSearchParams({ secret, response: token });
    const ip = callerIp(event); if (ip !== 'unknown') body.set('remoteip', ip);
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => ({}));
    const hosts = String(process.env.TURNSTILE_HOSTNAMES || 'resources.mismo.org,www.mismo.org').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    if (j && j.success === true && hosts.indexOf(String(j.hostname || '').toLowerCase()) >= 0) return null;
    if (j && j.success === true) console.warn(`turnstile: token for another site (${j.hostname || 'none'}) on ${proj.key}${subPath}`);
    console.warn(`turnstile: refused on ${proj.key}${subPath} (${(j && j['error-codes'] || []).join(',') || r.status})`);
    return respond(403, { error: 'CHECK_FAILED', message: 'The quick check on the form didn’t go through. Please do it again and send the form.' });
  } catch (e) {
    console.warn(`turnstile: could not reach Cloudflare (${e.message})`);
    return respond(503, { error: 'CHECK_UNAVAILABLE', message: 'The form couldn’t be checked just now. Nothing was sent: please try again in a minute.' });
  }
}

/* =====================================================================================
 * FORM PASSES (relay request 14; Jonna, Dec 4, 2026)
 * MISMO's other public forms (the certification applications, Comment, Points, FRAME, Schedule, Remediation, the
 * membership application and the rest) send straight to their own Power Automate flows, some with up to 25 MB of
 * attached files: more than the relay can carry (about 6 MB). So the relay doesn't carry them. It checks the person
 * and hands the page a one-time form pass; the page sends the pass with the form to its flow as before; the flow's
 * first step asks the relay whether the pass is good and stops if not. A robot that skips the check, or posts to the
 * flow's address directly, has no pass.
 *
 *   POST /{project}/forms/pass        { form }            from the form's page: the Turnstile check (when the project
 *        has "turnstile": true and the key is set), from the project's own site or its formOrigins, a form listed in
 *        the project's passForms, 30 an hour per address and 2,000 an hour in all. Answers { pass, expiresAt }.
 *   POST /{project}/forms/pass/check  { pass, form? }     from the flow (no browser, no sign-in). Answers 200
 *        { ok: true, form } when the pass is genuine, unexpired (30 minutes), for a form the project still lists (and
 *        the form named, when one is sent), and not already checked in this container; otherwise 403 PASS_BAD,
 *        PASS_EXPIRED, PASS_FORM or PASS_USED. The flow only needs to look at the status code.
 * A pass is signed with a key made from AUTH_SECRET, so nothing new needs setting up, and it names its project and form,
 * so a pass for one form doesn't open another. It holds nothing about the person.
 * ===================================================================================== */
const FP_TTL_MS = 30 * 60_000, FP_PER_IP = 30, FP_ALL = 2000;
const fpSeen = new Map(); let fpAll = []; const fpUsed = new Map();
const fpKey = () => createHmac('sha256', String(process.env.AUTH_SECRET || '')).update('mismo-resources:form-pass-v1').digest();
const fpSig = (proj, form, exp, nonce) => b64url(createHmac('sha256', fpKey()).update(`${proj}|${form}|${exp}|${nonce}`).digest());
async function formPassIssue(event, proj, headers) {
  const origin = headers['origin'];
  if (origin !== proj.origin && !fromListedSite(proj, '/forms/pass', origin)) return respond(403, { error: 'ORIGIN', message: 'This form only works from MISMO’s own site.' });
  if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
  const parsed = parseBody(event, 4096); if (parsed.error) return parsed.error;
  const form = parsed.body && parsed.body.form;
  if (typeof form !== 'string' || !proj.passForms.includes(form)) return respond(400, { error: 'FORM', message: 'That form isn’t one this takes.' });
  const now = Date.now(), ip = callerIp(event);
  const mine = (fpSeen.get(ip) || []).filter(t => now - t < 3_600_000); fpAll = fpAll.filter(t => now - t < 3_600_000);
  if (mine.length >= FP_PER_IP || fpAll.length >= FP_ALL) return respond(429, { error: 'RATE_LIMITED', message: 'Too many just now. Please try again in a little while.' });
  mine.push(now); fpSeen.set(ip, mine); fpAll.push(now);
  const exp = now + FP_TTL_MS, nonce = b64url(randomBytes(12));
  return respond(200, { pass: `fp1.${form}.${exp}.${nonce}.${fpSig(proj.key, form, exp, nonce)}`, expiresAt: new Date(exp).toISOString() });
}
function formPassCheck(event, proj) {
  if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
  const parsed = parseBody(event, 4096); if (parsed.error) return parsed.error;
  const b = parsed.body || {}, pass = typeof b.pass === 'string' ? b.pass : '';
  const m = pass.match(/^fp1\.([a-z0-9-]{1,40})\.(\d{13})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/);
  if (!m) return respond(403, { error: 'PASS_BAD' });
  const [, form, expS, nonce, sig] = m, exp = Number(expS), want = fpSig(proj.key, form, exp, nonce);
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return respond(403, { error: 'PASS_BAD' });
  const now = Date.now();
  if (exp < now || exp > now + FP_TTL_MS + 60_000) return respond(403, { error: 'PASS_EXPIRED' });
  if (!proj.passForms.includes(form) || (b.form !== undefined && b.form !== form)) return respond(403, { error: 'PASS_FORM' });
  for (const [k, t] of fpUsed) if (t < now) fpUsed.delete(k);
  if (fpUsed.has(nonce)) return respond(403, { error: 'PASS_USED' });
  fpUsed.set(nonce, exp);
  return respond(200, { ok: true, form });
}

/* =====================================================================================
 * THE POINTS LINK'S NAME LOOKUP (MBA Relay Request 18, CN-598 and CN-600; Jonna approved Dec 15, 2026)
 * The one-page CMSP and AMSP points check and application fills in first name, last name, title and company, but only
 * for the person who opened the link MISMO emailed. So the link carries a signed code and the relay checks it.
 *   POST /{project}/forms/points/sign  { email }  only from the points Power Automate flow, with the header
 *        X-MISMO-Flow equal to MAIL_FLOW_SECRET. Answers { code }: base64url(email + expiry 14 days on) . HMAC-SHA256
 *        of that, with a key made from AUTH_SECRET ("points-link"). Stores nothing.
 *   POST /{project}/forms/points/whois { code }   no sign-in, the project's own site or formOrigins, 30 an hour per
 *        address. Checks the signature and expiry, takes the email from the code (never from the request), and answers
 *        { first, last, title, company } (Member 360's peoplelist, then the Summit HQ registration list), or {} when
 *        there is none. Read only; nothing is written. An email typed on the page has no code, so gets nothing.
 * Switched off unless the project says "pointsWhois": true. The CMS isn't read yet: its file isn't known to the relay.
 * ===================================================================================== */
const PW_TTL_MS = 14 * 86_400_000, PW_PER_IP = 30;
const pwSeen = new Map();
const pwKey = () => createHmac('sha256', String(process.env.AUTH_SECRET || '')).update('points-link').digest();
const pwSig = body => b64url(createHmac('sha256', pwKey()).update(body).digest());
function pwEmailOf(code) {
  const m = typeof code === 'string' && code.length < 600 && code.match(/^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/); if (!m) return null;
  const a = Buffer.from(m[2]), b = Buffer.from(pwSig(m[1])); if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let o; try { o = JSON.parse(b64urlDecode(m[1])); } catch { return null; }
  if (!o || typeof o.e !== 'string' || !Number.isFinite(o.x) || o.x < Date.now()) return null;
  return lowerOf(o.e);
}
function pointsSign(event, proj, headers) {
  const want = process.env.MAIL_FLOW_SECRET || '', got = String(headers['x-mismo-flow'] || '');
  if (!want || !process.env.AUTH_SECRET) return respond(500, { error: 'NOT_SET_UP' });
  const a = Buffer.from(got), b = Buffer.from(want);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return respond(403, { error: 'NOT_ALLOWED' });
  const parsed = parseBody(event, 4096); if (parsed.error) return parsed.error;
  const email = lowerOf(parsed.body && parsed.body.email);
  if (!/^[^\s@]{1,100}@[^\s@]{1,150}$/.test(email) || email.length > 254) return respond(400, { error: 'EMAIL' });
  const body = b64url(Buffer.from(JSON.stringify({ e: email, x: Date.now() + PW_TTL_MS })));
  return respond(200, { code: `${body}.${pwSig(body)}` });
}
function pwCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const pwSplit = name => { const t = String(name || '').trim().replace(/\s+/g, ' '); if (t.includes(',')) { const [l, f] = t.split(','); return { first: f.trim().split(' ')[0] || '', last: l.trim() }; } const p = t.split(' '); return { first: p[0] || '', last: p.length > 1 ? p.slice(1).join(' ') : '' }; };
async function pwFromPeople(email) {
  const proj = await projectConfig('member-360').catch(() => null); if (!proj || !proj.repo) return null;
  const br = proj.branch || 'main', idx = await readFile(proj.repo, br, 'data/peoplelist.json'); if (idx.status !== 200 || !idx.data) return null;
  let companies = idx.data.companies;
  const pc = idx.data.pieces;
  if (pc && Number.isInteger(pc.n) && pc.n > 0 && pc.n <= 40) {
    const parts = await Promise.all(Array.from({ length: pc.n }, (_, i) => readFile(proj.repo, br, `data/peoplelist-${i}.json`)));
    if (parts.every((r, i) => r.status === 200 && r.data && r.data.ver === pc.ver && r.data.i === i && typeof r.data.companiesPacked === 'string')) {
      try { companies = parts.flatMap(r => JSON.parse(r.data.companiesPacked)); } catch { /* fall back to the index's own list */ }
    }
  }
  for (const c of Array.isArray(companies) ? companies : []) for (const p of Array.isArray(c && c.p) ? c.p : [])
    if (Array.isArray(p) && lowerOf(p[2]) === email) return { ...pwSplit(p[0]), title: String(p[1] || ''), company: String(c.n || '') };
  return null;
}
async function pwFromRegistrations(email) {
  const proj = await projectConfig('summit-hq').catch(() => null); if (!proj || !proj.repo) return null;
  const r = await readFile(proj.repo, proj.branch || 'main', 'data/feeds.json'); if (r.status !== 200) return null;
  const doc = docsOf(r.data)['registration-pull'], csv = doc && doc.csv; if (typeof csv !== 'string') return null;
  const rows = pwCsv(csv), head = (rows[0] || []).map(h => lowerOf(h)), ix = n => head.indexOf(n);
  const [iN, iC, iE, iT] = [ix('name'), ix('company'), ix('email'), ix('title')]; if (iE < 0 || iN < 0) return null;
  for (let k = rows.length - 1; k >= 1; k--) if (lowerOf(rows[k][iE]) === email)
    return { ...pwSplit(rows[k][iN]), title: String(rows[k][iT] || ''), company: String(rows[k][iC] || '') };
  return null;
}
async function pointsWhois(event, proj, headers) {
  const origin = headers['origin'];
  if (origin !== proj.origin && !fromListedSite(proj, '/forms/points/whois', origin)) return respond(403, { error: 'ORIGIN', message: 'This only works from MISMO’s own site.' });
  if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
  const parsed = parseBody(event, 4096); if (parsed.error) return parsed.error;
  const now = Date.now(), ip = callerIp(event), mine = (pwSeen.get(ip) || []).filter(t => now - t < 3_600_000);
  if (mine.length >= PW_PER_IP) return respond(429, { error: 'RATE_LIMITED', message: 'Too many just now. Please try again in a little while.' });
  mine.push(now); pwSeen.set(ip, mine);
  const email = pwEmailOf(parsed.body && parsed.body.code); if (!email) return respond(200, {});
  const found = (await pwFromPeople(email).catch(() => null)) || (await pwFromRegistrations(email).catch(() => null));
  if (!found) return respond(200, {});
  const cut = s => String(s || '').slice(0, 200);
  return respond(200, { first: cut(found.first), last: cut(found.last), title: cut(found.title), company: cut(found.company) });
}

export async function handler(event, context) {
  try { return await route(event, context); }
  catch (e) {
    if (!(e && e.rateLimited)) throw e;
    const wait = e.resetAt ? Math.max(60, Math.ceil((Date.parse(e.resetAt) - Date.now()) / 1000)) : 300;
    console.warn(`GitHub rate limit: answering RATE_LIMITED until ${e.resetAt || 'unknown'}`);
    const out = respond(429, { error: 'RATE_LIMITED', resetAt: e.resetAt, retryAfter: wait,
      message: 'GitHub\u2019s hourly limit for MISMO\u2019s tools has been reached. Nothing was lost: keep your changes and save again in a few minutes.' });
    out.headers['Retry-After'] = String(wait);
    return out;
  }
}

async function route(event, context) {
  currentContext = context || null;
  if (event && event.mymismoMirror === true && !event.requestContext) return mm18Mirror(context);   /* relay request 18: the schedule, never a web request */
  if (event && event.mymismoWgRemind === true && !event.requestContext) {   /* relay request 20: every 5 minutes, never a web request */
    const wg = await mm20Remind().catch(e => ({ ok: false, error: 'THROWN' }));
    const ses = await mm29Remind().catch(e => ({ ok: false, error: 'THROWN' }));   /* relay request 29: session reminders, same run */
    const survey = await mm32SurveyPush().catch(e => ({ ok: false, error: 'THROWN' }));   /* relay request 32: survey alerts at their approved time, same run */
    return { ...wg, ses, survey };
  }
  const method = (event.requestContext?.http?.method || 'GET').toUpperCase();
  const rawPath = event.rawPath || '/';
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  event.headers = headers;   /* lower-case names from here on, whatever the address in front sends */

  responseOrigin = null;
  const edge = edgeState(headers);   /* Cloudflare in front: see CLOUDFLARE IN FRONT above */
  currentEdge = edge === 'edge';
  const isVersion = method === 'GET' && (rawPath === '/version' || rawPath === '/version/');
  if (edge === 'direct' && !isVersion) {
    const enforce = process.env.EDGE_ENFORCE === '1';
    console.warn(`edge: ${enforce ? 'refused' : 'allowed'} ${method} ${rawPath.split('/').slice(0, 3).join('/')} not through Cloudflare (origin ${headers['origin'] || 'none'})`);
    if (enforce) return { statusCode: 403, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'EDGE' }) };
  }

  // Every path starts with the project key. One lookup decides repo, branch and origin.
  const projMatch = rawPath.match(/^\/([a-z0-9-]+)(\/.*)?$/);
  let proj = null;
  try {
    proj = projMatch ? await projectConfig(projMatch[1]) : null;
  } catch (e) {
    // The project list could not be read at all. Refusing is the only safe answer: we do
    // not know which repository this request belongs to, and guessing writes to the wrong
    // one. 503 says "try again", not "your request was wrong".
    console.error('project config unavailable:', e.message);
    if (method === 'OPTIONS') return { statusCode: 204, headers: corsHeaders(null), body: '' };
    return respond(503, { error: 'CONFIG_UNAVAILABLE', message: 'Saving is briefly unavailable. Nothing was written — try again in a minute.' });
  }
  const subPath = projMatch ? (projMatch[2] || '/') : '/';
  if (proj && proj.key === MM_PROJECT && proj.repo) { MM_OWN_REPOS.add('/repos/' + proj.repo + '/'); mm18Repo = proj.repo; }   /* relay request 17: MyMISMO's saves go on its own GitHub budget */
  currentProjectKey = proj ? proj.key : null;
  if (proj) responseOrigin = proj.origin;
  /* Relay request 11: a public form sent from one of its project's listed websites (formOrigins) is answered to that
   * website, preflight included, so the browser lets the page read the reply. No other route answers another site. */
  if (fromListedSite(proj, subPath, headers['origin'])) responseOrigin = headers['origin'];

  /* GET /version — no project, no credentials, reveals nothing that is not already in the
   * public repository. See SOURCE_SHA256 above. */
  if (method === 'GET' && (event.rawPath === '/version' || event.rawPath === '/version/')) {
    await flushUsage(true).catch(() => {});   /* the keep-warm ping writes out the Ask counts (spending by tool) */
    return { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
             body: JSON.stringify({ sha256: SOURCE_SHA256 }) };
  }

  if (method === 'OPTIONS') return { statusCode: 204, headers: corsHeaders(responseOrigin), body: '' };

  /* Someone opening the relay's address itself in a browser goes to the website, not an error (Jonna, Nov 30, 2026).
   * Only for an address that names no tool, so no route a page or link uses changes. */
  if ((method === 'GET' || method === 'HEAD') && !proj && /text\/html/i.test(String(headers['accept'] || ''))) {
    return { statusCode: 302, headers: { Location: 'https://www.mismo.org/', 'Cache-Control': 'no-store' }, body: '' };
  }

  /* Turnstile on the public forms, per project once switched on (see CLOUDFLARE IN FRONT) */
  if (method === 'POST' && TURNSTILE_ROUTES.indexOf(subPath) >= 0) {
    const refused = await turnstileCheck(event, proj, subPath, headers);
    if (refused) return refused;
  }

  /* POST /{project}/auth/login  { email, password } -> { token, name, role, expiresAt }
   *
   * The only route that sees a password. Everything else takes the token it returns.
   * When Cognito replaces this, the page keeps calling something that returns a token and
   * the rest of the relay is untouched — which is the point of doing it this way now. */
  if (method === 'POST' && subPath === '/suggestions/submit') {   /* relay request 10: the public glossary's Suggest a Term, no sign-in */
    if (!proj || proj.key !== SUG_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    return suggestionSubmit(event, proj, headers);
  }
  if (method === 'POST' && ME_ROUTES.indexOf(subPath) >= 0) { /* relay request 13 (CN-170): MISMO Link Model Explorer subscriptions, no sign-in */
    if (!proj || proj.key !== ME_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    if (subPath === '/model-explorer/apply') return meApply(event, proj, headers);
    if (subPath === '/model-explorer/portal') return mePortal(event, proj, headers);
    if (subPath === '/model-explorer/invoice') return meInvoice(event, proj, headers);
    return meSign(event, proj, headers);
  }
  if (method === 'POST' && subPath === '/helpdesk/submit') { /* relay request 12: the MISMO Link help form, no sign-in */
    if (!proj || proj.key !== HD_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    return helpdeskSubmit(event, proj, headers);
  }
  if (method === 'POST' && subPath === '/agreements/submit') {   /* relay request 10: the MISMO Link AI beta signing pages, no sign-in */
    if (!proj || proj.key !== AGR_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    return agreementSubmit(event, proj, headers);
  }
  if (method === 'POST' && (subPath === '/forms/points/sign' || subPath === '/forms/points/whois')) {   /* MBA Relay Request 18 (CN-598) */
    if (!proj || !proj.pointsWhois) return respond(404, { error: 'NOT_FOUND' });
    return subPath === '/forms/points/sign' ? pointsSign(event, proj, headers) : pointsWhois(event, proj, headers);
  }
  if (method === 'POST' && (subPath === '/forms/pass' || subPath === '/forms/pass/check')) {   /* relay request 14: form passes */
    if (!proj || !proj.passForms.length) return respond(404, { error: 'NOT_FOUND' });
    return subPath === '/forms/pass' ? formPassIssue(event, proj, headers) : formPassCheck(event, proj);
  }
  if (method === 'POST' && subPath === '/signups/submit') {   /* relay request 13: MISMO Media's public forms, guarded */
    if (!proj || proj.key !== SU_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    return signupsSubmit(event, proj, headers);
  }
  if (method === 'POST' && subPath === '/ideas/submit') {   /* relay request 10: the public Submit an Idea form, no sign-in */
    if (!proj || proj.key !== IDEA_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    return ideaSubmit(event, proj, headers);
  }
  if (method === 'POST' && subPath === '/ideas/attach') {   /* relay request 10: a file for an idea just sent, no sign-in */
    if (!proj || proj.key !== IDEA_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    return ideaAttach(event, proj, headers);
  }
  if (subPath === '/poll/view' || subPath === '/poll/answer' || subPath === '/poll/ready') {   /* relay request 10: the Scheduler's outside guests, no sign-in */
    if (!proj || proj.key !== SCHED_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    /* switched off unless the project says guestLinks: true (Perry, 30 Oct 2026): until then all three answer exactly as a
     * relay without them does, so the live page keeps guest links off and staff type answers in by hand */
    if (!proj.guestLinks) return respond(404, { error: 'NOT_FOUND' });
    if (method === 'GET' && subPath === '/poll/ready') return respond(200, { ok: true });
    if (method !== 'POST') return respond(405, { error: 'METHOD' });
    return subPath === '/poll/view' ? schedView(event, proj, headers) : schedAnswer(event, proj, headers);
  }
  if (subPath === '/group-poll/ready' || subPath === '/group-poll/view' || subPath === '/group-poll/answer') {   /* relay request 12: Huddle's respondents, no sign-in */
    if (!proj || proj.key !== GP_PROJECT || !proj.groupPolls) return respond(404, { error: 'NOT_FOUND' });
    if (method === 'GET' && subPath === '/group-poll/ready') return respond(200, { ok: true });
    if (method !== 'POST' || subPath === '/group-poll/ready') return respond(405, { error: 'METHOD' });
    return subPath === '/group-poll/view' ? gpView(event, proj, headers) : gpAnswer(event, proj, headers);
  }
  if (proj && proj.key === MM_PROJECT && (subPath.startsWith('/scan/') || subPath === '/photos' || subPath.startsWith('/photos/'))) return mm17Route(method, subPath, event, proj, headers);   /* relay request 17: scanning and Summit Photos */
  if (subPath.startsWith('/trivia/')) return mm15Route(method, subPath, event, proj, headers);   /* relay request 15: MyMISMO Trivia */
  if (subPath === '/staff/trivia') {   /* relay request 15: MISMO Trivia in Team HQ */
    if (!proj || proj.key !== MM_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    if (method !== 'GET' && method !== 'POST') return respond(405, { error: 'METHOD' });
    return mm15StaffTrivia(method, event, proj, headers);
  }
  if (subPath === '/staff/stats') {   /* relay request 17: MyMISMO's numbers for MISMO Media's Results page */
    if (!proj || proj.key !== MM_PROJECT) return respond(404, { error: 'NOT_FOUND' });
    if (method !== 'GET') return respond(405, { error: 'METHOD' });
    return mm17Stats(event, proj, headers);
  }
  if (subPath === '/survey/questions' || subPath === '/staff/survey/questions') {   /* relay request 28: editable survey questions */
    const mm = await mmConfig(proj).catch(() => null); if (!mm) return respond(404, { error: 'NOT_FOUND' });
    if (subPath === '/survey/questions') return method === 'GET' ? mm28Questions(event, mm, headers, false) : respond(405, { error: 'METHOD' });
    if (method === 'GET') return mm28Questions(event, mm, headers, true);
    return method === 'POST' ? mm28Save(event, mm, headers) : respond(405, { error: 'METHOD' });
  }
  if (subPath === '/stars' || subPath === '/staff/stars') {   /* relay request 29: starred-session counts */
    const mm = await mmConfig(proj).catch(() => null); if (!mm) return respond(404, { error: 'NOT_FOUND' });
    if (subPath === '/stars') { if (method !== 'POST') return respond(405, { error: 'METHOD' }); return mm29Stars(event, mm, headers); }
    if (method !== 'GET') return respond(405, { error: 'METHOD' });
    if (headers['origin'] && headers['origin'] !== mm.origin) return respond(403, { error: 'ORIGIN' });
    return mm29StarCounts(event, mm, headers);
  }
  if (subPath === '/survey/answer' || subPath === '/staff/survey') {   /* relay request 21: the summit survey */
    const mm = await mmConfig(proj).catch(() => null); if (!mm) return respond(404, { error: 'NOT_FOUND' });
    if (subPath === '/survey/answer') { if (method !== 'POST') return respond(405, { error: 'METHOD' }); return mm21Answer(event, mm, headers); }
    if (method !== 'GET') return respond(405, { error: 'METHOD' }); return mm21Results(event, mm, headers);
  }
  if (subPath === '/staff/reports') {   /* relay request 15: attendee reports for the MISMO team */
    const mm = await mmConfig(proj).catch(() => null); if (!mm) return respond(404, { error: 'NOT_FOUND' });
    if (method !== 'GET' && method !== 'POST') return respond(405, { error: 'METHOD' });
    return mm15Staff(method, event, mm, headers);
  }
  if (proj && proj.key !== MM_PROJECT && subPath === '/errors') {   /* relay request 35: page errors from any other tool */
    if (method !== 'POST') return respond(405, { error: 'METHOD' });
    return pe35error(event, proj, headers);
  }
  if (proj && proj.key === MM_PROJECT && subPath === '/errors') {   /* relay request 34: MyMISMO page errors */
    const mm = await mmConfig(proj).catch(() => null); if (!mm) return respond(404, { error: 'NOT_FOUND' });
    if (method !== 'POST') return respond(405, { error: 'METHOD' });
    return mm34error(event, mm, headers);
  }
  if (subPath.startsWith('/push/') || subPath === '/slides/have') {   /* relay request 14: MyMISMO alerts and slide counts */
    const mm = await mmConfig(proj).catch(() => null);
    if (!mm) return respond(404, { error: 'NOT_FOUND' });
    proj = mm;
    if (subPath === '/push/survey-sent') { if (method !== 'GET') return respond(405, { error: 'METHOD' }); return mm33surveySent(event, proj, headers); }   /* relay request 33 */
    if (subPath === '/push/news') {   /* relay request 16: MISMO Matters and Mic'd Up notifications */
      if (method === 'GET') return mm16newsList(event, proj, headers);
      if (method === 'POST') return mm16news(event, proj, headers);
      return respond(405, { error: 'METHOD' });
    }
    const want = { '/push/ready': 'GET', '/push/alerts': 'GET', '/slides/have': 'GET', '/push/subscribe': 'POST', '/push/unsubscribe': 'POST', '/push/send': 'POST' }[subPath];
    if (!want) return respond(404, { error: 'NOT_FOUND' });
    if (method !== want) return respond(405, { error: 'METHOD' });
    if (subPath === '/push/ready') return mm14ready(proj);
    if (subPath === '/push/alerts') return mm14alerts(event, proj, headers);
    if (subPath === '/slides/have') return mm14have(event, proj, headers);
    if (subPath === '/push/send') return mm14send(event, proj, headers);
    return mm14subscribe(event, proj, headers, subPath === '/push/subscribe');
  }
  if (proj && proj.key === MM_PROJECT && subPath.startsWith('/staff/')) {   /* relay request 23: staying signed in to MyMISMO, and the registration desk */
    const mm = await mmConfig(proj).catch(() => null);
    if (!mm) return respond(404, { error: 'NOT_FOUND' });
    if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
    const want = { '/staff/keep': 'POST', '/staff/resume': 'POST', '/staff/feed': 'GET', '/staff/code': 'POST' }[subPath];
    if (!want) return respond(404, { error: 'NOT_FOUND' });
    if (method !== want) return respond(405, { error: 'METHOD' });
    if (subPath === '/staff/keep') return mm23Keep(event, mm, headers);
    if (subPath === '/staff/resume') return mm23Resume(event, mm, headers);
    if (subPath === '/staff/feed') return mm23Feed(event, mm, headers);
    return mm23Code(event, mm, headers);
  }
  if (subPath.startsWith('/att/')) {   /* relay request 13: MyMISMO's summit attendees, no staff sign-in */
    const mm = await mmConfig(proj).catch(() => null);
    if (!mm) return respond(404, { error: 'NOT_FOUND' });
    proj = mm;
    if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
    if (subPath === '/att/ready') return method === 'GET' ? mmReady(proj) : respond(405, { error: 'METHOD' });
    if (subPath === '/att/code') return method === 'POST' ? mmCode(event, proj, headers) : respond(405, { error: 'METHOD' });
    if (subPath === '/att/verify') return method === 'POST' ? mmVerify(event, proj, headers) : respond(405, { error: 'METHOD' });
    if (subPath === '/att/session') return method === 'POST' ? mm26Session(event, proj, headers) : respond(405, { error: 'METHOD' });   /* relay request 26 */
    if (subPath === '/att/renew') return method === 'POST' ? mm23Renew(event, proj, headers) : respond(405, { error: 'METHOD' });   /* relay request 23 */
    if (subPath === '/att/slides' || subPath === '/att/slide') return method === 'GET' ? mm14slides(event, proj, headers, subPath) : respond(405, { error: 'METHOD' });   /* relay request 14 */
    const ok = { '/att/me': 'GET', '/att/directory': 'GET', '/att/messages': 'GET', '/att/profile': 'PUT', '/att/block': 'POST', '/att/message': 'POST', '/att/report': 'POST', '/att/delete': 'POST', '/att/photo': 'GET', '/att/my-photo': 'PUT' }[subPath];
    if (!ok) return respond(404, { error: 'NOT_FOUND' });
    if (method !== ok) return respond(405, { error: 'METHOD' });
    return mmSigned(method, subPath, event, proj, headers);
  }
  if (method === 'POST' && subPath === '/auth/code') {   /* relay request 10: the emailed code */
    if (!proj) return respond(404, { error: 'UNKNOWN_PROJECT' });
    if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET', message: 'AUTH_SECRET is not set on the function.' });
    if (!selfServiceOn()) return respond(404, { error: 'NO_CODES' });
    return codeRoute(event, proj);
  }
  if (method === 'POST' && subPath === '/auth/login') {
    if (!proj) return respond(404, { error: 'UNKNOWN_PROJECT' });
    const secret = process.env.AUTH_SECRET;
    if (!secret) return respond(500, { error: 'NO_AUTH_SECRET', message: 'AUTH_SECRET is not set on the function.' });

    const parsed = parseBody(event);
    if (parsed.error) return parsed.error;
    const email = typeof parsed.body?.email === 'string' ? parsed.body.email.trim() : '';
    const password = typeof parsed.body?.password === 'string' ? parsed.body.password : '';
    if (!email || !password) return respond(400, { error: 'MISSING_CREDENTIALS' });

    /* The directory is the real source. The per-repository facilitators.json is tried only
     * if no directory exists yet, so this works before and after the migration. */
    let found;
    if (selfServiceOn()) {
      const a = await attemptSignIn(email, password, proj.origin);
      if (a.response) return a.response;
      found = a.found || { error: a.error };
      if (a.found) {   /* relay request 10: the code step, unless not required or this browser is remembered */
        const need = await codesRequired(a.found);
        if (need.error) return respond(502, { error: 'DIRECTORY_UNREADABLE', message: 'Sign-in is briefly unavailable. Try again in a minute.' });
        if (need.required && !deviceRemembered(parsed.body?.device, a.found)) return sendCode(a.found, a.state);
        await recordSignIn(a.id, a.state);
      }
    } else {
      found = await findPerson(email, password);
    }
    let access = null;
    if (!found.error) {
      /* Normalised here so the page only ever sees admin/staff/view. A hand-edited
       * entry with an unrecognised role is dropped rather than passed through, which
       * keeps the page's idea of access identical to what the relay will enforce. */
      access = {};
      for (const [proj, role] of Object.entries(found.access || {})) {
        const r = normaliseRole(role);
        if (r) access[proj] = r;
      }
    } else if (found.error === 'NO_DIRECTORY') {
      const legacy = await findAccount(proj.repo, proj.branch, email, password);
      if (legacy.error === 'FACILITATORS_UNREADABLE') return respond(502, { error: legacy.error });
      if (legacy.error) return respond(401, { error: 'SIGNIN_FAILED', message: 'That email and password do not match an account.' });
      found = legacy;
      access = { [proj.key]: legacy.role };
    } else if (found.error === 'DIRECTORY_UNREADABLE') {
      return respond(502, { error: 'DIRECTORY_UNREADABLE', message: 'The account directory could not be read.' });
    } else {
      /* One message for "no such account", "wrong password" and "expired", so the response
       * cannot be used to discover who holds an account. */
      return respond(401, { error: 'SIGNIN_FAILED', message: 'That email and password do not match an account.' });
    }

    const now = Math.floor(Date.now() / 1000);
    /* No project in the token: signing in once covers every tool the person has access to.
     * Which tools those are is decided per request, not here. */
    const token = signToken({
      sub: found.email, name: found.name, iat: now, exp: now + TOKEN_TTL_SECONDS
    }, secret);
    /* Reported so the page can show the People & access link to the people who can
     * actually use it. It is display only — the /access routes check the directory
     * themselves on every request and do not trust anything sent back here. */
    return respond(200, {
      token, name: found.name, email: found.email, access,
      platformAdmin: found.platformAdmin === true,
      passwords: selfServiceOn(),     // the account menu offers Change password only when this is true
      expiresAt: new Date((now + TOKEN_TTL_SECONDS) * 1000).toISOString()
    });
  }
  /* GET /{project}/auth/me -> what the signed-in person may reach NOW, read fresh from the
   * account list, so their account menu shows a change an administrator just made without
   * waiting for them to sign in again. Read-only; reveals nothing about anyone else. */
  if (method === 'GET' && subPath === '/auth/me') {
    if (!proj) return respond(404, { error: 'UNKNOWN_PROJECT' });
    const o = headers['origin'];
    if (o && o !== proj.origin) return respond(403, { error: 'ORIGIN', message: 'This relay does not serve that site.' });
    if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
    const auth = headers['authorization'] || '';
    const payload = auth.startsWith('Bearer ') ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'TOKEN_BAD' };
    if (payload.error) return respond(401, { error: payload.error });
    const dir = await loadAccess();
    if (dir.error) return respond(dir.error === 'NO_DIRECTORY' ? 404 : 502, { error: dir.error });
    const me = personByEmail(dir.people, payload.sub);
    if (!me || isExpired(me)) return respond(401, { error: 'NO_ACCOUNT' });
    if (tokenIsStale(payload, me)) return respond(401, { error: 'TOKEN_STALE', message: 'Your password was changed. Sign in again.' });
    const access = {};
    for (const [k, role] of Object.entries(me.access || {})) { const r = normaliseRole(role); if (r) access[k] = r; }
    return respond(200, { name: me.name || me.email, email: me.email, access, platformAdmin: me.platformAdmin === true, passwords: selfServiceOn(),
      ...(payload.va ? { viewAs: { by: payload.va, until: new Date(payload.exp * 1000).toISOString() } } : {}) });
  }
  /* POST /{project}/auth/view-as {email} (relay request 9): a platform administrator sees the site as someone else,
   * read-only, for 30 minutes. Never as another administrator. Each use is recorded in access-log.json before the
   * token is issued (no record, no token). Every save made with the token is refused (see the guard below). */
  /* GET / PUT /{project}/auth/prefs (relay request 10; Perry, 13 Oct 2026): each person's own preferences, starting
   * with the home page's pins, so they follow them to any computer. Anyone signed in, whatever tools they have; only
   * their own; a View as session reads the viewed person's but can't save. Kept in prefs.json beside the account list,
   * written only when someone pins, unpins or reorders. */
  if ((method === 'GET' || method === 'PUT') && subPath === '/auth/prefs') {
    if (!proj) return respond(404, { error: 'UNKNOWN_PROJECT' });
    const o = headers['origin'];
    if (o && o !== proj.origin) return respond(403, { error: 'ORIGIN', message: 'This relay does not serve that site.' });
    if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
    const auth = headers['authorization'] || '';
    const payload = auth.startsWith('Bearer ') ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'TOKEN_BAD' };
    if (payload.error) return respond(401, { error: payload.error });
    const dir = await loadAccess();
    if (dir.error) return respond(dir.error === 'NO_DIRECTORY' ? 404 : 502, { error: dir.error });
    const me = personByEmail(dir.people, payload.sub);
    if (!me || isExpired(me)) return respond(401, { error: 'NO_ACCOUNT' });
    if (tokenIsStale(payload, me)) return respond(401, { error: 'TOKEN_STALE', message: 'Your password was changed. Sign in again.' });
    const key = lowerOf(payload.sub);
    if (method === 'GET') {
      const r = await acctRead(PREFS_PATH); if (r.error) return respond(502, { error: r.error });
      const mine = (r.data.people && r.data.people[key]) || {};
      return respond(200, { prefs: { pins: Array.isArray(mine.pins) ? mine.pins : [], bookmarks: mine.bookmarks && typeof mine.bookmarks === 'object' ? mine.bookmarks : null },
        savedAt: mine.savedAt || null, known: !!mine.savedAt });
    }
    if (payload.va) return respond(403, { error: 'VIEW_AS_READ_ONLY', message: 'Viewing as someone else is read-only.' });
    const { body, error } = parseBody(event); if (error) return error;
    /* A save may send pins, bookmarks or both (bookmarks: the sign-in menu, Jonna's request of 28 Nov 2026). Whatever it
     * doesn't send is kept, so saving the home page's pins never wipes the menu's bookmarks, or the other way round. */
    const prefsIn = body && body.prefs, raw = prefsIn && prefsIn.pins, hasBm = !!prefsIn && Object.prototype.hasOwnProperty.call(prefsIn, 'bookmarks');
    const bookmarks = hasBm ? cleanBookmarks(prefsIn.bookmarks) : undefined;
    if ((raw !== undefined && !Array.isArray(raw)) || (raw === undefined && !hasBm) || (hasBm && !bookmarks))
      return respond(400, { error: 'BAD_PREFS', message: 'Send { prefs: { pins: [...] } }, { prefs: { bookmarks: { items: [...] } } } or both.' });
    const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    const pins = Array.isArray(raw) ? raw.slice(0, PREFS_MAX_PINS).map(x => ({ kind: ['tool', 'page', 'task'].includes(x && x.kind) ? x.kind : '', key: str(x && x.key, 60), id: str(x && x.id, 200),
      title: str(x && x.title, 200), page: str(x && x.page, 200), href: str(x && x.href, 300) })).filter(x => x.kind && x.id && x.title && /^\/[^/]/.test(x.href)) : undefined;
    const what = pins && bookmarks ? 'Pins and bookmarks' : pins ? 'Pins' : 'Bookmarks';
    const w = await acctUpdate(PREFS_PATH, d => { d.people = d.people || {}; const was = d.people[key] || {};
      const next = Object.assign({}, was, { savedAt: new Date().toISOString() });
      if (pins) next.pins = pins; if (bookmarks) next.bookmarks = bookmarks;
      d.people[key] = next; return d; }, `${what} saved (${me.name || key})`);
    if (w.error) return respond(w.error === 'CONFLICT' ? 409 : 502, { error: w.error });
    return respond(200, Object.assign({}, pins ? { saved: pins.length } : {}, bookmarks ? { bookmarks: bookmarks.items.reduce((n, x) => n + (x.kind === 'folder' ? x.items.length : 1), 0) } : {}));
  }
  if (method === 'POST' && subPath === '/auth/view-as') {
    if (!proj) return respond(404, { error: 'UNKNOWN_PROJECT' });
    const o = headers['origin']; if (o && o !== proj.origin) return respond(403, { error: 'ORIGIN', message: 'This relay does not serve that site.' });
    if (!process.env.AUTH_SECRET) return respond(500, { error: 'NO_AUTH_SECRET' });
    const auth = headers['authorization'] || '';
    const payload = auth.startsWith('Bearer ') ? verifyToken(auth.slice(7).trim(), process.env.AUTH_SECRET) : { error: 'TOKEN_BAD' };
    if (payload.error) return respond(401, { error: payload.error });
    if (payload.va) return respond(403, { error: 'VIEW_AS_READ_ONLY', message: 'Viewing as someone else is read-only.' });
    const dir = await loadAccess(); if (dir.error) return respond(502, { error: dir.error });
    const me = personByEmail(dir.people, payload.sub);
    if (!me || isExpired(me) || tokenIsStale(payload, me)) return respond(401, { error: 'TOKEN_STALE', message: 'Sign in again.' });
    if (me.platformAdmin !== true) return respond(403, { error: 'NOT_PLATFORM_ADMIN' });
    const { body, error } = parseBody(event); if (error) return error;
    const target = personByEmail(dir.people, lowerOf(body && body.email));
    if (!target || isExpired(target)) return respond(404, { error: 'NO_ACCOUNT' });
    if (target.platformAdmin === true) return respond(403, { error: 'VIEW_AS_ADMIN', message: 'An administrator can\u2019t be viewed as.' });
    const now = Math.floor(Date.now() / 1000), until = now + VIEW_AS_SECONDS, untilIso = new Date(until * 1000).toISOString();
    const logged = await acctUpdate(LOG_PATH, d => ({ entries: [{ kind: 'view-as', by: me.email, as: target.email, at: new Date().toISOString(), until: untilIso },
      ...(Array.isArray(d.entries) ? d.entries : [])].slice(0, 500) }), `View as ${target.email} (by ${me.email})`);
    if (logged.error) return respond(502, { error: 'NOT_RECORDED', message: 'View as could not be recorded, so it wasn\u2019t started.' });
    const token = signToken({ sub: target.email, name: target.name || target.email, iat: now, exp: until, va: me.email }, process.env.AUTH_SECRET);
    const access = {}; for (const [k, role] of Object.entries(target.access || {})) { const r = normaliseRole(role); if (r) access[k] = r; }
    return respond(200, { token, name: target.name || target.email, email: target.email, access, platformAdmin: false, expiresAt: until * 1000, viewAs: { by: me.email, until: untilIso } });
  }
  const pwRoute = await passwordRoutes(method, subPath, event, headers, proj);
  if (pwRoute) return pwRoute;
  if (!proj) return respond(404, { error: 'UNKNOWN_PROJECT' });
  const origin = headers['origin'];
  if (origin && origin !== proj.origin) {
    return respond(403, { error: 'ORIGIN', message: 'This relay does not serve that site.' });
  }

  const repo = proj.repo;
  const branch = proj.branch;

  const dataMatch = subPath.match(/^\/data\/([^/]+)$/);
  const fileMatch = subPath.match(/^\/file\/(.+)$/);
  const isAccess = subPath === '/access';
  const potentialMatch = subPath.match(/^\/potential\/([^/]+)$/);
  const configMatch = subPath.match(/^\/config\/([a-z0-9-]+)$/);
  const commitMatch = subPath === '/commit';
  const isFacilitators = subPath === '/facilitators';
  const isAsk = subPath === '/ask';
  const isBreakglass = /^\/breakglass(\/[A-Za-z0-9-]+)?$/.test(subPath), isActivity = subPath === '/activity', isUsage = subPath === '/ask-usage';
  const isIdeaFile = subPath === '/ideas/file';   /* relay request 10: an idea's attachment, for administrators */
  const historyMatch = subPath.match(/^\/history\/([^/]+)$/);   /* relay request 13: who changed what */
  const isGpVotes = subPath === '/group-poll/votes';   /* relay request 12: Huddle's answers, for each poll's own organizer */
  if (isGpVotes && (proj.key !== GP_PROJECT || !proj.groupPolls)) return respond(404, { error: 'NOT_FOUND' });
  if (!dataMatch && !potentialMatch && !isFacilitators && !configMatch && !commitMatch && !fileMatch && !isAccess && !isAsk && !isBreakglass && !isActivity && !isUsage && !isIdeaFile && !isGpVotes && !historyMatch) return respond(404, { error: 'NOT_FOUND' });
  if (configMatch && !CONFIG_FILES[configMatch[1]]) return respond(404, { error: 'NOT_FOUND' });

  const who = await authenticate(headers, repo, branch);
  if (who.error === 'FACILITATORS_UNREADABLE') return respond(502, { error: 'FACILITATORS_UNREADABLE', message: 'facilitators.json could not be read. The site owner needs to check it.' });
  if (who.error === 'KEY_EXPIRED') return respond(401, { error: 'KEY_EXPIRED', message: 'That account has expired.' });
  if (who.error === 'NO_AUTH_SECRET') return respond(500, { error: 'NO_AUTH_SECRET', message: 'AUTH_SECRET is not set on the function.' });
  /* Token failures keep their own codes so the page can tell "sign in again" from
   * "that was refused" — an expired token means re-authenticate silently, a bad one
   * means something is wrong. Collapsing them into KEY_BAD would make an ordinary
   * eight-hour expiry look like a rejected credential. */
  if (who.error === 'TOKEN_EXPIRED') return respond(401, { error: 'TOKEN_EXPIRED', message: 'Your session has expired. Sign in again.' });
  if (who.error === 'TOKEN_STALE') return respond(401, { error: 'TOKEN_STALE', message: 'Your password was changed. Sign in again.' });
  if (who.error === 'TOKEN_WRONG_PROJECT') return respond(401, { error: 'TOKEN_WRONG_PROJECT', message: 'That session belongs to a different application.' });
  if (who.error === 'TOKEN_BAD') return respond(401, { error: 'TOKEN_BAD', message: 'That session could not be verified. Sign in again.' });
  if (who.error === 'NO_ACCESS') return respond(403, { error: 'NO_ACCESS', message: 'Your account does not have access to this application.' });
  if (who.error === 'NO_ACCOUNT') return respond(401, { error: 'NO_ACCOUNT', message: 'That account no longer exists. Sign in again.' });
  if (who.error === 'ACCOUNT_EXPIRED') return respond(401, { error: 'ACCOUNT_EXPIRED', message: 'That account has expired.' });
  if (who.error === 'DIRECTORY_UNREADABLE') return respond(502, { error: 'DIRECTORY_UNREADABLE', message: 'The account directory could not be read.' });
  if (who.error) return respond(401, { error: 'KEY_BAD', message: 'That email and password were not recognised.' });

  /* ----- view-only accounts cannot write -----
   *
   * One guard in front of every route rather than a check inside each, because the
   * routes that write are not a fixed list — /commit and /file were both added after
   * the first version, and a per-route check is a thing to remember. Anything that is
   * not a GET is refused here, so a new write route is covered the day it is written.
   *
   * /access is the exception and is left to its own gate below: it is the directory,
   * not this project's content, and it turns on whether the caller is a platform
   * administrator rather than on what they hold here. A platform administrator with
   * view access to one tool must still be able to manage people. */
  /* View as is read-only everywhere (relay request 9). Answered as VIEW_ONLY, which every page already handles (the
   * shared sign-in's access probe reads it as View), with viewAs set so a page can say why. */
  if (who.viewAs && method !== 'GET') return respond(403, { error: 'VIEW_ONLY', viewAs: true, message: 'Viewing as someone else is read-only.' });
  if (!isAccess && !isAsk && !isBreakglass && method !== 'GET' && who.role === 'view') {   /* asking writes nothing (relay request 9) */
    return respond(403, { error: 'VIEW_ONLY',
      message: 'Your account has view access to this application. You can read it but not save changes.' });
  }

  if (isAsk && method === 'POST') { const r = await askCheck(proj, who); if (r) return r; }   /* see SAVE AND EMAIL CHECKS */
  if (isAsk) return method === 'POST' ? askRoute(proj, who, event) : respond(405, { error: 'METHOD' });
  if (isBreakglass) return breakGlass(method, subPath, event, who);
  if (isGpVotes) return method === 'GET' ? gpVotes(proj, who) : respond(405, { error: 'METHOD' });
  if (historyMatch) return method === 'GET' ? historyRoute(proj, historyMatch[1], event, repo, branch) : respond(405, { error: 'METHOD' });
  if (isIdeaFile) return proj.key !== IDEA_PROJECT ? respond(404, { error: 'NOT_FOUND' }) : method === 'GET' ? ideaFile(event, proj, who) : respond(405, { error: 'METHOD' });
  if (isActivity) return method === 'GET' ? activity(event, who) : respond(405, { error: 'METHOD' });
  if (isUsage) return method === 'GET' ? askUsage(who) : respond(405, { error: 'METHOD' });

  /* ----- dashboards: staff or admin ----- */
  /* GET  /{project}/access — the whole directory, for the admin panel.
   * PUT  /{project}/access — replaces it.
   *
   * The directory lives beside projects.json in the config repository, not in any
   * project's own repository, so this writes there rather than to proj.repo. */
  if (isAccess) {
    if (!directoryLoc().repo) return respond(500, { error: 'NO_DIRECTORY' });

    const may = await isPlatformAdmin(who.email);
    if (may.error === 'NOT_PLATFORM_ADMIN') {
      return respond(403, { error: 'NOT_PLATFORM_ADMIN',
        message: 'Only a platform administrator can view or change who has access.' });
    }
    if (may.error) return respond(502, { error: may.error });

    if (method === 'GET') {
      const dir = await readDirectory();
      if (dir.error) return respond(502, { error: 'GITHUB', status: dir.status });
      /* `fields` tells the admin panel which optional entries this relay keeps, so a control
       * for one is only shown once the relay that saves it is deployed. */
      /* 'auth' means people can set their own passwords: the panel then shows locks and
       * emails reset links instead of showing a new password. */
      const out = { people: dir.people, sha: dir.sha, fields: selfServiceOn() ? ['group', 'auth'] : ['group'], groups: [...PEOPLE_GROUPS] };   /* the sections it keeps: the panel moves facilitators over when it sees 'facilitator' */
      if (selfServiceOn()) {
        const st = await readState();
        if (!st.error) out.auth = Object.fromEntries(Object.entries(st.accounts).map(([e, s]) => [e, { locked: !!s.lockedAt, lockedBy: s.lockedAt ? (s.lockReason === 'codes' ? 'codes' : 'passwords') : null, failed: s.failed || 0, lastSignInAt: s.lastSignInAt || null }]));
        const sv = await acctRead(SIGNIN_SETTINGS_PATH);   /* relay request 10: shown in the console's Security section */
        out.codes = sv.error ? null : (['admins', 'everyone'].includes(String((sv.data || {}).codes || '').toLowerCase()) ? String(sv.data.codes).toLowerCase() : 'off');
      }
      return respond(200, out);
    }

    if (method === 'PUT') {
      const parsed = parseBody(event);
      if (parsed.error) return parsed.error;
      const people = parsed.body?.people;
      if (!people || typeof people !== 'object' || Array.isArray(people)) {
        return respond(400, { error: 'BAD_BODY', message: 'people must be an object keyed by email.' });
      }
      const entries = Object.entries(people);
      if (entries.length > 500) return respond(400, { error: 'TOO_MANY' });
      const current = await readDirectory();
      if (current.error) return respond(502, { error: current.error });
      const rehashed = [];

      const clean = {};
      const seen = new Set();
      for (const [rawEmail, p] of entries) {
        const email = String(rawEmail).trim().toLowerCase();
        if (!email.includes('@') || email.length > 160) return respond(400, { error: 'BAD_EMAIL', email: rawEmail });
        if (seen.has(email)) return respond(400, { error: 'DUPLICATE_EMAIL', email });
        seen.add(email);
        if (!p || typeof p !== 'object') return respond(400, { error: 'BAD_PERSON', email });
        const name = String(p.name || '').trim();
        if (!name || name.length > 120) return respond(400, { error: 'BAD_NAME', email });
        if (!isStoredHash(p.hash)) return respond(400, { error: 'BAD_HASH', email });

        const access = {};
        for (const [proj, role] of Object.entries(p.access || {})) {
          if (!/^[a-z0-9-]{1,40}$/.test(proj)) return respond(400, { error: 'BAD_PROJECT', project: proj });
          /* No entry at all is how "no access" is stored, so a falsy role is simply
           * left out rather than saved as a third state. The panel sends the map it
           * wants; removing a tool from it removes the access. */
          if (!role) continue;
          const r = normaliseRole(role);
          if (!r) return respond(400, { error: 'BAD_ROLE', project: proj, role });
          access[proj] = r;
        }
        const entry = { name, hash: p.hash, access };
        /* When the password was last changed: kept from the stored list, never taken from the
         * panel, and set to now when the panel changes the hash. */
        const before = personByEmail(current.people, email);
        if (before && before.hash === p.hash) { if (before.passwordChangedAt) entry.passwordChangedAt = before.passwordChangedAt; }
        else { entry.passwordChangedAt = new Date().toISOString(); if (before) rehashed.push(email); }
        if (p.platformAdmin === true) entry.platformAdmin = true;
        /* The section the admin panel lists them in. Display only: it grants nothing. */
        if (p.group !== undefined && p.group !== null && p.group !== '') {
          if (!PEOPLE_GROUPS.has(p.group)) return respond(400, { error: 'BAD_GROUP', email, group: p.group });
          entry.group = p.group;
        }
        if (p.expires) {
          const d = String(p.expires).slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return respond(400, { error: 'BAD_DATE', email });
          entry.expires = d;
        }
        clean[email] = entry;
      }

      /* Two ways to lock everyone out, both refused rather than saved:
       * removing the last platform administrator, and removing your own. */
      const remaining = Object.entries(clean).filter(([, p]) => p.platformAdmin === true && !isExpired(p));
      if (!remaining.length) {
        return respond(400, { error: 'NO_PLATFORM_ADMIN',
          message: 'At least one platform administrator must remain.' });
      }
      if (!remaining.some(([email]) => email === String(who.email).toLowerCase())) {
        return respond(400, { error: 'WOULD_LOCK_SELF_OUT',
          message: 'You cannot remove your own platform administrator access here.' });
      }

      /* While the list is still being read from the old public file, this save is the one that
       * creates it in the private repository, so it is written there without a sha. */
      const writeSha = current.source === 'legacy' ? null : (parsed.body.sha || null);
      const { status, json } = await writeDirectory(clean, writeSha, `Update who has access (by ${who.name})`, who.name);
      const bad = writeOutcome(status, json, !!writeSha);
      if (bad) return bad;
      __resetAccessCache();          // the next request must see the change, not the cache
      /* An administrator who sets a new password for someone also unlocks them. */
      if (selfServiceOn()) for (const email of rehashed) {
        await updateState(email, s => { const { failed, codeFailed, lastFailedAt, lockedAt, lockReason, reset, code, prevCode, ...rest } = s; return rest; }, `Unlocked ${email} (new password from ${who.name})`);
      }
      return respond(200, { sha: json.content?.sha, savedBy: who.name, count: Object.keys(clean).length });
    }

    return respond(405, { error: 'METHOD' });
  }

  /* GET /{project}/file/{path} — hands one file back, base64, to a recognised account.
   *
   * Deliberately narrow. It reads only inside the folders the project declares as
   * writable, so it cannot be used to read the account list or anything else in the
   * repository, and it exists so that files kept in a PRIVATE repository can reach a
   * signed-in person without the repository being public. Anyone not signed in gets
   * nothing: the authentication above has already run. */
  /* A project whose files are each person's own is read and saved only through /data, so
   * neither route can be used to read or write those files whole. */
  if (OWNED_FILES[proj.key] && (fileMatch || commitMatch)) {
    return respond(403, { error: 'NOT_ALLOWED', message: 'Work requests are read and saved one person at a time.' });
  }
  /* Glossary suggestions (relay request 10) are read and saved only through /data, where the Edit-or-Admin rule is: the file and
   * commit routes can't reach data/suggestions.json, however the path is written. */
  if (proj.key === SUG_PROJECT && (fileMatch || commitMatch)) {
    const norm = x => String(x || '').replace(/\\/g, '/').split('/').filter(seg => seg && seg !== '.').join('/');
    let paths = [];
    if (fileMatch) { try { paths = [decodeURIComponent(fileMatch[1])]; } catch { paths = [fileMatch[1]]; } }
    else { const pb = parseBody(event, MAX_COMMIT_BYTES); paths = (pb.body && Array.isArray(pb.body.files) ? pb.body.files : []).map(f => (f && f.path) || ''); }
    if (paths.some(x => norm(x) === SUG_PATH)) return respond(403, { error: 'NOT_ALLOWED', message: 'Glossary suggestions are read and saved through the console\u2019s Suggestions section.' });
  }
  /* The CMS activity log only grows (relay request 13): /commit can't write it, however the path is written. */
  if (CHECKED.has(proj.key) && commitMatch) {   /* see SAVE AND EMAIL CHECKS */
    const pb = parseBody(event, MAX_COMMIT_BYTES), paths = (pb.body && Array.isArray(pb.body.files) ? pb.body.files : []).map(f => (f && f.path) || '');
    const r = await commitCheck(proj, who, paths); if (r) return r;
  }
  if (proj.key === CMS_PROJECT && commitMatch) {
    const norm = x => String(x || '').replace(/\\/g, '/').split('/').filter(seg => seg && seg !== '.').join('/');
    const pb = parseBody(event, MAX_COMMIT_BYTES), paths = (pb.body && Array.isArray(pb.body.files) ? pb.body.files : []).map(f => (f && f.path) || '');
    if (paths.some(x => norm(x) === CMS_LOG_PATH)) return respond(403, { error: 'LOG_APPEND_ONLY', message: 'The activity log is added to through /data only.' });
  }
  if (membersPaths(proj).size && (fileMatch || commitMatch)) {
    const mp = membersPaths(proj); let paths = [];
    if (fileMatch) paths = [decodeURIComponent(fileMatch[1])];
    else { const pb = parseBody(event); paths = (pb.body && Array.isArray(pb.body.files) ? pb.body.files : []).map(f => String((f && f.path) || '')); }
    if (paths.some(x => mp.has(x.replace(/^\.?\/+/, '')))) return respond(403, { error: 'MEMBERS_ONLY', message: 'That file is read and saved one person at a time.' });
  }
  if (fileMatch && method === 'GET') {
    const wanted = decodeURIComponent(fileMatch[1]);
    if (wanted.includes('..') || wanted.startsWith('/')) return respond(400, { error: 'BAD_PATH' });
    { const t5 = await teamReceiptCheck(proj, wanted, who); if (t5) return t5; }   /* see SAVE AND EMAIL CHECKS */
    if (!pathAllowed(wanted, proj.readable)) {
      return respond(403, { error: 'PATH_NOT_READABLE', path: wanted,
        message: 'That file is outside what this application holds.' });
    }
    const res = await github('GET', `/repos/${repo}/contents/${encodeURI(wanted)}?ref=${encodeURIComponent(branch)}`);
    if (res.status === 404) return respond(404, { error: 'NOT_FOUND', path: wanted });
    if (res.status !== 200) return respond(502, { error: 'GITHUB', status: res.status });
    /* Larger files come back without content and have to be fetched as a blob. */
    let content = res.json && res.json.content ? String(res.json.content).replace(/\s/g, '') : null;
    if (!content && res.json && res.json.sha) {
      const blob = await github('GET', `/repos/${repo}/git/blobs/${res.json.sha}`);
      if (blob.status !== 200) return respond(502, { error: 'GITHUB', status: blob.status });
      content = String(blob.json.content || '').replace(/\s/g, '');
    }
    if (!content) return respond(502, { error: 'EMPTY', path: wanted });
    return respond(200, { path: wanted, size: res.json.size || null, sha: res.json.sha, content: content });
  }

  if (dataMatch) {
    const id = dataMatch[1];
    if (!DASHBOARD_ID.test(id) || RESERVED_IDS.has(id)) return respond(400, { error: 'BAD_ID' });
    /* The Ideas Inbox: ideas from the public form are for administrators of Work Requests and platform administrators
     * only (relay request 10; see IDEAS FROM THE PUBLIC FORM). Anyone else with Work Requests gets nothing. */
    if (proj.key === IDEA_PROJECT && id === 'ideas') {
      const pa = who.role === 'admin' ? { ok: true } : await isPlatformAdmin(lowerOf(who.email));
      if (!pa.ok) return respond(403, { error: 'ADMINS_ONLY', message: 'Ideas from the public form are for Work Requests administrators.' });
    }
    /* Glossary suggestions hold names and emails: Edit or Admin on glossary-data, or a platform administrator; never View
     * (relay request 10; see SUGGESTIONS FOR THE BUSINESS GLOSSARY). */
    if (proj.key === SUG_PROJECT && id === 'suggestions') {
      const pa = who.role === 'admin' || who.role === 'staff' ? { ok: true } : await isPlatformAdmin(lowerOf(who.email));
      if (!pa.ok) return respond(403, { error: 'EDITORS_ONLY', message: 'Glossary suggestions are for people who edit the glossary.' });
    }
    /* Work Requests: each person's own (see WORK REQUESTS: EACH PERSON'S OWN). */
    const ownRule = OWNED_FILES[proj.key] && OWNED_FILES[proj.key][id];
    if (ownRule) return ownedData(ownRule, method, id, event, who, repo, branch);
    if (CHECKED.has(proj.key) && (method === 'GET' || method === 'PUT')) {   /* see SAVE AND EMAIL CHECKS */
      let pb = null; if (method === 'PUT') { pb = parseBody(event); if (pb.error) return pb.error; }
      const g = await savesCheck(proj, id, method, pb && pb.body, who);
      if (g.refused) return g.refused;
      if (g.content) event = { ...event, body: JSON.stringify({ ...pb.body, content: g.content }) };
    }
    if (proj.membersOnly && Object.prototype.hasOwnProperty.call(proj.membersOnly, id)) return membersData(proj, proj.membersOnly[id], method, id, event, who);
    const filePath = `data/${id}.json`;

    if (method === 'GET') {
      const file = await readFile(repo, branch, filePath);
      if (file.status === 404) return respond(200, { data: null, sha: null });
      if (file.corrupt) return respond(502, { error: 'CORRUPT', message: 'The committed data file is not valid JSON.' });
      if (file.status !== 200) return respond(502, { error: 'GITHUB', status: file.status, message: file.message });
      return respond(200, { data: file.data, sha: file.sha });
    }

    if (method === 'PUT') {
      const { body, error } = parseBody(event);
      if (error) return error;
      if (!body || typeof body.content !== 'object' || body.content === null) return respond(400, { error: 'BAD_CONTENT' });
      if (body.sha != null && !BLOB_SHA.test(body.sha)) return respond(400, { error: 'BAD_SHA' });
      if (proj.key === MMS_PROJECT && mmsGuarded(id)) { const refused = await mmsSaveCheck(id, body, who, repo, branch); if (refused) return refused; }   /* see THE MMS */
      if (proj.key === CMS_PROJECT && id === CMS_LOG) { const refused = await cmsLogCheck(body, repo, branch); if (refused) return refused; }   /* see THE CMS ACTIVITY LOG */

      const payload = { ...body.content, savedBy: who.name, savedAt: new Date().toISOString() };
      const { status, json } = await github('PUT', `/repos/${repo}/contents/${filePath}`, {
        message: `Update ${id.toUpperCase()} dashboard data (saved by ${who.name})`,
        content: encodeBase64Utf8(payload),
        branch,
        sha: body.sha || undefined,
        // The person is the author; the token owner is the committer. History shows who.
        author: authorFor(who.name)
      });
      const bad = writeOutcome(status, json, !!body.sha);
      if (bad) return bad;
      return respond(200, { sha: json.content?.sha, savedBy: who.name });
    }

    return respond(405, { error: 'METHOD' });
  }

  /* ----- arbitrary commit via the Git Data API: facilitator or admin -----
   * The Contents API used everywhere else refuses files over 1MB and writes one file per
   * call. The glossary's working copy is far larger than that and its content and metadata
   * must not be able to disagree, so it needs blobs -> tree -> commit -> ref instead.
   * parentSha is the commit the caller last read: the ref update is NOT forced, so if the
   * branch moved underneath, GitHub rejects it rather than discarding the other commit. */
  if (commitMatch) {
    if (method !== 'POST' && method !== 'PUT') return respond(405, { error: 'METHOD' });
    const { body, error } = parseBody(event, MAX_COMMIT_BYTES);
    if (error) return error;
    const files = Array.isArray(body?.files) ? body.files : null;
    if (!files || !files.length) return respond(400, { error: 'BAD_CONTENT' });
    if (files.length > 50) return respond(400, { error: 'TOO_MANY_FILES' });
    const mmsAdminHere = proj.key === MMS_PROJECT && files.some(f => mmsGuardedPath(f?.path)) ? await mmsAdmin(who) : true;   /* see THE MMS */
    for (const f of files) {
      if (typeof f?.path !== 'string' || !f.path || f.path.includes('..') || f.path.startsWith('/')) {
        return respond(400, { error: 'BAD_PATH', path: f?.path });
      }
      /* Checked for every file before anything is written, so a single disallowed path
       * rejects the whole commit rather than writing the rest. */
      if (!commitPathAllowed(f.path, proj.writable)) {
        return respond(403, { error: 'PATH_NOT_WRITABLE', path: f.path,
          message: 'That file cannot be changed through saving. It is outside what this application is allowed to write.' });
      }
      if (!mmsAdminHere && mmsGuardedPath(f.path)) return respond(403, { error: 'MMS_ADMIN_ONLY', path: f.path, message: 'Only MMS administrators can change that file this way.' });
      if (typeof f?.content !== 'string') return respond(400, { error: 'BAD_FILE', path: f.path });
    }
    const message = typeof body.message === 'string' && body.message.trim()
      ? body.message.trim().slice(0, 500) : 'Update';

    try {
      const ref = await github('GET', `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`, null, { stale: false });
      if (ref.status !== 200) return respond(502, { error: 'GITHUB', status: ref.status });
      const head = ref.json.object.sha;
      // The caller tells us which commit it read. Mismatch means someone else committed.
      if (body.parentSha && body.parentSha !== head) return respond(409, { error: 'CONFLICT', head });

      const baseCommit = await github('GET', `/repos/${repo}/git/commits/${head}`);
      if (baseCommit.status !== 200) return respond(502, { error: 'GITHUB', status: baseCommit.status });

      const tree = [];
      for (const f of files) {
        /* Text is the default and is encoded here. A file with encoding:'base64' is
         * passed through untouched: treating a PDF as UTF-8 text would mangle every byte
         * that is not valid UTF-8, and the corruption would only show when someone tried
         * to open it. */
        const isB64 = f.encoding === 'base64';
        if (isB64 && !/^[A-Za-z0-9+/]*={0,2}$/.test(String(f.content).replace(/\s/g, ''))) {
          return respond(400, { error: 'BAD_BASE64', path: f.path });
        }
        const blob = await github('POST', `/repos/${repo}/git/blobs`, {
          content: isB64 ? String(f.content).replace(/\s/g, '') : Buffer.from(f.content, 'utf8').toString('base64'),
          encoding: 'base64'
        });
        if (blob.status !== 201) return respond(502, { error: 'GITHUB', status: blob.status, path: f.path });
        tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.json.sha });
      }
      const newTree = await github('POST', `/repos/${repo}/git/trees`, { base_tree: baseCommit.json.tree.sha, tree });
      if (newTree.status !== 201) return respond(502, { error: 'GITHUB', status: newTree.status });

      const commit = await github('POST', `/repos/${repo}/git/commits`, {
        message: `${message} [${who.name}]`, tree: newTree.json.sha, parents: [head], author: authorFor(who.name)
      });
      if (commit.status !== 201) return respond(502, { error: 'GITHUB', status: commit.status });

      const upd = await github('PATCH', `/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, {
        sha: commit.json.sha, force: false
      });
      if (upd.status === 422) return respond(409, { error: 'CONFLICT' });
      if (upd.status !== 200) return respond(502, { error: 'GITHUB', status: upd.status });

      return respond(200, { commit: commit.json.sha, savedBy: who.name });
    } catch (e) {
      if (e && e.rateLimited) throw e;
      return respond(502, { error: 'GITHUB', message: String(e && e.message || e) });
    }
  }

  /* ----- potential initiatives: facilitator or admin ----- */
  if (potentialMatch) {
    const id = potentialMatch[1];
    if (!DASHBOARD_ID.test(id) || id === 'index') return respond(400, { error: 'BAD_ID' });
    const filePath = `data/potential/${id}.json`;

    if (method === 'GET') {
      const file = await readFile(repo, branch, filePath);
      if (file.status === 404) return respond(200, { data: null, sha: null });
      if (file.corrupt) return respond(502, { error: 'CORRUPT' });
      if (file.status !== 200) return respond(502, { error: 'GITHUB', status: file.status, message: file.message });
      return respond(200, { data: file.data, sha: file.sha });
    }

    if (method === 'PUT') {
      const { body, error } = parseBody(event);
      if (error) return error;
      if (body?.sha != null && !BLOB_SHA.test(body.sha)) return respond(400, { error: 'BAD_SHA' });
      const typesFile = await readFile(repo, branch, 'stakeholder-types.json');
      const typeKeys = new Set((typesFile.data?.types || []).map(t => t.key));
      const v = validatePotential(id, body?.content, typeKeys);
      if (v.error) return respond(400, v);

      const payload = { ...v.content, savedBy: who.name, savedAt: new Date().toISOString() };
      const { status, json } = await github('PUT', `/repos/${repo}/contents/${filePath}`, {
        message: `${body.sha ? 'Update' : 'Create'} potential initiative "${v.content.name}" (saved by ${who.name})`,
        content: encodeBase64Utf8(payload), branch, sha: body.sha || undefined, author: authorFor(who.name)
      });
      const bad = writeOutcome(status, json, !!body.sha);
      if (bad) return bad;

      // Static hosting can't list a directory, so the hub reads an index. Add the id if
      // it's new. Read-modify-write with the index's own SHA; one retry on a race.
      let indexed = true;
      for (let attempt = 0; attempt < 2; attempt++) {
        const idx = await readFile(repo, branch, POTENTIAL_INDEX);
        const ids = Array.isArray(idx.data?.ids) ? idx.data.ids : [];
        if (ids.includes(id)) break;
        const r = await github('PUT', `/repos/${repo}/contents/${POTENTIAL_INDEX}`, {
          message: `Index potential initiative "${v.content.name}"`,
          content: encodeBase64Utf8({ ids: [...ids, id] }), branch, sha: idx.sha || undefined, author: authorFor(who.name)
        });
        if (r.status === 200 || r.status === 201) break;
        if (attempt === 1) indexed = false;
      }
      return respond(200, { sha: json.content?.sha, savedBy: who.name, indexed });
    }
    return respond(405, { error: 'METHOD' });
  }

  /* ----- config + facilitators: admin only ----- */
  if (who.role !== 'admin') return respond(403, { error: 'ADMIN_ONLY', message: 'Only the admin key can do that.' });

  if (configMatch) {
    const cfg = CONFIG_FILES[configMatch[1]];
    if (method === 'GET') {
      const file = await readFile(repo, branch, cfg.path);
      if (file.status === 404) return respond(200, { content: null, sha: null });
      if (file.corrupt) return respond(502, { error: 'CORRUPT', message: `${cfg.path} is not valid JSON.` });
      if (file.status !== 200) return respond(502, { error: 'GITHUB', status: file.status, message: file.message });
      return respond(200, { content: file.data, sha: file.sha });
    }
    if (method === 'PUT') {
      const { body, error } = parseBody(event);
      if (error) return error;
      if (body?.sha != null && !BLOB_SHA.test(body.sha)) return respond(400, { error: 'BAD_SHA' });
      const current = await readFile(repo, branch, cfg.path);
      if (current.corrupt) return respond(502, { error: 'CORRUPT' });
      const v = cfg.validate(body?.content, current.data);
      if (v.error) return respond(400, v);
      const { status, json } = await github('PUT', `/repos/${repo}/contents/${cfg.path}`, {
        message: `Update ${configMatch[1]} (by ${who.name})`,
        content: encodeBase64Utf8(v.content),
        branch,
        sha: body.sha || undefined,
        author: authorFor(who.name)
      });
      const bad = writeOutcome(status, json, !!body.sha);
      if (bad) return bad;
      return respond(200, { sha: json.content?.sha });
    }
    return respond(405, { error: 'METHOD' });
  }

  if (method === 'GET') {
    const list = await loadFacilitators(repo, branch, { fresh: true });
    if (list.error) return respond(502, { error: 'FACILITATORS_UNREADABLE' });
    // Hashes are included because the panel replaces the whole list on save and must
    // resend the entries it did not change. They are pbkdf2 at 210,000 iterations, so a
    // copy is not usefully crackable, and this route is admin-only. The file itself is no
    // longer web-served — it moved to _internal/ so GitHub Pages does not publish it.
    // Admins' hashes are still withheld: the panel never writes the admin list.
    return respond(200, {
      sha: list.sha,
      admin: list.adminList.length ? { name: list.adminList[0].name } : null,
      admins: list.adminList.map(a => ({ name: a.name })),
      facilitators: list.facilitators.map(f => ({ name: f.name, email: f.email || '', hash: f.hash, expires: f.expires || null }))
    });
  }

  if (method === 'PUT') {
    const { body, error } = parseBody(event);
    if (error) return error;
    if (!body || !Array.isArray(body.facilitators)) return respond(400, { error: 'BAD_CONTENT' });
    if (body.sha != null && !BLOB_SHA.test(body.sha)) return respond(400, { error: 'BAD_SHA' });

    // Validate every entry before touching the file. A single bad entry rejects the whole
    // write rather than silently dropping it.
    const seen = new Set();
    const clean = [];
    for (const f of body.facilitators) {
      const name = typeof f?.name === 'string' ? f.name.trim() : '';
      const hash = typeof f?.hash === 'string' ? f.hash.trim().toLowerCase() : '';
      if (!name || name.length > 80) return respond(400, { error: 'BAD_NAME', name });
      /* pbkdf2$<iterations>$<salt>$<hash> is the current format. A bare SHA-256 is still
       * accepted so entries predating the change can be resent unmodified by the panel,
       * which sends back every row including ones it did not touch. */
      if (!isStoredHash(hash)) return respond(400, { error: 'BAD_HASH', name });
      if (seen.has(name)) return respond(400, { error: 'DUPLICATE_NAME', name });
      seen.add(name);
      const entry = { name, hash };
      /* Optional so an older entry without one still round-trips. Lower-cased because
       * sign-in matches case-insensitively and storing it mixed would be misleading. */
      if (f.email) {
        const email = String(f.email).trim().toLowerCase();
        if (email.length > 160 || !email.includes('@')) return respond(400, { error: 'BAD_EMAIL', name });
        if (seen.has(email)) return respond(400, { error: 'DUPLICATE_EMAIL', name });
        seen.add(email);
        entry.email = email;
      }
      if (f.expires) {
        if (!Number.isFinite(Date.parse(f.expires))) return respond(400, { error: 'BAD_EXPIRES', name });
        entry.expires = f.expires;
      }
      clean.push(entry);
    }

    // The admin entry is carried over from the current file, never taken from the body.
    const current = await loadFacilitators(repo, branch, { fresh: true });
    if (current.error) return respond(502, { error: 'FACILITATORS_UNREADABLE' });
    if (!current.adminList.length) return respond(500, { error: 'NO_ADMIN', message: 'facilitators.json has no admin entry; fix it directly in the repository.' });
    /* An admin's name cannot be reused for a facilitator: the two lists are searched
     * together, so a duplicate name would make which record wins depend on ordering. */
    const clash = current.adminList.find(a => clean.some(f => f.name === a.name));
    if (clash) return respond(400, { error: 'ADMIN_NAME_RESERVED', name: clash.name });

    const { status, json } = await github('PUT', `/repos/${repo}/contents/${FACILITATORS_PATH}`, {
      message: `Update facilitators (by ${who.name})`,
      /* Write back in whichever shape the file already used, so saving facilitators does
       * not silently rewrite an unrelated part of the file. */
      content: encodeBase64Utf8(
        Array.isArray(current.rawAdmins)
          ? { admins: current.adminList, facilitators: clean }
          : { admin: current.adminList[0], facilitators: clean }),
      branch,
      sha: body.sha || undefined,
      author: authorFor(who.name)
    });
    const bad = writeOutcome(status, json, !!body.sha);
    if (bad) return bad;
    facilitatorsCache.delete(repo);   // next auth for THIS project must see the new list
    return respond(200, { sha: json.content?.sha });
  }

  return respond(405, { error: 'METHOD' });
}

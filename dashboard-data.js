/* Shared dashboard storage — commits to this repository instead of the browser.
 *
 * HOW WRITES REACH GITHUB
 * Through a small relay (an AWS Lambda; source in _dev/aws/index.mjs). The relay holds
 * the one GitHub token, the site owner controls it, and facilitators never see a token
 * exist. A facilitator identifies to the relay with a personal key (display name plus a
 * passcode the owner issued) kept in their own browser's localStorage. Revoking a
 * facilitator is deleting one line on the relay. This replaced a design where each
 * facilitator held their own GitHub token — which could not work on a personal-account
 * repository, since fine-grained tokens can only target repos you own.
 *
 * WHY THIS EXISTS
 * Each dashboard previously saved in two places, neither of which shared anything:
 *   1. window.storage — the Claude artifacts API. It does not exist on GitHub Pages,
 *      and the guard `if (!window.storage) return;` made every call a silent no-op.
 *   2. localStorage — the Save button. This one worked, but only on the device that
 *      clicked it. A facilitator saw "Saved!" and nobody else ever saw the change.
 *
 * Saving now writes data/<id>.json through the GitHub contents API. Every save is a
 * commit, which means history, attribution and rollback come free, and the repo is
 * its own backup. Every visitor reads that file on load, so a save is visible to
 * everyone rather than to one browser.
 *
 * WHAT IT DOES NOT DO
 * A public page cannot hold a write token — view-source defeats it. That is why the
 * GitHub token lives on the relay and not here. This file holds nothing secret; the
 * facilitator key in localStorage only proves who is saving, and can only be used to
 * save. Without one the dashboard is readable but not saveable, which is the correct
 * default for a public URL.
 *
 * Attendance data is not saved here and must not be: participant chips, the meeting
 * leaderboard and facilitator hours are non-editable by design, and every derived
 * metric (the "N of M organizations" note, the status bars, the roadblock flag) is
 * recomputed at render time from the roster.
 */
(function () {
  'use strict';

  /* The relay's function URL, e.g. https://abc123.lambda-url.us-east-1.on.aws
   * No trailing slash. Empty until the Lambda exists; saving explains that if so. */
  var RELAY_URL = 'https://rgvdi67cg27o5kcmiytcqbqnrm0hmztx.lambda-url.us-east-1.on.aws';

  /* The relay serves more than one project, so every path is prefixed with this key.
   * It must match a key in the Lambda's PROJECTS variable. */
  var PROJECT = 'hub';
  var FILES_PROJECT = 'hub-files';   // a separate PRIVATE repository; see files below

  var KEY_KEY = 'resources:hub:facilitator-key';   // localStorage: "Display Name:passcode"

  var cfg = { id: null, path: null };
  var currentSha = null;       // blob SHA of the file as we last read it; drives conflict detection
  var loadedRemote = false;
  var fileExisted = false;     // distinguishes 'no file yet' (create) from 'file read, SHA unknown' (refuse)

  /* ---------- facilitator key ---------- */

  /* Two ways to prove who you are, on purpose.
   *
   * The session, from the shared sign-in, is preferred. The old facilitator passcode
   * still works so that nobody is locked out mid-changeover; it goes away once everyone
   * has signed in at least once.
   *
   * Session first also means someone who signs in stops using their passcode without
   * being asked to do anything. */
  function session() {
    var s = (window.ResourcesSession && window.ResourcesSession.current()) || null;
    if (s) everSignedIn = true;
    return s;
  }
  /* Whether this page has seen a session at all. A save attempted with none, after one
   * existed, means it expired while the person was working, and the sign-in says so; for
   * someone who was never signed in, that message would be wrong. */
  var everSignedIn = !!(window.ResourcesSession && window.ResourcesSession.current());

  /* The one way a page asks someone to sign in before saving: the shared sign-in window
   * every resources.mismo.org tool uses. Resolves true once there is something the relay
   * will accept, false if they cancel. It replaces two browser prompt() boxes asking for a
   * "facilitator key", which were what anyone whose four-hour session ran out mid-edit
   * saw on pressing Save (Sept 28, 2026). If session.js did not load, it does not fall
   * back to those prompts: one sign-in design everywhere. */
  async function signInToSave() {
    if (hasKey()) return true;
    if (!window.ResourcesSession) return false;
    try { await window.ResourcesSession.signIn(everSignedIn ? { reason: 'expired' } : {}); }
    catch (e) { return false; }
    return hasKey();
  }
  function getKey() {
    try { return localStorage.getItem(KEY_KEY) || ''; } catch (e) { return ''; }
  }
  function setKey(v) {
    try { v ? localStorage.setItem(KEY_KEY, v) : localStorage.removeItem(KEY_KEY); } catch (e) {}
  }
  function hasKey() { return !!session() || !!getKey(); }
  function keyName() {
    var s = session();
    if (s) return s.name || s.email || '';
    var k = getKey();
    return k.indexOf(':') > 0 ? k.slice(0, k.indexOf(':')) : '';
  }
  /* What this person may do HERE, from the session. Null when signed out, or signed in
   * without access to this tool. Only ever used to decide which controls to show: the
   * relay checks properly on every request, so being wrong here shows a button that is
   * then refused, never the reverse. */
  function role() {
    var s = session();
    return s && window.ResourcesSession ? window.ResourcesSession.role(PROJECT) : null;
  }
  function canEdit() { return !!getKey() || role() === 'staff' || role() === 'admin'; }

  function relayOnce(path, opts) {
    var headers = {};
    var s = session();
    if (s) headers['Authorization'] = 'Bearer ' + s.token;
    else headers['X-Facilitator-Key'] = getKey();
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(RELAY_URL + '/' + (opts.project || PROJECT) + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    });
  }

  /* A session lasts four hours, so it can run out with a page open and edits unsaved.
   * Rather than failing the save, offer the sign-in screen and send the same request
   * again afterwards: the person sees a pause, not lost work.
   *
   * Only once, and only for a token that has expired or been rejected. A wrong password
   * or a genuine lack of access must not loop. */
  async function relay(path, opts) {
    opts = opts || {};
    var res = await relayOnce(path, opts);
    if (res.status !== 401 || !session() || opts.__retried) return res;

    var body = null;
    try { body = await res.clone().json(); } catch (e) {}
    var code = body && body.error;
    if (code !== 'TOKEN_EXPIRED' && code !== 'TOKEN_BAD' && code !== 'NO_ACCOUNT') return res;

    try { await window.ResourcesSession.signIn({ reason: 'expired' }); }
    catch (e) { return res; }                       // cancelled: let the original answer stand
    opts.__retried = true;
    return relayOnce(path, opts);
  }

  function accessError(res, body) {
    var code = body && body.error;
    var msg = res.status === 404
        ? 'This needs the newest version of the save relay, which has not been deployed yet.'
      : code === 'NOT_PLATFORM_ADMIN'
        ? 'Only a platform administrator can view or change who has access.'
      : code === 'NO_PLATFORM_ADMIN' || code === 'WOULD_LOCK_SELF_OUT'
        ? (body && body.message) || 'That change would lock everyone out.'
      : res.status === 409
        ? 'Someone else changed this while you were editing. Discard changes and try again.'
      : (body && body.message) || ('The relay returned ' + res.status + (code ? ' (' + code + ')' : '') + '.');
    var e = new Error(msg); e.code = code; e.status = res.status; return e;
  }

  /* ---------- reading ---------- */

  /* The SHA captured here is the SHA of the version this page READ. It is sent with the
   * write so GitHub can reject the save if anyone else committed in between. It must
   * never be refreshed at save time — fetching the current SHA just before writing makes
   * every write match and defeats the lock entirely, which is the bug this replaced. */

  /* git blob SHA = sha1("blob " + byteLength + "\0" + bytes). Computed for viewers who read
   * the file without a token, so that adding a token later and saving still holds the lock. */
  async function blobSha(text) {
    if (!window.crypto || !crypto.subtle) return null;
    var body = new TextEncoder().encode(text);
    var header = new TextEncoder().encode('blob ' + body.length + '\0');
    var all = new Uint8Array(header.length + body.length);
    all.set(header, 0); all.set(body, header.length);
    var digest = await crypto.subtle.digest('SHA-1', all);
    return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  /* Editors read through the relay: always fresh (no Pages deploy lag, no CDN cache) and
   * it returns the SHA directly. Falls through to the plain read if the relay is unset or
   * the key is rejected, so a bad key degrades to viewing rather than breaking the page. */
  /* The Hub's data lives in a private repository (Perry, 6 Oct 2026), so every read goes through the relay;
     nothing is read from the public site any more. Returns { status, data, sha }. */
  /* Help, in every Hub page's bottom-left corner (Perry, 6 Nov 2026), as in Jonna's apps: a button made from that page's
   * Dark Mode button, so it looks the same on each page, opening help.html (its Work Requests guide from the Work
   * Requests pages). Added here because every Hub page, the dashboards included, loads this file; calendar.html, which
   * doesn't, has it in its markup. Never inside a frame (the dashboards' roster). */
  function addHelpButton() {
    try {
      if (window.top !== window || document.getElementById('hubHelpBtn')) return;
      var t = document.getElementById('themeToggleBtn') || document.getElementById('themeBtn') || document.getElementById('darkModeBtn');
      if (!t || !t.parentNode) return;
      var onHelp = /\/help\.html$/.test(location.pathname), wr = /work-requests/.test(location.pathname);
      var a = document.createElement('a');
      a.id = 'hubHelpBtn'; a.className = t.className; a.href = wr ? 'help.html#work-requests' : 'help.html'; a.title = 'Help';
      a.style.textDecoration = 'none';
      if (onHelp) a.setAttribute('aria-current', 'page');
      var svg = t.querySelector('svg'), cls = (svg && svg.getAttribute('class')) || (svg ? '' : 'i');
      a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
        '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3a2.6 2.6 0 015 .9c0 1.7-2.5 2.2-2.5 3.8"/><path d="M12 17.2v.1"/></svg><span>Help</span>';
      var mine = a.querySelector('svg');   // the icon takes the Dark Mode icon's size and look, wherever that's set
      if (cls) mine.setAttribute('class', cls);
      ['width', 'height', 'style'].forEach(function (k) { if (svg && svg.getAttribute(k)) mine.setAttribute(k, svg.getAttribute(k)); });
      t.parentNode.insertBefore(a, t.parentNode.firstElementChild);    // first in the corner, above Color Tour and Dark Mode
    } catch (e) {}
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addHelpButton); else addHelpButton();
  }

  async function relayFile(path) {
    var res = await relay('/file/' + path, { method: 'GET' });
    if (res.status === 404) return { status: 404, data: null, sha: null };
    var body = null; try { body = await res.json(); } catch (e) {}
    if (!res.ok) throw accessError(res, body);
    var text = new TextDecoder().decode(Uint8Array.from(atob(body.content), function (c) { return c.charCodeAt(0); }));
    return { status: 200, data: JSON.parse(text), sha: body.sha || null };
  }

  async function loadViaRelay() {
    if (!RELAY_URL) throw new Error('NO_RELAY');
    var res = await relay('/data/' + cfg.id);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var body = await res.json();
    return { data: body.data, sha: body.sha };
  }

  async function load() {
    var result = null;
    try {
      /* Through the relay only: the data is private, and an unreadable file must read as an error, not as "nothing saved". */
      if (!hasKey()) throw new Error('NOT_SIGNED_IN');
      result = await loadViaRelay();
      currentSha = result.sha;
      fileExisted = result.data !== null;
      loadedRemote = true;
      return result.data;
    } catch (err) {
      // Distinguished from "nothing saved yet" on purpose: an unreadable file must not
      // look like an empty one, or the next save would overwrite real data with defaults.
      console.error('Could not read saved dashboard data:', err);
      loadedRemote = false;
      currentSha = null;
      return null;
    }
  }

  /* ---------- writing ---------- */

  async function save(snapshot) {
    if (!hasKey()) return { ok: false, reason: 'NO_KEY' };
    if (!RELAY_URL) return { ok: false, reason: 'NO_RELAY' };
    if (!loadedRemote) return { ok: false, reason: 'NOT_LOADED' };
    // A file was read but no SHA could be computed for it — crypto.subtle is only available
    // on secure origins. Saving without the lock would be a blind overwrite, so refuse.
    if (fileExisted && !currentSha) return { ok: false, reason: 'NO_LOCK' };

    var payload = {
      dashboard: cfg.id,
      rosterData: snapshot.rosterData,
      laneData: snapshot.laneData,
      generic: snapshot.generic,
      /* deliverables added from Work Requests (Perry, 5 Oct 2026) */
      wrDeliverables: Array.isArray(snapshot.wrDeliverables) ? snapshot.wrDeliverables : []
    };
    /* The redesigned overview's own content: resources, roles and benefits, deliverables and their notes
       (Perry, 6 Oct 2026). Written only by pages that send it, so the other overviews save as before. */
    if (snapshot.overview && typeof snapshot.overview === 'object') payload.overview = snapshot.overview;

    try {
      // currentSha is the SHA of the version this page READ. The relay forwards it as-is
      // and GitHub refuses the write if it is stale. Neither side may refresh it here.
      var res = await relay('/data/' + cfg.id, { method: 'PUT', body: { content: payload, sha: currentSha } });
      var body = null;
      try { body = await res.json(); } catch (e) {}

      if (res.status === 401) return { ok: false, reason: (body && body.error === 'KEY_EXPIRED') ? 'KEY_EXPIRED' : 'KEY_BAD' };
      if (res.status === 403) return { ok: false, reason: 'ORIGIN' };
      if (res.status === 409) return { ok: false, reason: 'CONFLICT' };
      if (res.status === 422) return { ok: false, reason: 'REJECTED' };
      if (res.status === 429) return { ok: false, reason: 'RATE_LIMITED', resetAt: body && body.resetAt };   /* relay request 12 (CN-014) */
      if (res.status === 502) return { ok: false, reason: (body && body.error === 'TOKEN') ? 'RELAY_TOKEN' : 'RELAY' };
      if (!res.ok) return { ok: false, reason: 'HTTP_' + res.status };

      currentSha = body && body.sha;   // this page now holds the newest version
      fileExisted = true;
      return { ok: true, savedBy: body && body.savedBy };
    } catch (err) {
      return { ok: false, reason: 'NETWORK' };
    }
  }

  /* Written in the interface's voice: what happened, and what to do about it. */
  function explain(reason) {
    switch (reason) {
      case 'NO_TOKEN':    // older name used by the dashboards' Save handler
      case 'NO_KEY':      return 'Sign in to save. Your edits stay on this page until you do.';
      case 'KEY_BAD':     return 'That facilitator key was not recognised. Check the name and passcode, or ask the site owner for a new one.';
      case 'KEY_EXPIRED': return 'Your facilitator key has expired. Ask the site owner for a new one. Your edits are kept on this page.';
      case 'ADMIN_ONLY':  return 'Only the admin key can manage facilitators.';
      case 'NO_RELAY':    return 'Saving is not connected yet — the site owner still needs to set the relay address in dashboard-data.js. Your edits are kept on this page.';
      case 'ORIGIN':      return 'This copy of the dashboard is not on the official site, so it cannot save. Use the published link.';
      case 'CONFLICT':    return 'Someone else saved while you were editing. Reload to get their changes, then redo yours.';
      case 'REJECTED':    return 'GitHub rejected the save as malformed. Reload and try again; if it repeats, the data file may need repair.';
      case 'RELAY_TOKEN': return 'The save relay could not reach GitHub — its token was rejected. This is for the site owner to fix, not you. Your edits are kept on this page.';
      case 'RATE_LIMITED': return 'GitHub\u2019s hourly limit for MISMO\u2019s tools has been reached, so this save has to wait. Your edits are kept on this page; save again in a few minutes.';
      case 'RELAY':       return 'The save relay returned an error. Try again in a moment; if it persists, tell the site owner. Your edits are kept on this page.';
      case 'NO_LOCK':     return 'This page could not verify it has the latest version, so saving is blocked. Open the dashboard over https and try again.';
      case 'NOT_LOADED':  return 'The saved data could not be read, so saving is blocked to avoid overwriting it. Reload and try again.';
      case 'NETWORK':     return 'Could not reach the save relay. Check your connection and try again.';
      default:            return 'Save failed. Your edits are still on this page.';
    }
  }

  /* ---------- sanitising shared HTML ---------- */

  /* Editable text fields are stored as innerHTML so formatting survives. That was fine when
   * the only source was this browser's own localStorage. The source is now a committed
   * file, which every facilitator's browser will render — so anyone with write access
   * could commit markup that runs in everyone else's page and reads their token. This
   * strips the executable parts and keeps the formatting. */
  var BLOCKED_TAGS = 'script,style,iframe,object,embed,link,meta,base,form,input,button,textarea,select,svg,math';
  function sanitizeHtml(html) {
    if (typeof html !== 'string') return '';
    var tpl = document.createElement('template');
    tpl.innerHTML = html;
    tpl.content.querySelectorAll(BLOCKED_TAGS).forEach(function (el) { el.remove(); });
    tpl.content.querySelectorAll('*').forEach(function (el) {
      Array.from(el.attributes).forEach(function (a) {
        var n = a.name.toLowerCase(), v = (a.value || '').trim().toLowerCase();
        if (n.indexOf('on') === 0) el.removeAttribute(a.name);
        else if ((n === 'href' || n === 'src' || n === 'xlink:href' || n === 'action' || n === 'formaction')
                 && (v.indexOf('javascript:') === 0 || v.indexOf('data:') === 0 || v.indexOf('vbscript:') === 0)) {
          el.removeAttribute(a.name);
        }
        else if (n === 'srcdoc') el.removeAttribute(a.name);
      });
    });
    return tpl.innerHTML;
  }

  /* ---------- facilitator key dialog ---------- */

  function promptForKey() {
    var existing = hasKey();
    var name = window.prompt(existing
      ? 'Replace your facilitator key.\n\nYour display name, exactly as the site owner set it up:'
      : 'To save changes you need a facilitator key from the site owner.\n\nYour display name, exactly as they set it up:',
      existing ? keyName() : '');
    if (name === null) return false;
    name = name.trim();
    if (!name) { setKey(''); return true; }          // blank name clears the stored key
    var pass = window.prompt('And your passcode:', '');
    if (pass === null) return false;
    pass = pass.trim();
    if (!pass) { setKey(''); return true; }
    setKey(name + ':' + pass);
    return true;
  }

  /* ---------- stakeholder types: global display names ---------- */

  /* stakeholder-types.json maps each type's immutable KEY (what the dashboards' code and
   * saved data use) to its DISPLAY NAME (what people see). Renaming a type in the admin
   * panel changes the name; the key never changes, so nothing internal moves and no saved
   * data is invalidated. Dashboards call typesLoad() at boot and typeName() at every
   * point a type is shown. If the file can't be read, typeName() returns the key, so the
   * page degrades to today's behaviour rather than to blanks. */
  var typeNames = {}, archivedTypeNames = {};   /* archived: still named in saved data, never offered (CN-008) */
  async function typesLoad() {
    try {
      var got = await relayFile('stakeholder-types.json');
      if (got.status !== 200) return false;
      var doc = got.data;
      var map = {};
      (doc.types || []).forEach(function (t) { if (t && t.key) map[t.key] = t.name || t.key; });
      typeNames = map;
      var arch = {};
      (doc.archived || []).forEach(function (t) { if (t && t.key) arch[t.key] = t.name || t.key; });
      archivedTypeNames = arch;
      return true;
    } catch (e) { return false; }
  }
  function typeName(key) { var own = Object.prototype.hasOwnProperty; return own.call(typeNames, key) ? typeNames[key] : own.call(archivedTypeNames, key) ? archivedTypeNames[key] : key; }

  /* ---------- global config (admin key only; used by the admin panel) ---------- */

  async function configGet(name) {
    if (!hasKey()) return { ok: false, reason: 'NO_KEY' };
    if (!RELAY_URL) return { ok: false, reason: 'NO_RELAY' };
    try {
      var res = await relay('/config/' + name);
      var body = null; try { body = await res.json(); } catch (e) {}
      if (res.status === 401) return { ok: false, reason: (body && body.error === 'KEY_EXPIRED') ? 'KEY_EXPIRED' : 'KEY_BAD' };
      if (res.status === 403) return { ok: false, reason: (body && body.error === 'ADMIN_ONLY') ? 'ADMIN_ONLY' : 'ORIGIN' };
      if (!res.ok) return { ok: false, reason: 'RELAY' };
      return { ok: true, sha: body.sha, content: body.content };
    } catch (e) { return { ok: false, reason: 'NETWORK' }; }
  }
  async function configPut(name, content, sha) {
    if (!hasKey()) return { ok: false, reason: 'NO_KEY' };
    if (!RELAY_URL) return { ok: false, reason: 'NO_RELAY' };
    try {
      var res = await relay('/config/' + name, { method: 'PUT', body: { content: content, sha: sha || null } });
      var body = null; try { body = await res.json(); } catch (e) {}
      if (res.status === 401) return { ok: false, reason: 'KEY_BAD' };
      if (res.status === 403) return { ok: false, reason: (body && body.error === 'ADMIN_ONLY') ? 'ADMIN_ONLY' : 'ORIGIN' };
      if (res.status === 409) return { ok: false, reason: 'CONFLICT' };
      if (res.status === 400) return { ok: false, reason: 'REJECTED', detail: body };
      if (!res.ok) return { ok: false, reason: 'RELAY' };
      return { ok: true, sha: body.sha };
    } catch (e) { return { ok: false, reason: 'NETWORK' }; }
  }

  /* ---------- potential initiatives ---------- */

  /* One record per initiative at data/potential/<id>.json, listed by data/potential/index.json
   * (static hosting can't list a directory). Viewers read both from the same origin; editors
   * read through the relay for freshness and the SHA. The relay validates on write; the
   * browser mirrors the same rules so the wizard can show problems before anyone clicks Save. */
  var POT = {
    STAGES: [
      { key: 'not-started',  label: 'Not Started' },
      { key: 'in-progress',  label: 'In Progress' },
      { key: 'in-approvals', label: 'In Approvals' },
      { key: 'kickoff-set',  label: 'Kick off Set' },
      { key: 'launched',     label: 'Launched' }
    ],
    /* 'Unsure' is last and is a real stored value, not a blank. A potential initiative
       often has a name put forward before the seat is settled, and forcing a guess
       records something that reads as decided. The validator accepts it like any other
       role, so a record can be saved and revisited. */
    LEADERSHIP_ROLES: ['Chair', 'Vice-Chair', 'Architecture Representative', 'Information Management Representative', 'Education Representative', 'Unsure'],
    ENGAGEMENTS: [
      { key: 'not-contacted', label: 'Not Contacted', color: '#8B94A7' },
      { key: 'declined',      label: 'Declined',      color: '#C2255C' },
      { key: 'contacted',     label: 'Contacted',     color: '#D97706' },
      { key: 'interested',    label: 'Interested',    color: '#EAB308' },
      { key: 'committed',     label: 'Committed',     color: '#059669' }
    ]
  };
  function potLabel(list, key) { var f = list.find(function (x) { return x.key === key; }); return f ? f.label : key; }

  async function potentialList() {
    try {
      var got = await relayFile('data/potential/index.json');
      if (got.status === 404) return { ok: true, items: [] };
      var ids = Array.isArray(got.data && got.data.ids) ? got.data.ids : [];
      var items = await Promise.all(ids.map(async function (id) {
        try { var one = await relayFile('data/potential/' + encodeURIComponent(id) + '.json'); return one.data; } catch (e) { return null; }
      }));
      return { ok: true, items: items.filter(Boolean) };
    } catch (e) { return { ok: false, reason: 'NETWORK' }; }
  }

  async function potentialGet(id) {
    if (hasKey() && RELAY_URL) {
      try {
        var res = await relay('/potential/' + encodeURIComponent(id));
        if (res.ok) { var b = await res.json(); return { ok: true, data: b.data, sha: b.sha, fresh: true }; }
        return { ok: false, reason: 'HTTP_' + res.status };
      } catch (e) { return { ok: false, reason: 'NETWORK' }; }
    }
    return { ok: false, reason: 'NO_KEY' };   /* private: there is no public copy to fall back to */
  }

  async function potentialPut(id, content, sha) {
    if (!hasKey()) return { ok: false, reason: 'NO_KEY' };
    if (!RELAY_URL) return { ok: false, reason: 'NO_RELAY' };
    try {
      var res = await relay('/potential/' + encodeURIComponent(id), { method: 'PUT', body: { content: content, sha: sha || null } });
      var body = null; try { body = await res.json(); } catch (e) {}
      if (res.status === 401) return { ok: false, reason: (body && body.error === 'KEY_EXPIRED') ? 'KEY_EXPIRED' : 'KEY_BAD' };
      if (res.status === 403) return { ok: false, reason: 'ORIGIN' };
      if (res.status === 409) return { ok: false, reason: 'CONFLICT' };
      if (res.status === 400) return { ok: false, reason: 'REJECTED', detail: body };
      if (res.status === 429) return { ok: false, reason: 'RATE_LIMITED', resetAt: body && body.resetAt };   /* relay request 12 (CN-014) */
      if (res.status === 502) return { ok: false, reason: (body && body.error === 'TOKEN') ? 'RELAY_TOKEN' : 'RELAY' };
      if (!res.ok) return { ok: false, reason: 'HTTP_' + res.status };
      return { ok: true, sha: body.sha, indexed: body.indexed };
    } catch (e) { return { ok: false, reason: 'NETWORK' }; }
  }

  /* Saves an EXISTING potential initiative through the relay's general /commit route, the way Work Requests save, so
   * its newer fields (facilitator, stage dates, the plan for each type, contact title and email, dated notes) are kept.
   * The /potential/ route keeps only its own list of fields; put() still goes that way to CREATE one, because that route
   * also adds it to data/potential/index.json (Perry, 5 Nov 2026). Content should come from potentialValidate().
   * Two people saving at once: the file's version is checked just before writing (CONFLICT if it moved), and /commit
   * never forces, so GitHub refuses a commit that would discard another. Returns {ok, sha} like put(). */
  async function potentialSave(id, content, sha) {
    if (!hasKey()) return { ok: false, reason: 'NO_KEY' };
    if (!RELAY_URL) return { ok: false, reason: 'NO_RELAY' };
    try {
      var cur = await potentialGet(id);
      if (!cur.ok) return cur;
      if (!cur.data) return { ok: false, reason: 'REJECTED', detail: { error: 'NOT_FOUND' } };
      if ((cur.sha || null) !== (sha || null)) return { ok: false, reason: 'CONFLICT' };
      var who = (window.ResourcesSession && window.ResourcesSession.current && window.ResourcesSession.current()) || {};
      var savedBy = who.name || keyName() || 'Hub';
      var payload = Object.assign({ id: id }, content, { savedBy: savedBy, savedAt: new Date().toISOString() });
      var res = await relay('/commit', { method: 'POST', body: {
        message: 'Update potential initiative "' + payload.name + '" (saved by ' + savedBy + ')',
        files: [{ path: 'data/potential/' + id + '.json', content: JSON.stringify(payload, null, 2) + '\n' }]
      }});
      var body = null; try { body = await res.json(); } catch (e) {}
      if (res.status === 401) return { ok: false, reason: (body && body.error === 'KEY_EXPIRED') ? 'KEY_EXPIRED' : 'KEY_BAD' };
      if (res.status === 403) return { ok: false, reason: 'ORIGIN' };
      if (res.status === 409 || res.status === 422) return { ok: false, reason: 'CONFLICT' };
      if (res.status === 400) return { ok: false, reason: 'REJECTED', detail: body };
      if (res.status === 429) return { ok: false, reason: 'RATE_LIMITED', resetAt: body && body.resetAt };   /* relay request 12 (CN-014) */
      if (res.status === 502) return { ok: false, reason: (body && body.error === 'TOKEN') ? 'RELAY_TOKEN' : 'RELAY' };
      if (!res.ok) return { ok: false, reason: 'HTTP_' + res.status };
      var after = await potentialGet(id);          // /commit answers with the commit; the page needs the file's version
      return after.ok ? { ok: true, sha: after.sha } : { ok: true, sha: null };
    } catch (e) { return { ok: false, reason: 'NETWORK' }; }
  }

  /* Mirrors the relay's rules. Returns { problems: [string], content: normalised }. Problems
   * are shown in the wizard; an empty list means the relay will accept it. */
  function potentialValidate(raw, typeKeys) {
    var problems = [];
    var str = function (v, max) { return typeof v === 'string' ? v.trim().slice(0, max) : ''; };
    var r = raw && typeof raw === 'object' ? raw : {};
    var name = str(r.name, 160); if (!name) problems.push('A name is required.');
    var stage = str(r.stage, 20) || 'not-started';
    if (!POT.STAGES.some(function (x) { return x.key === stage; })) problems.push('Stage "' + stage + '" is not one of: ' + POT.STAGES.map(function (x) { return x.key; }).join(', ') + '.');
    var dateLogged = str(r.dateLogged, 10);
    if (dateLogged && !/^\d{4}-\d{2}-\d{2}$/.test(dateLogged)) problems.push('dateLogged must be YYYY-MM-DD.');
    var types = [];
    (Array.isArray(r.stakeholderTypes) ? r.stakeholderTypes : []).forEach(function (t) {
      var k = str(t, 80);
      if (!typeKeys.has(k)) problems.push('Stakeholder type "' + k + '" is not in the global list.');
      else if (types.indexOf(k) < 0) types.push(k);
    });
    var orgs = [];
    (Array.isArray(r.organizations) ? r.organizations : []).forEach(function (o, i) {
      var org = str(o && o.org, 120), type = str(o && o.type, 80), eng = str(o && o.engagement, 20) || 'not-contacted';
      if (!org) problems.push('Organization #' + (i + 1) + ' has no name.');
      if (!typeKeys.has(type)) problems.push('Organization "' + (org || '#' + (i + 1)) + '" has unknown type "' + type + '".');
      if (!POT.ENGAGEMENTS.some(function (x) { return x.key === eng; })) problems.push('Organization "' + org + '" has unknown engagement "' + eng + '".');
      var log = [];
      (Array.isArray(o && o.log) ? o.log : []).slice(0, 200).forEach(function (n) {
        var t = str(n && n.text, 1000), at = str(n && n.at, 40);
        if (t) log.push({ text: t, by: str(n && n.by, 120), at: at && isFinite(Date.parse(at)) ? at : new Date().toISOString() });
      });
      log.sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); });
      orgs.push({ org: org, type: type, engagement: eng, contact: str(o && o.contact, 160), contactTitle: str(o && o.contactTitle, 120), contactEmail: str(o && o.contactEmail, 160),
                  barrier: str(o && o.barrier, 400), notes: str(o && o.notes, 2000), log: log });
    });
    var leadership = [];
    (Array.isArray(r.leadership) ? r.leadership : []).forEach(function (l, i) {
      var name = str(l && l.name, 120), role = str(l && l.role, 60);
      if (!name) problems.push('Leadership entry #' + (i + 1) + ' has no name.');
      if (POT.LEADERSHIP_ROLES.indexOf(role) < 0) problems.push('Leadership entry "' + (name || '#' + (i + 1)) + '" has unknown role "' + role + '".');
      leadership.push({ name: name, title: str(l && l.title, 120), company: str(l && l.company, 120), role: role });
    });
    var solutions = [];
    (Array.isArray(r.potentialSolutions) ? r.potentialSolutions : []).forEach(function (x) { var t = str(x, 400); if (t) solutions.push(t); });
    var updates = [];
    (Array.isArray(r.updates) ? r.updates : []).forEach(function (u, i) {
      var text = str(u && u.text, 2000), by = str(u && u.by, 120), at = str(u && u.at, 40);
      if (!text) problems.push('Update #' + (i + 1) + ' is empty.');
      if (at && !isFinite(Date.parse(at))) problems.push('Update #' + (i + 1) + ' has an unreadable date.');
      updates.push({ text: text, by: by, at: at || new Date().toISOString() });
    });
    updates.sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); });
    /* The stage dates (Perry: shown beside the facilitator) and the plan for each type (goals, roadblocks, tasks,
       as on an active initiative's roster). Saved through the general route (save()), which keeps them. */
    var dateOf = function (v, label) { var d = str(v, 10); if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) { problems.push(label + ' must be YYYY-MM-DD.'); return ''; } return d; };
    var approvalDate = dateOf(r.approvalDate, 'approvalDate'), kickoffDate = dateOf(r.kickoffDate, 'kickoffDate');
    var typePlans = {};
    if (r.typePlans && typeof r.typePlans === 'object') Object.keys(r.typePlans).forEach(function (k) {
      if (!typeKeys.has(k)) return;
      var pl = r.typePlans[k] || {}, list = function (a, withDone) { var out = [];
        (Array.isArray(a) ? a : []).slice(0, 40).forEach(function (x) { var t = str(x && x.text, 300); if (t) out.push(withDone ? { text: t, done: !!(x && x.done) } : { text: t }); }); return out; };
      var plan = { goals: list(pl.goals), roadblocks: list(pl.roadblocks), tasks: list(pl.tasks, true) };
      if (plan.goals.length || plan.roadblocks.length || plan.tasks.length) typePlans[k] = plan;
    });
    return { problems: problems, content: {
      name: name, domain: str(r.domain, 80), stage: stage, summary: str(r.summary, 4000), whyRaised: str(r.whyRaised, 4000),
      broughtBy: str(r.broughtBy, 200), facilitator: str(r.facilitator, 120), dateLogged: dateLogged, approvalDate: approvalDate, kickoffDate: kickoffDate,
      potentialSolutions: solutions, leadership: leadership, stakeholderTypes: types, typePlans: typePlans, organizations: orgs, updates: updates
    } };
  }
  /* Initials for the facilitator chip. Takes the first letter of the first and last
   * word, so "Dana Kim" -> DK and a single name -> one letter. Kept here rather than in
   * each page so the chip on a card and the chip on the full page always agree. */
  function initialsOf(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '';
    if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
    return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
  }

  function potentialSlug(name) {
    return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'initiative';
  }
  function typeKeySet() { return new Set(Object.keys(typeNames)); }

  /* ---------- facilitator management (admin key only; used by the admin panel) ---------- */

  async function facilitatorsGet() {
    if (!hasKey()) return { ok: false, reason: 'NO_KEY' };
    if (!RELAY_URL) return { ok: false, reason: 'NO_RELAY' };
    try {
      var res = await relay('/facilitators');
      var body = null; try { body = await res.json(); } catch (e) {}
      if (res.status === 401) return { ok: false, reason: (body && body.error === 'KEY_EXPIRED') ? 'KEY_EXPIRED' : 'KEY_BAD' };
      if (res.status === 403) return { ok: false, reason: (body && body.error === 'ADMIN_ONLY') ? 'ADMIN_ONLY' : 'ORIGIN' };
      if (!res.ok) return { ok: false, reason: 'RELAY' };
      return { ok: true, sha: body.sha, admin: body.admin, facilitators: body.facilitators };
    } catch (e) { return { ok: false, reason: 'NETWORK' }; }
  }

  /* list: [{name, hash, expires?}] — hashes from sha256Hex below. sha: from facilitatorsGet. */
  async function facilitatorsPut(list, sha) {
    if (!hasKey()) return { ok: false, reason: 'NO_KEY' };
    if (!RELAY_URL) return { ok: false, reason: 'NO_RELAY' };
    try {
      var res = await relay('/facilitators', { method: 'PUT', body: { facilitators: list, sha: sha || null } });
      var body = null; try { body = await res.json(); } catch (e) {}
      if (res.status === 401) return { ok: false, reason: 'KEY_BAD' };
      if (res.status === 403) return { ok: false, reason: (body && body.error === 'ADMIN_ONLY') ? 'ADMIN_ONLY' : 'ORIGIN' };
      if (res.status === 409) return { ok: false, reason: 'CONFLICT' };
      if (res.status === 400) return { ok: false, reason: 'REJECTED', detail: body };
      if (!res.ok) return { ok: false, reason: 'RELAY' };
      return { ok: true, sha: body.sha };
    } catch (e) { return { ok: false, reason: 'NETWORK' }; }
  }

  /* Same generator and hash as key-helper.html, so the panel can mint keys. */
  function generatePasscode() {
    var ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    var bytes = new Uint8Array(20); crypto.getRandomValues(bytes);
    var out = '';
    for (var i = 0; i < bytes.length; i++) { out += ALPHABET[bytes[i] % ALPHABET.length]; if ((i + 1) % 5 === 0 && i < bytes.length - 1) out += '-'; }
    return out;
  }
  /* PBKDF2-HMAC-SHA256, matching what the relay verifies. Stored as
     "pbkdf2$<iterations>$<salt-hex>$<hash-hex>".

     Replaces the bare SHA-256 below, which was only ever safe because the passcode was
     generated here at high entropy. A per-account random salt and a high iteration count
     mean a copy of the file is not usefully crackable even if a person picks their own
     password later. Computed in the browser, so no password reaches the relay or the
     repository — only this hash does. */
  var PBKDF2_ITERATIONS = 210000;
  function toHex(buf) {
    return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  async function pbkdf2Hash(password) {
    var salt = new Uint8Array(16);
    crypto.getRandomValues(salt);
    var key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    var bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, key, 256);
    return 'pbkdf2$' + PBKDF2_ITERATIONS + '$' + toHex(salt) + '$' + toHex(bits);
  }

  async function sha256Hex(text) {
    var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  /* ── The facilitator roster: the names every "facilitator" drop-down offers ──────────
   * The list itself is _internal/facilitators.json, which also holds each person's
   * passcode hash, so pages cannot read it (it is not served, and the relay route for it
   * is admin-only). The admin panel therefore publishes a names-only copy every time it
   * saves that list: data/facilitator-roster.json, in this repository, which any page on
   * resources.mismo.org can read. Names only: no emails, no hashes. Admins are not on it;
   * they are not facilitators. Expired entries are left off. */
  var ROSTER_PATH = 'data/facilitator-roster.json';
  var rosterPromise = null;
  function rosterLoad() {
    if (!rosterPromise) {
      rosterPromise = relayFile(ROSTER_PATH)
        .then(function (r) { return r.data || { facilitators: [] }; })
        .then(function (d) {
          return (Array.isArray(d && d.facilitators) ? d.facilitators : [])
            .map(function (f) { return String((f && f.name) || '').trim(); })
            .filter(Boolean)
            .sort(function (a, b) { return a.localeCompare(b, 'en'); });
        })
        .catch(function () { return []; });
    }
    return rosterPromise;
  }
  /* list: the facilitators as the admin panel holds them ({name, expires?}). */
  async function rosterPublish(list) {
    var today = new Date().toISOString().slice(0, 10);
    var names = (list || [])
      .filter(function (f) { return f && f.name && !(f.expires && f.expires < today); })
      .map(function (f) { return { name: String(f.name).trim() }; });
    var res = await relay('/commit', { method: 'POST', body: {
      message: 'Update the facilitator roster',
      files: [{ path: ROSTER_PATH, content: JSON.stringify({ facilitators: names }, null, 2) + '\n' }]
    }});
    var body = null; try { body = await res.json(); } catch (e) {}
    if (!res.ok) throw accessError(res, body);
    rosterPromise = null;
    return names;
  }

  /* ── Architects: the Hub's architect list (Admin Panel > Architects) ───────────────────
   * Name and email per person, plus an optional expiry. No passcodes: an architect is not
   * a sign-in; access is People & Access. It lives in data/architects.json because the
   * relay can write data/ and nothing else without a relay change, which means it is
   * published with the site. MISMO staff addresses follow a known pattern, so that
   * publishes nothing that could not be guessed; keep it to staff for that reason.
   * Read through the relay so a save shows at once, not after the next deploy. */
  var ARCH_PATH = 'data/architects.json';
  async function architectsGet() {
    var res = await relay('/file/' + ARCH_PATH, { method: 'GET' });
    if (res.status === 404) return { list: [], sha: null };
    var body = null; try { body = await res.json(); } catch (e) {}
    if (!res.ok) throw accessError(res, body);
    var d = null;
    try { d = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.content), function (c) { return c.charCodeAt(0); }))); } catch (e) {}
    var list = (d && Array.isArray(d.architects) ? d.architects : []).filter(function (a) { return a && a.name; })
      .map(function (a) { var o = { name: String(a.name) }; if (a.email) o.email = String(a.email); if (a.expires) o.expires = String(a.expires); return o; });
    return { list: list, sha: body.sha || null };
  }
  /* sha: what architectsGet returned. Checked again just before writing, so two admins
     saving at once get "someone else changed this" rather than one overwriting the other. */
  async function architectsPut(list, sha) {
    var now = await architectsGet();
    if ((now.sha || null) !== (sha || null)) { var c = new Error('Someone else changed this while you were editing. Discard changes and try again.'); c.code = 'CONFLICT'; throw c; }
    var clean = (list || []).map(function (a) {
      var o = { name: String(a.name).trim() };
      if (a.email) o.email = String(a.email).trim().toLowerCase();
      if (a.expires) o.expires = a.expires;
      return o;
    });
    var res = await relay('/commit', { method: 'POST', body: {
      message: 'Update the architect list',
      files: [{ path: ARCH_PATH, content: JSON.stringify({ architects: clean }, null, 2) + '\n' }]
    }});
    var body = null; try { body = await res.json(); } catch (e) {}
    if (!res.ok) throw accessError(res, body);
    return architectsGet();
  }

  /* ── The facilitator chip on a dashboard: a drop-down, not typing ───────────────────
   * The name stays where it has always been saved: the chip's .name span, which the
   * dashboard's generic save captures by position. The drop-down sits beside it and
   * writes into it, and is marked data-fac-pick so the dashboards' generic save leaves it
   * out. That matters: the chips are at the top of the page, and the generic save counts
   * drop-downs by position across the WHOLE page (16 to 28 of them), so an uncounted-for
   * drop-down there would shift every saved status below it by one. Locked, the name shows
   * as text; unlocked, the drop-down shows. A name already saved that is not on the roster
   * stays selectable, marked as such, so opening a dashboard never changes it. */
  function wireFacilitatorChips() {
    var chips = [].slice.call(document.querySelectorAll('.lead-chip')).filter(function (c) {
      var r = c.querySelector('.role');
      return r && /^\s*facilitator\s*$/i.test(r.textContent);
    });
    if (!chips.length) return;
    if (!document.getElementById('fac-pick-css')) {
      var st = document.createElement('style');
      st.id = 'fac-pick-css';
      st.textContent =
        'select.fac-pick{font:inherit;font-weight:700;color:inherit;background:transparent;border:1px dashed currentColor;' +
        'border-radius:4px;padding:0 4px;margin:0 2px;max-width:220px;cursor:pointer}' +
        'select.fac-pick option{color:#101B33;background:#fff}' +
        'body:not(.locked) .lead-chip .name.fac-name{display:none}' +
        'body.locked select.fac-pick{display:none}';
      document.head.appendChild(st);
    }
    rosterLoad().then(function (names) {
      chips.forEach(function (chip) {
        var span = chip.querySelector('.name');
        if (!span || chip.querySelector('select.fac-pick')) return;
        span.classList.add('fac-name');
        var sel = document.createElement('select');
        sel.className = 'fac-pick';
        sel.setAttribute('data-fac-pick', '');
        sel.setAttribute('aria-label', 'Facilitator');
        function fill() {
          var cur = span.textContent.trim();
          var opts = names.slice();
          var html = '<option value="">Choose a facilitator</option>' + opts.map(function (n) {
            return '<option>' + sanitizeText(n) + '</option>'; }).join('');
          if (cur && opts.indexOf(cur) < 0) html += '<option value="' + sanitizeText(cur) + '">' + sanitizeText(cur) + ' (not on the list)</option>';
          sel.innerHTML = html;
          sel.value = cur;
        }
        fill();
        sel.addEventListener('change', function () { span.textContent = sel.value; });
        /* Saved data is applied to the span after this runs, so follow it. */
        new MutationObserver(function () { if (span.textContent.trim() !== sel.value) fill(); })
          .observe(span, { childList: true, characterData: true, subtree: true });
        span.insertAdjacentElement('afterend', sel);
      });
    });
  }
  function sanitizeText(s) {
    return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireFacilitatorChips);
  else wireFacilitatorChips();

  window.MismoStore = {
    facilitators: { get: facilitatorsGet, put: facilitatorsPut, generatePasscode: generatePasscode, sha256Hex: sha256Hex, pbkdf2Hash: pbkdf2Hash },
    roster: { load: rosterLoad, publish: rosterPublish, path: ROSTER_PATH },
    architects: { get: architectsGet, put: architectsPut, path: ARCH_PATH },
    /* The central access list: everyone, once, with a role per tool. Only a platform
       administrator may read or change it, and only through a signed-in session — the
       relay refuses it otherwise. */
    /* Documents attached to a record. They live in a SEPARATE PRIVATE repository, and so
       does the list of them: a file name alone can give away more than it looks
       ("Acme pricing.xlsx"), so neither the documents nor their names go anywhere public.
       Everything here needs a session with access to that repository; a signed-out
       visitor gets nothing and is shown nothing. */
    files: {
      project: FILES_PROJECT,
      /* Signed in at all — not "signed in with files access".
         The access map in the browser is captured at sign-in and goes stale the moment
         someone is granted a new tool, so using it to HIDE a feature gets it backwards:
         it withholds something the person can do until they happen to sign in again. The
         relay is the authority, so the page asks it and hides the section only if the
         answer is no. Elsewhere the map is fine, because there it can only offer a
         control the relay then refuses. */
      canUse: function () {
        return !!(window.ResourcesSession && window.ResourcesSession.current());
      },
      indexPath: function (id) { return 'files/potential/' + id + '/index.json'; },

      list: async function (id) {
        var res = await relay('/file/' + this.indexPath(id), { method: 'GET', project: FILES_PROJECT });
        if (res.status === 404) return [];                 // nothing uploaded yet
        var body = null; try { body = await res.json(); } catch (e) {}
        if (!res.ok) throw accessError(res, body);
        try { return JSON.parse(atob(body.content)).files || []; } catch (e) { return []; }
      },

      /* The document and the updated index are committed together, so the list can never
         name a file that is not there, or miss one that is. */
      upload: async function (id, file, base64) {
        var current = await this.list(id);
        var safe = String(file.name).replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 120);
        var path = 'files/potential/' + id + '/' + Date.now() + '-' + safe;
        var entry = { path: path, name: file.name, size: file.size, type: file.type || '',
                      by: (window.ResourcesSession.current() || {}).name || '', at: new Date().toISOString() };
        var next = current.concat([entry]);
        var res = await relay('/commit', { method: 'POST', project: FILES_PROJECT, body: {
          message: 'Attach ' + safe + ' to ' + id,
          files: [
            { path: path, content: base64, encoding: 'base64' },
            { path: this.indexPath(id), content: JSON.stringify({ files: next }, null, 2) + '\n' }
          ]
        }});
        var body = null; try { body = await res.json(); } catch (e) {}
        if (!res.ok) throw accessError(res, body);
        return next;
      },

      remove: async function (id, path) {
        var next = (await this.list(id)).filter(function (f) { return f.path !== path; });
        var res = await relay('/commit', { method: 'POST', project: FILES_PROJECT, body: {
          message: 'Remove a file from ' + id,
          files: [{ path: this.indexPath(id), content: JSON.stringify({ files: next }, null, 2) + '\n' }]
        }});
        var body = null; try { body = await res.json(); } catch (e) {}
        if (!res.ok) throw accessError(res, body);
        return next;
      },

      /* Returns a blob URL the browser can download. The bytes come through the relay, so
         the repository stays private. */
      open: async function (path) {
        var res = await relay('/file/' + path, { method: 'GET', project: FILES_PROJECT });
        var body = null; try { body = await res.json(); } catch (e) {}
        if (!res.ok) throw accessError(res, body);
        var bin = atob(body.content), bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return URL.createObjectURL(new Blob([bytes]));
      }
    },

    access: {
      /* relay() hands back the raw response, so these parse it and throw something the
         panel can read. Returning the response itself silently produced an empty table:
         no error, no rows, nothing to explain it. */
      get: async function () {
        var res = await relay('/access', { method: 'GET' });
        var body = null; try { body = await res.json(); } catch (e) {}
        if (!res.ok) throw accessError(res, body);
        return body;
      },
      put: async function (people, sha) {
        var res = await relay('/access', { method: 'PUT', body: { people: people, sha: sha } });
        var body = null; try { body = await res.json(); } catch (e) {}
        if (!res.ok) throw accessError(res, body);
        return body;
      }
    },
    config: { get: configGet, put: configPut },
    initials: initialsOf,
    session: session,
    role: role,
    canEdit: canEdit,
    /* Wires a page up to the shared sign-in: renders the account indicator, and shows or
     * hides the editing controls to match. Called by every page that can be edited, so
     * the rule lives in one place rather than in each dashboard. */
    wireAccount: function (opts) {
      opts = opts || {};
      var mount = document.getElementById('rs-account');
      if (mount && window.ResourcesSession) window.ResourcesSession.mount(mount);
      /* style.display rather than the hidden attribute: these buttons set their own
       * display in CSS, which beats [hidden] and leaves them on screen. Setting display
       * directly cannot be overridden by a stylesheet. */
      function show(el, on) { if (el) el.style.display = on ? '' : 'none'; }
      var prompt = document.querySelector(opts.signInPrompt || '#signInToEdit');
      /* Kept so the button can be put back to what the markup said. Read once, before
       * anything rewrites it. */
      var promptLabel = prompt ? prompt.querySelector('span') : null;
      var promptText = promptLabel ? promptLabel.textContent : '';
      var promptTitle = prompt ? prompt.getAttribute('title') || '' : '';

      function apply() {
        var editable = canEdit();
        (opts.editControls || []).forEach(function (sel) { show(document.querySelector(sel), editable); });
        show(prompt, !editable);
        if (!prompt || editable) return;
        /* Three states, not two. Someone signed in with view access is not signed out,
         * and telling them to sign in sends them round a loop that ends where it began:
         * signing in again changes nothing, because the account is the limit. */
        var viewing = role() === 'view';
        if (promptLabel) promptLabel.textContent = viewing ? 'View only' : promptText;
        prompt.setAttribute('title', viewing
          ? 'Your account can read this dashboard but not change it'
          : promptTitle);
        prompt.classList.toggle('is-viewonly', viewing);
        /* Set here rather than in each dashboard's stylesheet: there are five of them
         * plus the template, and a state that exists in one place should be styled in
         * one place. It is a label in this state, not a button. */
        prompt.style.cursor = viewing ? 'default' : '';
      }
      if (prompt && window.ResourcesSession) {
        prompt.addEventListener('click', function () {
          /* A viewer clicking it would open a sign-in screen that cannot help them. */
          if (role() === 'view') return;
          window.ResourcesSession.signIn({}).catch(function () {});
        });
      }
      if (window.ResourcesSession) window.ResourcesSession.onChange(apply);
      apply();
    },
    /* any file of the Hub's data, e.g. a dashboard's data/<id>.json for its roster (the library, 6 Nov 2026) */
    readFile: relayFile,
    potential: { list: potentialList, get: potentialGet, put: potentialPut, save: potentialSave, validate: potentialValidate, slug: potentialSlug,
                 STAGES: POT.STAGES, ENGAGEMENTS: POT.ENGAGEMENTS, LEADERSHIP_ROLES: POT.LEADERSHIP_ROLES,
                 stageLabel: function (k) { return potLabel(POT.STAGES, k); }, engagementLabel: function (k) { return potLabel(POT.ENGAGEMENTS, k); } },
    typeKeys: typeKeySet,
    types: { load: typesLoad },
    typeName: typeName,
    getKey: getKey,
    setKey: setKey,
    configure: function (opts) {
      cfg.id = opts.id;
      cfg.path = 'data/' + opts.id + '.json';
    },
    load: load,
    /* whether the last load actually read the data file (false after a failed read, so a page never mistakes it for "nothing saved") */
    isLoaded: function () { return loadedRemote; },
    save: save,
    explain: explain,
    hasKey: hasKey,
    keyName: keyName,
    promptForKey: promptForKey,
    signInToSave: signInToSave,
    sanitizeHtml: sanitizeHtml,
    // Older names, kept so the four dashboards and the template need no edits for this.
    hasToken: hasKey,
    promptForToken: promptForKey,
    dataPath: function () { return cfg.path; }
  };
})();

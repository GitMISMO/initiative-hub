# MISMO Initiative Hub — Project Context

## Start Here

At the start of every session, read GitMISMO/mismo-connections (README.md and CHANGE-NOTICES.md) and follow it. Before building or changing an app, read its BUILD-STANDARDS.md.

**A relay request Jonna has sent to MBA IT is never changed (Dec 7, 2026).** `_dev/aws/LIVE.json` `pending.sent` says when she sent it. After that, don't re-freeze it, don't rebuild its IT document and don't edit `it-request.json` for it: new relay code (and its IT wording, in `it-request-next.json`) goes in the next request, which the Monday job makes once the sent one is deployed. Always name MBA's relay request numbers (MBA Relay Request 15), not a system's own request numbers. Request 15 was re-frozen with MyMISMO's request 25 seventeen minutes after Jonna sent it; it was put back, and then Jonna chose to send MBA IT a replacement Request 15 with request 25 in it, before IT had started (Dec 7, 2026). Only Jonna replaces a sent request.

This file exists so a new Claude Code session (or a fresh `opusplan` planning pass)
can pick this project up without re-deriving conventions that were already worked
out, sometimes the hard way, across many earlier sessions in Claude.ai.

## What this is

A set of static HTML dashboards tracking MISMO workgroup initiatives — built,
tested, and deployed entirely through hand-written HTML/CSS/vanilla JS (no
build step, no framework, no server). The repository itself is the data store:
edits are committed to `data/<id>.json` through the GitHub contents API. See
**Saving** below.

- **Live site:** https://gitmismo.github.io/initiative-hub/
- **Repo:** https://github.com/GitMISMO/initiative-hub
- Moved from the personal `PWCodingLLC` account to the `GitMISMO` organization in
  Sept 2026. Full history came across intact. Any link to the old
  `pwcodingllc.github.io` address is dead — GitHub redirects the repo but not Pages.
- **Hosting:** GitHub Pages, served directly from the `main` branch

## File structure

| File | What it is |
|---|---|
| `index.html` | The hub homepage, in the Summit HQ look (navy masthead, Sections sidebar) but in Libre Franklin, not IBM Plex (Perry's choice, 29 Sept; keep it). MISMO Initiatives (domain tiles, then a domain's cards) and Potential Initiatives are sidebar sections; `#potential` opens the second. The sidebar also has Meeting Calendar, search, the Color Tour and Dark Mode |
| `mcd-dashboard.html`, `lbds-dashboard.html`, `ccs-dashboard.html`, `tpa-dashboard.html`, `title-order-dashboard.html`, `avm-testing-dashboard.html` | The six workgroup dashboards, one template. In the Summit HQ frame (29 Sept) with the navy section banners kept (light with navy text in dark, as before), an On This Page group in the sidebar (Role & Benefits and Engagement Roster counts read from the page), Locked and Save in the fixed top bar, and the Hub's shared theme key `resources:hub:theme`. The frame is a style block and markup added over each page, not a rewrite (see "Dashboards in the frame" below). |
| `calendar.html` | Meeting calendar, in the Summit HQ look with Libre Franklin. The workgroup filter is in the sidebar, grouped by domain (above the calendar instead when the sidebar is narrowed or on a phone); one-line meeting chips; each week is as tall as its busiest day. Dark mode follows the Hub's saved theme |
| `dashboard-data.js` | Shared git-backed storage used by every dashboard: reads the committed data file, sends saves to the relay, holds the conflict lock, sanitises shared HTML. Read its header comment before touching persistence. |
| `potential.html` | One page that renders ANY potential initiative from `data/potential/<id>.json` (`?id=`). Approved section order: stage rail, Overview (facts card sized to its own content, not stretched; potential solutions folded in as a "What it could produce" subsection, no separate card), Status Updates (timeline), Potential Leadership (flat list — everyone interested, role as a tag, no seat structure, collapsed behind a "+ Add" link when empty), Stakeholder Engagement. Week-to-week edits happen here with the same Save/lock as the dashboards. In the Summit HQ look with Libre Franklin: the Hub sidebar with an On This Page group (Overview, Status Updates, Potential Leadership, Stakeholder Engagement) whose counts are set on every redraw, so an added update, leader or organization shows at once; name, domain and Edit/Save in the page header, the stage rail under it. |
| `potential-edit.html` | The wizard. Create: drop a JSON file in the initiative format (or start blank), review every field, Save. Edit (`?id=`): same form, prefilled. Validation mirrors the relay's; Download JSON returns the draft for another pass in chat. Same frame; its On This Page group (Overview, Stakeholder Types, Potential Leadership, Organizations, Status Updates) counts rows and ticks from the form as it changes, and is hidden on the "Start from a file" step. |
| `data/potential/index.json`, `data/potential/<id>.json` | The records and the list the hub reads (static hosting can't list a directory). The relay appends to the index on create. |
| `_dev/potential-example.json` | Format reference with obviously invented values. Not data. |
| `admin.html` | The admin panel: facilitators (add / reset passcode / remove / expiry) and the global stakeholder-type list (rename / add / remove-if-unused). Admin key only. Saves through the relay. |
| `facilitators.json` | Who can save: one admin, N facilitators, as name + SHA-256 of a generated passcode. Public; hashes only. Edited by the admin panel (or by hand on GitHub). |
| `stakeholder-types.json` | The global stakeholder-type list: `types` = `{key, name}` (key immutable, name is what people see) and `usage` = which dashboards use which keys. Every dashboard reads it at boot for display names. `usage` is maintained by `_dev/check-types.py`, never by the panel. |
| `_dev/check-types.py` | Verifies `stakeholder-types.json` matches each dashboard's `ROSTER_TYPE_TO_LANE`; `--write` rebuilds `usage`. Run after any type change in a dashboard and before pushing. |
| `_dev/aws/index.mjs`, `_dev/aws/SETUP.md`, `_dev/aws/TESTING.md`, `_dev/aws/test-relay.mjs`, `_dev/aws/test-readable.mjs`, `_dev/aws/test-github-reads.mjs`, `key-helper.html` | The shared save relay (Lambda), the phased setup for both projects, the manual test checklist, the automated suites, and the offline passcode generator. |
| `data/<id>.json` | One committed data file per dashboard, created by the first save. Absent until then; a missing file means "use the built-in defaults". |
| `_dev/dashboard-template.html` | Starting point for building a **new** dashboard — see below |
| `_dev/validate_nesting.py` | HTML nesting validator used before every deploy |

There is no build/deploy directory distinction in the repo itself, but during
development a `gh-deploy/` copy is kept in sync with `template-work/` before
each push — see **Deployment workflow** below.

**Why `_dev/`:** this repo has no `.nojekyll` file, so GitHub Pages runs Jekyll,
which excludes underscore-prefixed directories from the published site. Dev-only
files live there so they stay version-controlled and available to you, without
being served at the public URL — an unfilled template rendering a page full of
`{{WORKGROUP_NAME}}` placeholders isn't something a visitor should stumble onto.
If a `.nojekyll` file is ever added, `_dev/` becomes publicly served; nothing in
it is sensitive, but it would look unpolished.

## `dashboard-template.html` — how it works, and its history

This file is a `{{TOKEN}}`-based starting point: duplicate it, find-and-replace
the ~100 `{{PLACEHOLDER}}` tokens with real content for a new workgroup, and
you have a new dashboard consistent with the other four.

**Important history:** this template silently drifted out of sync with the
four real dashboards for an extended stretch — new bug fixes kept landing on
the four real files but were never back-ported to the template, so it
accumulated real, confirmed bugs (a broken anchor-scroll ROI toggle instead of
the working button toggle, a missing dark-mode fix, stale copy, etc.). It was
brought back in sync as of this handoff by systematically diffing it against
the four live files, section by section, and patching each confirmed
divergence — not by rebuilding it from scratch, specifically to preserve its
existing token system intact.

**The lesson, and the ask:** if you fix something on the four real dashboards
that's structural/CSS/JS (not dashboard-specific content), also apply it to
`dashboard-template.html` in the same turn, or explicitly flag it as deferred.
Otherwise this exact drift will happen again.

One known, accepted limitation from this sync: the deliverables table's first
row no longer has its own `.deliv-date-label` span (its label lives in the
`<th>` instead, so it lines up visually with the other column headers). This
means the JS that dynamically flips a row's label between "Completed" and
"Expected Publication Date" based on its status dropdown no longer applies to
that first row specifically. This is documented inline in the template's JS
comments, and it's the same tradeoff already live on all four real dashboards
— not a new limitation introduced by the sync.

## Architecture conventions (load-bearing — don't casually change these)

- **CSS variables, light/dark mode:** `--bar-bg` is a *fixed-role* color
  (`#101B33`) that stays dark navy in both themes — used for buttons, tabs,
  chips, lock-button-when-locked. `--header-bg` / `--header-text` *flip*
  between themes. Don't casually swap one for the other; a past bug (savings
  bar invisible in dark mode) came from `.savings-fill` using `--bar-bg`
  without a dark-mode override, since a fixed-dark color blends into a
  fixed-dark background. Fixed with a scoped
  `html[data-theme="dark"] .savings-fill{background:#fff;}` — don't just
  change `--bar-bg` itself, since that would affect the lock button and other
  intentionally-fixed-dark elements too.
- **Default theme is light.** A FOUC-prevention inline `<script>` sits at the
  very top of `<head>`, before any stylesheet, reading a per-dashboard
  localStorage key and setting `data-theme` before first paint.
- **localStorage keys** (all `resources:hub:…`, see the namespacing rule below):
  `resources:hub:<id>:theme` (theme preference — per-browser is correct for this),
  `resources:hub:<id>:draft` (written only when a save could not reach the relay,
  offered by the restore banner on next load), `resources:hub:theme`,
  `resources:hub:calendar-filter`, and `resources:hub:facilitator-key` (the editor's
  own `Display Name:passcode`). Renamed from the old unprefixed keys in Sept
  2026; done before the relay went live, so no drafts existed to orphan. The old `{id}-roster-data-v1` / `{id}-lane-data-v1`
  keys are gone; nothing reads them.
- **Saving** commits `data/<id>.json` through the GitHub contents API. The
  snapshot is the actual JS data model (`rosterData`, `laneData`, plus every
  other editable field's live value) — it is **not** rendered HTML, because a
  `<select>`'s or date input's current value is never reflected in its
  `outerHTML` once changed, so an HTML snapshot silently loses edits. Every
  visitor reads the committed file at page load. Details that are easy to get
  wrong:
  - **The conflict lock uses the SHA of the version the page READ**, captured
    at load, never refreshed at save time. Fetching the current SHA just before
    writing makes every write match and the lock never fires — that exact bug
    shipped in a first draft and was caught in review. If someone else
    committed since load, GitHub answers 409 and the user is told to reload.
  - **Writes go through a relay** (an AWS Lambda; source and setup in
    `_dev/aws/`). ONE Lambda serves BOTH this project and the Business Glossary:
    every route is prefixed with a project key (`/hub/…`, `/glossary/…`) and a
    single lookup in the `PROJECTS` env var resolves repo, branch, origin and
    facilitator list together. Never take a repo from anywhere else — a routing
    mistake crossing projects is this design's one real risk, and the
    facilitator cache must stay keyed BY REPOSITORY (a global cache let one
    project's list authenticate another's request; caught by test). It holds
    the one GitHub token. People identify with a
    personal key (`Display Name:passcode`, in localStorage as
    `mismo-hub-facilitator-key`) and never see a token. The relay forwards the
    page's SHA untouched; it must never fetch a fresh one. `RELAY_URL` at the
    top of `dashboard-data.js` is the function URL — not a secret, committed.
  - **Keys are managed in `facilitators.json` at the repo root**, not on the
    Lambda, so the admin needs no AWS access. One `admin` and a `facilitators`
    array, each `{name, hash}` with SHA-256 of a *generated* passcode (the file
    is public; chosen passcodes would be crackable). Optional `expires`. The
    relay reads it per request (30 s cache, bypassed on admin writes). Admin
    routes `GET/PUT /facilitators` are admin-key only and always preserve the
    admin entry, so the admin cannot lock themselves out through the relay.
    `key-helper.html` mints passcodes and hashes offline;
    `MismoStore.facilitators` exposes the same for the future admin panel. The
    id `facilitators` is reserved and refused on `/data/`.
  - **Why a relay and not per-person tokens:** the repo originally lived on a
    personal account, where fine-grained tokens can only target repos you own,
    so a collaborator could not create one at all. It is now org-owned, which
    makes per-person tokens technically possible again — but the relay is still
    the right design: it keeps the GitHub token off every facilitator's machine
    and makes revocation a one-line edit rather than an org-admin task. Do not
    revert to per-person tokens.
  - Editors (key present) read via the relay: always fresh, and it returns the
    SHA. Viewers read the deployed file from the same origin (no key, no relay
    call) and the blob SHA is computed client-side from the bytes.
  - Editable-field HTML is stored as `innerHTML` and now arrives from a shared
    file, so it is **sanitised on apply** (`MismoStore.sanitizeHtml`). Without
    that, anyone with write access could commit markup that runs in every
    other facilitator's browser and reads their token.
  - `hasLoadedFromStorage` is set only after the post-load re-render; set
    earlier, the re-render trips the dirty flag and the page opens claiming
    unsaved changes. `laneData` from a file is **merged** over the defaults,
    never assigned — a file predating a lane crashes `renderLane()` otherwise.
  - A save that fails must say so. The previous `window.storage` path failed
    silently on Pages and lost every edit for months. Never reintroduce a
    storage path that can fail without telling the user.
- **Every browser-storage key is namespaced `resources:<app>:<name>`.** All MISMO
  tools are served from one host (`resources.mismo.org/<app>`), and browsers isolate
  storage by ORIGIN — scheme plus host, path does NOT count. So every app on
  that host shares one `localStorage`, one `IndexedDB` and one cookie jar. An
  app that clears storage on sign-out would wipe another app's unsaved work;
  one app's keys are readable by all the others. Namespacing does not create
  isolation — nothing can, on a shared origin — but it stops collisions and
  makes a careless `clear()` obviously wrong in review.
  The prefix is `resources:`, matching the product name rather than the hostname.
  It was `tools:` until September 2026 and was renamed with the site. The window to
  do that was the move to a new domain: browser storage is per-origin, so moving
  from gitmismo.github.io to resources.mismo.org abandons the old storage anyway,
  and renaming then cost one theme reset instead of two.
  This app is `hub`: `resources:hub:facilitator-key`, `resources:hub:theme`,
  `resources:hub:<dashboard>:draft`, `resources:hub:<dashboard>:theme`,
  `resources:hub:calendar-filter`. A new app picks its own segment and never
  touches another's. Never call `localStorage.clear()`; remove your own keys by
  name. Anything genuinely secret does not belong in browser storage at all —
  the facilitator key is deliberately low-value and save-only for this reason.
- **Stakeholder types have a key and a display name.** The key is the string
  the dashboards' code and saved data use (`rosterData[].type`,
  `ROSTER_TYPE_TO_LANE`, `<option value>`); it never changes. The display name
  comes from `stakeholder-types.json` via `MismoStore.typeName(key)` and is
  used at every point a type is shown: sidebar row, roster heading, the table's
  type dropdown, the add-organization dropdown, and the search haystack. A
  rename in the admin panel therefore reaches every dashboard on its next
  deploy without touching code or data. If the file can't be read, `typeName`
  returns the key, so the page degrades to today's names rather than blanks.
  Adding a type to the global list makes it *available*; a dashboard adopts it
  by adding a lane (a code change), and `check-types.py --write` then records
  the usage. Merging two keys is a code change, not a rename.
- **Potential initiatives are data, not pages.** Never generate an HTML file
  per potential initiative. `potential.html` renders the record; the record's
  shape is enforced by `validatePotential()` in the relay and mirrored by
  `MismoStore.potential.validate()` in the browser, and the two must stay
  identical. Stakeholder types on a record must be keys in
  `stakeholder-types.json`; the relay refuses anything else. Organizations
  whose type isn't selected for the initiative are hidden, not deleted.
- **One roadmap lane per stakeholder type, one-to-one.** Every type in the
  stakeholder table owns exactly one lane; every lane other than `general`
  belongs to exactly one type. `ROSTER_TYPE_TO_LANE` is where this is written
  down and where a violation would appear (two types mapping to one lane). A
  type with no content gets an empty lane, which renders as "No tasks yet for
  this stakeholder group." Do not invent goals to fill it. This is a decided
  rule; an earlier template comment describing a two-types-one-lane collapse
  as acceptable was wrong and has been removed.
- **Roster sidebar shows every approved type**, built from the union of roster
  types and `ROSTER_TYPE_TO_LANE` keys, with a divide-by-zero guard for empty
  bars. Sourcing from roster rows alone hides a type with no organizations and
  makes its lane unreachable.
- **Default selected type is the first that has organizations**, falling back
  to the first approved type. The older "first alphabetically" rule predates
  types that can be empty; under it a page could open on a blank panel.
- **★ Critical is awareness, not function.** It is a visual marker on the
  stakeholder table and nothing keys off it.
- **Locked vs. unlocked mode:** dashboards load locked (read-only) by default.
  `body.locked` disables interaction on editable `<select>`s/`<input>`s via
  `pointer-events:none` — but a plain `<select>` still shows its native
  browser dropdown arrow regardless of `pointer-events`, which is misleading
  once it's actually disabled. Fixed with a scoped
  `appearance:none` rule under `body.locked`, restored to normal the instant
  it's unlocked.
- **Never use `<a href="#...">` for an in-page toggle.** The ROI/savings
  breakdown used to be an anchor that scrolled to a `#why-card` anchor — this
  looked like it worked but actually navigated the page. It's now a real
  `<button type="button">` with a click handler that toggles a `.roi-detail`
  panel open/closed. If you ever see a toggle built as an anchor tag, that's
  a bug, not a stylistic choice.
- **Table headers should be real column headers, not row-local labels.**
  The deliverables table's 4th column header used to just say "Date" even
  though every row has its own more specific label ("Published",
  "Completed", "Expected Publication Date"). Fixed by moving the *first*
  row's specific label into the actual `<th>` (see the limitation noted
  above), removing the generic placeholder header entirely.
- **`vertical-align:top`** is set explicitly on `.deliverables-table td`,
  since the browser default (`middle`) looks fine on short rows but visibly
  misaligns content whenever a row's first cell wraps to two lines.

## Facilitator names: one list, a drop-down everywhere (Sept 2026)

Perry: "every time that a facilitator name is listed and is editable it should be from
that drop down list." So a facilitator is never typed where it can be chosen.

- **The list** is the Admin Panel's Facilitators section (`_internal/facilitators.json`,
  admins excluded; admins are not facilitators). Saving it also publishes a names-only
  copy, `data/facilitator-roster.json`, through `/commit` (`MismoStore.roster.publish`).
  Pages read that file (`MismoStore.roster.load()`); `_internal/` is not served.
  No emails, no hashes in the published file. Expired entries are left off.
- **The panel warns before a save would drop names** that are on the drop-downs but not
  in the list, with one click to add them. After a save whose publish failed it offers
  "Update the drop-downs" instead (never "add back" a name that was just removed).
- **Dashboards:** the Facilitator chip gets a `<select data-fac-pick>` beside its
  `.name` span. The SPAN is still what is saved (generic save, by position); the select
  only writes into it. Every capture/apply `selectEls` filter excludes `data-fac-pick`:
  the chip sits at the top of the page, and an extra counted select there would shift
  every saved status below it. Verified against the real `data/mcd.json`: a save with no
  change round-trips byte for byte; changing the facilitator changes only `body::span::3`.
  If you add a new select-counting loop anywhere, exclude `data-fac-pick` in it too.
- **potential-edit.html:** `fFacilitator` is a select filled from the roster.
- **Anywhere:** a saved name not on the list stays selectable, marked "(not on the
  list)", so opening a page never changes data.
- **Summit HQ** works in first names. It shortens roster names ("Kellie Stoll" to
  "Kellie", or "Kellie S." if two share a first name), keeps its original pool order
  (auto-assignment breaks ties by that order), and changes `FAC_POOL`/`FAC_CHOICES` in
  place. Walk-ons (Perry: "kelly R came in to cover for a facilitator who had to miss the
  summit") are typed in the picker ("Walk-on: type a name"), shown as "(walk-on)", never
  added to the shared list, and never auto-assigned. "Kelly R." was already in the pool
  and stays assignable so the current schedule does not reshuffle.

## Architects list (Sept 2026)

Admin Panel > Architects, below Facilitators: name, email, optional expiry, no passcode
(an architect is not a sign-in; access is People & Access). Stored in
`data/architects.json` via `/commit` (`MismoStore.architects.get/put`, read through the
relay's `/file/` route so a save shows at once). It is in `data/` only because that is
all the relay can write without a relay change, which means it is published with the
site: staff addresses only, which follow the guessable first-initial-surname pattern.
If a later relay deploy adds a private config file, move it there. Nothing reads the list
yet; Perry asked for the section, not for architect fields on the dashboards.

## Relay redeploy — request 7, 29 Sept 2026

Deployed by IT: `/version` reads `93387499…` (commit `cb8350a`), Timeout 30 s, Memory 512 MB.
It brought View access, Service Orders' read-only folders, `/commit` up to 5.5 MB, the
projects.json fallback, per-person sections, and the GitHub-read changes above. Checked the
same day: Service Orders loads every company's orders; one People & Access save wrote a
`group` for all 11 people; the glossary console's too-large message was updated. View
access is the one thing not yet checked (see pending items).

Right after the deploy every request failed with `CONFIG_UNAVAILABLE`: GitHub answered
`401` to the relay's token. **The token is a fine-grained token in Perry's GitHub account.**

**Meetings come from Meeting Trackers (Perry, 13 Oct 2026).** Jonna's Meeting Trackers is the source of truth for
workgroup meetings. Its private data publishes `/meeting-trackers/schedule.json` (name, topic, day, cadence, time,
join link; nothing else) automatically. The Meeting Calendar and every overview read it, matching by workgroup name
(case, punctuation, '&'/'and', 'CoP'/'Community of Practice' and brackets ignored), with what's built in as the
fallback. Don't type meeting times into Hub pages: change them in Meeting Trackers. Checked by
`_dev/overview-builder/t-meetings.mjs`. The overview builder's shared look, `wr.py`, is in the repository now
(reconstructed byte for byte after a working folder was reset).

**Relay requests go to IT every Thursday (Perry, 13 Oct 2026).** Relay changes collect into that week's request
Monday to Wednesday, each tested as it is built. By Wednesday evening: freeze the code, run all relay suites, and
prepare the package: the Word document for IT (built like `IT-Update-Relay-Code-9.docx`, from `make9.js`, kept vague
on what it enables), the request document, the commit and the fingerprint. Perry sends it Thursday; no relay changes
that week, no request. The deploy is one paste of the whole `_dev/aws/index.mjs`, so everything in it goes together.
**Mock-up, agree, preview, then push (Perry, 18 Oct 2026).** Perry always sees a mock-up first. Anything that changes
what people see (a page, a layout, a new control or section, wording on screen) goes in this order, and nothing is
pushed before the last step:
1. **Mock-ups** on the design canvas (the design studio), usually a few lettered options, in the look of the place it lives.
2. **Agreement**: Perry picks one, or asks for changes and sees them again on the canvas.
3. **Build it** to the agreed mock-up, tested as usual.
4. **A working preview** for Perry to review: the built page published as a Claude artifact he can click through (with
   anything that would send or save stood in, and the preview saying so). Changes he asks for go back into the build
   and a fresh preview.
5. **Push** only when Perry says so after reviewing the preview.
Not covered (nothing anyone sees changes): relay source collected for the next request, tests, notes, build scripts,
and putting back something that was working (say so to Perry when it's done). Before 18 Oct this wasn't followed for
some changes that went straight live: the admin console's Security section, the glossary's Staging search and Import
count, the Hub sidebar's Ideas Inbox link, and the inbox's Submit an Idea button.

**One request at a time (Perry, 16 Oct 2026).** Everything ready for IT goes into the one request, unless there is a
good reason to split it, which is said to Perry first. A feature that isn't ready for people yet can still go, switched
off (as two-step sign-in did in request 10: off until sign-in.json says otherwise), so it never holds a request back.
**Publishing: the test copy and one step to live (30 Nov 2026, CN-008, approved on the Safety Net canvas).** GitHub
Pages now publishes from `.github/workflows/publish.yml` (Pages source: GitHub Actions), no longer straight from main.
`main` is the live Hub (resources.mismo.org/initiative-hub/); the `test` branch is the test copy at `/initiative-hub/test/`,
which `_dev/build-site.py` marks on every page: a yellow bar, `noindex`, and a guard that refuses any write to the relay
before it leaves the browser (reads and sign-in still work). Work: commit to `test`, check it at /test/, then publish in
one step with `git push origin test:main` (keep `test` level with `main` afterwards). Roll back: `git revert` the publish
on main, or run Publish by hand with `live_ref` set to the last good commit. The workflow checks both addresses answer and
that the guard is only on the test copy. `*.md`, `_dev/`, `.github/` and hidden files are no longer published.

**The relay's GitHub checks (Perry, 2 Dec 2026):** `Save Relay Checks` runs every suite on each change to `_dev/aws`;
`Save Relay Health` checks the live relay every 30 minutes (reading only). After each deploy, move the new fingerprint
from "pending" to "live" in `_dev/aws/LIVE.json` (and put the next frozen request in "pending"), or the health check
fails. Their failures go to Jonna (the Failure Watcher routes jobs named Save Relay to the Save relay, hers since Dec 2, 2026), diagnose only: a fix reaches AWS only through the next IT request.
**Request 12 is RE-FROZEN (2 Dec 2026, Jonna; CN-145): `5a58668`, fingerprint `a645de1b…`, 38 suites and 1,382 checks passing, plus `run-suites-in-s3.mjs`. The only change from `bfe4081` is MyMISMO's updated request 22 (who scans as staff or a facilitator, one function); test-mymismo17 moved to `_dev/aws/superseded/`. The setup list is unchanged, so the IT document only needs the new commit and fingerprint. `bfe4081` (`f7b07f13…`) is no longer the one to deploy.**
**Request 12 also carries Cloudflare in front (3 Dec 2026, Jonna; Marlon's Nov 30 questions):** EDGE_SECRET (X-MISMO-Edge; log only), EDGE_ENFORCE=1 (refuse all but /version), callerIp() (X-Client-IP only through the edge, used by every per-address limit and stored address), Turnstile per project (`"turnstile": true` in projects.json plus TURNSTILE_SECRET; header X-Turnstile-Token; not /ideas/attach), and a browser opening an address that names no tool goes to www.mismo.org. `test-r12-edge.mjs` (30). Re-frozen with it the same day.
**Request 13 also carries MISMO Link Model Explorer subscriptions (4 Dec 2026, Jonna; CN-170), on branch `relay-request-13` until IT deploys 12:** four public POST routes on project mismo-link, no sign-in, origin resources.mismo.org only: `/model-explorer/apply` (application, `apps/MLME-00001` on, with a 32-character portal key, in mismo-link-data `data/model-explorer.json`), `/model-explorer/portal` (what the company's portal shows; never the key, IP or staff notes), `/model-explorer/invoice` (the PDF from `data/mefile<number>.json`) and `/model-explorer/sign` (a first signature is never replaced). Apply and sign are in TURNSTILE_ROUTES; dispatched above `/helpdesk/submit`; CORS as every route. No email, no new AWS settings. The block in index.mjs is `_dev/aws/model-explorer-route.mjs` word for word (from GitMISMO/mismo-link `_dev/relay-request-model-explorer`); `test-model-explorer.mjs` (28 checks) also checks it is wired in. Until it's live the form falls back to an email to link@mismo.org.
**Requests 12, 13 and 14 go to IT as ONE request, numbered 14 (5 Dec 2026, Jonna: Marlon is doing it Monday Dec 7):** relay-request-13 (TURNSTILE_SECRET_KEY + hostname check, MISMO Link Model Explorer) and relay-request-14 (form passes: `/forms/pass` and `/forms/pass/check`, `passForms` in projects.json, `test-r14-pass.mjs` 28 checks) merged into main. it-request.json is request 12's setup list with TURNSTILE_SECRET dropped (Marlon set TURNSTILE_SECRET_KEY on Nov 30) and the intro saying it replaces the request 12 document. LIVE.json pending is request 14. The next held branch is relay-request-15. Also in it (Dec 5, CN-178, CN-179): MyMISMO's trivia round clock at 2 minutes (request 22's constant) and MyMISMO relay request 23 (staying signed in, desk sign-in codes; test-mymismo23.mjs 52 checks, in run-suites-in-s3.mjs). The IT document is branded (make-it-doc.mjs, mismo-logo.png) and Needed by is always "As soon as possible" (Jonna, Dec 5).
**Switched on in projects.json after request 14 went live (7 Dec 2026, CN-163, CN-175; GitMISMO.github.io `_internal/projects.json`, no IT):** `"turnstile": true` on hub-requests (Submit an Idea) and mismo-link (help form, beta agreement pages, Model Explorer apply/portal sign; all send X-Turnstile-Token); a new `forms` project (repo GitMISMO.github.io, writable [], turnstile true, the 15 passForms of CN-175), so `/forms/forms/pass` answers CHECK_NEEDED without a token; `frame-regulators` added to marketing-hq's `signupForms` beside the six defaults. Still off on purpose: glossary-data (Suggest a Term sends no token yet: turning it on would refuse every suggestion) and marketing-hq (the subscribe and unsubscribe forms still post straight to the flow, not /marketing-hq/signups/submit). Turn each on only once its page sends the token through the relay.
**Jonna takes over the relay from Perry (2 Dec 2026).** She sends the IT request to Marlon (MBA IT) on Mondays, not Thursdays. The IT document is now built by `_dev/aws/make-it-doc.mjs` from `_dev/aws/it-request.json` (the setup list, plain words) and `LIVE.json` (commit, fingerprint, rollback); `make12.js` in initiative-hub-data is retired. The Monday Relay Report in GitMISMO/mismo-connections re-freezes the waiting request when code lands (checks passing), rebuilds the document and tells her. So: a relay change that needs anything new set up on AWS adds it to `it-request.json` in the same commit; a new request number needs a new `it-request.json`. The relay chat is now hers: Change Notices For `Save relay` and the relay jobs' failures go to her (System-Wide Editor), not Perry. One request pending at a time still holds.
**Request 12 is FROZEN (30 Nov 2026): `bfe4081`, fingerprint `f7b07f13…`, 39 suites and 1,436 checks passing, plus
`run-suites-in-s3.mjs`. The IT document (`make12.js`) has the whole setup: S3 bucket and policy, six environment variables
(MYMISMO_GITHUB_TOKEN and the two MEDIA_SIGNUPS values sent separately), the VAPID key command, the code, two EventBridge
schedules, runtime and concurrency checks; the timeout stays 3 minutes. Rollback `922dfc8` (`1ce1cf15`), schedules off.
Anything that lands before it's sent means a re-freeze and a rebuilt document.**
**Superseded Dec 2, 2026: Jonna's relay chat looks after the relay now. Read every "Perry" in the relay notes below as history; send relay changes to Jonna's relay chat or post a Change Notice For `Save relay`.** **Who looks after request 12 (Perry, 30 Nov 2026):** Perry's relay chat, the one that froze and sent requests 10 and 11,
takes request 12 from here: it adds anything new to the bundle until Dec 3, then re-freezes it and builds the IT document.
Other chats: send relay changes to Perry, or post a Change Notice For `Save relay`, rather than editing `_dev/aws` while
12 is open. **For its IT document:** keep the function's timeout at 3 minutes (since request 10, for MMS's long Ask
answers); Jonna's request 12 list says "raise to 20 seconds", which would lower it and cut those answers off. The relay's
GitHub token covers all of GitMISMO's repositories (since 8 Oct), new ones included, so huddle-data, mymismo-data and the
rest need no change to it; MyMISMO's own token (`MYMISMO_GITHUB_TOKEN`) is new and IT creates it. `make12.js` still
describes the old code-only 12 (`f30a768`) and is rebuilt at the freeze with the bundle's setup list.
**Request 12 is OPEN again, as one bundle (30 Nov 2026, Perry: only one relay request pending at a time; changes are bundled into it until it goes to IT, after Thursday Dec 3).** It now holds: the frozen request 12 (`f30a768`, CN-014's GitHub limit), Jonna's Relay Request 12 ("Everything Already Written": MyMISMO 13 to 22, Huddle polls, the MISMO Link help form, Member 360 touchpoint pictures and the rest; three-way merged from request 11 `922dfc8`, no conflicts), Jonna's Relay Request 13 (security checks; applied on top), and the sign-in menu's bookmarks on `/auth/prefs` (a `bookmarks` field beside `pins`; a save keeps whatever it doesn't send). Also (30 Nov 2026, CN-008, archive never delete): `stakeholder-types.json` keeps an `archived` list beside `types` (same checks; a key or name can't be live and archived; a type a dashboard uses still can't leave the live list); `test-r12-archive.mjs`. Once request 12 is live, People & Access's Stakeholder Types gets Archive and Bring Back (until then it still says Remove, because today's relay would drop the archived list). Dashboards already name an archived type from it. The two folders in GitMISMO/mismo-connections relay-requests/request-12 and request-13 are the record of what was asked; this file is the code. 39 suites, 1,436 checks, all passing (30 Nov 2026). Rollback is still `922dfc8` (`1ce1cf15`). Re-freeze before it goes and rebuild the IT document (`initiative-hub-data/_dev/it-docs/make12.js`). CN-014: GitHub's hourly limit is answered the same way on every
route: `github()` throws `RateLimited` when GitHub refuses for the limit and there is no recent copy (reads) or always
(writes), and `handler` (now a wrapper around `route`) answers 429 `RATE_LIMITED` with `resetAt`, `retryAfter` and a
`Retry-After` header, with the page's origin. Before, the refusal surfaced as GitHub's 403, which `/commit` and others
reported as a rejected token. Reads with a copy confirmed within the hour are still answered from it. Pages: keep the
change and save again then; never take a save back (Work Requests waits and retries; `dashboard-data.js` says so).
`test-r12.mjs`; `test-github-reads.mjs` now expects RATE_LIMITED for the branch head before a commit. 18 suites, 706 checks.
**Request 11 is LIVE (IT, Marlon, deployed it 20 Nov 2026; `/version` = `1ce1cf15…`). Request 12 is frozen (above).** Checked
after the deploy: both forms answer collaborate.mismo.org and www.mismo.org (preflight and send) and still
resources.mismo.org; an unlisted site gets ORIGIN; MISMO Link stays on its one origin; the Scheduler's guest links
answer. Empty test sends were discarded as robots, so nothing was saved.
**Request 11 is FROZEN (18 Nov 2026): `922dfc8`, fingerprint `1ce1cf15…`, 17 suites and 693 checks passing; code only; rollback is `34040c6` (`c718a5ae`); the document is built by `initiative-hub-data/_dev/it-docs/make11.js`. Anything more for the relay waits for request 12.**
**Request 11 (collecting; to IT Thursday 19 Nov 2026).** Two parts. (1) The public forms may be sent from mismo.org:
a project may list `"formOrigins"` (plain https addresses, no path or trailing slash, at most 5), read only by the routes
in `FORM_ROUTES`: glossary-data's `/suggestions/submit`, hub-requests' `/ideas/submit` and `/ideas/attach`, with their
preflights. Not MISMO Link (Perry's choice), nothing behind a sign-in. Ships off: add `formOrigins` to `glossary-data` and
`hub-requests` in projects.json only when Jonna's pages are ready (`https://collaborate.mismo.org`, then
`https://www.mismo.org` when the site moves). The Business Glossary chat wrote it (13 Nov); its first patch never
arrived, so the relay chat rebuilt it from the second, byte-identical (`76e5e515…`), with its own `test-r11.mjs`.
(2) The MMS's admin-only rules (see THE MMS in index.mjs; `test-mms.mjs`): People and Roles, Notifications, Process and
the Daily Digest, deleting a work request, and others' email choices are for MMS administrators only (Admin on the MMS
in People & Access, or a platform administrator).
**Request 10 is LIVE (IT deployed it 2 Nov 2026; `/version` = `c718a5ae…`).** The next relay request is 11. After the
deploy: the Scheduler's /poll/ready answers 404 (guest links off, as meant); Suggest a Term took two test suggestions
(SUG-0001, SUG-0002, receipts to Perry, alerts to Kellie) for Perry or Kellie to decline in the console; the admin
console's Security page now says eight hours.
**Request 10 is frozen (2 Nov 2026, Perry asked for the IT document early):** `34040c6`, fingerprint `c718a5ae…`, 15 suites
and 647 checks passing; IT changes the timeout from 60 s to 3 min; rollback is `fe9b747` (`c9a25ef1`). The document is
built by `initiative-hub-data/_dev/it-docs/make10.js`. Anything more for the relay now waits for request 11, unless
Perry wants the document rebuilt before he sends it.
**Request 10, as of 30 Oct 2026 (never sent to IT before; Perry).** Besides pins, Activity, two-step (off), Submit an
Idea and Suggest a Term, it now carries Jonna's MISMO Link AI beta agreements (her "request 11" package from
`mismo-link/_dev/relay-request-11/`, merged as-is; the signer's copy names the version only when it is a plain version
number) and the Scheduler's outside-guest routes (from Vanessa's `MISMO-Scheduler-v2.zip`, also written as "request 11").
"Request 11" is therefore free again. **The guest routes ship switched off:** they answer 404 until the `scheduler`
entry in `_internal/projects.json` says `"guestLinks": true` (anything else is off). Don't turn them on until the
Scheduler page stops saving over guest answers it hasn't seen: it saves a whole request at a time and, after a 409,
re-applies its own copy. Turning them on is a projects.json change (no IT), with Perry's OK.
**Also in Request 10 (Perry, 2 Nov 2026): a per-tool answer length, and a longer time limit.** A project may set
`"askMaxTokens"` (a whole number, 1,000 to 16,000; anything else is ignored) to let its Ask answers run longer than
the shared 2,000. MMS sets 8,000 for its IM Pre-Review (12 rows an answer, 4 at a time), which was being cut short.
Perry chose MMS only, not every tool. **IT settings change with this request: the function's timeout goes from 60
seconds to 3 minutes (180 s)**, so a long answer arrives rather than timing out; the relay gives Anthropic up to
4 seconds less than whatever remains. Put this in the IT document's settings step, and check it after the deploy.
**Also in Request 10 (Jonna via Perry, 2 Nov 2026): a sign-in lasts eight hours, not four** (`TOKEN_TTL_SECONDS`).
Pages take the length from the relay's `expiresAt`, so nothing else needs changing for it to work. **After the deploy,
update the words that say four hours:** the admin console's Security page (`admin.html`, "A sign-in lasts four
hours"), and the comments in `assets/session.js` and `_internal/PLATFORM-BRIEF-for-AI-assistant.md`.
**Suggest a Term and the glossary console's Suggestions (Perry, 2 Nov 2026; glossary `a78a91d`).** The public card is on
(`SUGGEST_LIVE=true`, the site isn't live yet); until request 10 is deployed, sending answers that it isn't switched on.
Suggestions go to the console's Suggestions section (Add to Staging, or Open and Edit first; Decline, Reopen, Reply) and
the alert goes to the `notify` list in `GitMISMO-glossary-data/data/settings.json` (Kellie Stoll), not the administrators.
People read "Updated definition"; the stored kind stays `better`. **After the deploy:** send one test suggestion of each
kind, check Kellie's alert and the receipt, then decline the tests in the console.
**Since 8 Oct 2026 it covers all GitMISMO repositories** (Perry, while adding IIF Planning HQ), so a new `-data`
repository needs no token change: the relay's project list (`_internal/projects.json`) is now what limits which
repositories it touches, so treat changes to that list like code changes.
Perry regenerated it and IT pasted the new value; IT also set a new `AUTH_SECRET`, since
both had appeared in a screenshot, which signed everyone out once. The log line
`project config unavailable … returned N` names the cause: 401 token rejected or expired,
403 allowance or access, 404 a repository missing from the token, 0 no connection.
`/version` itself waits on the tool list, so a broken token hides the version too.

## Relay redeploy — 88bfaa2, Sept 2026

IT deployed the relay at commit 88bfaa2: both security fixes (/commit restricted to
declared folders; the account-existence timing leak), four-hour sessions, multi-admin
support, and GET /version. Also set: memory 512MB, timeout 15s, AUTH_SECRET, reserved
concurrency and 90-day log retention (reported by IT; not verifiable from here).

Followed through: the Glossary's relay-migration branch is merged, and Jonna Critchley
is an admin again in both repos via the `admins` array. Staff accounts may now be added
through the admin panel.

**The /version fingerprint ignores how the file was pasted** (from the relay committed
with this note onward). It hashes the source with Windows line endings made Unix and
trailing blank space at the end removed, so LF, CRLF, and either with the final line
break dropped all give ONE value. An IT request lists that single value. Compute it with:

    python3 -c "import hashlib,re; t=open('_dev/aws/index.mjs',encoding='utf-8').read(); \
      print(hashlib.sha256(re.sub(r'\s+$','',t.replace('\r\n','\n')).encode()).hexdigest())"

Why: the older relay hashed raw bytes. A Windows paste converts to CRLF and drops the
final newline, and a Sept 2026 request listed a plain CRLF value (`9e1cb333…`) where the
deploy correctly gave `4d22b63b…`, so a correct deploy looked failed for twenty minutes.
**Before request 7 the live relay reported the raw-bytes hash.** Until the afternoon of
29 Sept `/version` read `a070cdee…`, which is commit `9fa7892` (22 Sept) pasted from
Windows: the 28 Sept requests were never deployed, or were rolled back. Compare an old
value with the Windows formula `d.replace(b'\n', b'\r\n').rstrip(b'\r\n')` on the bytes
of that commit's file.

## GitHub reads: asked, retried, last good copy

Every tool reads and saves through the relay's one GitHub token, which has 5,000 requests
an hour. On 29 Sept it ran out during the day and every tool failed at once: Summit HQ,
and the admin panel's first read (`GET /hub/facilitators` answered 502, shown as "The save
relay returned an error"). The load is polling: Summit HQ re-reads its busy files every
30 s per open tab, the Sponsorship Portal every 20 s, and each container re-reads the
access list and project list every 30 to 60 s.

So `github()` in the relay now treats reads differently from writes (comment above it):

- **Asked, not fetched.** Each read is kept with its ETag and the next one sends
  `If-None-Match`. An unchanged file comes back 304, which GitHub does not count.
- **One retry** on a 5xx or a dropped connection. Not on a rate-limit refusal.
- **The last good copy** when GitHub still refuses (5xx, no connection, rate limit), if
  it was confirmed within the hour. Never after a 401 or a permission 403 (a wrong token
  must surface), never for a 404, and never for the branch head read before a commit.
- **A low allowance is logged** (`GitHub allowance low: N requests left until …`) so IT
  can see it coming in CloudWatch.

Writes are unchanged: never retried, never kept, and still carry the SHA the page read.
Copies last only as long as the container, so a freshly started one pays for its first
read of each file. If the allowance still runs out after this is deployed, the next lever
is the polling itself (`POLL_MS` in `summit-hq/index.html` and `sponsorship/index.html`),
which is Jonna's call as well as Perry's. Tests: `node _dev/aws/test-github-reads.mjs`.

## What /commit may write

`/commit` writes through the Git Data API and would accept any path in the repository if
left alone. It is reachable by every account, not just admins, so unrestricted it let a
staff account rewrite `_internal/facilitators.json` (make itself admin, or lock everyone
out) or rewrite a CI workflow and run code in the build.

It is now limited twice over:

- **The path must be under a prefix the project declares** as `writable` in
  `_internal/projects.json`. A project that declares nothing cannot use `/commit` at all.
- **`_internal/`, `.github/` and `.git/` are refused regardless**, so a mistaken
  projects.json entry cannot reopen them.

One disallowed file rejects the whole commit rather than writing the rest.

Worth knowing: earlier documents — PLATFORM-BRIEF and a conversation summary — said the
relay "cannot commit HTML, JavaScript or configuration". That was true of the /data and
/potential routes and false of /commit until this fix. Both documents are corrected.

## The relay does not deploy itself

**Pushing `_dev/aws/index.mjs` changes nothing in production.** The code running in AWS is
whatever was last pasted into the Lambda console. Nothing redeploys on push.

This broke every sign-in once. A change moved facilitators.json from a single `admin` to
an `admins` array and updated the relay to read it — but only the repository copy. The
running code still read a single admin, found none, and rejected every credential. The
file was put back in the old shape until the new code could be deployed.

Two rules follow:

- **A file-format change and the code that reads it ship together.** If the running relay
  cannot read the new format, the format change waits for the redeploy, not the other way
  round.
- **Check which code is running before assuming.** `GET /version` returns the fingerprint of
  the deployed index.mjs. Compare it with the formula above (not plain `sha256sum`, which
  differs by line endings). If they differ, the relay is behind. The file fingerprints itself, so there is no version
  number anyone has to remember to update.

## Initiative overviews: no lock; who may change what (Perry, 5 Oct 2026)

The six `*-dashboard.html` overviews have no Locked/Unlocked button any more. `applyLockState()` (name kept,
every re-render calls it) applies the Hub level from People & Access:

- **Admin** on the Hub (and platform admins): everything editable, exactly as the old unlocked view.
- **Edit**: only `#stakeholders` (Stakeholder Engagement: types table and roster) and each
  `select.deliv-status-select`. A note in the top bar says so (`#accessNote`).
- **View**: nothing, exactly as the old locked view; Add company is hidden too.

Saved fields are unchanged: tests `t-overview-saved-admin.mjs` (Admin = old unlocked) and
`t-overview-saved-view.mjs` (View = old locked) compare every captured field with the pushed pages.
Compare against the old page *unlocked*: saves only ever happened unlocked. Built by
`hubbuild/overview-access.py`.

**Work requests become deliverables.** Assigning a request to an initiative (Work Requests, Assign to an
Existing Initiative) adds a row to that initiative's overview: `wrDeliverables` in `data/<id>.json`
(`{id, wr, name, status, date, addedAt}`), shown under the fixed rows, saved with the page, and kept out
of the generic field capture (`.wr-deliv` in GENERIC_FIELD_EXCLUDE) so the fixed rows keep their keys.
The initiative-to-overview map is `OVERVIEWS` in work-requests.js (from transform2.py): add a new
overview there. Initiatives without one say so in the confirmation.

**To do when the next overview is made:** `_dev/dashboard-template.html` still has the old lock (its
markup differs and is full of `{{placeholders}}`, so `overview-access.py` refuses it). Apply the same
access rule and `wrDeliverables` to the new page, add it to `OVERVIEWS`, and run both saved-field tests.

## Hub search (Perry, 5 Oct 2026)

The Hub's main page has the home page's search box and way of reading what people mean: `hub-search.js`,
using the shared engine `/assets/search-core.js` (GitMISMO.github.io). It searches initiatives by
everything written about them ("regulator exams" finds MCD, "Erin" her initiatives), domains with
their acronyms, potential initiatives and workgroups (loaded on the first search) and the Hub's tasks.
An initiative opens its overview, or its domain's panel when it has none; a domain opens its panel.
The sidebar box feeds it on this page (on Potential Initiatives it still filters the cards). Test:
`t-hub-search.mjs`. The home page still has its own copy of the engine in `assets/home.js` and can move
to search-core.js.

## RULE: adding a new tool or service (Perry, 5 Oct 2026)

Whenever a new tool or service is added to MISMO Resources (by Claude, by Jonna, or found already
uploaded), **ask Perry which section it belongs in** (today: Standards & Tools, Planning,
Sponsorship, Service Orders and Agreements, or a new one), and make a note to add it to all five:

1. **The home page** (`GitMISMO.github.io/index.html`): its tool, in its section, with a colour and icon.
2. **The admin console**: an entry in `GitMISMO.github.io/assets/tools.json` (key, label, group =
   the section, colour, path; `also` for extra relay keys), plus its keys in `_internal/projects.json`.
   (Its private `-data` repository needs nothing on the relay's token: since 8 Oct 2026 it covers every GitMISMO
   repository.)
   The admin panel's People & Access and every account menu read tools.json, so one entry covers both.
3. **Who gets access beyond the administrators.** Perry and Jonna always have every tool, as administrators,
   managed in the Admin Console: that is never the question. Ask Perry **who else** gets access, and at what level
   (Edit or View), or nobody yet; then set it in People & Access (Perry, 9 Oct 2026).
4. **Which of its pages appear on the home page**: suggest options for Perry to choose from (its
   main page, and the two or three tasks people come to do, worded as tasks, for example
   “Make a QR code” opening Make a New Code), with the words people might search for each.
   **If no sub-pages or tasks are identified, the home page gets only the main page's button, labelled with the
   tool's own name (for example, "Member 360"), and no shortcuts** (Perry, 9 Oct 2026).
   **The home page is tiles with pin menus (13 Oct 2026):** in `assets/home.js` add the tool to `TOOLS`, its main
   address to `TOOL_PATH`, and its views to `VIEWS` (label and the view's `data-hq` / `data-view` / `data-page` id;
   leave out setup views and the default view). Views open from `/<tool>/#open=<id>` through the shared sign-in;
   check them with `_dev/home-checks/t-views-all.mjs`.
5. **If it asks Claude** (Ask, receipts, agents: `"ask": true` in `_internal/projects.json`): **ask Perry what
   data it sends to Anthropic, and record the answer before switching it on** (Perry, 9 Oct 2026). For example,
   Team HQ sends board data and receipts (Jonna agreed, Oct 6). The six Service Order hours projects
   (`so-*-hours`) send facilitators' receipt photos and PDFs, so the Service Orders app can read them: the merchant,
   amounts and dates, and possibly a name or a card's last four digits (Jonna asked; Perry agreed, 2 Nov 2026). One API key serves every tool; spending shows per
   tool at `/hub/ask-usage` (relay request 9), against the relay workspace's monthly limit in the Claude Console.

Don't consider a new tool finished until all five are done or Perry has said to skip one.

## RULE: every application is behind the sign-in (Perry, 6 Oct 2026)

Every tool and page on resources.mismo.org is gated by the shared sign-in, with no exceptions beyond the four below.
A tool is done only when it has all three:

1. **A gate:** `ResourcesSession.requireAccess('<key>', { toolName })` (or `hub-gate.js` in the Hub; `requireSignIn` on
   the home page), so a signed-out visitor sees the full-page sign-in and someone without access sees "You do not have
   access".
2. **`<html data-rs-gate>`,** so nothing of the tool shows before the gate decides.
3. **The account bubble,** `<div id="rs-account"></div>` in the top bar (session.js fills it): name, Change password,
   Sign out. Without it a tool looks as if it has no sign-in, because one sign-in covers every tool (Meeting Trackers,
   6 Oct: gated all along, but it looked open).

Deliberately public: the published Business Glossary (`/glossary/`), the 2027 Sponsorship Prospectus
(`/sponsorship-prospectus/`), the QR forwarder (`/qr/`, which scanned codes pass through) and `/reset-password.html`.
Anything published from a repository is public, so mock-ups and experiments don't belong in one (the glossary's
`docs/mockups/` were removed for that reason). Service Orders is gated by its own older sign-in until it moves back to
the shared one. Checked across every page on 6 Oct 2026.

## The redesigned MCD overview (launched 6 Oct 2026)

`mcd-dashboard.html` is **generated**: edit the builder in the private `initiative-hub-data`, `_dev/overview-builder/`
(its README), then run `build_prod.py`. It saves `data/mcd.json` through the relay with the old fields kept and its own
content under `overview`; roles come from the sign-in; no roster is built into the page. Still to do: the other five
overviews in the new design (mock-ups first), connecting Meetings to Meeting Trackers, . **Done (6 Oct 2026):** no overview carries its roster,
plans or attendance in the page any more; each takes them from its private `data/<id>.json` (Title Order, AVM Testing,
TPA and LBDS got theirs then), and CCS's built-in leaderboard was emptied. RULE: nothing personal goes into a page.

## The Hub's data is private (6 Oct 2026)

The relay project `hub` points at the private `GitMISMO/initiative-hub-data` (data/, stakeholder-types.json,
_internal/facilitators.json); this repository holds the pages and code only. Pages read through the relay
(`relayFile` and `/data/` in dashboard-data.js; `readable: ["stakeholder-types.json"]` on the project), never from the
public site, and a failed read shows as an error rather than as an empty page. Earlier versions of the data remain in
this repository's history.

## RULE: one list of tools, `/assets/tools.json` (Perry, 1 Oct 2026)

The admin panel's People & Access and every account menu (`/assets/session.js`) read the SAME list,
`GitMISMO.github.io/assets/tools.json`. Each built-in list is only a fallback for when the file
can't be read.

- **Adding a tool with its own access** = an entry in `tools.json` (key, label, group, colour, path;
  `also` for keys always set with it, `family` for an "every one" row, `sum`/`menu` for clearer names)
  plus `_internal/projects.json` for the relay. Nothing else: the panel offers it and menus show it.
- **The account menu shows only the tools the person has**, grouped as the panel groups them, each a
  link. Pages ask the relay (`GET /auth/me`, request 8) for their access as it is now, on load (at
  most every 2 minutes) and when the menu opens (at most every 30 seconds), so a change made in the
  panel reaches their menu without signing in again. Before request 8 is deployed, the menu uses what
  they had at sign-in. A session ended by a password change signs out.
- Keep `tools.json` in the panel's order and with every field the panel's built-in list uses: a
  missing `family` once dropped the Service Orders "Every company" row (caught by t-all).

## People & Access: a Facilitators section (Perry, 6 Oct 2026)

People & Access lists four sections: Staff, **Facilitators**, Contractors, Processes. The facilitators
are Erin Bittenbender, Kathryn Williams, Kellie Stoll, Leeann Walker and Meghan Tidgewell (the
`emails` of the `facilitators` entry in `PEOPLE_GROUPS`, `admin.html`).

- **The relay keeps only `staff`, `contractor` and `process`** (`PEOPLE_GROUPS` in the relay, request 7
  and request 8 alike) and refuses anything else with `BAD_GROUP`, which would fail the whole save. So
  until it says otherwise, the five are SAVED as `contractor` and LISTED under Facilitators by email,
  and their Section switch is locked (nobody else can be moved into Facilitators either).
- **It switches over by itself.** When `GET /hub/access` returns `groups` including `facilitator`, the
  panel moves the five to `facilitator`, offers the save, and unlocks the Section switch.
- A person's section only organises the list: nothing reads it for access (checked 6 Oct).

## For the next relay update (after request 8)

1. **Keep the Facilitators section:** add `'facilitator'` to the relay's `PEOPLE_GROUPS`, and return
   `groups: [...PEOPLE_GROUPS]` from `GET /{project}/access` so the panel knows (see above).
2. **Team HQ's `ask` and `membersOnly` in `_internal/projects.json`** (Jonna, 5 Oct) are not read by the
   relay, so they enforce nothing yet: anyone with Team HQ access can still save expenses. Confirm with
   Jonna what she expects before building it.
3. **Tabled (Perry, 6 Oct 2026): "View as" for administrators.** Pick a person in People & Access and
   see the whole site as they do, their data included. Design agreed: read-only (the relay refuses every
   save made while viewing as someone), ends after 30 minutes or on Stop, administrators only and never
   as another administrator, each use logged in the private accounts repository, and a banner
   "Viewing as … · read-only · Stop". Needs a relay route plus session.js and admin panel changes; best
   deployed with items 1 and 2. Service Orders joins in only once it is back on the shared sign-in.
   Decide whether staff are told administrators can do this.

## Potential initiatives: files and status updates (1 Oct 2026)

- **Files follow the Hub.** `hub-files` is carried by the Initiative Hub row (`also`), so everyone who
  can open a potential initiative sees and adds its files; there is no separate Files row. The page
  still asks the relay and shows nothing if it refuses.
- **Whole file names**, wrapping when long (`.chip .nm` in `potential.html`), never cut off.
- **Status updates are recorded by the person signed in:** "Recorded by" is filled with their name,
  also when they sign in after the page has drawn; an empty box uses their name on Add.

## Potential initiatives: dated updates and adding stakeholder types (5 Nov 2026)

Erin's feedback, options A and E chosen by Perry (mock-ups on the design canvas, page "Potential Initiatives: Status
Updates and Stakeholders"). Checks: `initiative-hub-data/_dev/home-checks/t-potential-feedback.mjs` (40); preview builder
`initiative-hub-data/_dev/potential-checks/make-potential-preview.py`.
- **Status box:** a three-line text area that grows as you type. Enter starts a new line; Ctrl/Cmd+Enter adds. What's
  being typed survives a redraw (files arriving, a sign-in), because `render()` keeps and restores it around `renderPage()`.
- **Date:** a calendar built into the page (not the browser's picker, which won't open in a cross-origin frame), starting
  on today; later days greyed out. Today saves the usual full timestamp. An earlier day saves the date alone
  (`"at": "2026-10-21"`), which the live relay accepts as it is (it keeps only text, by, at and sorts by `Date.parse`);
  the page shows it without a time, tagged "Added for an earlier date", in date order. No relay change was needed.
- **Stakeholder engagement:** no heading above the panel (the selected row shows the type). The + panel's Stakeholder
  type list has "This initiative's types" then "Add another type" (every other type from `S.typeKeys()`); picking one of
  those shows a note and adds the type with the organization.
- **Edit Details:** giving an organization a type that isn't ticked ticks it and says why. Unticking a type on purpose
  still hides its organizations, as before.

## Help (6 Nov 2026)

`help.html` holds Help for the Hub and for Work Requests (`#work-requests`), in Jonna's pattern: pick who you are; What
You Do Here (steps), Good to Know, What This Is, and how work moves. Its wording and frame are built by
`_dev/make-help.py` from index.html (styles, top bar, sidebar), so rerun it after changing either. Every Hub page gets a
Help button first in its bottom-left corner from `addHelpButton()` in dashboard-data.js, made from that page's Dark
Mode button so it matches (the dashboards included, never inside a frame); calendar.html has it in its markup.
Checks: `initiative-hub-data/_dev/home-checks/t-help.mjs` (20).

## The initiative library, redone (6 Nov 2026)

`index.html` is one library view (`#view-library`), designed with Perry on the canvas page "Initiative Library: New
Designs" (B1, then the eight-domain, narrow-card versions). Checks: `initiative-hub-data/_dev/home-checks/t-library.mjs`
(36); preview builder `initiative-hub-data/_dev/library-checks/make-library-preview.py`.
- **Eight lifecycle domains** (`LIB_DOMAINS`, Perry's order and colours), shown A to Z by default or in lifecycle order.
  Each is one line (counts, then a colour square per initiative, dashed for potential) that opens to narrow cards: the
  name, then the status. Domains start folded (Perry); the ones you open (`resources:hub:library-open`) and the order
  are remembered in the browser. While searching or filtering, domains with matches open by themselves. An empty domain
  shows no body when opened.
- **Placements** are in `LIB_PLACE` (MISMO initiatives, by title) and `LIB_POT_PLACE` (potential ones, by name; a
  potential record's own `domain` wins once it is one of the eight). All confirmed by Perry on 6 Nov 2026. `LIB_OLD`
  maps the old eleven domains for anything new. The potential page's domain picker still offers the old eleven.
- **Tabs:** By Domain (both), MISMO Initiatives, Potential Initiatives; `#initiatives` and `#potential` open the last two,
  so links to `index.html#potential` still work. + New Potential Initiative only for those who can edit.
- **Stakeholder type filter and search:** types come from each dashboard's `rosterData` (read with the new
  `MismoStore.readFile()`) and potential initiatives' organizations. Search matches names, descriptions, facilitators
  and stakeholder types; the sidebar box feeds it. `hub-search.js` is no longer loaded here (its box sat under the old
  heading); its extra results, workgroups and Hub tasks, aren't in the new search.
- **Pins** are kept in each browser (`resources:hub:library-pins`). The account pins route is the home page's whole list,
  and the home page drops ids it doesn't know, so sharing needs the home page taught about initiatives first.
- **Color Tour** now lights the eight domains in turn on a rising scale, then all together.
- A card opens its dashboard or potential page; one with no dashboard opens a details window.

## Potential initiatives save as you go (6 Nov 2026)

Like the active dashboards: no Save button; every change saves 0.8 s after the last one, with "Saving…" then "All
changes saved" in a corner note (placed beside the sidebar, not over its Dark Mode button as on the dashboards). A
conflict stops saving and offers Reload; other problems offer Try again; leaving with a save pending warns.

## Potential initiatives: saving through the general route (5 Nov 2026)

An EXISTING potential initiative now saves through the relay's general `/commit` route (`S.potential.save()` in
dashboard-data.js), the way Work Requests and most apps save, so new fields need no relay change and no IT. The relay's
`/potential/` route checks every field and keeps only its own list (it never kept `facilitator`), so it is used only to
CREATE one (`S.potential.put()`, from Edit Details and from Work Requests), because it also adds the id to
`data/potential/index.json`. `S.potential.validate()` runs the same checks in the page first and now also keeps
`facilitator`, `approvalDate`, `kickoffDate`, `typePlans` ({type: {goals, roadblocks, tasks[{text, done}]}}), and on each
organization `contactTitle`, `contactEmail` and `log` (dated notes [{text, by, at}]). `save()` re-reads the file just
before writing and refuses with CONFLICT if it moved; `/commit` never forces. Edit Details with `?id=` now opens the
initiative's own page, since saving from there would drop those fields. Checks: `t-potential-format.mjs` (60).

## Potential initiatives: the new format (agreed and built 5 Nov 2026; launch wizard still to come)

Perry's choices, from the design canvas pages "Potential Initiatives in the Active Format" (frames CdO, CdS, CdT) and
"Potential Initiatives: Stages and Launch" (StA to StG):
- **Layout (option C, two tabs):** the active initiatives' dark header, tabs and cards. **Overview** tab: summary, date
  logged, domain, Why It Was Raised, What It Could Produce (numbered), Engagement at a Glance (ring + a bar per type) and
  Files on the right, then Status Updates on the same page. **Stakeholders & Leadership** tab (Perry's name for it): the Engagement Roster as on active
  initiatives (types At a Glance; companies open into Point of Contact, Barrier, dated Notes, stakeholder type), WITH the
  plan for each type (Goals, Roadblocks, Tasks), then Potential Leadership as cards with a role.
- **Header:** Brought By and the MISMO Facilitator where active pages show leadership; no deliverables timeline.
- **No Edit Details:** everything is edited in place; the facilitator is chosen from the header; Save stays.
- **View access reads only (Perry):** the Admin Console's view permission means no editing anywhere: no clickable
  stages, no editing in place, no +, no forms, no Save; the launch wizard never opens. Staff and admin edit. The current
  page already follows this (5 Nov): `S.canEdit()` in `renderPage()`, and Edit Details shows a "View only" note.
- **Stage track is clickable:** hover lifts and brightens a stage ("Move here →"); a click asks to confirm in a pop-up.
  In Approvals asks for the approval date, Kick Off Set for the kick-off date; both show beside the facilitator and can be
  changed there. Moving back asks too and keeps the dates.
- **Launched opens a wizard:** create a new initiative or add to an existing one (search the 14), with a list of what
  carries over and where it lands. Engagement (Committed, Interested...) carries over as a note, since active rosters
  track implementation. Launching asks who actually became leaders: nobody is carried over until confirmed. The potential
  page leaves the list but stays, linked, as history.
- **No relay change needed after all (Perry, 5 Nov):** the dates, facilitator, plans, contact details and dated notes
  are kept by saving through the general route (above). Only the launch wizard's "create a new initiative" is a separate
  piece of work, since active initiatives live in the site's own code, not in the data the relay writes.
- **For later (Perry):** active initiative pages have no home yet for the kick-off date, files, or status updates. Each
  needs a space there before launching can carry it across.
- Built and tested but not pushed (5 Nov): the Stakeholder engagement search and + moved onto the heading's line, and
  view access reading only (it had been offered the forms and Save, which the relay then refused).

## The QR Code Manager in the admin panel (30 Sept 2026)

Jonna's tool at `/qr/` (the repo is now `GitMISMO/qr`, lower case, so Pages serves `/qr/`; it was `QR` until early Oct 2026, and `/QR/` now 404s. Links use `/qr/`, which works either way. Codes in the private `GitMISMO/qr-data`).
The codes it prints point to `/qr/` (lower case): `GitMISMO.github.io/qr/index.html` forwards those to `/QR/`
with the query (a scan's `?c=CODE`) intact, in case GitHub treats the two differently. It uses two relay keys:
`qr` (the codes) and `qr-routes` (the public list a phone reads on a scan). Every save writes both, so
the admin panel shows ONE row, QR Code Manager, with `also:['qr-routes']`: setting the row sets both
keys, administrators get both, and anyone whose two keys disagree is brought into line on load
("Save to keep it"). The same `also` works for any future tool with more than one key.

## Self-service passwords (relay request 8: LIVE since 6 Oct 2026)

**Deployed 6 Oct 2026** (between 15:06 and 15:57 UTC), with `DIRECTORY_REPO`, `MAIL_FLOW_URL` and
`MAIL_FLOW_SECRET` set. Checked the same day: the account list moved to the private
`GitMISMO/GitMISMO-resources-accounts` on Perry's first save (15:57 UTC; 20 accounts, every hash carried
over); Change password shows in the account menu; Perry's password reset went through end to end
(email, link, new password); the public `_internal/access.json` was deleted (`GitMISMO.github.io`
bb64563; earlier versions remain in that repository's history). Still to confirm: a non-admin
(Kellie) sees only her own Work Requests.

**Show-password eye** (6 Oct): one button in every password box on the sign-in screen, Change
password and `/reset-password.html` (`passwordEyes` in `assets/session.js`); Edge's own reveal is
hidden. **IT documents:** tell IT to copy code with GitHub's "Copy raw file" button, then Deploy, and
to confirm with `/version` (a selected-text copy of a long file can be incomplete).

### As written (30 Sept 2026)

People choose their own passwords, reset them by email, and are locked after five wrong guesses.
The relay code is `_dev/aws/index.mjs` (section SELF-SERVICE PASSWORDS); tests in
`_dev/aws/test-passwords.mjs` (47 checks; the other suites still pass).

- **Off until `DIRECTORY_REPO` is set** on the Lambda (`GitMISMO/GitMISMO-resources-accounts`, private). A
  person-chosen password must never be hashed into a public file. Until then sign-in is unchanged.
- **The account list moves:** while the private repo has no `access.json`, it is read from the old
  public `_internal/access.json`; the first save (admin panel or a password change) creates it in the
  private repo. **After that, delete the public copy** (git history keeps the old random-password
  hashes and the names and emails, unless the history is rewritten).
- **Sign-in state:** `auth-state.json` beside it: wrong-guess counts, locks, reset links (SHA-256 only),
  the last five password hashes. `passwordChangedAt` sits on each person in `access.json`; tokens
  issued before it are refused (TOKEN_STALE).
- **Rules:** at least 13 characters (`PASSWORD_MIN_LENGTH`, Perry's choice; NIST's figure for a password
  alone is 15), no composition rules, not containing the name, email or "MISMO", not one of the last
  five, and not breached (Have I Been Pwned range API, k-anonymity; a short local list if unreachable).
  No forced periodic changes (NIST SP 800-63B rev. 4).
- **Lockout:** five wrong guesses, with "N tries left" warnings; locked until a reset (by link, or a
  new password set in the admin panel). Emails with no account count down the same way, in memory
  only, so the warnings reveal nothing.
- **Email** goes through a Power Automate "When an HTTP request is received" flow (`MAIL_FLOW_URL`,
  `MAIL_FLOW_SECRET`), called by the relay only. Not built yet (Perry is confirming the mailbox with
  his boss). Without it, the admin panel's Reset password shows the link to pass on.
- **Pages:** `/assets/session.js` (Forgot your password?, the countdown, the lock, and Change password
  in the account menu, shown only when the relay reports `passwords: true`), `/reset-password.html`
  (the link's secret is after `#` and is cleared from the address bar), and the admin panel (Locked
  badges; Reset password emails a link once the relay reports the `auth` field).

## Work Requests (30 Sept 2026)

`work-requests.html` and `work-requests.js`: the intake for updates to existing standards (the
Care and Feeding form), built from the prototype Perry approved. The repo files are now the source.

- **Storage:** relay project `hub-requests`, the PRIVATE `GitMISMO/GitMISMO-initiative-hub-requests`, via the
  single-file `/data/{name}` route: `data/requests.json` and `data/drafts.json`, each `{docs:{id:{...}}}`.
  Saves send the version read; on 409 the change is re-applied on top (same pattern as Website
  Migration HQ). Request ids are `REQ-0001`, worked out on the copy being saved.
- **Who created it:** every request has `createdBy {email, name}` from the sign-in, and every draft
  `by {email, name}`. Decisions add `decidedBy`/`decidedAt`.
- **Visibility (relay request 8):** the relay decides. Work Requests admins and platform admins
  read and decide on every request; everyone else reads only the requests they created and may
  only add new ones (a submitted request isn't edited by its requester; stale copies sent back are
  ignored). Drafts are always each person's own. A new request whose number someone else holds
  gets the next free one, returned in `ids`; the page adopts the relay's `data` after a save.
  `/file` and `/commit` are refused for `hub-requests`. Code: WORK REQUESTS: EACH PERSON'S OWN in
  `_dev/aws/index.mjs`; tests `_dev/aws/test-workrequests.mjs` (28). Until IT deploys it, the page
  shows All Work Requests only to administrators, but the relay still serves every request.
- **Deciding** (WR#, facilitator, assign, make a potential initiative) is for Work Requests admins
  and platform administrators. "Make a Potential Initiative" creates a real one through
  `MismoStore.potential.put` (it lands in the public Hub repo, like every potential initiative).
- **PDF:** jsPDF 2.5.1 in `vendor/` (MIT, licence beside it) and the trimmed brand fonts and logo in
  `work-requests-pdf-assets.js`; both load only when someone first downloads a PDF.
- **Access:** the admin panel's Work Requests row (key `hub-requests`, Standards). A person needs the
  Hub and Work Requests.
- The new-standard path ("No" to the first question) is not built yet: it shows a placeholder.

## Work Requests: Confirm and Approve (Perry, 28 Oct 2026)

Canvas page "Work Requests: Confirm and Approve" (design B chosen, B2 for the opening tab). All Work Requests has a tab
for each step: **To Confirm** (`new`) → **Approval Queue** (`awaiting`, `info`) → **Approved** (`approved`; `assigned` and
`potential` once in the Hub) · **Archive** (`declined`) · All. It opens on To Confirm when anything waits there, else on
the Approval Queue, else To Confirm; coming back from a request keeps the tab. Each request is a collapsible line.
- **Confirm** gives the WR#: `WR<year>_<n>`, the year it is confirmed in (Eastern time), counting up within the year,
  starting again at 1 on January 1 (WR2027_1), never reused (declined requests keep theirs). Worked out in the save's
  callback, so a 409 re-applies it on the latest copy and two people can't take one number. A request that already has
  a WR# (the five typed in before this, WR2026_14 to _18) keeps it.
- **The facilitator** is the sender when their name is on the facilitator roster; otherwise staff choose one and Confirm
  stays off until they do. The relay clears decision fields on a facilitator's own submission (request 8), so the
  automatic one is shown from `createdBy` and saved at Confirm.
- **Staff record the executive team's decision** (the executive team doesn't sign in): Awaiting Approval (with
  `scheduledFor`, the approval meeting date: today or later, change or remove), Needs More Information (`infoNote`,
  required; clears the date; stays in the queue), Approved (`decidedBy/At`), Declined (`declineReason`, required).
  Move Back to the Approval Queue undoes either. Every step is kept in `log` and shown as History. How an approved
  request moves into the Hub is still to be worked out: today's Assign and Make a Potential Initiative sit in a dashed
  "To Be Worked Out" box on the request's page.
- **Downloads:** a PDF on each Approval Queue line; Download All PDFs as one PDF with a contents page (`buildPacket`) or
  a .zip of each request's PDF (JSZip 3.10.1, MIT, `vendor/`, loaded on first use).
- **Emails are not sent yet.** Only the relay can send them (through the Power Automate flow): submitted, confirmed,
  scheduled, needs more information, approved, declined; Scheduled and Approved also go to the sponsor who sent the
  idea while still listed as a sponsor (`ideaSponsor`). The page's hints about who is emailed show only when
  `window.WR_MAIL_ON` is true, so switch it on with the relay update.
- **No pills** (Perry, 28 Oct 2026; MISMO website style guide: tags 4px, never pills): tabs, tags and toggles are
  squared like the buttons. Only the sidebar counts, shared with every page, are rounded.
- Tests in `initiative-hub-data/_dev/wr-checks/`: `t-wr-approval.mjs` (69), `t-wr-no-pills.mjs` (every view measured),
  `t-wr-preview.mjs` (the preview). Preview: `make-wr-preview.py` builds one file from the real page with the sign-in
  and relay stood in (`wr-preview-shell.js`: View As, the emails it would send, Reset).

## Submit an Idea and the Ideas Inbox (16 Oct 2026)

The public form is `GitMISMO.github.io/submit-an-idea/` (design B; MISMO's website links to it in place of Smartsheet).
It posts, with no sign-in, to the relay's `/hub-requests/ideas/submit` (relay request 10: IDEAS FROM THE PUBLIC FORM in
`_dev/aws/index.mjs`, tests `test-ideas.mjs`), which keeps each idea in `data/ideas.json` of the private Work Requests
repository (IDEA-0001 on, `replyBy` two business days on) and emails the sender a receipt (repeating nothing they typed)
and Work Requests and platform administrators an alert. Only those administrators can read or change `data/ideas`.
The **Ideas Inbox** is in `work-requests.js` (design E2): collapsible lines, Open (`open`, `reached`) and Done
(`potential`, `closed`, `workrequest`); Make a Potential Initiative works like a request's.
**New-standard Work Requests start from ideas** (Perry, 16 Oct 2026; the form is "MISMO Work Request Form - New Submissions"):
MISMO staff complete them. In the inbox, Turn into a Work Request makes a draft with `isUpdate:'no'` and `fromIdea`, pre-filled
(name, sponsor, challenge, pains, stakeholder rows, engaged), and marks the idea `workrequest` (`draftId`, then `reqId` on
submit). Its sections (`asked()`): request, plan, current, future, stake, adoption (+ market, tech, consumer), scope, deliver
(with the Adoption Plan), impact. "No" without an idea points to Submit an Idea and goes no further.
Page tests: `initiative-hub-data/_dev/ideas-checks/`.
**Not saving yet (checked 28 Oct 2026):** the live relay's `/version` is request 9 (commit `fe9b747`), which has no
`/ideas/submit`, so the form gets 404 and tells visitors it isn't switched on yet; `data/ideas.json` doesn't exist.
It starts working when IT deploys request 10.

## The Hub is behind the sign-in (30 Sept 2026)

Every Hub page marks `<html data-rs-gate>` and loads `hub-gate.js`, which calls
`RS.requireAccess('hub')` once the page is parsed (the sign-in screen needs the body). `admin.html`
gates itself. The sidebar's Work Requests group (`#wrGroup`) shows only to people with that tool.
**The gate hides pages, not the repository:** the Hub repo is public, so its `data/` files can still
be fetched by anyone who knows the URL. Moving the Hub's data to a private repository would close that.

## Dark mode: Deep Circuit (29 Sept)

Perry approved a dark palette from the brand guide's colours to replace the earlier one, which read
as teal. It is the last `html[data-theme="dark"]` block on every Hub page (for the dashboards, the
frame's block, which overrides their own). Top bar and sidebar stay Deep Circuit #0F314C; highlights
are Pixel Stream #50A4DB.

    background #0B1826   cards #112336   recessed #172D44
    lines #1A3048 #243E5A #3A5A7C   text #EEF3F8 #B9C8D6 #8C9FB1
    accent #50A4DB, soft #173A57   buttons #50A4DB with #0F314C text
    good #72C08E / #1F3328   warn #E0A83C / #3A3020   bad #F08579 / #3D2220

Light mode is unchanged. Every Hub page, the admin panel included, now follows the one saved choice
`resources:hub:theme` and the one narrowed-sidebar setting `resources:hub:rail`. The same palette
was applied to Summit HQ, the Sponsorship Portal, the glossary console (via
`MISMO-handoff/tools/glossary-console/template.html`), the resources home page and the shared
sign-in's account menu (`assets/session.js`), by changing only their dark-mode rules; light mode was
checked pixel-identical. Summit HQ's teal "specs" colour (#68B6CE) became Pixel Stream. Service
Orders too, applied on top of Jonna's latest upload of that page. The brand guide lists Signal Grey with
Pixel Stream's values; its swatch reads about #4B4B4B.

## Dashboards in the frame

The six dashboards keep their own styles and code. The Summit HQ frame is a block appended to each
page's `<style>` (it maps the page's colour tokens onto Summit HQ's and adds `.hqtop`, `.rail` and
`.onp`, all scoped so they cannot reach the dashboard's classes) plus the masthead and sidebar markup
at the top of `<body>`. **Saved fields are keyed by position** (`computeStableFieldKey`: the nearest
`section[id]` or `div[id]`, then the index among editable elements in it; the header's are `body::`).
So the frame contains no editable elements, adds no `section`/`div` with an id around the content,
and leaves the header's editable pieces (workgroup tag, eyebrow, title, leadership chips) in order.
The build was checked by comparing every dashboard's captured state before and after: identical.
The roster heading's anchor is an `id` on its `h3`, which does not change any key.

The frame block and markup are the same in all six (only the domain colour, `--dom-color`, differs).
`_dev/dashboard-template.html` does not have the frame yet: a new dashboard should copy both from an
existing one.

Fixed in the same change: the meeting tracker's bars never drew (the fill was an inline `span`);
the dashboards scrolled sideways on a phone; and `avm-testing-dashboard.html` saved under
`id: 'ccs'`, the CCS dashboard's file, so each would have loaded the other's fields. It now saves as
`avm-testing`. Nothing had been saved under `ccs`, so nothing was lost.

## Reviewing designs

**Initiative Hub pages use IBM Plex Sans (Perry, 30 Nov 2026, CN-008), the MISMO build standard,** with no monospace (figures use `font-variant-numeric: tabular-nums`) and no pill shapes: buttons, tabs, tags, chips and filters have 4px corners; circles, bars and switches keep theirs. (Libre Franklin and Archivo, Perry's choice from 29 Sept, were retired that day.)

**Always show a design in BOTH themes, side by side, in the same file.** Not a toggle —
two panes. A toggle only ever shows one at a time, and the reviewer sees whichever their
own setting produces.

**Do not key a mockup's theme to `html[data-theme]`.** Claude.ai's artifact viewer sets
that attribute on the page to match the reader's app theme, so anything keyed to it
follows the reader rather than the file. Two rounds of review were spent on mockups that
rendered light here and dark for the reviewer. Scope the dark rules to a container class
instead — the viewer has no way to override a class it does not know about. Build the
mockup CSS by taking the page's stylesheet and replacing `html[data-theme="dark"]` with
`.dk`, then give each preview pane `.sim` or `.sim.dk`.

Colours that work in one theme regularly fail in the other: a pale tint that reads as a
pill on white disappears on a dark card, and a near-black label vanishes on it entirely.
Both have happened here.

## Testing workflow (follow this before every deploy)

1. Edit the file in `/home/claude/template-work/` (or wherever your working
   copy lives).
2. **Validate HTML nesting** — run `python3 _dev/validate_nesting.py {file}.html`
   (in this repo). It's a stack-based
   checker that catches real mismatched open/close `<div>` tags, not just
   whether total open/close counts happen to match (which can coincidentally
   line up despite a real bug).
3. **Check JS syntax** — extract `<script>` blocks and run `node --check` on
   each. Note: `dashboard-template.html` will *never* pass this directly,
   since its `{{TOKEN}}` placeholders (especially numeric ones like
   `{{LEADERBOARD_SCORE_1}}`) aren't valid JS syntax until filled in. To test
   it, regex-replace every `{{TOKEN}}` with a safe dummy value first (numeric
   tokens → `1`, everything else → a short string), check syntax on *that*
   copy, and discard it afterward.
4. **Real-browser test with Playwright**, not just static inspection. This
   project uses a real headless Chromium at
   `~/.cache/puppeteer/chrome/linux-131.0.6778.204/chrome-linux64/chrome`.
   Confirm interactive elements actually work (toggles open/close, selects
   have the right option count, no `pageerror` events), not just that the
   markup looks plausible.
5. **Screenshot and visually confirm** anything involving layout, alignment,
   or color — several bugs in this project's history looked correct from the
   code alone but were visibly wrong once rendered (a fixed pixel offset that
   worked for one dashboard's row height and broke on a shorter row is a
   good example of why "looks right in the diff" isn't sufficient).
6. **After any change to `dashboard-data.js`, run `python3 _dev/bump-module-version.py`.**
   Every page includes the module with `?v=<content hash>`; the script rewrites
   them. Without it, a visitor's browser keeps a cached older module and a new
   page fails on a function that doesn't exist yet — it shows as a page stuck
   on "Loading…". This happened on the first real potential-initiative page.
7. **Test what you claim, not what you built.** The conflict lock looked
   right in the code and passed every render test; it only fails when two
   people save. It was caught by intercepting `api.github.com` with a
   Playwright `page.route`, checking the SHA in the PUT body against
   `git hash-object` of the file the page read, and asserting a mocked 409
   surfaces as a conflict. Any claim about concurrency, persistence or
   security needs a test that exercises the claim.
8. Only after all of the above passes, copy to the deploy location and `git
   push`.

## Deployment workflow

```bash
cp template-work/{file}.html gh-deploy/{file}.html
cd gh-deploy
git add {file}.html
git commit -m "<what changed and why, verified how>"
git push origin main
```

Write commit messages that explain *what changed, why, and how it was
verified* — this project's history relies on being able to reconstruct
reasoning from commit messages alone, since context resets between sessions.

## GitHub access

The repo is public: https://github.com/GitMISMO/initiative-hub

For push access, authenticate properly rather than reusing a hardcoded
personal access token in a plaintext file:

- **From Claude Code:** run `gh auth login` once per environment, or connect
  GitHub through Claude Code's native GitHub integration (`/web-setup` from
  the CLI, or via claude.ai settings for cloud/web sessions).
- **The dashboards' own token lives only on the Lambda** (`GITHUB_TOKEN`).
  Rotate it there. It never belongs in this repo, a document, or a chat.
- **A prior personal access token was used** during the Claude.ai chat-based
  sessions that built this project (visible repeatedly in that conversation
  history, and already flagged there for rotation). Don't reuse it — if
  you're the project owner, revoke it in GitHub's token settings and
  authenticate fresh via one of the methods above instead. Continuing to
  copy a live credential from document to document only increases exposure.

## Known deferred / pending items

Carried forward from earlier sessions, still outstanding as of this handoff:

- **Sponsor logos on the initiative overviews (Perry, 23 Oct 2026).** The overviews name their sponsor in text only
  ("sponsored by Cadence"); the six initiative dashboards already show sponsor logos in a sponsor tile
  (`.sponsor-tile-logo`, e.g. `mcd-dashboard.html`). Add the sponsor's logo to each overview, ideally from the same
  logo files. Visible change: mock-ups on the canvas first (standing rule), then build, preview, push on Perry's word.
- **Show-password eye button (future upgrade, Perry, 2 Oct).** An eye toggle on every password box people
  type into: the sign-in screen and Change password (both in `/assets/session.js`) and
  `/reset-password.html`. A real button with an aria-label that says what it does ("Show password" /
  "Hide password"), switching the input's type between password and text; hidden again on submit.
- **Move the Hub's data into a private repository (later, Perry, 30 Sept).** The Hub is behind the
  sign-in, but `initiative-hub` is public, so its `data/` files can still be fetched by URL. For now
  every person has Edit on the Hub. The move means a private data repository and a relay project
  for it, the pages reading data through the relay instead of from Pages, and moving the files.
- **Relay request 7 is deployed (29 Sept); one check left.** Ask Amy Moses to open the
  Business Glossary Console with her View access: it should open read-only, with no Save.
  Then remove the fallback email lists in `PEOPLE_GROUPS` in admin.html (every person's
  `group` is now saved in `_internal/access.json`), keeping the three sections in order.
- **Type-name convergence is now a rename away, except where it's a merge.**
  `Investors/Aggregators` (TPA) and `Aggregator/Investor` (LBDS) are two keys
  for one thing. The panel refuses two types with the same display name, so
  fixing this means changing TPA's key to `Aggregator/Investor` in its code
  and data, then `check-types.py --write`. Plurals (`Warehouse Lenders`,
  `eMortgage Technology Providers`) can just be renamed in the panel.
- **`_dev/dashboard-template.html` has drifted structurally again.** The four
  live dashboards use the sidebar layout (`renderTypeSidebar`,
  `ROSTER_TYPE_TO_LANE`, roadmap rendered inside the roster panel keyed on
  `activeType`, `computeStableFieldKey` for generic fields). The template is
  still on the older chip-row layout (`renderChips`, separate `#roadmap`
  section, index-based generic field keys). Its storage layer and comments
  were brought current in Sept 2026; its layout was not. A dashboard built
  from it today will not match the other four. Re-sync section by section as
  before — do not rebuild from scratch, the token system must survive.
- LBDS's roadmap content is pending: the `LOS Provider`, `Servicing System`
  and `Aggregator/Investor` lanes ship empty by decision. The content removed
  from the old combined lane is preserved verbatim in a comment above the
  split in `lbds-dashboard.html`.
- MCD's `Lender (Proprietary LOS)` lane is empty and its completed awareness
  task sits only under `Lender (3rd Party LOS)`; arguably it applies to both.
  Flagged NEEDS REVIEW in the code.
- Stakeholder-type names have not converged: TPA's `Investors/Aggregators` vs
  LBDS's `Aggregator/Investor` are one type under two names; TPA's
  `Warehouse Lenders` is plural where the list is singular. Settle before the
  admin panel makes the approved list authoritative.
- The admin panel (shared, approved stakeholder-type list) does not exist.
  When built it needs its own guard — retiring a type that initiatives still
  select orphans a roadmap lane — and `dashboard-data.js` is per-dashboard
  today; the shared list will need a shared path.
- LBDS's meeting-tracker leaderboard was MCD's data verbatim and has been
  removed. LBDS's own engagement scores have never been loaded; the card says
  so. Restore the array and render loop from the template when real figures
  exist. Do not repopulate from another workgroup's tracker.
- LBDS's resource links are placeholders — need real URLs.
- The hub's brand color (`--brand: #2A4DFF`) doesn't match the four
  dashboards' brand color (`#125DAB`) — never reconciled.
- TPA's Governance section leadership tag was left blank deliberately —
  workgroup hasn't started meeting yet, no real leadership to show.

**Pre-existing:** the dashboards overflow horizontally at 390px. Confirmed by stashing
current work and re-testing, so it is not from any recent change. Not yet traced to a
specific element.

## What's next for this project

The repository is the backend now, by decision: no new service or account.

Queued, roughly in order:

1. **Repo migration to the organization's GitHub.** Owner's task. Afterwards:
   recreate the Lambda's token under the org, update `GITHUB_REPO` and
   `ALLOWED_ORIGIN`, and update the account name in `_dev/aws/SETUP.md` and
   this file. Code needs no changes.
2. **Lambda relay live** (IT creates it per `_dev/aws/SETUP.md`), then
   `RELAY_URL` set in `dashboard-data.js` and the admin entry created in
   `facilitators.json`.
3. **Potential Initiatives** — built Sept 2026: hub tab with cards, one
   data-driven detail page, and the wizard. Deliberately NOT a generated
   dashboard file per initiative: a record is a data commit, so every one
   looks identical by construction and none depends on the drifted template.
   "Launch into a full dashboard" is a later step that waits for the template
   re-sync. The formatting step ("dump notes, get the format") is done in
   chat with Claude, which produces the JSON; the site never needs an API key.
4. **Press Release Drafting Widget and Editor** — scoping started Sept 2026.
   A separate repo/tool at `resources.mismo.org/press-release`, drafting from
   initiative dashboard data against MISMO's house template, with the VP
   commenting on the draft and an agent revising in response.

   Decided so far:
   - The draft is a **list of blocks with stable IDs**, not one long string. A
     comment attaches to a block, not to a character offset — offsets are
     meaningless the moment text is rewritten, and comments silently drift onto
     the wrong sentences. It also means only the commented block is rewritten,
     so the agent cannot quietly "improve" paragraphs already approved.
   - Blocks can be **approved and locked**, so a late comment cannot undo
     wording already signed off.
   - Quotes, names, dates, statuses and URLs are **fixed slots the agent never
     writes or edits**. It drafts the prose around them. A fabricated attributed
     quote in a press release is a correction, not a bug.
   - Needs a second relay route, `POST /press-release/ask`, holding the
     Anthropic API key server-side — same reasoning as the GitHub token. Billing
     is a separate MISMO-owned account at platform.claude.com, not a Claude.ai
     subscription. At a few releases a month the cost is roughly a dollar or two.
   - Template derived from five 2026 releases; see the conversation history.
     Eight sections, every slot marked fixed or generated.

   Blocked on three fields the initiative records do not carry: the developing
   group (name, type, mismo.org URL), workgroup leadership, and the product's
   mismo.org URL. Leadership exists on the four built dashboards as Chair and
   Vice-Chair cards but not on the hub records; potential initiatives already
   have a `leadership[]` array.

   **A second announcement type is still to scope: the call for participation.**
   Issued after a workgroup is approved but before anything is published, so it
   has no product URL, no status and no publication — the opposite shape to a
   release announcement. Tabled Sept 2026, to come back to. Worth noting that a
   chartered group with named leadership is exactly what separates the two: an
   initiative without them cannot have a release announcement written at all,
   which is the guard the drafting tool should apply.
5. **Single sign-on — PHASE 2, in progress Sept 2026.**

   **Step 1 done:** `assets/session.js` in the org site repo is the shared sign-in every
   tool loads — sign-in screen, Option A indicator, access menu. Live on the home page.
   `_internal/access.json` holds Perry Williams and Jonna Critchley as admin on hub and
   glossary. **Step 2:** the Hub (dashboards, admin panel) switches to the session token.
   **Step 3:** the Glossary. Passcodes keep working alongside throughout.

   **Decision changed from the original plan:** the token lives in localStorage, not
   sessionStorage. sessionStorage is private to one tab, so a sign-in would not follow
   someone into a new tab. Bounded by the four-hour expiry; sign-out clears every tab.

   **Still needs a relay deploy:** a route for the admin panel to write access.json. The
   relay reads it but deliberately cannot write it. Until then, access changes are a
   direct edit to that file.

   (Original notes follow.)

   **Sequencing, decided Sept 2026: DNS and the Lambda first, this second.** Nothing
   here is deployed and nothing here should be deployed until the relay is running
   and proven on the existing passcode path. The code is written and tested, but it
   is inert without the environment variables below.

   **Already built and pushed** (98 tests passing):
   - `POST /{project}/auth/login` takes an email and password, returns a signed
     session token. Every other route accepts `Authorization: Bearer <token>`.
   - Passwords are PBKDF2-HMAC-SHA256, 210,000 iterations, random per-account salt.
     Plain SHA-256 entries are still accepted so existing passcodes work through the
     changeover; delete that branch once every account is reissued.
   - `facilitators.json` moved to `_internal/` so Pages stops serving it.
   - Sign-in is GLOBAL. One token works on every tool the person has access to.
     Permissions live in `_internal/access.json` in the org site repo, per person,
     per project.
   - **Three levels per tool (Sept 2026): `admin`, `staff`, `view`.** The panel shows
     them as Edit / View / No access; `admin` and `staff` both read as Edit, and
     `admin` additionally unlocks that tool's own settings (`/facilitators`,
     `/config`). No access is the ABSENCE of an entry, never a stored value. Any
     unrecognised role is treated as no access everywhere (relay, login response,
     browser), so a typo locks someone out rather than granting anything.
   - **View is enforced by one guard in the relay**, directly after authentication:
     any method other than GET from a `view` role gets 403 `VIEW_ONLY`. It sits in
     front of every route on purpose, so a write route added later is covered
     without anyone remembering to add a check. `/access` is excluded because it
     turns on `platformAdmin`, not on the caller's level in this tool.
   - **Platform administrator is a flag on the person, not a level.** It is who can
     edit `access.json` through the panel, shown as an Admin badge beside the name.
     Set by hand in the repository; the panel cannot grant it.
   - **One sign-in and one refusal, everywhere (decided Sept 28, 2026).** Every tool uses
     the screens in `session.js`: no page has its own sign-in form, password field,
     `prompt()` for a key, or "no access" banner. Gated pages call `requireAccess`;
     saves with no session call `MismoStore.signInToSave()` (the "Sign in to finish
     saving" window) and then save. The Hub's pages, the admin panel, Summit HQ, the
     Sponsorship Portal, the Glossary console and Service Orders were all brought into
     line that day. For Service Orders' contractors the window's label became "Email"
     (not "MISMO email"); its five company keys are checked with `refreshAccess`.
   - **Never refuse from the browser's copy of someone's access.** It is taken at sign-in
     and goes stale when a tool is granted later. `requireAccess` asks the relay first,
     with a save to the reserved name `facilitators`, which the relay turns away before
     reading or writing: `NO_ACCESS`, `VIEW_ONLY`, or `BAD_ID` for Edit. The relay tests
     "the access check session.js relies on" pin this; if they fail, add a real route.
   - Pages ask `canEdit()` (dashboard-data.js / session.js), never compare role
     strings. A signed-in viewer sees "View only" where a signed-out visitor sees
     "Sign in to edit" — telling a viewer to sign in sends them round a loop.
   - **The admin panel's TOOLS list must only contain keys registered in
     projects.json.** A tool listed before it is registered renders a control that
     saves to access.json and governs nothing. The reverse matters as much: a tool
     registered but missing from TOOLS cannot be granted through the panel at all.
     Before removing anything from TOOLS, pull GitMISMO.github.io and check the
     CURRENT projects.json, and look for the tool's own repository. Sept 2026:
     Sponsorship Portal was removed as "unregistered" from a stale copy, while it
     was live and was registered an hour later; it was restored the same day.
   - **The token proves WHO; permissions are read on every request.** A token
     carrying its own role would keep working until it expired, so removing someone
     would take up to 8 hours. Read per request against a 30-second cache, a change
     lands almost immediately. Do not "optimise" this by putting the role in the
     token.
   - Migration works from both sides: before `access.json` has entries, sign-in falls
     back to each project's `facilitators.json`; tokens minted earlier still work for
     their own project. An unreadable directory returns 502 rather than anything
     permissive.

   **Gating decided Sept 2026.** Nothing on the site qualifies as genuinely hidden —
   everything served by Pages is fetchable regardless, and no page's content is
   sensitive. So gating means gating WRITES, not reads:
   - Hub index, calendar and potential.html stay open to everyone, read-only.
   - On the dashboards, the Save button and the Locked/Unlocked control are **not
     shown at all** to someone who is not signed in. In their place: "Sign in to
     edit". Today the controls appear and only fail on click, which is dishonest
     about what is available.
   - potential.html and potential-edit.html write but have no lock UI. Left as is
     for now — they are reachable only from inside the Hub, and the relay refuses
     the save regardless.
   - admin.html already shows nothing before sign-in. Correct.

   **Still to do when Phase 2 starts:** set `AUTH_SECRET` and `ACCESS_PATH` on the
   Lambda (see `_dev/aws/SETUP.md`), create real accounts with `key-helper.html`,
   populate `access.json`, build the sign-in UI, then remove the passcode path.

   **Later, not now:** federating to Entra so that disabling a parent-company M365
   account ends tool access automatically. Cognito was chosen as the eventual
   identity provider precisely because it speaks standard OIDC and can federate
   later without touching application code — the current relay-issued token is the
   same shape as a JWT for the same reason.

   per-app facilitator passcodes, later extended to staff permissions.

   **The constraint that shapes all of it:** a page on GitHub Pages is served to
   anyone who asks for it. Sign-in can gate what a page *offers* and what the
   relay *accepts*, but it cannot stop someone fetching the HTML. So there are two
   different jobs:
   - *Gate the workflow* — public page, sign-in required to save. Fine wherever the
     underlying data is public anyway, which includes the Glossary console.
   - *Gate the data* — public but empty page, content fetched from an authenticated
     API after sign-in. The only version that works for anything confidential.

   **Agreed first step: the Glossary console, write-protection only.** Its data is
   already public, so a mistake during the build costs nothing, and it is where
   passcodes are most awkward today. Prove Cognito, token verification and the
   relay changes there before anything confidential exists.

   **Plan:** AWS Cognito user pool (email username, MFA on, self-registration off,
   invite only); app client using authorization code flow with PKCE and *no client
   secret*, since a secret in a public page is not a secret; Cognito's hosted
   sign-in page; groups (`staff`, `admin`, `finance`) which Cognito puts in
   the token; the page keeps the token in sessionStorage and renders from it; the
   relay fetches Cognito's public keys and verifies signature, expiry and audience
   **server-side, never in the browser**, then reads the groups. Run passcodes and
   tokens together during transition, then drop passcodes.

   Cognito rather than Entra directly, even though MISMO uses M365 and facilitators
   hold parent-company M365 accounts: Cognito speaks standard OIDC and can federate
   to Entra later without touching application code, so approval from the parent
   company is not a blocker. Worth pursuing federation in parallel — it is the only
   way offboarding works properly, since disabling the parent account would then
   end tool access automatically.

   **Permissions stay in git**, as an `access.json` in the org site repo — people,
   roles, and which projects each may write. Same pattern as projects.json:
   reviewable, attributable, revertible, and changeable without directory-admin
   rights. This is also the answer to wanting central management without merging
   repositories: one file governs everyone while repos stay separate.

6. **Confidential data — financial tracking.** Facilitator hours, contractor rates
   and budget, replacing a Smartsheet someone currently owns. Not started, and
   deliberately **not** the first confidential app to build.

   **Why it cannot use the git-backed save model:** git commits whole files. A file
   is one blob of bytes, identical for everyone who can read it, so a page loading
   one facilitator's hours loads everyone's rates into that browser — displaying
   only one row changes nothing, the data is already there. History makes it
   permanent: a single mistaken commit stays in the repository forever. Confidential
   data needs row-level authorization, which means a real store (DynamoDB) or
   staying in Smartsheet, with identity applied at query time.

   Three sensitivity tiers inside one app: hours (own, or team for a manager), rates
   (own, or all for finance), budget (leadership). Authorization cannot sit at the
   endpoint — every query must be scoped by identity.

   **Route chosen, Sept 2026: a private GitHub repository per kind of data.** This
   supersedes the database and private-storage options below, and needs no new
   infrastructure. The data lives in a private repository that is never served as a
   website; the pages stay public and empty; the relay reads the private repository on
   the server and returns only what the signed-in person may see. Row-level filtering
   works because the filtering happens in the relay — the browser never receives the
   rest. Git keeps the full audit trail a database would not.

   The same pattern is planned for the sponsorship application (see
   Sponsorship-Application-Concept.docx) and applies to financial data.

   Rules that go with it:
   - **One private repository per kind of data.** GitHub access is per repository and
     all-or-nothing, so sponsorship and finance must not share one.
   - **Relay filtering protects the app only.** Direct GitHub access to a private
     repository shows everything in it. Give it only to people entitled to all of it.
   - **Turn off forking of private repositories** at the organisation level.
   - **Git history is permanent.** Good for audit; a problem for personal data subject to
     deletion requests. Check retention expectations before storing personal data.

   **The trust assumption this rests on, confirmed by Perry Williams:** everyone with
   GitHub or AWS access is either IT or staff entitled to view this information. Three
   doors lead to the data — the app, GitHub directly, and AWS, where the relay's token
   (which opens every private repository) is stored. The app filters; the other two do
   not. **If a contractor, vendor or outside developer is ever given GitHub organisation
   or AWS access, this assumption breaks and the design needs revisiting.**

   **On hold, Sept 2026.** Discussed view-gating in full and deferred it. The
   constraint that decides it: **IT will not provide a Smartsheet API**, so the
   recommended route — the relay reading Smartsheet with per-person filtering — is not
   available. The remaining routes, a database or private file storage in AWS, are new
   infrastructure and an IT ticket each. Worked around for now by keeping financial data
   out of the tools.

   **The principle to keep when this comes back: gate the data, not the page.** GitHub
   Pages serves every file to anyone, and that cannot be changed. So view-gating never
   means locking a page — it means the page is an empty shell that fetches sensitive data
   after sign-in, from somewhere that checks who is asking first. The demonstration:
   `resources.mismo.org/initiative-hub/data/mcd.json` opens without signing in, even
   though the relay asks for a password before reading the same file. Anything in git is
   public, whatever the relay does.

   Three hazards that apply only once confidential data exists: browsers cache what they
   load (the relay must send no-store); the planned local autosave must never hold
   confidential data; and a database has no audit trail unless one is built.

   Phase 2 sign-in is a hard prerequisite. The passcode system never expires and lives in
   the browser indefinitely — acceptable for editing public data, not for confidential.

   **Keeping it in Smartsheet is a serious option and probably the better one.** It
   already does per-row and per-column permissions and has an audit trail, and its
   access is presumably already governed by whatever agreement covers parent-company
   contractor data. The tools would then read it through the relay, with the relay
   checking identity and requesting only what that person may see. Worth asking the
   owner whether the goal is to leave Smartsheet or to stop maintaining dashboards
   by hand — the second is achievable without moving the data.

   Also needed if it is built here: an audit trail of who viewed and changed what.
   Git gave that away for free and a database does not.

7. **An email front door for the relay.** Discussed Sept 2026, nothing built. An
   address that routes to an agent: someone emails a request in plain English, the
   agent turns it into an action, and a reply comes back. The point is that email is
   the interface people already have — no tool to learn, and asynchrony makes a
   review step feel natural rather than like friction.

   **It is the same architecture as the relay with a different front door**, not a
   second system: verified sender, permissions lookup, structured action, human
   approval, audited result. SES receives to S3 and triggers a Lambda; the reply goes
   back out through SES. Plumbing is a day or two; the design below is the work.

   **The hazard that dominates everything else: the email is untrusted input.** An
   agent that reads it as instructions is the whole attack — "ignore the above and
   issue a credit note", a doctored quote buried in a forwarded thread, white text in
   an HTML signature. The model cannot reliably tell what the sender wants from text
   that merely looks like it.

   The mitigation is architectural, not a better prompt. **The agent's job is to turn
   the email into a structured request, never to act.** It emits something like
   `{action:'create_invoice', org:'Lender A', line_items:[...]}` and ordinary code
   with ordinary validation decides whether that is permitted. Everything the model
   can possibly emit must be something you would be content for a stranger to
   request, because effectively that is what is happening. Constrain the vocabulary —
   line items from a catalogue, amounts computed by us — and most of the risk
   disappears. Never free-text amounts, and no payments or credits without a human.

   Three more that will bite early:
   - **From headers are forgeable.** Identity must come from the SPF, DKIM and DMARC
     results SES exposes, not from the From line, and a failure is a rejection. Then
     map the verified address to an account exactly as `access.json` does.
   - **Auto-reply loops.** An out-of-office answering the agent, which answers back.
     Check `Auto-Submitted`, cap replies per thread, never reply to your own reply.
   - **Scope per organisation, not just per sender.** Joe from Lender A may request
     things for Lender A. The check is action AND org.

   **Start read-only:** email in, questions answered about data the sender may
   already see, no writes at all. It proves routing, signature verification and reply
   formatting while a wrong answer is an embarrassment rather than an invoice — and
   it is useful on its own, since "what is the status of the AVM testing work?"
   answered in a minute beats anyone opening a dashboard. Add one write action
   afterwards, with mandatory confirmation.

8. Template structural re-sync and the TPA/LBDS key merge (see deferred list). See this project's conversation history in Claude.ai for the
reasoning already discussed on model/effort selection (Sonnet for day-to-day
work, Opus/Fable for architecture decisions, `opusplan` to combine both) and
using the advisor tool or an adversarial review subagent as a second check on
non-trivial changes before they ship.

## For the Next Relay Request (after Request 14)

**Relay Request 15, item 1 (CN-216, Dec 5, 2026): MyMISMO's relay request 24, a whole room on one wifi and 100+ name tag
scanners.** Applied on main after request 14's freeze (4931092), commit b2b3188: `_dev/aws/index.mjs` (from GitMISMO/mymismo
`_internal/relay-request-24/relay-request-24-mymismo-room-load.patch`; all 8 hunks applied, one with a little fuzz from the
form passes above it), `test-mymismo24.mjs` (13 checks, all pass) and `stress-load.mjs` (the load test). The survey's
answers move to S3, the per-address limits fit a room on one hotel wifi, and the 15-minute copy to GitHub takes only
check-ins and the touchpoint list, at most 50 a run. `test-mymismo18.mjs`'s copy check now expects that (Who I Met
notes stay in S3). Every test-*.mjs passes, and so does `node run-suites-in-s3.mjs`. No new settings, keys or secrets;
the Lambda timeout stays at 20 seconds or more. List it first in Request 15's IT document; MBA IT deploys it with the rest.
Also for Request 15: the mismo.org address for the relay (rq-sched-domain on Team HQ's Relay and AWS Requests).

Jonna (Dec 5, 2026): put these three questions for MBA IT in the next request's IT document (it-request.json), not in a separate email: (1) Are the relay's CloudWatch logs still kept 90 days? (2) Is a copy of the function's settings kept anywhere outside AWS, and where? (3) Does IT keep a backup of the Lambda itself beyond the code in GitHub? Put the answers into GitMISMO/mismo-connections relay-requests/RELAY-GUIDE.md.

**Request 14's MyMISMO routes, checked live Dec 7, 2026 (CN-353, CN-354).** Request 14 (be81a3fd) carries all of them:
push (MyMISMO requests 16 and 19), trivia, the summit survey (request 21), scan and photos (request 17). Each is switched
on separately, and answers NOT_FOUND (the same as an unknown route) until it is: `/push/*` needs `"push": true` on the
mymismo entry of projects.json AND both MYMISMO_VAPID_PUBLIC and MYMISMO_VAPID_PRIVATE set as a valid pair on the Lambda
(`mm14pushOn`); `/trivia/*` and `/staff/trivia` need `"trivia": true`; `/survey/*` and `/staff/survey` need `"survey": true`;
`/scan/*` needs `"scan": true` and `/photos/*` `"photos": true` (with the attendee feed carrying reg, CN-055: it does, 235
reg values on Dec 7). On Dec 7 the mymismo entry had `push: true` but /push/ready still answered NOT_FOUND, so the VAPID
values from request 14's setup look missing or cut short: Request 15's IT document now asks IT to check them (and make
the pair if needed). Trivia, survey, scan and photos are projects.json switches (no IT), turned on only with Jonna's OK.
**Switched on Dec 7, 2026 (CN-356, CN-353; approved by Jonna):** mymismo-data `trivia/questions.json` now holds the
Jeopardy!-style bank ({ questions, finals } copied as-is from GitMISMO/mymismo data/trivia-draft.json at 460c0e3 or later:
356 questions with clue and responses, 30 finals; private repo), and the mymismo entry of projects.json has `"trivia": true`,
`"survey": true`, `"scan": true` and `"photos": true` (GitMISMO.github.io a13a278). Checked unsigned the same day: /trivia/ready
answers ok, /survey/answer INVALID, /scan/touchpoints and /photos/* SIGN_IN (none NOT_FOUND). Push stays off until IT sets the
VAPID pair (Request 15). The relay round clock is still 3 minutes until Request 15 (MyMISMO request 24) makes it 2.
**Workgroup meeting reminders switched on Dec 7, 2026 (CN-372, approved by Jonna):** the mymismo entry has `"wgRemind": true`
(GitMISMO.github.io 5082ad4). Nothing is sent until IT sets MYMISMO_VAPID_PUBLIC and MYMISMO_VAPID_PRIVATE (MBA Relay Request 15);
checked unsigned the same day: /mymismo/push/ready still answers NOT_FOUND, as before.

**MBA Relay Request 16, code item (CN-398, from CN-397, approved by Jonna Dec 8, 2026): MyMISMO's relay request 26, staff
use their own sign-in for My Profile.** One route, POST `/mymismo/att/session` (`mm26Session` in index.mjs; from GitMISMO/mymismo
`_internal/relay-request-26/relay-request-26-mymismo-staff-attendee.patch`, applied cleanly after request 25): MISMO staff,
facilitators and contractors signed in to MyMISMO and registered for the summit get their attendee sign-in with no emailed
code (@mismo.org and @mba.org match as one person); otherwise 404 NOT_REGISTERED. Nothing emailed; no new settings, keys or
AWS setup. `test-mymismo26.mjs` (12 checks) is in the suites and in `run-suites-in-s3.mjs`. Its IT wording is in
`it-request-next.json` beside the CN-381 check-ins check. Request 15 (sent Dec 7, 2026) is untouched. Note: `test-ask.mjs`
fails two checks on a machine with ANTHROPIC_API_KEY set in its environment (it expects no key); run it with
`env -u ANTHROPIC_API_KEY`.

**MBA Relay Request 16, code item (CN-406, approved by Jonna Dec 8, 2026): the webinar sign-up and www.mismo.org on Turnstile.**
`webinar-signup` (the webinar sign-up pop-up on www.mismo.org, CN-399, CN-400) is now one of the built-in forms of
`/marketing-hq/signups/submit` (`SU_FORMS`), and a project's `signupForms` in projects.json now ADDS to the built-in list
instead of replacing it (marketing-hq's list, which adds `frame-regulators`, was written before this form existed, so without
that it would still refuse it; no projects.json change needed). The Turnstile hostname check now takes resources.mismo.org and
www.mismo.org by default (`TURNSTILE_HOSTNAMES` unset on the Lambda), so a token from the Teach Boot Camp page (CN-393) or the
webinar pop-up isn't refused. `it-request-next.json` has a step asking MBA IT (Marlon) to add www.mismo.org to the Turnstile
widget's hostnames. Checks: test-r13-forms.mjs (webinar-signup and frame-regulators), test-r12-edge.mjs (a www.mismo.org token).
Until Request 16 is deployed the pop-ups post straight to the flow; marketing-hq's `"turnstile"` stays off until its pages send the token.

**MBA Relay Request 16, code item (CN-408, from MyMISMO, approved by Jonna Dec 8, 2026): MyMISMO's relay request 27, one
phone's bad push key no longer stops notifications for everyone.** In `mm14push` (index.mjs), a subscription whose saved key
can't be used (right length, not a point on the curve) or whose endpoint isn't a URL now returns 410, so that phone is
skipped and dropped from the list like one that turned notifications off; Summit Alerts, MISMO news notifications and
workgroup reminders still reach everyone else. From GitMISMO/mymismo `_internal/relay-request-27` (f18ad3d,
`relay-request-27-mymismo-push-bad-key.patch`, applied cleanly after request 26). No new settings, keys or AWS setup.
`test-mymismo27.mjs` (5 checks) is in the suites and in `run-suites-in-s3.mjs`; its IT wording is in `it-request-next.json`.

**MBA Relay Request 16, code item (CN-411, from MyMISMO, approved by Jonna Dec 8, 2026): MyMISMO's relay request 28, the
MISMO team edits each summit's survey questions.** New routes GET /mymismo/survey/questions (no sign-in), GET and POST
/mymismo/staff/survey/questions (the mymismo entry's alertSenders); POST /mymismo/survey/answer checks answers against a
summit's own copy once it has one (a summit with no edited copy takes answers as before); GET /mymismo/staff/survey also
returns the questions. Stored in GitMISMO/mymismo-data `survey-def/<summit>.json` (GitHub, not the S3 bucket); locked
except for wording after a survey's first answer. From GitMISMO/mymismo `_internal/relay-request-28` (dbef3d6,
`relay-request-28-mymismo-survey-questions.patch`, applied cleanly after request 27). No new settings, keys or AWS setup.
`test-mymismo28.mjs` (37 checks) is in the suites and in `run-suites-in-s3.mjs`; its IT wording is in `it-request-next.json`.

**MBA Relay Request 17, code item (CN-447, from MyMISMO, approved by Jonna Dec 9, 2026): Stop Waiting in Head to Head.**
New `POST /mymismo/trivia/h2h/cancel { game }` (player token, in `mm16Route`): only the starter of a game whose status is `open` or
`first` can cancel it (status `cancelled`, `ended` set; again is fine); anyone else 404 NO_GAME; a game someone already took
(`theirs` or later) 409 NOT_WAITING "Someone just took this game." Cancelled games never match `find`, are left out of
`GET /h2h` games and the tally, and are tidied after 30 days. Spec: GitMISMO/mymismo `_internal/relay-request-30/REQUEST.md`.
`test-mymismo30.mjs` (17 checks) is in `run-suites-in-s3.mjs`; its IT wording is in a new `it-request-next.json` (Request 17).
Request 16 is live (LIVE.json), so nothing sent was touched.

`test-mymismo31.mjs` (MyMISMO relay request 31, CN-467, MBA Relay Request 17): POST /mymismo/scan/checkins/remove and /send, GET /mymismo/scan/checkins/sent, and the 15-minute copy of scan/<summit>/sent/*.json. In `run-suites-in-s3.mjs`; its IT wording is in `it-request-next.json`.

**MBA Relay Request 17, code item (CN-469, from CN-460, approved by Jonna Dec 11, 2026): MyMISMO's relay request 32, summit
survey alerts at their approved time.** In the existing 5-minute run (`{"mymismoWgRemind": true}`, no new schedule), `mm32SurveyPush`
reads MISMO Media's GitMISMO/marketing-hq-data `data/feed-survey-mail.json` and sends each survey alert with `approved: true`, once, at or
after its `sendAt` and no more than 2 hours late, to the phones that turned on that summit's alerts; it adds it to `push/alerts.json`
(by "scheduled (MISMO Media survey)") and records it in `push/survey-sent.json`, so it is never sent twice even if reworded. On
whenever push is on; `"surveyPush": false` on the mymismo project turns it off; `"surveyFeed": {repo, path}` moves the feed. No new
settings, keys or AWS setup. `test-mymismo32.mjs` (19 checks) is in the suites and `run-suites-in-s3.mjs`; its IT wording is in
`it-request-next.json`.

**MBA Relay Request 17, code items (CN-471, CN-488, approved by Jonna Dec 12, 2026): MyMISMO's relay requests 33 and 34.**
33: `GET /mymismo/push/survey-sent` (`mm33surveySent`): read only, alertSenders with their own MISMO Resources sign-in, from
proj.origin; answers `{summits:{<id>:{sessions|experience:{at, count, failed}}}}` from push/survey-sent.json; NOT_FOUND while push is off.
34: `POST /mymismo/errors` (`mm34error`): no sign-in, proj.origin only, 30 an hour per address; writes mymismo-data
`health/errors.json` `{updated, errors:[{sig, page, msg, src, line, col, ver, first, last, count}]}`, one row per kind, 14 days,
300 rows, a kind seen in the last hour only counted in memory; emails and 6+ digit numbers blanked, query strings dropped, no
address or device kept; `"pageErrors": false` turns it off. `test-mymismo33.mjs` (17 checks), in run-suites-in-s3.mjs.

**MBA Relay Request 17, code item (CN-496, CN-501; Jonna Dec 13, 2026: "why are these not being done automatically?"): relay request 35, page errors from any tool.** `POST /<project>/errors` (`pe35error`) for every project except mymismo (which keeps request 34): off unless that project has `"pageErrors": true` in projects.json; origin = the project's origin; 30 an hour per address; written to that project's repo `health/errors.json`, cleaned and kept exactly as request 34 (`mm34clean`, 14 days, 300 rows, one write per kind an hour). No new settings. `test-r35-errors.mjs` (16 checks). Turn on per tool (projects.json, no IT) once Request 17 is live and the tool's page sends errors: QR Codes (qr, qr-data) and the Sponsorship Prospectus (sponsorship, sponsorship-data).

**MBA Relay Request 18, code item (CN-598, approved by Jonna Dec 15, 2026 for CN-591): the points link's signed code and name lookup.** Two routes on a project with `"pointsWhois": true` in projects.json (the `forms` project; 404 until then): `POST /forms/points/sign {email}` (only with header X-MISMO-Flow = MAIL_FLOW_SECRET; answers `{code}`, base64url of the email and a 14-day expiry, a dot, an HMAC of it with a key made from AUTH_SECRET for "points-link") and `POST /forms/points/whois {code}` (the project's origin or formOrigins, 30 an hour per address; answers only `{first, last, title, company}` or `{}`: Member 360 `data/peoplelist` pieces, then `data/engage-webreg`, then the CMS's `data/db-ind-people`; never for a typed email, nothing stored, read only). No new AWS setting. `test-r18-points.mjs` (21 checks). Its IT wording is `_dev/aws/it-request-next.json`; Request 17 (sent Dec 14) is untouched. Kept on branch `relay-request-18` until Request 17 is live. The flow half (add `&c=<code>`) is CN-600; turn `pointsWhois` on in GitMISMO.github.io `_internal/projects.json` after Request 18 is live.

/* The IT request for the relay request waiting for MBA IT (Jonna, Dec 2, 2026: she sends it to Marlon on Mondays).
 * Builds the Word document from it-request.json (the setup list, in plain words) and LIVE.json (which commit and
 * fingerprint IT deploys, and what to roll back to). Run from the repository root:
 *   node _dev/aws/make-it-doc.mjs <out.docx> [--date "December 7, 2026"]
 * Needs the `docx` package (npm i docx@9; set DOCX_MODULE to its dist/index.mjs if it isn't installed beside this).
 * The Monday relay job in GitMISMO/mismo-connections (tools/relay-monday.mjs) runs it. Nothing secret goes in.
 * MISMO brand (Jonna, Dec 5, 2026): the colour logo (mismo-logo.png, beside this) on white, a navy title band, navy
 * headings over sky rules, sky-wash table headers, and a footer with the request and page. Needed by is always
 * "As soon as possible": if Jonna is asking for it, it's needed now. */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const here = new URL('.', import.meta.url);
const D = await import(process.env.DOCX_MODULE || 'docx');
const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, BorderStyle, ShadingType,
  LevelFormat, AlignmentType, ExternalHyperlink, ImageRun, Footer, PageNumber, VerticalAlign, TabStopType } = D;

const out = process.argv[2];
if (!out) { console.error('usage: node _dev/aws/make-it-doc.mjs <out.docx> [--date "Month D, YYYY"]'); process.exit(2); }
const di = process.argv.indexOf('--date');
const full = c => execFileSync('git', ['rev-parse', c + '^{commit}'], { encoding: 'utf8' }).trim();
const fingerprint = t => createHash('sha256').update(String(t).replace(/\r\n/g, '\n').replace(/\s+$/, ''), 'utf8').digest('hex');   /* as index.mjs */
const codeAt = c => execFileSync('git', ['show', `${full(c)}:_dev/aws/index.mjs`], { encoding: 'utf8', maxBuffer: 64 << 20 });
/* --from <history.json> --id <id>: a past request, from GitMISMO/mismo-connections relay-requests/history/history.json
 * (Jonna, Dec 5, 2026: every request to date, viewable from Connected Systems). Otherwise the request waiting for IT. */
const fi = process.argv.indexOf('--from'), ii = process.argv.indexOf('--id');
let R, P, B, H = null;
if (fi > 0) {
  const all = JSON.parse(readFileSync(process.argv[fi + 1], 'utf8')).requests;
  H = all.find(x => String(x.id) === String(process.argv[ii + 1]));
  if (!H || H.notSent) { console.error('No document for that request.'); process.exit(6); }
  const base = H.fromCommit === 'current' ? JSON.parse(readFileSync(new URL('it-request.json', here), 'utf8'))
    : H.fromCommit ? JSON.parse(execFileSync('git', ['show', `${full(H.fromCommit)}:_dev/aws/it-request.json`], { encoding: 'utf8' })) : {};
  /* Request 12 as sent said the key command was one line; it is now shown as a short script (see readable() below). */
  for (const st of base.steps || []) for (const b of st.blocks || []) if (b.p === "It's one line: copy it whole.") b.p = 'Copy all of it, from node to EOF, and paste it in one go.';
  R = { ...base, ...Object.fromEntries(Object.entries(H).filter(([k]) => !['code', 'rollback', 'fromCommit'].includes(k))) };
  P = { request: H.request, commit: H.code, sha: full(H.code), fingerprint: fingerprint(codeAt(H.code)) };
  B = H.rollback ? { request: H.rollback.request, commit: H.rollback.commit, sha: full(H.rollback.commit), fingerprint: fingerprint(codeAt(H.rollback.commit)) } : null;
} else {
  R = JSON.parse(readFileSync(new URL('it-request.json', here), 'utf8'));
  const L = JSON.parse(readFileSync(new URL('LIVE.json', here), 'utf8'));
  if (!L.pending) { console.error('LIVE.json has no pending request: nothing is waiting for IT.'); process.exit(3); }
  if (L.pending.request !== R.request) { console.error(`it-request.json is for request ${R.request}, but LIVE.json's pending request is ${L.pending.request}. Update it-request.json first.`); process.exit(4); }
  P = { ...L.pending, sha: full(L.pending.commit) }; B = { ...L.live, sha: full(L.live.commit) };
  /* The code at that commit must be the code with that fingerprint, or IT's check can never match. */
  if (fingerprint(codeAt(P.commit)) !== P.fingerprint) { console.error(`index.mjs at ${P.commit} has fingerprint ${fingerprint(codeAt(P.commit)).slice(0, 8)}, not ${P.fingerprint.slice(0, 8)} as LIVE.json says.`); process.exit(5); }
}
const date = H ? H.date : di > 0 ? process.argv[di + 1]
  : new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Denver' });
const label = R.label || (typeof R.request === 'number' ? `Request ${R.request}` : String(R.request));
const URLBASE = 'https://rgvdi67cg27o5kcmiytcqbqnrm0hmztx.lambda-url.us-east-1.on.aws';
const fileUrl = sha => `https://github.com/GitMISMO/initiative-hub/blob/${sha}/_dev/aws/index.mjs`;
const versionUrl = URLBASE + '/version';

const NAVY = '0D314C', NAVY_MID = '14486E', SKY = '74BFEB', SKY_SOFT = 'A9D8F3', WASH = 'E9F1F8', WASH2 = 'F6FAFD',
  INK2 = '456179', INK3 = '7794AA', RULE = 'D5E2ED', LINK = '14486E', FONT = 'Calibri', MONO = 'Consolas';
const NEEDED = 'As soon as possible';   /* Jonna, Dec 5, 2026: never a date */
const line = (color = RULE, size = 4) => ({ style: BorderStyle.SINGLE, size, color });
const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const noBorders = { top: none, bottom: none, left: none, right: none };
const borders = { top: line(), bottom: line(), left: line(), right: line() };
/* `code` and **bold** inside plain text */
function runs(text, o = {}) {
  return String(text).split(/(`[^`]+`|\*\*[^*]+\*\*)/).filter(Boolean).map(t =>
    t.startsWith('`') ? new TextRun({ text: t.slice(1, -1), font: MONO, size: 19, color: NAVY_MID, ...o })
      : t.startsWith('**') ? new TextRun({ text: t.slice(2, -2), bold: true, font: FONT, size: 21, color: NAVY, ...o })
        : new TextRun({ text: t, font: FONT, size: 21, color: NAVY, ...o }));
}
const p = (t, o = {}) => new Paragraph({ spacing: { after: 140, line: 276 }, ...o, children: Array.isArray(t) ? t : runs(t) });
/* section heading: navy, with a sky rule under it */
const h = t => new Paragraph({ spacing: { before: 360, after: 160 }, keepNext: true,
  border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: SKY, space: 4 } },
  children: [new TextRun({ text: t, bold: true, font: FONT, size: 28, color: NAVY })] });
/* step heading: a sky number, then the step */
const step = (n, t) => new Paragraph({ spacing: { before: 260, after: 100 }, keepNext: true,
  children: [new TextRun({ text: `Step ${n}`, bold: true, font: FONT, size: 18, color: NAVY_MID, allCaps: true, characterSpacing: 20 }),
    new TextRun({ text: '   ' + t, bold: true, font: FONT, size: 24, color: NAVY })] });
/* code: one shaded box with a sky edge */
/* Word can't wrap a line with no spaces, so a long one-line `node -e "..."` runs off the page (Jonna, Dec 5, 2026).
 * Shown instead as the same script, one statement a line, run with a here-document: pasted into CloudShell it does
 * exactly the same. Any other code line too long for the box stops the build rather than print cut off. */
const CODE_MAX = 92;
const readable = t => t.split('\n').map(l => {
  const m = l.length > CODE_MAX && l.match(/^node -e "([^"`$\\]*)"$/);
  return m ? ["node <<'EOF'", ...m[1].split(/;(?=\S)/).map(x => x.replace(/;$/, '') + ';'), 'EOF'].join('\n') : l;
}).join('\n');
const code = t0 => { const t = readable(t0), long = t.split('\n').find(l => l.length > CODE_MAX);
  if (long) { console.error(`A code line is too long for the page (${long.length} characters; ${CODE_MAX} fit): ${long.slice(0, 60)}...`); process.exit(7); }
  return codeBox(t); };
const codeBox = t => [new Table({ width: { size: 9360, type: WidthType.DXA }, columnWidths: [9360], rows: [new TableRow({ children: [new TableCell({
  width: { size: 9360, type: WidthType.DXA }, shading: { type: ShadingType.CLEAR, fill: WASH2, color: 'auto' },
  borders: { top: line(RULE), bottom: line(RULE), right: line(RULE), left: { style: BorderStyle.SINGLE, size: 24, color: SKY } },
  margins: { top: 100, bottom: 100, left: 180, right: 140 },
  children: t.split('\n').map(l => new Paragraph({ children: [new TextRun({ text: l.replace(/^ +/, m => ' '.repeat(m.length)), font: MONO, size: 17, color: NAVY })] })) })] })] }),
  new Paragraph({ spacing: { after: 100 }, children: [] })];
let lists = 0; const numbering = [];
function numbered(items) {
  const ref = 'n' + (++lists);
  numbering.push({ reference: ref, levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT,
    style: { run: { bold: true, color: NAVY_MID }, paragraph: { indent: { left: 540, hanging: 360 } } } }] });
  return items.map(t => new Paragraph({ numbering: { reference: ref, level: 0 }, spacing: { after: 100, line: 276 }, children: Array.isArray(t) ? t : runs(t) }));
}
const bullets = items => items.map(t => new Paragraph({ bullet: { level: 0 }, spacing: { after: 100, line: 276 }, children: runs(t) }));
function table(head, rows, codeCols = []) {
  const W = 9360, n = head.length, w = head[0] === '#' ? [600, 4380, 4380] : n === 2 ? [3000, 6360] : n === 3 ? [2200, 3000, 4160] : Array(n).fill(Math.floor(W / n));
  const cell = (t, i, hd) => new TableCell({ width: { size: w[i], type: WidthType.DXA }, margins: { top: 90, bottom: 90, left: 140, right: 140 },
    borders: hd ? { top: line(WASH), left: line(WASH), right: line(WASH), bottom: line(NAVY, 10) } : { top: line(), bottom: line(), left: line('FFFFFF'), right: line('FFFFFF') },
    shading: hd ? { type: ShadingType.CLEAR, fill: WASH, color: 'auto' } : undefined,
    children: [new Paragraph({ children: hd ? [new TextRun({ text: t, bold: true, font: FONT, size: 19, color: NAVY })]
      : codeCols.includes(i) ? [new TextRun({ text: t, font: MONO, size: 18, color: NAVY_MID })] : runs(t, { size: 20 }) })] });
  return new Table({ width: { size: W, type: WidthType.DXA }, columnWidths: w,
    rows: [new TableRow({ tableHeader: true, children: head.map((t, i) => cell(t, i, true)) }), ...rows.map(r => new TableRow({ cantSplit: true, children: r.map((t, i) => cell(t, i, false)) }))] });
}
const link = (text, url) => new ExternalHyperlink({ link: url, children: [new TextRun({ text, style: 'Hyperlink', font: FONT, size: 21, color: LINK, underline: {} })] });

/* the top: the colour logo on white, the department on the right, then the navy title band */
const logo = readFileSync(new URL('mismo-logo.png', here));
const body = [
  new Table({ width: { size: 9360, type: WidthType.DXA }, columnWidths: [4680, 4680], rows: [new TableRow({ children: [
    new TableCell({ borders: noBorders, width: { size: 4680, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
      children: [new Paragraph({ children: [new ImageRun({ type: 'png', data: logo, transformation: { width: 177, height: 27 }, altText: { name: 'MISMO', title: 'MISMO', description: 'MISMO logo' } })] })] }),
    new TableCell({ borders: noBorders, width: { size: 4680, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
      children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: 'PROGRAMS & OPERATIONS', font: FONT, size: 16, color: INK3, characterSpacing: 30 })] })] })] })] }),
  new Paragraph({ spacing: { after: 160 }, children: [] }),
  new Table({ width: { size: 9360, type: WidthType.DXA }, columnWidths: [9360], rows: [new TableRow({ children: [new TableCell({
    width: { size: 9360, type: WidthType.DXA }, shading: { type: ShadingType.CLEAR, fill: NAVY, color: 'auto' },
    borders: { top: none, left: none, right: none, bottom: { style: BorderStyle.SINGLE, size: 24, color: SKY } },
    margins: { top: 260, bottom: 260, left: 300, right: 300 },
    children: [
      new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: 'IT REQUEST', bold: true, font: FONT, size: 18, color: SKY, characterSpacing: 40 })] }),
      new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: R.title && typeof R.request !== 'number' ? R.title : 'Update the Save Relay', bold: true, font: FONT, size: 44, color: 'FFFFFF' })] }),
      new Paragraph({ children: [new TextRun({ text: `${label}  ·  ${R.function.split(' (')[0]}  ·  ${date}`, font: FONT, size: 21, color: SKY_SOFT })] })] })] })] }),
  new Paragraph({ spacing: { after: 220 }, children: [] })
];
/* the details: label on sky wash, value plain; Needed by is always as soon as possible */
const det = [['Requested by', R.requestedBy], ['Date', date], ['Requests', R.requests], ['Function', R.function], H ? ['Status', H.status] : ['Needed by', NEEDED]];
body.push(new Table({ width: { size: 9360, type: WidthType.DXA }, columnWidths: [2400, 6960], rows: det.map(([k, v]) => new TableRow({ cantSplit: true, children: [
  new TableCell({ width: { size: 2400, type: WidthType.DXA }, shading: { type: ShadingType.CLEAR, fill: WASH, color: 'auto' }, borders: { top: line('FFFFFF', 8), bottom: line('FFFFFF', 8), left: none, right: none },
    margins: { top: 90, bottom: 90, left: 160, right: 140 }, children: [new Paragraph({ children: [new TextRun({ text: k, bold: true, font: FONT, size: 19, color: NAVY })] })] }),
  new TableCell({ width: { size: 6960, type: WidthType.DXA }, borders: { top: none, bottom: line(), left: none, right: none },
    margins: { top: 90, bottom: 90, left: 160, right: 140 }, children: [new Paragraph({ children: runs(v, { size: 20, ...(k === 'Needed by' || k === 'Status' ? { bold: true } : {}) }) })] })] })) }));
if (H) body.push(p([new TextRun({ text: H.fromCommit ? 'The document as it was sent to IT, in the current MISMO design.' : 'Rebuilt Dec 5, 2026 from the relay\u2019s records (its code history and notes); the wording of the document sent at the time may have differed.', italics: true, font: FONT, size: 18, color: INK2 })], { spacing: { before: 160, after: 0 } }));
body.push(p(R.intro, { spacing: { before: 280, after: 120, line: 276 } }), h('What Is Needed'));
R.steps.forEach((s, i) => {
  body.push(step(i + 1, s.heading));
  if (s.replaceCode) {
    body.push(...numbered([
      runs('Open the **Code** tab of **mismo-save-relay**.'),
      [...runs('Replace the whole of `index.mjs` with the file at this link: '), link(`index.mjs at commit ${P.commit}`, fileUrl(P.sha)), ...runs('.')],
      runs('Press **Deploy**.')]),
    p("Please use the file at that exact link rather than the latest version, so the check below matches. On that page, use GitHub's **Copy raw file** button (above the code, on the right) rather than selecting the text: a long file selected by hand can come out incomplete."));
    return;
  }
  for (const b of s.blocks || []) {
    if (b.p) body.push(p(b.p));
    else if (b.numbered) body.push(...numbered(b.numbered));
    else if (b.bullets) body.push(...bullets(b.bullets));
    else if (b.code) body.push(...code(b.code));
    else if (b.table) { body.push(table(b.table.head, b.table.rows, b.table.codeCols || (b.table.codeFirst ? [0] : []))); body.push(p('', { spacing: { after: 60 } })); }
  }
});
body.push(h('What It Enables'), p(R.enables), h('What the Relay Will Reach'), p(R.reaches));
if (!R.noVerify) {
  body.push(h('How to Verify It Worked'),
    p([...runs('Open '), link(versionUrl, versionUrl), ...runs(`. It should begin with **${P.fingerprint.slice(0, 8)}**. The full value:`)]),
    ...code(P.fingerprint));
  if (R.verifyNote) body.push(p(R.verifyNote));
  if (R.verifyAfter) body.push(p(R.verifyAfter));
}
if (B) body.push(h('If Something Goes Wrong'),
  p([...runs(`Put back the previous version (${typeof B.request === 'number' ? 'request ' + B.request : B.request}): replace index.mjs with `), link(`index.mjs at commit ${B.commit}`, fileUrl(B.sha)),
    ...runs(` in the same way, press Deploy${R.rollbackAlso ? ', ' + R.rollbackAlso : ''}. The check address will then begin with **${B.fingerprint.slice(0, 8)}**.${R.rollbackAfter ? ' ' + R.rollbackAfter : ''}`)]));
body.push(h('Summary of What We Need Back'),
  table(['#', 'Request', 'What we need returned'], [['1', R.summary, R.noVerify ? `Confirmation once it's set up${R.returnAlso ? ', ' + R.returnAlso : ''}` : `Confirmation once it's deployed (the check address beginning with ${P.fingerprint.slice(0, 8)})${R.returnAlso ? ', ' + R.returnAlso : ''}`]]),
  p('Happy to walk through it on a call.', { spacing: { before: 240 } }),
  p([new TextRun({ text: R.requestedBy, bold: true, font: FONT, size: 21, color: NAVY })], { spacing: { after: 0 } }),
  p([new TextRun({ text: 'Director of Programs & Operations, MISMO', font: FONT, size: 19, color: INK2 })]));

const footer = new Footer({ children: [new Paragraph({ border: { top: { style: BorderStyle.SINGLE, size: 6, color: SKY, space: 6 } },
  tabStops: [{ type: TabStopType.RIGHT, position: 9360 }],
  children: [new TextRun({ text: `MISMO  ·  IT ${label}: ${R.title && typeof R.request !== 'number' ? R.title : 'Update the Save Relay'}`, font: FONT, size: 16, color: INK3 }),
    ...['\tPage ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES].map(x => new TextRun({ children: [x], font: FONT, size: 16, color: INK3 }))] })] });
const doc = new Document({ creator: R.requestedBy, title: `IT Request: ${R.title && typeof R.request !== 'number' ? R.title : 'Update the Save Relay'} (${label})`,
  styles: { default: { document: { run: { font: FONT, size: 21, color: NAVY } } } }, numbering: { config: numbering },
  sections: [{ properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1080, right: 1440, bottom: 1080, left: 1440 } } },
    footers: { default: footer }, children: body }] });
writeFileSync(out, await Packer.toBuffer(doc));
console.log(`${label}: ${P.commit} (${P.fingerprint.slice(0, 8)})${B ? `, rollback ${B.commit} (${B.fingerprint.slice(0, 8)})` : ''} -> ${out}`);

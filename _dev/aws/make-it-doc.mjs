/* The IT request for the relay request waiting for MBA IT (Jonna, Dec 2, 2026: she sends it to Marlon on Mondays).
 * Builds the Word document from it-request.json (the setup list, in plain words) and LIVE.json (which commit and
 * fingerprint IT deploys, and what to roll back to). Run from the repository root:
 *   node _dev/aws/make-it-doc.mjs <out.docx> [--date "December 7, 2026"]
 * Needs the `docx` package (npm i docx@9; set DOCX_MODULE to its dist/index.mjs if it isn't installed beside this).
 * The Monday relay job in GitMISMO/mismo-connections (tools/relay-monday.mjs) runs it. Nothing secret goes in. */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const here = new URL('.', import.meta.url);
const D = await import(process.env.DOCX_MODULE || 'docx');
const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, BorderStyle, ShadingType,
  LevelFormat, AlignmentType, ExternalHyperlink } = D;

const out = process.argv[2];
if (!out) { console.error('usage: node _dev/aws/make-it-doc.mjs <out.docx> [--date "Month D, YYYY"]'); process.exit(2); }
const di = process.argv.indexOf('--date');
const date = di > 0 ? process.argv[di + 1]
  : new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Denver' });
const R = JSON.parse(readFileSync(new URL('it-request.json', here), 'utf8'));
const L = JSON.parse(readFileSync(new URL('LIVE.json', here), 'utf8'));
if (!L.pending) { console.error('LIVE.json has no pending request: nothing is waiting for IT.'); process.exit(3); }
if (L.pending.request !== R.request) { console.error(`it-request.json is for request ${R.request}, but LIVE.json's pending request is ${L.pending.request}. Update it-request.json first.`); process.exit(4); }
const full = c => execFileSync('git', ['rev-parse', c + '^{commit}'], { encoding: 'utf8' }).trim();
const P = { ...L.pending, sha: full(L.pending.commit) }, B = { ...L.live, sha: full(L.live.commit) };
/* The code at that commit must be the code with that fingerprint, or IT's check can never match. */
const fingerprint = t => createHash('sha256').update(String(t).replace(/\r\n/g, '\n').replace(/\s+$/, ''), 'utf8').digest('hex');   /* as index.mjs */
const atCommit = execFileSync('git', ['show', `${P.sha}:_dev/aws/index.mjs`], { encoding: 'utf8', maxBuffer: 64 << 20 });
if (fingerprint(atCommit) !== P.fingerprint) { console.error(`index.mjs at ${P.commit} has fingerprint ${fingerprint(atCommit).slice(0, 8)}, not ${P.fingerprint.slice(0, 8)} as LIVE.json says.`); process.exit(5); }
const fileUrl = sha => `https://github.com/GitMISMO/initiative-hub/blob/${sha}/_dev/aws/index.mjs`;
const versionUrl = L.url.replace(/\/+$/, '') + '/version';

const NAVY = '0D314C', BLUE = '1F5FBF', LINK = '2A4DFF', FONT = 'Calibri', MONO = 'Consolas', SHADE = 'F1F3F9';
const line = { style: BorderStyle.SINGLE, size: 4, color: 'D5DCE6' };
const borders = { top: line, bottom: line, left: line, right: line };
/* `code` and **bold** inside plain text */
function runs(text, o = {}) {
  return String(text).split(/(`[^`]+`|\*\*[^*]+\*\*)/).filter(Boolean).map(t =>
    t.startsWith('`') ? new TextRun({ text: t.slice(1, -1), font: MONO, size: 19, ...o })
      : t.startsWith('**') ? new TextRun({ text: t.slice(2, -2), bold: true, font: FONT, size: 21, ...o })
        : new TextRun({ text: t, font: FONT, size: 21, ...o }));
}
const p = (t, o = {}) => new Paragraph({ spacing: { after: 120 }, ...o, children: Array.isArray(t) ? t : runs(t) });
const h = (t, size, after = 120) => new Paragraph({ spacing: { before: 240, after }, children: [new TextRun({ text: t, bold: true, font: FONT, size, color: NAVY })] });
const code = t => t.split('\n').map((l, i, a) => new Paragraph({ shading: { type: ShadingType.CLEAR, fill: SHADE, color: 'auto' },
  spacing: { after: i === a.length - 1 ? 160 : 0 }, indent: { left: 120, right: 120 },
  children: [new TextRun({ text: l.replace(/^ +/, m => ' '.repeat(m.length)), font: MONO, size: 17 })] }));
let lists = 0; const numbering = [];
function numbered(items) {
  const ref = 'n' + (++lists);
  numbering.push({ reference: ref, levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] });
  return items.map(t => new Paragraph({ numbering: { reference: ref, level: 0 }, spacing: { after: 100 }, children: Array.isArray(t) ? t : runs(t) }));
}
const bullets = items => items.map(t => new Paragraph({ bullet: { level: 0 }, spacing: { after: 100 }, children: runs(t) }));
function table(head, rows, codeCols = []) {
  const W = 9360, n = head.length, w = head[0] === '#' ? [600, 4380, 4380] : n === 2 ? [3000, 6360] : n === 3 ? [2200, 3000, 4160] : Array(n).fill(Math.floor(W / n));
  const cell = (t, i, hd) => new TableCell({ borders, width: { size: w[i], type: WidthType.DXA }, margins: { top: 80, bottom: 80, left: 120, right: 120 },
    shading: hd ? { type: ShadingType.CLEAR, fill: SHADE, color: 'auto' } : undefined,
    children: [new Paragraph({ children: hd ? [new TextRun({ text: t, bold: true, font: FONT, size: 20 })]
      : codeCols.includes(i) ? [new TextRun({ text: t, font: MONO, size: 18 })] : runs(t, { size: 20 }) })] });
  return new Table({ width: { size: W, type: WidthType.DXA }, columnWidths: w,
    rows: [new TableRow({ tableHeader: true, children: head.map((t, i) => cell(t, i, true)) }), ...rows.map(r => new TableRow({ children: r.map((t, i) => cell(t, i, false)) }))] });
}
const link = (text, url) => new ExternalHyperlink({ link: url, children: [new TextRun({ text, style: 'Hyperlink', font: FONT, size: 21, color: LINK, underline: {} })] });

const body = [
  new Paragraph({ children: [new TextRun({ text: 'MISMO', bold: true, font: FONT, size: 20, color: BLUE })] }),
  new Paragraph({ spacing: { after: 200 }, border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: NAVY, space: 6 } },
    children: [new TextRun({ text: `IT Request — Update the Save Relay (Request ${R.request})`, bold: true, font: FONT, size: 40, color: NAVY })] })
];
/* the details table has no header row */
const det = [['Requested by', R.requestedBy], ['Date', date], ['Requests', R.requests], ['Function', R.function], ['Needed by', R.neededBy]];
body.push(new Table({ width: { size: 9360, type: WidthType.DXA }, columnWidths: [2600, 6760], rows: det.map(([k, v]) => new TableRow({ children: [
  new TableCell({ borders, width: { size: 2600, type: WidthType.DXA }, shading: { type: ShadingType.CLEAR, fill: SHADE, color: 'auto' }, margins: { top: 80, bottom: 80, left: 120, right: 120 }, children: [new Paragraph({ children: [new TextRun({ text: k, bold: true, font: FONT, size: 20 })] })] }),
  new TableCell({ borders, width: { size: 6760, type: WidthType.DXA }, margins: { top: 80, bottom: 80, left: 120, right: 120 }, children: [new Paragraph({ children: runs(v, { size: 20 }) })] })] })) }));
body.push(p(R.intro, { spacing: { before: 240, after: 120 } }), h('What is needed', 30));
R.steps.forEach((s, i) => {
  body.push(h(`${i + 1}. ${s.heading}`, 24, 80));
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
body.push(h('What it enables', 30), p(R.enables), h('What the relay will reach', 30), p(R.reaches),
  h('How to verify it worked', 30),
  p([...runs('Open '), link(versionUrl, versionUrl), ...runs(`. It should begin with **${P.fingerprint.slice(0, 8)}**. The full value:`)]),
  ...code(P.fingerprint));
if (R.verifyAfter) body.push(p(R.verifyAfter));
body.push(h('If something goes wrong', 30),
  p([...runs(`Put back the previous version (request ${B.request}): replace index.mjs with `), link(`index.mjs at commit ${B.commit}`, fileUrl(B.sha)),
    ...runs(` in the same way, press Deploy${R.rollbackAlso ? ', ' + R.rollbackAlso : ''}. The check address will then begin with **${B.fingerprint.slice(0, 8)}**.${R.rollbackAfter ? ' ' + R.rollbackAfter : ''}`)]),
  h('Summary of what we need back', 30),
  table(['#', 'Request', 'What we need returned'], [['1', R.summary, `Confirmation once it's deployed (the check address beginning with ${P.fingerprint.slice(0, 8)})${R.returnAlso ? ', ' + R.returnAlso : ''}`]]),
  p('Happy to walk through it on a call.', { spacing: { before: 200 } }));

const doc = new Document({ creator: R.requestedBy, title: `IT Request: Update the Save Relay (Request ${R.request})`,
  styles: { default: { document: { run: { font: FONT, size: 21 } } } }, numbering: { config: numbering },
  sections: [{ properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } }, children: body }] });
writeFileSync(out, await Packer.toBuffer(doc));
console.log(`Request ${R.request}: ${P.commit} (${P.fingerprint.slice(0, 8)}), rollback ${B.commit} (${B.fingerprint.slice(0, 8)}) -> ${out}`);

/* A push private key with a leading zero byte comes out shorter than 32 bytes; the relay pads it back (Dec 13, 2026).
 * Run: node test-vapid-short.mjs */
import { createECDH } from 'node:crypto';
Object.assign(process.env, { GITHUB_TOKEN: 'ghp_test', AUTH_SECRET: 'vapid-test', PROJECTS_REPO: 'Org/Config' });
globalThis.fetch = async () => ({ status: 404, ok: false, headers: { get: () => null }, json: async () => ({}), text: async () => '' });
const { mm14vapid } = await import('./index.mjs');
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL: ' + m); } };
let k; do { k = createECDH('prime256v1'); k.generateKeys(); } while (k.getPrivateKey().length === 32);
process.env.MYMISMO_VAPID_PUBLIC = b64u(k.getPublicKey()); process.env.MYMISMO_VAPID_PRIVATE = b64u(k.getPrivateKey());
ok(!!mm14vapid(), 'a ' + k.getPrivateKey().length + '-byte private key is accepted');
const full = createECDH('prime256v1'); do { full.generateKeys(); } while (full.getPrivateKey().length !== 32);
process.env.MYMISMO_VAPID_PUBLIC = b64u(full.getPublicKey()); process.env.MYMISMO_VAPID_PRIVATE = b64u(full.getPrivateKey());
ok(!!mm14vapid(), 'a 32-byte private key is accepted');
process.env.MYMISMO_VAPID_PRIVATE = 'short';
ok(!mm14vapid(), 'a cut-short key is still refused');
process.env.MYMISMO_VAPID_PRIVATE = '';
ok(!mm14vapid(), 'no key is refused');
console.log(`test-vapid-short: ${pass} passed, ${fail} failed`); if (fail) process.exit(1);

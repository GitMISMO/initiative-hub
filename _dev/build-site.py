#!/usr/bin/env python3
"""Builds what GitHub Pages publishes for the Initiative Hub (CN-008: a test copy and a one-step publish).

    python3 _dev/build-site.py <live checkout> <test checkout> <out folder>

The live Hub comes from main, at resources.mismo.org/initiative-hub/; the test copy comes from the test branch, at
resources.mismo.org/initiative-hub/test/. Each tree is copied without notes, tools or hidden files (.git, .github,
_dev, anything starting with _ or ., and *.md, which GitHub's old build used to publish as pages). Every page of the
test copy gets, before anything else runs, a guard that refuses any save to the relay (reading and signing in still
work) and a yellow bar saying it is the test copy; search engines are told not to list it.
"""
import os, re, shutil, sys

SKIP_DIRS = {'.git', '.github', '_dev', 'node_modules'}
GUARD = ('<meta name="robots" content="noindex">\n<script>/* The test copy (CN-008): nothing is saved. Any write to the save relay is refused here, '
         'before it leaves the browser; reading and signing in still work. */\nwindow.MISMO_TEST_COPY = true;\n(function () { var f = window.fetch;'
         ' window.fetch = function (u, o) { var m = String((o && o.method) || (u && u.method) || "GET").toUpperCase(), s = String((u && u.url) || u);'
         ' if (m !== "GET" && m !== "HEAD" && /lambda-url/.test(s) && !/\\/auth\\//.test(s)) return Promise.resolve(new Response(JSON.stringify({ error: "TEST_COPY",'
         ' message: "This is the test copy: nothing is saved here." }), { status: 403, headers: { "Content-Type": "application/json" } }));'
         ' return f.apply(this, arguments); }; })();</script>\n')
BAR = ('<div role="status" style="display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:9px 22px;background:#fff4d6;color:#5c4a12;'
       'border-bottom:1px solid #f0dca0;font:500 13.5px \'IBM Plex Sans\',-apple-system,\'Segoe UI\',sans-serif;position:relative;z-index:100">'
       '<b>Test copy.</b><span>Nothing you do here is saved. Each change is checked here before it goes live.</span>'
       '<a href="/initiative-hub/" style="margin-left:auto;color:#5c4a12;font-weight:600">Open the Live Hub</a></div>\n')

def copy_tree(src, dst):
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(('_', '.'))]
        rel = os.path.relpath(root, src)
        for name in files:
            if name.startswith(('_', '.')) or name.endswith('.md'):
                continue
            out = os.path.join(dst, rel, name)
            os.makedirs(os.path.dirname(out), exist_ok=True)
            shutil.copy2(os.path.join(root, name), out)

def mark_test(folder):
    n = 0
    for root, _, files in os.walk(folder):
        for name in files:
            if not name.endswith('.html'):
                continue
            p = os.path.join(root, name)
            s = open(p, encoding='utf-8').read()
            m = re.search(r'<meta charset[^>]*>', s, re.I)
            if not m:
                raise SystemExit(f'{p}: no <meta charset>, so the test-copy guard has nowhere to go first')
            s = s[:m.end()] + '\n' + GUARD + s[m.end():]
            b = re.search(r'<body[^>]*>', s, re.I)
            if b:
                s = s[:b.end()] + '\n' + BAR + s[b.end():]
            open(p, 'w', encoding='utf-8').write(s)
            n += 1
    return n

if __name__ == '__main__':
    live, test, out = sys.argv[1:4]
    if os.path.exists(out):
        shutil.rmtree(out)
    copy_tree(live, out)
    if os.path.isdir(test):
        copy_tree(test, os.path.join(out, 'test'))
        print('test copy pages marked:', mark_test(os.path.join(out, 'test')))
    print('published files:', sum(len(f) for _, _, f in os.walk(out)))

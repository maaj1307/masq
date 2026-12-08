#!/usr/bin/env node
// Pre-build gate (also runs in CI). Fails the build if:
//  - any vendored file or model doesn't match its pinned SHA-256
//  - any lens file fails strict schema validation
//  - a security-critical setting regressed (sandbox, isolation, CSP, fuses...)
//  - app code contains eval-like constructs or remote URLs

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
let failures = 0;
const ok = (msg) => console.log(`  ✓ ${msg}`);
const bad = (msg) => {
  failures++;
  console.error(`  ✗ ${msg}`);
};
const expect = (cond, msg) => (cond ? ok(msg) : bad(msg));

console.log('Integrity');
try {
  execFileSync(process.execPath, [join(root, 'scripts', 'vendor.mjs')], { stdio: 'pipe' });
  ok('vendored runtime files and models match vendor.lock.json');
} catch (err) {
  bad(`vendor integrity check failed:\n${err.stdout || ''}${err.stderr || ''}`);
}

console.log('Lenses');
{
  // The schema module imports three.js parts; a minimal DOM stub is enough to load it.
  globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
  const { validateLens } = await import(pathToFileURL(join(root, 'src/renderer/engine/lens-schema.js')));
  const dir = join(root, 'src/renderer/lenses');
  const index = JSON.parse(read('src/renderer/lenses/index.json'));
  for (const id of index) {
    try {
      const lens = validateLens(JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')));
      if (lens.id !== id) throw new Error('id does not match file name');
      ok(`${id}`);
    } catch (err) {
      bad(`${id}: ${err.message}`);
    }
  }
  const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json').map((f) => f.slice(0, -5));
  const orphans = files.filter((f) => !index.includes(f));
  expect(orphans.length === 0, `every lens file is listed in index.json${orphans.length ? ` (missing: ${orphans})` : ''}`);
}

console.log('Electron hardening');
{
  const main = read('src/main/main.js');
  expect(/sandbox:\s*true/.test(main), 'renderer sandbox enabled');
  expect(/contextIsolation:\s*true/.test(main), 'context isolation enabled');
  expect(/nodeIntegration:\s*false/.test(main), 'Node integration disabled');
  expect(/webSecurity:\s*true/.test(main), 'web security enabled');
  expect(main.includes('app.enableSandbox()'), 'sandbox enforced for every renderer');
  expect(main.includes("setWindowOpenHandler(() => ({ action: 'deny' }))"), 'new windows blocked');
  expect(main.includes("'will-navigate'"), 'navigation locked to the app');
  expect(main.includes('setPermissionRequestHandler'), 'permission requests filtered');
  expect(main.includes('onBeforeRequest'), 'network requests blocked (offline by design)');
  expect(/devTools:\s*!app\.isPackaged/.test(main), 'DevTools disabled in packaged builds');
  expect(!/shell\.openExternal\((?!url\))/.test(main), 'openExternal only used with allow-listed URLs');

  const builder = read('electron-builder.yml');
  for (const fuse of ['runAsNode: false', 'enableNodeOptionsEnvironmentVariable: false', 'enableNodeCliInspectArguments: false', 'enableEmbeddedAsarIntegrityValidation: true', 'onlyLoadAppFromAsar: true']) {
    expect(builder.includes(fuse), `fuse ${fuse}`);
  }
  expect(builder.includes('!src/renderer/test'), 'local test assets excluded from the package');

  const html = read('src/renderer/index.html');
  const csp = (html.match(/Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  expect(csp.includes("default-src 'none'"), "CSP default-src 'none'");
  expect(!/'unsafe-inline'|'unsafe-eval'/.test(csp), 'CSP has no unsafe-inline / unsafe-eval');
  expect(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), 'no inline <script> blocks');
  expect(read('src/main/protocol.js').includes("default-src 'none'"), 'CSP also sent as an HTTP header');
}

console.log('Source scan');
{
  const walk = (d) =>
    readdirSync(d).flatMap((f) => {
      const p = join(d, f);
      if (statSync(p).isDirectory()) return f === 'vendor' || f === 'test' ? [] : walk(p);
      return p.endsWith('.js') || p.endsWith('.mjs') || p.endsWith('.html') ? [p] : [];
    });
  const files = walk(join(root, 'src'));
  for (const f of files) {
    // The dev-only `--test-security` probe deliberately tries a remote fetch to
    // prove it gets blocked; it is exempted line-by-line with an explicit marker.
    const code = readFileSync(f, 'utf8')
      .split('\n')
      .filter((l) => !l.includes('check:allow-remote-probe'))
      .join('\n')
      .replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const rel = relative(root, f);
    if (/\beval\s*\(|new\s+Function\s*\(/.test(code)) bad(`${rel}: eval-like construct`);
    if (/fetch\(\s*['"`]https?:/.test(code)) bad(`${rel}: fetches a remote URL`);
    if (/<script[^>]+src=["']https?:/.test(code)) bad(`${rel}: loads a remote script`);
  }
  ok(`${files.length} app files scanned`);
}

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll checks passed.');

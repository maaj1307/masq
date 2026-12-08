#!/usr/bin/env node
// Copies the exact runtime files Masq needs out of node_modules into
// src/renderer/vendor, and verifies every bundled file against pinned SHA-256
// hashes. The app never loads code or models from the internet at runtime.
//
// Usage: node scripts/vendor.mjs            (copy + verify)
//        node scripts/vendor.mjs --update   (re-pin hashes after a deliberate upgrade)

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const out = join(root, 'src', 'renderer', 'vendor');
const lockPath = join(root, 'vendor.lock.json');
const update = process.argv.includes('--update');

const copies = [
  // three.js core + the few add-ons we use
  ['three/build/three.module.js', 'three/three.module.js'],
  ['three/build/three.core.js', 'three/three.core.js'],
  ['three/examples/jsm/environments/RoomEnvironment.js', 'three/addons/RoomEnvironment.js'],
  ['three/examples/jsm/utils/BufferGeometryUtils.js', 'three/addons/BufferGeometryUtils.js'],
  ['three/LICENSE', 'three/LICENSE'],
  // MediaPipe Tasks Vision (Apache-2.0)
  ['@mediapipe/tasks-vision/vision_bundle.mjs', 'mediapipe/vision_bundle.mjs'],
  ['@mediapipe/tasks-vision/wasm/vision_wasm_internal.js', 'mediapipe/wasm/vision_wasm_internal.js'],
  ['@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm', 'mediapipe/wasm/vision_wasm_internal.wasm'],
  ['@mediapipe/tasks-vision/LICENSE', 'mediapipe/LICENSE'],
  // Fonts (SIL Open Font License)
  ['@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'fonts/inter-latin-wght-normal.woff2'],
  ['@fontsource-variable/inter/LICENSE', 'fonts/LICENSE-inter.txt'],
  ['@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2', 'fonts/instrument-serif-latin-400-normal.woff2'],
  ['@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2', 'fonts/instrument-serif-latin-400-italic.woff2'],
  ['@fontsource/instrument-serif/LICENSE', 'fonts/LICENSE-instrument-serif.txt'],
];

// Bundled model files live in the repo (assets/models) and are served from there.
const models = ['assets/models/face_landmarker.task', 'assets/models/selfie_segmenter.tflite'];

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

rmSync(out, { recursive: true, force: true });
for (const [from, to] of copies) {
  const src = join(nm, from);
  if (!existsSync(src)) {
    console.error(`Missing ${from}. Run "npm ci" first.`);
    process.exit(1);
  }
  const dst = join(out, to);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst);
}

// three add-ons import the bare specifier "three"; point them at our local copy
// instead of using an inline import map (keeps the CSP free of inline scripts).
for (const addon of ['RoomEnvironment.js', 'BufferGeometryUtils.js']) {
  const file = join(out, 'three', 'addons', addon);
  const code = readFileSync(file, 'utf8').replace(/from\s+'three'/g, "from '../three.module.js'");
  writeFileSync(file, code);
}

const hashes = {};
for (const [, to] of copies) hashes[`src/renderer/vendor/${to}`] = sha256(join(out, to));
for (const m of models) hashes[m] = sha256(join(root, m));

if (update || !existsSync(lockPath)) {
  writeFileSync(lockPath, JSON.stringify(hashes, null, 2) + '\n');
  console.log(`Pinned ${Object.keys(hashes).length} file hashes in ${relative(root, lockPath)}`);
} else {
  const pinned = JSON.parse(readFileSync(lockPath, 'utf8'));
  const bad = Object.keys({ ...pinned, ...hashes }).filter((k) => pinned[k] !== hashes[k]);
  if (bad.length) {
    console.error('Integrity check FAILED for:\n  ' + bad.join('\n  '));
    console.error('If you upgraded a dependency on purpose, re-run with --update and review the diff.');
    process.exit(1);
  }
  console.log(`Vendored and verified ${Object.keys(hashes).length} files.`);
}

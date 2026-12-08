'use strict';

/**
 * Serves the app over a private, sandboxed scheme (masq://app/...) instead of
 * file://. Only files inside two allow-listed folders can ever be returned,
 * so a compromised renderer cannot read arbitrary files from disk.
 */

const { protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

const SCHEME = 'masq';
const HOST = 'app';
const ORIGIN = `${SCHEME}://${HOST}`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.task': 'application/octet-stream',
  '.tflite': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

// No inline scripts, no remote origins, no eval. 'wasm-unsafe-eval' is the
// narrow permission WebAssembly compilation needs (it does not allow JS eval).
const CSP = [
  "default-src 'none'",
  `script-src 'self' 'wasm-unsafe-eval'`,
  `style-src 'self'`,
  `img-src 'self' blob: data:`,
  `font-src 'self'`,
  `media-src 'self' blob: mediastream:`,
  `connect-src 'self'`,
  `worker-src 'self' blob:`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function registerSchemePrivileges() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
    },
  ]);
}

function createHandler(appRoot) {
  const mounts = [
    { prefix: '/models/', dir: path.join(appRoot, 'assets', 'models') },
    { prefix: '/', dir: path.join(appRoot, 'src', 'renderer') },
  ];

  return async (request) => {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    if (url.host !== HOST || request.method !== 'GET') {
      return new Response('Not found', { status: 404 });
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    if (pathname === '/') pathname = '/index.html';
    if (pathname.includes('\0') || pathname.includes('\\')) {
      return new Response('Bad request', { status: 400 });
    }

    const mount = mounts.find((m) => pathname.startsWith(m.prefix));
    const rel = pathname.slice(mount.prefix.length);
    const file = path.resolve(mount.dir, rel);
    // Path traversal guard: the resolved file must stay inside its mount.
    if (!file.startsWith(mount.dir + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }

    // Build metadata is never content.
    if (path.basename(file).toLowerCase() === 'package.json') {
      return new Response('Not found', { status: 404 });
    }

    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext];
    if (!type) return new Response('Not found', { status: 404 });

    try {
      const stat = await fs.stat(file);
      if (!stat.isFile()) return new Response('Not found', { status: 404 });
      const body = await fs.readFile(file);
      const headers = {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-store',
      };
      if (ext === '.html') {
        headers['Content-Security-Policy'] = CSP;
        headers['Referrer-Policy'] = 'no-referrer';
        headers['Permissions-Policy'] = 'camera=(self), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=()';
      }
      return new Response(body, { status: 200, headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  };
}

function registerProtocol(ses, appRoot) {
  ses.protocol.handle(SCHEME, createHandler(appRoot));
}

module.exports = { SCHEME, ORIGIN, CSP, registerSchemePrivileges, registerProtocol };

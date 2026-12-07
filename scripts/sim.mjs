#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// npm run sim  →  the app with a simulated Meshtastic node at http://localhost:8080
// Use it to work on the screens without a radio. Chrome or Edge on a computer is fine.
// Options: --port 8080, --build-only (write .sim/ and exit).
// Add ?traffic=3000 to the address for more simulated traffic, ?traffic=0 for none.

import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from './gen-schema.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, '.sim');
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]) || 8080;

generate();
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
await build({
  entryPoints: [join(ROOT, 'test', 'sim-entry.mjs')],
  bundle: true,
  format: 'esm',
  target: ['chrome100'],
  outfile: join(OUT, 'app.js'),
  define: { __APP_VERSION__: '"sim"', __BUILD_TIME__: JSON.stringify(new Date().toISOString()), __NATIVE__: 'false' },
});
await build({ entryPoints: [join(ROOT, 'src', 'styles.css')], bundle: true, outfile: join(OUT, 'app.css'), target: ['chrome111'] });
writeFileSync(join(OUT, 'index.html'), readFileSync(join(ROOT, 'src', 'index.html'), 'utf8').replaceAll('%BUILD_ID%', 'sim'));
for (const f of ['manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) {
  writeFileSync(join(OUT, f), readFileSync(join(ROOT, 'src', 'pwa', f)));
}
writeFileSync(join(OUT, 'sw.js'), '// Simulator: no offline cache.\n');
console.log(`simulator built in ${OUT}`);

if (!args.includes('--build-only')) {
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
    const file = join(OUT, path || 'index.html');
    if (!file.startsWith(OUT) || !existsSync(file)) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  }).listen(port, '127.0.0.1', () => console.log(`open http://localhost:${port}`));
}

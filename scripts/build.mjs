#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// The one build command:  npm run build
//   1. regenerate src/meshtastic/schema.gen.js from the pinned Meshtastic .proto files
//   2. bundle and minify the app with esbuild
//   3. stamp the version and a content hash into the page and the service worker
//   4. write dist/ (the folder to deploy) and release/mesh-messenger-<version>-web.zip
// With --android it writes dist-android/ instead: the same app with Android's Bluetooth,
// notifications and background service, for `npx cap sync android` (npm run android).
// Set SOURCE_DATE_EPOCH (seconds) for a reproducible build timestamp.

import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { generate } from './gen-schema.mjs';
import { zip } from './zip.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ANDROID = process.argv.includes('--android');
const SRC = join(ROOT, 'src');
const DIST = join(ROOT, ANDROID ? 'dist-android' : 'dist');
const RELEASE = join(ROOT, 'release');
const BUDGET_GZIP = (ANDROID ? 110 : 80) * 1024; // warn if the app script grows past this, compressed

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const epoch = process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : Date.now();
const builtAt = new Date(epoch).toISOString().replace(/\.\d+Z$/, 'Z');

const schema = generate();
console.log(`schema   ${schema.messages} messages, ${schema.enums} enums from Meshtastic protobufs ${schema.tag}`);

const js = await build({
  entryPoints: [join(SRC, 'main.js')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['chrome100'],
  write: false,
  legalComments: 'none',
  define: { __APP_VERSION__: JSON.stringify(version), __BUILD_TIME__: JSON.stringify(builtAt), __NATIVE__: ANDROID ? 'true' : 'false' },
  banner: { js: `/*! Mesh Messenger ${version} | GPL-3.0-only | includes Meshtastic protobuf definitions ${schema.tag} (GPL-3.0-only) */` },
});
const css = await build({
  entryPoints: [join(SRC, 'styles.css')],
  bundle: true,
  minify: true,
  target: ['chrome111'],
  write: false,
});
const appJs = js.outputFiles[0].contents;
const appCss = css.outputFiles[0].contents;
const indexTemplate = readFileSync(join(SRC, 'index.html'), 'utf8');
const swTemplate = readFileSync(join(SRC, 'pwa', 'sw.js'), 'utf8');
const hash = createHash('sha256').update(appJs).update(appCss).update(indexTemplate).update(swTemplate).digest('hex').slice(0, 10);
const buildId = `${version}-${hash}`;

const ICONS = ['icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
const SHELL = ['./', 'index.html', 'app.js', 'app.css', 'manifest.webmanifest', ...ICONS];

const HEADERS = `/*
  Content-Security-Policy: default-src 'self'; img-src 'self' data: blob: https://tile.openstreetmap.org; style-src 'self'; script-src 'self'; connect-src 'self' https://tile.openstreetmap.org; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: bluetooth=(self), camera=(), microphone=()
/
  Cache-Control: no-cache
/index.html
  Cache-Control: no-cache
/sw.js
  Cache-Control: no-cache
/version.json
  Cache-Control: no-cache
`;

const versionJson = `${JSON.stringify({ version, build: buildId, builtAt, protobufs: schema.tag, platform: ANDROID ? 'android' : 'web' }, null, 2)}\n`;
// The Android app carries its files inside it: no service worker, web manifest or host headers.
const files = ANDROID
  ? new Map([
    ['index.html', indexTemplate.replaceAll('%BUILD_ID%', buildId).replace('<link rel="manifest" href="manifest.webmanifest">\n', '')],
    ['app.js', appJs],
    ['app.css', appCss],
    ['version.json', versionJson],
    ['icon.svg', readFileSync(join(SRC, 'pwa', 'icon.svg'))],
  ])
  : new Map([
    ['index.html', indexTemplate.replaceAll('%BUILD_ID%', buildId)],
    ['app.js', appJs],
    ['app.css', appCss],
    ['sw.js', swTemplate.replaceAll('%BUILD_ID%', buildId).replace('%ASSETS%', JSON.stringify(SHELL))],
    ['manifest.webmanifest', readFileSync(join(SRC, 'pwa', 'manifest.webmanifest'))],
    ['version.json', versionJson],
    ['_headers', HEADERS],
    ...ICONS.map((f) => [f, readFileSync(join(SRC, 'pwa', f))]),
  ]);

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
let total = 0;
let totalGz = 0;
for (const [name, content] of files) {
  const data = typeof content === 'string' ? Buffer.from(content) : Buffer.from(content);
  writeFileSync(join(DIST, name), data);
  const gz = gzipSync(data).length;
  total += data.length;
  totalGz += gz;
  console.log(`${name.padEnd(24)} ${String(data.length).padStart(7)} B  ${String(gz).padStart(6)} B gzip`);
}
console.log(`${'total'.padEnd(24)} ${String(total).padStart(7)} B  ${String(totalGz).padStart(6)} B gzip`);

const jsGz = gzipSync(appJs).length;
if (jsGz > BUDGET_GZIP) console.warn(`WARNING: app.js is ${jsGz} B gzipped, over the ${BUDGET_GZIP} B budget`);

if (ANDROID) {
  // The app's web view adds "MeshMessenger/<version>" to its user agent (shown in the log's
  // header). Kept in step with package.json here, before `cap sync` copies the config.
  const capPath = join(ROOT, 'capacitor.config.json');
  const capText = readFileSync(capPath, 'utf8');
  const cap = JSON.parse(capText);
  const ua = `MeshMessenger/${version}`;
  if (cap.android?.appendUserAgent !== ua) {
    cap.android = { ...cap.android, appendUserAgent: ua };
    writeFileSync(capPath, `${JSON.stringify(cap, null, 2)}\n`);
    console.log(`config   capacitor.config.json: appendUserAgent ${ua}`);
  }
  console.log(`\nbuild    ${buildId} (${builtAt}) for Android`);
  console.log('next     npx cap sync android, then build the app in android/ (GitHub does this on every release)');
  process.exit(0);
}
mkdirSync(RELEASE, { recursive: true });
const zipName = `mesh-messenger-${version}-web.zip`;
const zipped = zip([...files].map(([name, content]) => ({ name, data: Buffer.from(content) })), new Date(epoch));
writeFileSync(join(RELEASE, zipName), zipped);
console.log(`\nbuild    ${buildId} (${builtAt})`);
console.log(`deploy   dist/  or  release/${zipName} (${zipped.length} B)`);

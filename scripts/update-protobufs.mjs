#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// Move to a newer Meshtastic protocol release:   npm run update-protobufs -- v2.7.27
//   1. downloads that tag of github.com/meshtastic/protobufs with git
//   2. replaces vendor/meshtastic-protobufs and the tag in meshtastic.json
//   3. regenerates src/meshtastic/schema.gen.js
//   4. lists the messages, fields and enum values that changed
// Then run `npm test` and `npm run build`. Needs git and network access.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, readdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generate } from './gen-schema.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VENDOR = join(ROOT, 'vendor', 'meshtastic-protobufs');
const CONFIG = join(ROOT, 'meshtastic.json');
const SCHEMA = join(ROOT, 'src', 'meshtastic', 'schema.gen.js');

const tag = process.argv[2];
if (!tag || !/^v\d+\.\d+\.\d+/.test(tag)) {
  console.error('Usage: npm run update-protobufs -- v2.7.27');
  process.exit(1);
}

const loadSchema = async () => import(`${pathToFileURL(SCHEMA).href}?t=${Date.now()}`);
const before = await loadSchema();
const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));

const tmp = mkdtempSync(join(tmpdir(), 'meshtastic-protobufs-'));
try {
  execFileSync('git', ['clone', '--quiet', '--depth', '1', '--branch', tag, cfg.protobufs.repo, tmp], { stdio: 'inherit' });
  const commit = execFileSync('git', ['-C', tmp, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  rmSync(VENDOR, { recursive: true, force: true });
  mkdirSync(join(VENDOR, 'meshtastic'), { recursive: true });
  for (const f of readdirSync(join(tmp, 'meshtastic'))) {
    if (f.endsWith('.proto') || f.endsWith('.options')) copyFileSync(join(tmp, 'meshtastic', f), join(VENDOR, 'meshtastic', f));
  }
  for (const f of ['LICENSE', 'nanopb.proto']) copyFileSync(join(tmp, f), join(VENDOR, f));
  writeFileSync(join(VENDOR, 'COMMIT'), `${commit}\n`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const oldTag = cfg.protobufs.tag;
cfg.protobufs.tag = tag;
writeFileSync(CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
generate();
const after = await loadSchema();

const changes = [];
for (const [name, fields] of Object.entries(after.MESSAGES)) {
  const old = before.MESSAGES[name];
  if (!old) { changes.push(`+ message ${name}`); continue; }
  const oldNums = new Map(old.map((f) => [f[0], f]));
  for (const f of fields) {
    const o = oldNums.get(f[0]);
    if (!o) changes.push(`+ ${name}.${f[1]} = ${f[0]} (${f[2]}${f[3] ? ` ${f[3]}` : ''})`);
    else if (JSON.stringify(o) !== JSON.stringify(f)) changes.push(`~ ${name}.${f[1]} = ${f[0]} changed: ${JSON.stringify(o)} → ${JSON.stringify(f)}`);
  }
  for (const o of old) if (!fields.some((f) => f[0] === o[0])) changes.push(`- ${name}.${o[1]} = ${o[0]}`);
}
for (const name of Object.keys(before.MESSAGES)) if (!after.MESSAGES[name]) changes.push(`- message ${name}`);
for (const [name, values] of Object.entries(after.ENUMS)) {
  const old = before.ENUMS[name] || {};
  for (const [num, label] of Object.entries(values)) if (!(num in old)) changes.push(`+ ${name}.${label} = ${num}`);
}

console.log(`\nMeshtastic protobufs ${oldTag} → ${tag}: ${changes.length} change(s)`);
for (const c of changes) console.log(`  ${c}`);
console.log('\nNext: npm test, then npm run build. Check any "~" or "-" lines above by hand.');

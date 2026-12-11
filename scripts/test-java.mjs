// SPDX-License-Identifier: GPL-3.0-only
// Runs the radio service's plain-Java tests (wire format, Meshtastic messages, alert rules,
// packet journal, the service's log file, words for why the app ended) on any JDK, without
// Android or Gradle: npm run test:java
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const src = 'android/app/src/main/java/org/meshmessenger/app/radio';
const files = ['Wire', 'Mesh', 'Rules', 'Journal', 'RadioLog', 'ExitText'].map((n) => join(src, `${n}.java`));
const out = mkdtempSync(join(tmpdir(), 'mm-java-'));
try {
  execFileSync('javac', ['-Xlint:all', '-Werror', '-d', out, ...files, 'android/app/src/test/java/org/meshmessenger/app/radio/RadioCoreTest.java'], { stdio: 'inherit' });
  execFileSync('java', ['-cp', out, 'org.meshmessenger.app.radio.RadioCoreTest'], { stdio: 'inherit' });
} finally {
  rmSync(out, { recursive: true, force: true });
}

// SPDX-License-Identifier: GPL-3.0-only
// The log as text (Copy log, Share log): dated where the day changes, the previous session's
// saved log in the same form, and the dates in "saved by the radio service" notes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Log, logText } from '../src/core/log.js';
import { savedAtText } from '../src/meshtastic/adapter.js';
import { previousLogText } from '../src/ui/diag.js';

const DAY = 86400000;

test('log text marks each new day, so a log that spans days reads right', () => {
  const log = new Log();
  const now = new Date(2026, 11, 10, 17, 24).getTime();
  log.info('event', 'yesterday');
  log.info('rx', 'today one');
  log.warn('event', 'today two');
  log.entries[0].t = now - DAY;
  log.entries[1].t = now;
  log.entries[2].t = now + 1000;
  const lines = log.toText(['Header']).split('\n');
  assert.equal(lines[0], 'Header');
  assert.equal(lines[1], '');
  assert.equal(lines[2], `--- ${new Date(now - DAY).toDateString()} ---`);
  assert.match(lines[3], /^\d\d:\d\d:\d\d\.\d{3} INFO  event yesterday$/);
  assert.equal(lines[4], `--- ${new Date(now).toDateString()} ---`);
  assert.match(lines[5], /INFO  rx    today one$/);
  assert.match(lines[6], /WARN  event today two$/);
  assert.equal(lines.length, 7, 'one date line per day');
});

test("the previous session's saved log becomes the same text, with its own header", () => {
  const t = new Date(2026, 11, 9, 14, 59, 56).getTime();
  const json = JSON.stringify({
    app: '0.4.0', built: '2026-12-08T04:03:19Z', protobufs: 'v2.7.26', userAgent: 'UA', exportedAt: new Date(t).toISOString(),
    summary: { hardware: 'TRACKER_T1000_E', firmware: '2.7.26', region: 'US', preset: 'LongFast', role: 'Client', pairing: 'FIXED_PIN' },
    entries: [{ id: 1, t, level: 'info', kind: 'rx', text: 'TELEMETRY_APP from !ab12a3da' }],
  });
  const text = previousLogText(json);
  assert.match(text, /^Mesh Messenger 0\.4\.0 \(built 2026-12-08T04:03:19Z\), Meshtastic protobufs v2\.7\.26 · previous session\n/);
  assert.match(text, /Node: TRACKER_T1000_E, firmware 2\.7\.26/);
  assert.ok(text.includes(`--- ${new Date(t).toDateString()} ---`));
  assert.match(text, /14:59:56\.000 INFO  rx    TELEMETRY_APP from !ab12a3da$/);
  assert.throws(() => previousLogText('not json'));
});

test('"saved by the radio service" names the day when it was not today', () => {
  const now = new Date(2026, 11, 10, 17, 23).getTime();
  const sameDay = new Date(2026, 11, 10, 13, 56, 39).getTime();
  const dayBefore = new Date(2026, 11, 9, 14, 59, 56).getTime();
  assert.equal(savedAtText(sameDay, now), `at ${new Date(sameDay).toLocaleTimeString()}`);
  const s = savedAtText(dayBefore, now);
  assert.ok(s.startsWith('on ') && s.endsWith(` at ${new Date(dayBefore).toLocaleTimeString()}`), s);
  assert.ok(s.includes('9'), 'the date is in it');
});

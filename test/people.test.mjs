// SPDX-License-Identifier: GPL-3.0-only
// Saved contacts, nicknames, positions and sightings kept on the phone; node kinds; map maths.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PeopleStore } from '../src/core/people.js';
import { kindOf, roleText } from '../src/core/kinds.js';
import { project, unproject, distance, direction, precisionMetres, fromPosition, fitZoom, metresPerPixel } from '../src/lib/geo.js';

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

test('relays and devices are told apart from people', () => {
  assert.equal(kindOf('CLIENT').kind, 'person');
  assert.equal(kindOf('CLIENT_MUTE').kind, 'person');
  assert.equal(kindOf('CLIENT_BASE').kind, 'person');
  assert.equal(kindOf('ROUTER').kind, 'relay');
  assert.equal(kindOf('ROUTER_LATE').tag, 'Relay');
  assert.equal(kindOf('REPEATER').icon, 'tower');
  assert.equal(kindOf('TRACKER').tag, 'Tracker');
  assert.equal(kindOf('SENSOR').tag, 'Sensor');
  assert.equal(kindOf('CLIENT', true).kind, 'device', 'a node that takes no messages is not shown as a person');
  assert.equal(kindOf('').kind, 'person', 'unknown role: assume a person');
  assert.equal(roleText('ROUTER_LATE'), 'Router (late)');
  assert.equal(roleText('SOME_NEW_ROLE'), 'Some new role');
});

test('nicknames and saved contacts are kept per radio', () => {
  const st = memoryStorage();
  const a = new PeopleStore(st);
  a.open('!9e2a4c11');
  assert.equal(a.setNick(5, '  Dad   on the   ridge  '), 'Dad on the ridge');
  a.setSaved(5, true);
  assert.deepEqual(a.pendingFavs(), [{ num: 5, fav: true }]);
  a.favSynced(5);
  assert.deepEqual(a.pendingFavs(), []);
  assert.equal(a.setNick(6, 'x'.repeat(80)).length, 40);
  a.saveNow();
  const b = new PeopleStore(st);
  b.open('!9e2a4c11');
  assert.equal(b.nick(5), 'Dad on the ridge');
  assert.equal(b.isSaved(5), true);
  b.open('!00000001');
  assert.equal(b.nick(5), '', 'another radio has its own contacts');
  b.setSaved(7, false);
  assert.deepEqual(b.pendingFavs(), [{ num: 7, fav: false }]);
  assert.equal(b.adoptFavourite(9), true, 'a favourite on the radio becomes a saved contact');
  assert.equal(b.adoptFavourite(9), false);
});

test('positions keep the newest; sightings are spaced out and capped', () => {
  const s = new PeopleStore(memoryStorage());
  s.open('!9e2a4c11');
  assert.equal(s.notePosition(3, { lat: 44.08, lon: -103.23, t: 1000, bits: 16 }), true);
  assert.equal(s.notePosition(3, { lat: 44.0, lon: -103.0, t: 900, bits: 32 }), false, 'an older position is ignored');
  assert.equal(s.get(3).pos.bits, 16);
  const t0 = 1_800_000_000_000;
  assert.equal(s.noteHeard(3, { lat: 44.08, lon: -103.23, t: t0, snr: -10, hops: 1 }), true);
  assert.equal(s.noteHeard(3, { lat: 44.0801, lon: -103.2301, t: t0 + 60_000, snr: -4 }), false, 'same place a minute later');
  assert.equal(s.get(3).heard.length, 1);
  assert.equal(s.get(3).heard[0].snr, -4, 'keeps the best signal heard there');
  assert.equal(s.noteHeard(3, { lat: 44.2, lon: -103.23, t: t0 + 120_000 }), true, 'moved far enough');
  for (let i = 0; i < 30; i++) s.noteHeard(3, { lat: 44 + i, lon: -103, t: t0 + i * 3_600_000 });
  assert.equal(s.get(3).heard.length, 20);
  s.clearHeard();
  assert.equal(s.get(3).heard, undefined);
  assert.ok(s.get(3).pos, 'shared positions stay');
});

test('map maths', () => {
  const p = project(44.08, -103.23, 12);
  const back = unproject(p.x, p.y, 12);
  assert.ok(Math.abs(back.lat - 44.08) < 1e-9 && Math.abs(back.lon + 103.23) < 1e-9);
  assert.deepEqual(project(0, 0, 0), { x: 128, y: 128 });
  const rapid = { lat: 44.0805, lon: -103.231 };
  const custer = { lat: 43.7666, lon: -103.5988 };
  assert.ok(Math.abs(distance(rapid, custer) - 45_000) < 2_000, 'Rapid City to Custer is about 45 km');
  assert.equal(direction(rapid, custer), 'SW');
  assert.ok(Math.abs(precisionMetres(13) - 2918) < 2);
  assert.equal(precisionMetres(32), 0);
  assert.equal(precisionMetres(0), 0);
  assert.deepEqual(fromPosition({ latitude_i: 440805000, longitude_i: -1032310000, time: 5, precision_bits: 16 }), { lat: 44.0805, lon: -103.231, alt: undefined, t: 5, bits: 16 });
  assert.equal(fromPosition({ latitude_i: 0, longitude_i: 0 }), null, 'null island means no fix');
  const fit = fitZoom([rapid, custer], 360, 300);
  assert.ok(fit.zoom >= 8 && fit.zoom <= 10, `zoom ${fit.zoom}`);
  assert.ok(Math.abs(metresPerPixel(0, 0) - 156543) < 1);
});

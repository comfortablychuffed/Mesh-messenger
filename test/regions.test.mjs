// SPDX-License-Identifier: GPL-3.0-only
// The region facts the Radio tab shows: every firmware region accounted for, values sane.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ENUMS } from '../src/meshtastic/schema.gen.js';
import { REGIONS, NOT_IN_FIRMWARE, regionInfo, powerText } from '../src/meshtastic/regions.js';

test('every region code in the protobufs is either listed or deliberately left out', () => {
  const codes = Object.values(ENUMS['Config.LoRaConfig.RegionCode']).filter((c) => c !== 'UNSET');
  for (const c of codes) {
    const listed = !!REGIONS[c];
    const left = NOT_IN_FIRMWARE.includes(c);
    assert.ok(listed !== left, `${c} must be in exactly one of REGIONS or NOT_IN_FIRMWARE (src/meshtastic/regions.js)`);
  }
  for (const c of Object.keys(REGIONS)) assert.ok(codes.includes(c), `${c} is not a protobuf region code`);
  assert.equal(Object.keys(REGIONS).length, 26);
});

test('the firmware table values are sane', () => {
  for (const code of Object.keys(REGIONS)) {
    const r = regionInfo(code);
    assert.ok(r.start < r.end, `${code} range`);
    assert.ok(r.duty > 0 && r.duty <= 100, `${code} duty cycle`);
    assert.ok(r.power > 0 && r.power <= 36, `${code} power`);
  }
  assert.deepEqual(
    [regionInfo('US').band, regionInfo('EU_868').band, regionInfo('LORA_24').band],
    ['902–928 MHz', '869.4–869.65 MHz', '2400–2483.5 MHz'],
  );
  assert.equal(regionInfo('US').name, 'United States');
  assert.equal(regionInfo('EU_868').dutyText, 'May transmit 10% of each hour');
  assert.equal(regionInfo('US').dutyText, 'No airtime limit');
  assert.equal(regionInfo('EU_866'), null, 'a code this firmware lacks has no facts');
});

test('power reads in dBm and watts', () => {
  assert.equal(powerText(30), '30 dBm (1 W)');
  assert.equal(powerText(27), '27 dBm (500 mW)');
  assert.equal(powerText(36), '36 dBm (4 W)');
  assert.equal(powerText(13), '13 dBm (20 mW)');
});

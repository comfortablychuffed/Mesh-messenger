// SPDX-License-Identifier: GPL-3.0-only
//
// Region facts for display. Radio setup, the region included, happens in the Meshtastic app;
// this app only shows which region the radio uses and what that allows.
// Source: meshtastic/firmware v2.7.26, src/mesh/RadioInterface.cpp, regions[] (RDEF lines):
// frequency range, duty cycle (% of each hour) and power limit (dBm). When Meshtastic adds a
// region, add it here; the tests fail if a protobuf region code is in neither list.

export const FIRMWARE = '2.7.26';

// code: [name, start MHz, end MHz, duty cycle %, power limit dBm]
export const REGIONS = {
  US: ['United States', 902.0, 928.0, 100, 30],
  EU_433: ['Europe 433 MHz', 433.0, 434.0, 10, 10],
  EU_868: ['Europe 868 MHz', 869.4, 869.65, 10, 27],
  CN: ['China', 470.0, 510.0, 100, 19],
  JP: ['Japan', 920.5, 923.5, 100, 13],
  ANZ: ['Australia and New Zealand', 915.0, 928.0, 100, 30],
  ANZ_433: ['Australia and New Zealand 433 MHz', 433.05, 434.79, 100, 14],
  RU: ['Russia', 868.7, 869.2, 100, 20],
  KR: ['Korea', 920.0, 923.0, 100, 23],
  TW: ['Taiwan', 920.0, 925.0, 100, 27],
  IN: ['India', 865.0, 867.0, 100, 30],
  NZ_865: ['New Zealand 865 MHz', 864.0, 868.0, 100, 36],
  TH: ['Thailand', 920.0, 925.0, 10, 27],
  UA_433: ['Ukraine 433 MHz', 433.0, 434.7, 10, 10],
  UA_868: ['Ukraine 868 MHz', 868.0, 868.6, 1, 14],
  MY_433: ['Malaysia 433 MHz', 433.0, 435.0, 100, 20],
  MY_919: ['Malaysia 919 MHz', 919.0, 924.0, 100, 27],
  SG_923: ['Singapore 923 MHz', 917.0, 925.0, 100, 20],
  PH_433: ['Philippines 433 MHz', 433.0, 434.7, 100, 10],
  PH_868: ['Philippines 868 MHz', 868.0, 869.4, 100, 14],
  PH_915: ['Philippines 915 MHz', 915.0, 918.0, 100, 24],
  KZ_433: ['Kazakhstan 433 MHz', 433.075, 434.775, 100, 10],
  KZ_863: ['Kazakhstan 863 MHz', 863.0, 868.0, 100, 30],
  NP_865: ['Nepal 865 MHz', 865.0, 868.0, 100, 30],
  BR_902: ['Brazil 902 MHz', 902.0, 907.5, 100, 30],
  LORA_24: ['2.4 GHz band, any country', 2400.0, 2483.5, 100, 10],
};

// In the protobufs but not in this firmware's table (added for later firmware).
export const NOT_IN_FIRMWARE = ['EU_866', 'EU_874', 'EU_917', 'EU_N_868', 'ITU1_2M', 'ITU2_2M', 'ITU3_2M'];

const trim = (n) => String(Number(n.toFixed(3)));

/** Plain facts about one firmware region, or null if this firmware table doesn't have it. */
export function regionInfo(code) {
  const r = REGIONS[code];
  if (!r) return null;
  const [name, start, end, duty, power] = r;
  return { code, name, start, end, duty, power, band: `${trim(start)}–${trim(end)} MHz`, powerText: powerText(power), dutyText: dutyText(duty) };
}

/** 27 → "27 dBm (500 mW)"; 30 → "30 dBm (1 W)". */
export function powerText(dbm) {
  const mw = 10 ** (dbm / 10);
  let p;
  if (mw >= 1000) p = `${trim(Math.round(mw / 100) / 10)} W`;
  else if (mw >= 100) p = `${Math.round(mw / 10) * 10} mW`;
  else p = `${Math.round(mw)} mW`;
  return `${dbm} dBm (${p})`;
}

/** The firmware's duty cycle is the share of each hour the radio may transmit. */
export function dutyText(duty) {
  return duty >= 100 ? 'No airtime limit' : `May transmit ${duty}% of each hour`;
}

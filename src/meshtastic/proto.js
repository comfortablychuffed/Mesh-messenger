// SPDX-License-Identifier: GPL-3.0-only
// Meshtastic protocol helpers built on the generated schema. Everything that knows
// Meshtastic names, numbers or conventions lives in src/meshtastic/.

import * as schema from './schema.gen.js';
import { createCodec } from '../lib/protobuf.js';
import { formatDistance } from '../lib/util.js';

export const pb = createCodec(schema);
export const PROTO_VERSION = schema.PROTO_VERSION;
export const CONSTANTS = schema.CONSTANTS;

export const BROADCAST = 0xffffffff;

export const nodeId = (num) => `!${(num >>> 0).toString(16).padStart(8, '0')}`;
export const packetId = (id) => `0x${(id >>> 0).toString(16).padStart(8, '0')}`;

const port = (name) => pb.enumValue('PortNum', name);
export const PORT = {
  TEXT: port('TEXT_MESSAGE_APP'),
  POSITION: port('POSITION_APP'),
  NODEINFO: port('NODEINFO_APP'),
  ROUTING: port('ROUTING_APP'),
  ADMIN: port('ADMIN_APP'),
  TELEMETRY: port('TELEMETRY_APP'),
  TRACEROUTE: port('TRACEROUTE_APP'),
};

// Firmware MeshRadio.h modemPresetToParams: bandwidth kHz, spreading factor, coding rate 4/x.
// Presets the firmware doesn't know fall back to LongFast, as the firmware does.
const PRESET_PARAMS = {
  SHORT_TURBO: [500, 7, 5], SHORT_FAST: [250, 7, 5], SHORT_SLOW: [250, 8, 5], MEDIUM_FAST: [250, 9, 5],
  MEDIUM_SLOW: [250, 10, 5], LONG_TURBO: [500, 11, 8], LONG_MODERATE: [125, 11, 8], LONG_SLOW: [125, 12, 8], LONG_FAST: [250, 11, 5],
};
const WIDE = { 125: 406.25, 250: 812.5, 500: 1625 };
const BW_CODE = { 31: 31.25, 62: 62.5, 200: 203.125, 400: 406.25, 800: 812.5, 1600: 1625 };

/** Radio parameters the node uses for its LoRa config. */
export function loraParams(lora = {}) {
  const wide = pb.enumName('Config.LoRaConfig.RegionCode', lora.region ?? 0) === 'LORA_24';
  let bw;
  let sf;
  let cr;
  if (lora.use_preset === false) {
    bw = BW_CODE[lora.bandwidth] ?? (lora.bandwidth || 250);
    sf = lora.spread_factor || 11;
    cr = lora.coding_rate || 5;
  } else {
    [bw, sf, cr] = PRESET_PARAMS[pb.enumName('Config.LoRaConfig.ModemPreset', lora.modem_preset ?? 0)] || PRESET_PARAMS.LONG_FAST;
    if (wide) bw = WIDE[bw] ?? bw;
    if (lora.coding_rate >= 5 && lora.coding_rate <= 8) cr = lora.coding_rate;
  }
  return { bw, sf, cr };
}

/**
 * Time on air for one LoRa packet carrying `bytes` after the 16-byte header (Semtech
 * formula; explicit header, CRC on, preamble 16 symbols as the firmware sets it).
 */
export function airtimeMs(bytes, lora) {
  const { bw, sf, cr } = loraParams(lora);
  const tSym = (2 ** sf) / bw; // ms, with bandwidth in kHz
  const lowRate = tSym > 16 ? 1 : 0;
  const pl = bytes + 16;
  const n = 8 + Math.max(Math.ceil((8 * pl - 4 * sf + 28 + 16) / (4 * (sf - 2 * lowRate))) * cr, 0);
  return (16 + 4.25 + n) * tSym;
}

/** Port name → message type of its payload, for decoding and logging. */
export const PAYLOAD_TYPE = {
  POSITION_APP: 'Position',
  NODEINFO_APP: 'User',
  ROUTING_APP: 'Routing',
  ADMIN_APP: 'AdminMessage',
  WAYPOINT_APP: 'Waypoint',
  TELEMETRY_APP: 'Telemetry',
  TRACEROUTE_APP: 'RouteDiscovery',
  NEIGHBORINFO_APP: 'NeighborInfo',
  STORE_FORWARD_APP: 'StoreAndForward',
  PAXCOUNTER_APP: 'Paxcount',
};
/** Ports whose payload is plain UTF-8 text. */
export const TEXT_PORTS = new Set(['TEXT_MESSAGE_APP', 'RANGE_TEST_APP', 'DETECTION_SENSOR_APP', 'ALERT_APP']);

/** "LONG_FAST" → "LongFast", the way Meshtastic names presets and default channels. */
export function presetName(n) {
  const name = pb.enumName('Config.LoRaConfig.ModemPreset', n ?? 0);
  if (name.startsWith('Unknown')) return name;
  return name.toLowerCase().split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join('');
}

/** "CLIENT_MUTE" → "Client mute". */
export function label(enumType, n) {
  const name = pb.enumName(enumType, n ?? 0);
  if (name.startsWith('Unknown')) return name;
  const s = name.toLowerCase().replace(/_/g, ' ');
  return s[0].toUpperCase() + s.slice(1);
}

/** What kind of key a channel uses. Meshtastic stores 1-byte shorthand for the well-known keys. */
export function pskKind(psk) {
  if (!psk || psk.length === 0) return 'no encryption';
  if (psk.length === 1) {
    if (psk[0] === 0) return 'no encryption';
    if (psk[0] === 1) return 'default public key';
    return `well-known key ${psk[0] - 1}`;
  }
  return `private key (AES-${psk.length * 8})`;
}

/**
 * Plain-language area for a channel's position precision. The firmware keeps the top
 * `bits` bits of latitude and longitude (units of 1e-7 degree) and moves the point to the
 * middle of that grid square, so the true spot is within half a square north or south.
 */
export function precisionText(bits) {
  if (!bits) return 'not shared on this channel';
  if (bits >= 32) return 'exact';
  const metres = 2 ** (31 - bits) * 1e-7 * 111320;
  return `within about ${formatDistance(metres)}`;
}

/** Firmware "2.6.11.60ec05e" → [2, 6, 11]. */
export function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v || '');
  return m ? m.slice(1, 4).map(Number) : null;
}

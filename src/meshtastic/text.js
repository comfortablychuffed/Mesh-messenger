// SPDX-License-Identifier: GPL-3.0-only
// Plain-language text for Meshtastic codes, and the firmware versions this build was tested on.
// Data only; edit freely.

// Add a version only after a real node passes the test checklist in README.md.
// The simulator doesn't count.
export const TESTED_FIRMWARE = [];

const ROUTING_ERROR = {
  MAX_RETRANSMIT: 'no node acknowledged it after retries',
  TOO_LARGE: 'too large for one radio packet',
  NO_CHANNEL: 'the node has no matching channel',
  DUTY_CYCLE_LIMIT: 'radio time limit reached, wait and retry',
  NO_ROUTE: 'no route to that node',
  NO_INTERFACE: 'the radio is not available',
  TIMEOUT: 'timed out',
  NO_RESPONSE: 'no response',
  GOT_NAK: 'refused by the receiving node',
  BAD_REQUEST: 'the node rejected the request',
  PKI_FAILED: 'encryption failed',
  PKI_UNKNOWN_PUBKEY: "the node doesn't have that contact's key yet",
  PKI_SEND_FAIL_PUBLIC_KEY: "couldn't encrypt for that contact",
  RATE_LIMIT_EXCEEDED: 'sending too fast',
};

/** "TOO_LARGE" → "too large for one radio packet (TOO_LARGE)". */
export function errorText(name) {
  const t = ROUTING_ERROR[name];
  return t ? `${t} (${name})` : name;
}

// Names people know a few common radios by; others read from the code ("HELTEC_V3" → "Heltec V3").
const HARDWARE = {
  TRACKER_T1000_E: 'SenseCAP T1000-E',
  TRACKER_T1000_E_PRO: 'SenseCAP T1000-E Pro',
  TBEAM: 'LILYGO T-Beam',
  LILYGO_TBEAM_S3_CORE: 'LILYGO T-Beam S3',
  T_ECHO: 'LILYGO T-Echo',
  T_DECK: 'LILYGO T-Deck',
  T_DECK_PRO: 'LILYGO T-Deck Pro',
  TLORA_T3_S3: 'LILYGO T3-S3',
  RAK4631: 'RAK WisBlock 4631',
  WISMESH_TAP: 'RAK WisMesh Tap',
  WISMESH_TAG: 'RAK WisMesh Tag',
  HELTEC_WSL_V3: 'Heltec Wireless Stick Lite V3',
  HELTEC_WIRELESS_TRACKER: 'Heltec Wireless Tracker',
  HELTEC_MESH_NODE_T114: 'Heltec Mesh Node T114',
  STATION_G2: 'Station G2',
  SEEED_XIAO_S3: 'Seeed XIAO ESP32-S3',
  SENSECAP_INDICATOR: 'SenseCAP Indicator',
  SEEED_SOLAR_NODE: 'Seeed SenseCAP Solar Node',
  NANO_G2_ULTRA: 'Nano G2 Ultra',
  PORTDUINO: 'Linux (meshtasticd)',
  ANDROID_SIM: 'Android simulator',
};

/** A radio's model in plain words. */
export function hardwareName(code) {
  if (!code || code === 'UNSET') return '';
  if (HARDWARE[code]) return HARDWARE[code];
  if (/^Unknown/.test(code)) return code;
  return code.split('_').map((w) => (/\d/.test(w) || w.length <= 3 ? w : w[0] + w.slice(1).toLowerCase())).join(' ');
}

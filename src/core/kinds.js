// SPDX-License-Identifier: GPL-3.0-only
//
// What kind of radio a node is, from the role its owner set: a person's radio, a relay
// (router or repeater), or a device (tracker, sensor). People get round avatars with their
// initials; relays and devices get square avatars with an icon and a tag, so it is clear at a
// glance that nobody is reading on the other end. Role names are Meshtastic's
// Config.DeviceConfig.Role names; another network maps its own roles onto these kinds.

const RELAY = new Set(['ROUTER', 'ROUTER_LATE', 'REPEATER', 'ROUTER_CLIENT']);
const TRACKER = new Set(['TRACKER', 'TAK_TRACKER', 'LOST_AND_FOUND']);
const SENSOR = new Set(['SENSOR']);

/** Plain names for each role, for the profile screen. */
const ROLE_TEXT = {
  CLIENT: 'Client',
  CLIENT_MUTE: 'Client, doesn\'t relay',
  CLIENT_HIDDEN: 'Client, hidden',
  CLIENT_BASE: 'Base station',
  TAK: 'TAK client',
  ROUTER: 'Router',
  ROUTER_LATE: 'Router (late)',
  REPEATER: 'Repeater',
  ROUTER_CLIENT: 'Router and client',
  TRACKER: 'Tracker',
  TAK_TRACKER: 'TAK tracker',
  LOST_AND_FOUND: 'Lost and found',
  SENSOR: 'Sensor',
};

export const KIND = {
  person: { kind: 'person', tag: '', icon: '' },
  relay: { kind: 'relay', tag: 'Relay', icon: 'tower' },
  tracker: { kind: 'tracker', tag: 'Tracker', icon: 'pin' },
  sensor: { kind: 'sensor', tag: 'Sensor', icon: 'gauge' },
  device: { kind: 'device', tag: 'Device', icon: 'chip' },
};

/**
 * @param {string} role  role name, such as "ROUTER" (empty when unknown)
 * @param {boolean} unmessagable  the owner marked the node as not taking messages
 */
export function kindOf(role, unmessagable = false) {
  const r = String(role || '').toUpperCase();
  if (RELAY.has(r)) return KIND.relay;
  if (TRACKER.has(r)) return KIND.tracker;
  if (SENSOR.has(r)) return KIND.sensor;
  if (unmessagable) return KIND.device;
  return KIND.person;
}

export const isPerson = (k) => k.kind === 'person';

export function roleText(role) {
  const r = String(role || '').toUpperCase();
  if (!r) return '';
  return ROLE_TEXT[r] || r.charAt(0) + r.slice(1).toLowerCase().replaceAll('_', ' ');
}

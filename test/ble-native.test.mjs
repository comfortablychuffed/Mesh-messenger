// SPDX-License-Identifier: GPL-3.0-only
// The Android app's Bluetooth link, run against the simulated node through a stand-in for
// the @capacitor-community/bluetooth-le plugin: connect, set up, send and receive, a dropped
// link and reconnecting, and closing.

import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeNode, PEERS } from './fake-node.mjs';
import { NativeBleTransport } from '../src/meshtastic/ble-native.js';
import { MeshtasticAdapter } from '../src/meshtastic/adapter.js';
import { Log } from '../src/core/log.js';
import { BROADCAST } from '../src/meshtastic/proto.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = fn();
    if (v) return v;
    await sleep(5);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** The plugin's BleClient calls, carried out on the simulated node's GATT objects. */
function standIn(node, { bonded = true } = {}) {
  const calls = [];
  let onDisconnect = null;
  const chars = {};
  const char = async (uuid) => {
    if (!chars[uuid]) {
      const svc = await node.device.gatt.getPrimaryService('6ba1b218-15a8-461f-9fa8-5dcae273eafd');
      chars[uuid] = await svc.getCharacteristic(uuid);
    }
    return chars[uuid];
  };
  node.device.addEventListener('gattserverdisconnected', () => onDisconnect?.('AA:BB'));
  const client = {
    calls,
    async initialize(o) { calls.push(['initialize', o]); },
    async isEnabled() { return true; },
    async requestEnable() {},
    async requestDevice(o) { calls.push(['requestDevice', o]); return { deviceId: 'AA:BB', name: 'Meshtastic_4c11' }; },
    async connect(id, cb) { calls.push(['connect', id]); onDisconnect = cb; for (const k of Object.keys(chars)) delete chars[k]; await node.device.gatt.connect(); },
    async isBonded() { return bonded; },
    async createBond(id) { calls.push(['createBond', id]); bonded = true; },
    async startNotifications(id, svc, uuid, cb) {
      const c = await char(uuid);
      c.addEventListener('characteristicvaluechanged', () => cb(c.value));
      await c.startNotifications();
    },
    async stopNotifications(id, svc, uuid) { await (await char(uuid)).stopNotifications(); },
    async requestConnectionPriority() {},
    async read(id, svc, uuid) { return (await char(uuid)).readValue(); },
    async write(id, svc, uuid, dv) { await (await char(uuid)).writeValueWithResponse(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength)); },
    async disconnect() { if (node.device.gatt.connected) node.device.gatt.disconnect(); },
  };
  return client;
}

async function setup(opts = {}) {
  const node = new FakeNode();
  const log = new Log();
  const client = standIn(node, opts);
  const transport = new NativeBleTransport(log, client);
  const mesh = new MeshtasticAdapter({ transport, log, options: { queueTimeoutMs: 400, configTimeoutMs: 3000, reconnectDelays: [0.05, 0.05, 0.1] } });
  await mesh.connect();
  await waitFor(() => mesh.ready && !mesh.nodesLoading, 'connected with the node list');
  return { node, client, mesh, transport };
}

test('connects through Android Bluetooth, loads the radio and its node list', async () => {
  const { client, mesh } = await setup();
  assert.deepEqual(client.calls[0], ['initialize', { androidNeverForLocation: true }]);
  assert.deepEqual(client.calls.find((c) => c[0] === 'requestDevice')[1], { services: ['6ba1b218-15a8-461f-9fa8-5dcae273eafd'] });
  assert.equal(mesh.device.id, 'AA:BB', 'the device ID (MAC address) is kept to reconnect later');
  assert.equal(mesh.summary().longName, 'Test Tracker');
  assert.equal(mesh.nodeList().length, PEERS.length + 1);
  assert.ok(!client.calls.some((c) => c[0] === 'createBond'), 'no pairing when already paired');
});

test('pairs first when the phone and radio are not paired yet', async () => {
  const { client, mesh } = await setup({ bonded: false });
  assert.ok(client.calls.some((c) => c[0] === 'createBond'));
  assert.equal(mesh.state, 'ready');
});

test('sends and receives text, and gets delivery status', async () => {
  const { node, mesh } = await setup();
  const got = [];
  mesh.on('message', (m) => got.push(m));
  node.receiveText(PEERS[1].num, 'hello from the trail', { hopsUsed: 1 });
  await waitFor(() => got.some((m) => m.text === 'hello from the trail'), 'incoming text');
  const o = await mesh.sendText({ text: 'copy', to: BROADCAST, channel: 0 });
  await waitFor(() => o.state === 'relayed' || o.state === 'queued', 'delivery status');
});

test('a dropped link reconnects to the same radio by itself', async () => {
  const { node, mesh, client } = await setup();
  const connects = client.calls.filter((c) => c[0] === 'connect').length;
  node.drop();
  await waitFor(() => mesh.state === 'waiting' || mesh.state === 'reconnecting', 'noticed the drop');
  await waitFor(() => mesh.state === 'ready', 'back', 6000);
  assert.ok(client.calls.filter((c) => c[0] === 'connect').length > connects);
  assert.equal(client.calls.filter((c) => c[0] === 'requestDevice').length, 1, 'no picker for a reconnect');
});

test('disconnecting closes the link cleanly', async () => {
  const { node, mesh } = await setup();
  await mesh.disconnect();
  assert.equal(mesh.state, 'disconnected');
  assert.equal(node.device.gatt.connected, false);
});

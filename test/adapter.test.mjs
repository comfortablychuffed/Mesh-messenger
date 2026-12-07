// SPDX-License-Identifier: GPL-3.0-only
// The real Bluetooth transport and Meshtastic adapter, run against the simulated node.

import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeNode, ME, PEERS } from './fake-node.mjs';
import { BleTransport } from '../src/meshtastic/ble.js';
import { MeshtasticAdapter, NONCE_SETTINGS, NONCE_NODES } from '../src/meshtastic/adapter.js';
import { Log } from '../src/core/log.js';
import { BROADCAST } from '../src/meshtastic/proto.js';
import { fillToBytes } from '../src/lib/util.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what = 'condition', ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = fn();
    if (v) return v;
    await sleep(5);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function connected(nodeOptions = {}, adapterOptions = {}) {
  const node = new FakeNode(nodeOptions);
  const log = new Log();
  const transport = new BleTransport(log);
  transport.pick = async () => node.device;
  const mesh = new MeshtasticAdapter({
    transport, log,
    options: { queueTimeoutMs: 400, configTimeoutMs: 3000, reconnectDelays: [0.05, 0.05, 0.05], ...adapterOptions },
  });
  await mesh.connect();
  assert.equal(mesh.state, 'ready', `state after connect: ${mesh.state} ${mesh.stateDetail}`);
  await waitFor(() => !mesh.nodesLoading, 'node list loaded');
  return { node, log, transport, mesh };
}

const configRequests = (node) => node.written.filter((w) => w.want_config_id !== undefined).map((w) => w.want_config_id);

test('connects, finishes the handshake and summarises the node', async () => {
  const { node, mesh } = await connected();
  const s = mesh.summary();
  assert.equal(s.id, '!9e2a4c11');
  assert.equal(s.longName, 'Test Tracker');
  assert.equal(s.hardware, 'TRACKER_T1000_E');
  assert.equal(s.firmware, '2.7.26.54e0d8d');
  assert.equal(s.firmwareTested, false); // only real nodes count as tested
  assert.equal(s.region, 'US');
  assert.equal(s.preset, 'LongFast');
  assert.equal(s.role, 'Tracker');
  assert.equal(s.hopLimit, 3);
  assert.equal(s.pairing, 'FIXED_PIN');
  assert.equal(s.defaultPin, true);
  assert.equal(s.battery, 87);
  assert.deepEqual(s.channels.map((c) => [c.index, c.name, c.key]), [
    [0, 'LongFast', 'default public key'],
    [1, 'Family', 'private key (AES-256)'],
  ]);
  assert.equal(s.channels[0].precision, 'within about 2.9 km (1.8 mi)');
  assert.equal(s.channels[1].precision, 'exact');
  assert.equal(s.nodeCount, PEERS.length);
  assert.equal(s.online, 3);
  assert.equal(s.direct, 1, 'a neighbour last heard 97 days ago is not counted as direct');
  assert.equal(s.okToMqtt, true);
  assert.equal(s.channels[1].exact, true);
  assert.equal(mesh.stats.configItems, 1 + 1 + 1 + 8 + 8 + 3 + 1 + 1, 'settings step: no other nodes');
  assert.equal(mesh.stats.nodesItems, 1 + PEERS.length + 1, 'node list step');
  assert.equal(node.overlapErrors, 0);
  await mesh.disconnect();
  assert.equal(mesh.state, 'disconnected');
});

test('a broadcast goes out with want_ack and the hop limit, then shows as relayed', async () => {
  const { node, mesh } = await connected();
  const o = await mesh.sendText({ text: 'Hello mesh 📡', channel: 0 });
  const sent = node.written.find((w) => w.packet)?.packet;
  assert.equal(sent.to, BROADCAST);
  assert.equal(sent.channel ?? 0, 0);
  assert.equal(sent.want_ack, true);
  assert.equal(sent.hop_limit, 3);
  assert.equal(sent.decoded.portnum, 1);
  assert.equal(new TextDecoder().decode(sent.decoded.payload), 'Hello mesh 📡');
  assert.equal(sent.id, o.id);
  await waitFor(() => o.state === 'relayed', 'relayed');
  assert.equal(node.overlapErrors, 0);
});

test('byte limits match the firmware: 232 on a channel, 220 for an encrypted DM', async () => {
  const { mesh } = await connected();
  const withKey = PEERS[0].num;
  const noKey = PEERS[2].num;
  assert.equal(mesh.textLimit({ to: BROADCAST }), 232);
  assert.equal(mesh.textLimit({ to: withKey }), 220);
  assert.equal(mesh.textLimit({ to: noKey }), 232);

  const ok = await mesh.sendText({ text: fillToBytes(232) });
  const big = await mesh.sendText({ text: fillToBytes(233) });
  await waitFor(() => ok.state === 'relayed' && big.state === 'failed', '232 relayed and 233 failed');
  assert.equal(big.reason, 'TOO_LARGE');

  const dmOk = await mesh.sendText({ text: fillToBytes(220), to: withKey });
  const dmBig = await mesh.sendText({ text: fillToBytes(221), to: withKey });
  await waitFor(() => dmOk.state === 'delivered' && dmBig.state === 'failed', 'DM 220 delivered and 221 failed');
  assert.equal(dmOk.channel, 0);
  assert.equal(dmOk.pkc, true);
});

test('a payload over 233 bytes gets no reply at all', async () => {
  const { mesh } = await connected();
  const o = await mesh.sendText({ text: fillToBytes(234) });
  await waitFor(() => o.state === 'noreply', 'noreply', 2000);
});

test('a DM to an unknown node fails with MAX_RETRANSMIT', async () => {
  const { mesh } = await connected();
  const o = await mesh.sendText({ text: 'anyone there?', to: 0x0badf00d });
  await waitFor(() => o.state === 'failed', 'failed');
  assert.equal(o.reason, 'MAX_RETRANSMIT');
});

test('incoming text is decoded with hops and signal', async () => {
  const { node, mesh } = await connected();
  const got = [];
  mesh.on('message', (m) => got.push(m));
  node.receiveText(PEERS[1].num, 'Summit in 20 min', { hopsUsed: 1 });
  node.receiveText(PEERS[0].num, 'Private hello', { toMe: true, hopsUsed: 0 });
  node.receivePosition(PEERS[1].num);
  await waitFor(() => got.length === 2, 'two messages');
  assert.equal(got[0].text, 'Summit in 20 min');
  assert.equal(got[0].hops, 1);
  assert.equal(got[0].dm, false);
  assert.equal(got[1].dm, true);
  assert.equal(got[1].hops, 0);
  assert.equal(mesh.nameOf(got[0].from), 'Trail Hiker');
  await waitFor(() => mesh.radio.nodes.get(PEERS[1].num).position?.precision_bits === 13, 'position stored');
});

test('reconnects by itself after the link drops, and redoes the handshake', async () => {
  const { node, mesh } = await connected();
  const states = [];
  mesh.on('state', (s) => states.push(s.state));
  node.receiveText(PEERS[1].num, 'sent while you were away');
  node.drop();
  await waitFor(() => mesh.state === 'ready' && states.includes('waiting'), 'ready again');
  assert.equal(mesh.stats.drops, 1);
  assert.ok(mesh.stats.reconnects >= 1);
  await waitFor(() => configRequests(node).length === 4, 'both setup steps on each connection');
  await waitFor(() => mesh.messages.some((m) => m.text === 'sent while you were away'), 'queued message delivered after reconnect');
});

test('no overlapping GATT operations under a burst of traffic', async () => {
  const { node, mesh } = await connected({ opDelayMs: 3 });
  for (let i = 0; i < 15; i++) node.receiveText(PEERS[i % 2].num, `burst ${i}`);
  const sends = [];
  for (let i = 0; i < 5; i++) sends.push(mesh.sendText({ text: `out ${i}` }));
  await Promise.all(sends);
  await waitFor(() => mesh.messages.filter((m) => m.dir === 'in').length === 15, 'burst received');
  await waitFor(() => mesh.messages.filter((m) => m.dir === 'out').every((m) => m.state === 'relayed'), 'all relayed');
  assert.equal(node.overlapErrors, 0);
});

test('a frame from newer firmware is logged, not fatal', async () => {
  const { node, mesh, log } = await connected();
  node.receiveFromFuture();
  node.receiveText(PEERS[1].num, 'still working');
  await waitFor(() => mesh.messages.some((m) => m.text === 'still working'), 'later message');
  const entry = log.entries.find((e) => /doesn't know/.test(e.text));
  assert.ok(entry, 'logged the unknown frame');
  assert.ok(entry.raw, 'kept the raw bytes for it');
});

test('the exported log hides keys, PINs, passwords and exact positions', async () => {
  const { node, mesh, log } = await connected();
  node.receivePosition(PEERS[1].num);
  node.receiveText(PEERS[0].num, 'Hello private words', { toMe: true });
  const out = await mesh.sendText({ text: 'Hello outgoing words' });
  await waitFor(() => mesh.radio.nodes.get(PEERS[1].num).position?.precision_bits === 13, 'position');
  await waitFor(() => out.state === 'relayed' && mesh.messages.some((m) => m.dir === 'in'), 'text in and out');
  const json = log.toJSON();
  assert.ok(!json.includes('large4cats'), 'MQTT password hidden');
  assert.ok(!/"fixed_pin":\s*123456/.test(json), 'PIN hidden');
  assert.ok(json.includes('<hidden 32 bytes>'), 'keys hidden');
  assert.ok(!json.includes('440812345'), 'exact latitude hidden');
  assert.ok(json.includes('≈44.1'), 'rounded latitude kept');
  assert.ok(!log.entries.some((e) => e.raw && !/doesn't know|did not decode/.test(e.text)), 'raw frames off by default');
  assert.ok(!json.includes('Hello'), 'no message text');
});

test('a node that is slow to pair still connects', async () => {
  const { mesh } = await connected({ pairingDelayMs: 300 });
  assert.equal(mesh.state, 'ready');
});

test('two-step setup: usable after the settings, node list follows in the background', async () => {
  const node = new FakeNode();
  const log = new Log();
  const transport = new BleTransport(log);
  transport.pick = async () => node.device;
  const mesh = new MeshtasticAdapter({ transport, log, options: { queueTimeoutMs: 400, configTimeoutMs: 3000 } });
  let nodesAtReady = -1;
  mesh.on('state', (st) => { if (st.state === 'ready') nodesAtReady = mesh.radio.nodes.size; });
  await mesh.connect();
  assert.equal(nodesAtReady, 1, 'only this node is known when the app becomes usable');
  await waitFor(() => !mesh.nodesLoading && mesh.radio.nodes.size === PEERS.length + 1, 'node list');
  assert.deepEqual(configRequests(node), [NONCE_SETTINGS, NONCE_NODES]);
  assert.ok(log.entries.some((e) => /Node list received: 5 other nodes/.test(e.text)));
});

test('older firmware sends everything in the first step, and the second is skipped', async () => {
  const { node, mesh, log } = await connected({ legacy: true });
  assert.deepEqual(configRequests(node), [NONCE_SETTINGS]);
  assert.equal(mesh.radio.nodes.size, PEERS.length + 1);
  assert.equal(mesh.stats.nodesMs, null);
  assert.ok(log.entries.some((e) => /node list included/.test(e.text)));
});

for (const legacy of [false, true]) {
  test(`packets the node held for hours don't move last-heard back (${legacy ? 'older' : 'current'} firmware)`, async () => {
    const node = new FakeNode({ legacy });
    node.holdOldPackets(3 * 3600);
    const log = new Log();
    const transport = new BleTransport(log);
    transport.pick = async () => node.device;
    const mesh = new MeshtasticAdapter({ transport, log, options: { queueTimeoutMs: 400, configTimeoutMs: 3000 } });
    await mesh.connect();
    await waitFor(() => !mesh.nodesLoading && mesh.radio.nodes.size === PEERS.length + 1, 'node list');
    await waitFor(() => mesh.messages.some((m) => m.text === 'Sent while nobody was connected'), 'held message');
    const relay = mesh.radio.nodes.get(PEERS[0].num);
    const nowS = Date.now() / 1000;
    assert.ok(nowS - relay.last_heard < 120, `last heard stays recent (${Math.round(nowS - relay.last_heard)} s ago)`);
    assert.equal(relay.hops_away, 0, 'hop count from the newer node list wins');
    assert.equal(relay.snr, 6.25, 'signal from the newer node list wins');
    const held = mesh.messages.find((m) => m.text === 'Sent while nobody was connected');
    assert.ok(Math.abs(held.held - 3 * 3600) < 10, 'message knows how long it waited on the node');
    assert.equal(mesh.summary().online, 3);
    assert.ok(log.entries.some((e) => /held on the node for 3 h/.test(e.text)));
  });
}

test('a channel without a name takes the preset name, as the firmware does', async () => {
  const { mesh } = await connected({ channel1Name: '' });
  const ch1 = mesh.summary().channels[1];
  assert.equal(ch1.name, 'LongFast');
  assert.equal(ch1.named, false);
  assert.equal(ch1.publicKey, false);
});

test('a message sent while the node list loads waits for its receipt instead of giving up', async () => {
  const node = new FakeNode({ opDelayMs: 90 });
  const log = new Log();
  const transport = new BleTransport(log);
  transport.pick = async () => node.device;
  const mesh = new MeshtasticAdapter({ transport, log, options: { queueTimeoutMs: 300, configTimeoutMs: 8000 } });
  await mesh.connect();
  assert.equal(mesh.nodesLoading, true);
  const states = [];
  mesh.on('delivery', (o) => states.push(o.state));
  const o = await mesh.sendText({ text: 'early bird' });
  await waitFor(() => o.state === 'relayed', 'relayed', 8000);
  assert.ok(!states.includes('noreply'), `never marked unanswered (${states.join(', ')})`);
});

test('the stored copy of the log fits its size budget', () => {
  const log = new Log();
  for (let i = 0; i < 3000; i++) log.info('rx', `entry ${i}`, { filler: 'x'.repeat(200) });
  const full = log.toJSON({}, { indent: 0 });
  const small = log.toJSON({}, { maxChars: 200000, indent: 0 });
  assert.ok(full.length > 600000);
  assert.ok(small.length <= 200000);
  const kept = JSON.parse(small).entries;
  assert.equal(kept.at(-1).text, 'entry 2999', 'newest entries are kept');
});

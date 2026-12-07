// SPDX-License-Identifier: GPL-3.0-only
// Changing the node's settings from the app, trace route, replies, reactions and the
// delivery details behind the Message info screen, against the simulated node.

import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeNode, ME, PEERS } from './fake-node.mjs';
import { BleTransport } from '../src/meshtastic/ble.js';
import { MeshtasticAdapter } from '../src/meshtastic/adapter.js';
import { Log } from '../src/core/log.js';
import { BROADCAST, airtimeMs, loraParams } from '../src/meshtastic/proto.js';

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
    options: { queueTimeoutMs: 400, configTimeoutMs: 3000, adminTimeoutMs: 1500, traceTimeoutMs: 1500, reconnectDelays: [0.05, 0.05, 0.1, 0.1, 0.2, 0.2], ...adapterOptions },
  });
  await mesh.connect();
  await waitFor(() => !mesh.nodesLoading, 'node list loaded');
  return { node, log, mesh };
}

const adminWrites = (node) => node.written.filter((w) => w.packet?.decoded?.portnum === 6).map((w) => w.packet);

test('max hops is written to the node, read back, and used for the next message', async () => {
  const { node, mesh } = await connected();
  assert.equal(mesh.summary().hopLimit, 3);
  const got = await mesh.setHopLimit(5);
  assert.equal(got, 5);
  assert.equal(node.lora.hop_limit, 5);
  assert.equal(node.lora.region, 1, 'the rest of the LoRa settings are kept');
  assert.equal(node.lora.config_ok_to_mqtt, true);
  const [set, get] = adminWrites(node);
  assert.equal(set.to, ME);
  assert.equal(set.decoded.want_response ?? false, false);
  assert.equal(get.decoded.want_response, true);
  assert.equal(mesh.summary().hopLimit, 5);
  await mesh.sendText({ text: 'farther' });
  assert.equal(node.written.at(-1).packet.hop_limit, 5);
  await assert.rejects(mesh.setHopLimit(8), /1 to 7/);
  await assert.rejects(mesh.setHopLimit(0), /1 to 7/);
  assert.equal(node.reboots, 0, 'max hops needs no restart');
});

test('one message can use its own hop limit', async () => {
  const { node, mesh } = await connected();
  await mesh.sendText({ text: 'local only', hopLimit: 2 });
  assert.equal(node.written.at(-1).packet.hop_limit, 2);
  await mesh.sendText({ text: 'radio setting', hopLimit: 9 });
  assert.equal(node.written.at(-1).packet.hop_limit, 3, 'out of range falls back to the radio setting');
});

test('saving a contact marks it as a favourite on the radio, and unsaving takes it off', async () => {
  const { node, mesh } = await connected();
  const fav = () => new Map(mesh.nodeList().map((n) => [n.num, n.favorite]));
  assert.equal(fav().get(0x0a0b0c0d), true, 'favourites come from the node list');
  assert.equal(mesh.summary().canFavorite, true);
  assert.equal(await mesh.setFavorite(PEERS[1].num, true), true);
  assert.ok(node.favorites.has(PEERS[1].num));
  assert.equal(fav().get(PEERS[1].num), true);
  await mesh.setFavorite(PEERS[1].num, true);
  assert.equal(adminWrites(node).length, 1, 'nothing is sent when it is already a favourite');
  await mesh.setFavorite(PEERS[1].num, false);
  assert.ok(!node.favorites.has(PEERS[1].num));
  const { mesh: old } = await connected({ firmware: '2.2.24.e6a2c06' });
  await assert.rejects(old.setFavorite(PEERS[1].num, true), /no favourites/);
});

test('positions and over-the-air sightings are reported, but not held or internet packets', async () => {
  const { node, mesh } = await connected();
  const heard = [];
  const positions = [];
  mesh.on('heard', (h) => heard.push(h));
  mesh.on('position', (p) => positions.push(p));
  node.sendPosition(PEERS[1].num, { lat: 44.0805, lon: -103.231, bits: 16, hopsUsed: 1 });
  await waitFor(() => positions.length === 1, 'position event');
  assert.equal(positions[0].num, PEERS[1].num);
  assert.equal(positions[0].position.precision_bits, 16);
  assert.deepEqual(heard.map((h) => [h.num, h.hops]), [[PEERS[1].num, 1]]);
  const listed = mesh.nodeList().find((n) => n.num === PEERS[1].num);
  assert.equal(listed.position.latitude_i, 440805000);
  assert.equal(listed.roleName, 'CLIENT');
  assert.equal(mesh.nodeList().find((n) => n.num === PEERS[0].num).roleName, 'ROUTER');
  node.sendPosition(PEERS[2].num, { lat: 44.1, lon: -103.3, viaMqtt: true });
  await waitFor(() => positions.length === 2, 'internet position');
  assert.equal(heard.length, 1, 'a packet that came over the internet says nothing about where the phone is');
});

test('muting a channel is saved on the node, keeping its key', async () => {
  const { node, mesh } = await connected();
  assert.equal(mesh.summary().channels[0].muted, false);
  assert.equal(await mesh.setChannelMuted(0, true), true);
  assert.equal(mesh.summary().channels[0].muted, true);
  assert.deepEqual([...node.channels[0].settings.psk], [1], 'key unchanged');
  assert.equal(node.channels[0].settings.module_settings.position_precision, 13, 'position precision unchanged');
  assert.equal(node.channels[0].settings.module_settings.is_muted, true);
  const get = adminWrites(node).at(-1);
  assert.equal(get.decoded.want_response, true);
  assert.equal(await mesh.setChannelMuted(1, true), true);
  assert.equal(node.channels[1].settings.name, 'Family');
  assert.equal(await mesh.setChannelMuted(0, false), false);
  assert.ok(!node.channels[0].settings.module_settings.is_muted);
  await assert.rejects(mesh.setChannelMuted(5, true), /not in use/);
});

test('muting a contact toggles it on the node', async () => {
  const { node, mesh } = await connected();
  const list = () => new Map(mesh.nodeList().map((n) => [n.num, n]));
  assert.equal(list().get(0x22334455).muted, true, 'mute state comes from the node list');
  assert.equal(list().get(PEERS[0].num).muted, false);
  await mesh.setNodeMuted(PEERS[0].num, true);
  assert.equal(list().get(PEERS[0].num).muted, true);
  assert.ok(node.mutedNodes.has(PEERS[0].num));
  await mesh.setNodeMuted(PEERS[0].num, true);
  assert.equal(adminWrites(node).length, 1, 'no toggle when it is already muted');
  await mesh.setNodeMuted(PEERS[0].num, false);
  assert.ok(!node.mutedNodes.has(PEERS[0].num));
});

test('mutes go on the radio only from firmware 2.7', async () => {
  const { mesh } = await connected({ firmware: '2.6.11.60ec05e' });
  assert.equal(mesh.canMuteOnRadio, false);
  await assert.rejects(mesh.setNodeMuted(PEERS[0].num, true), /cannot mute/);
  const { mesh: newer } = await connected();
  assert.equal(newer.canMuteOnRadio, true);
});

test('trace route returns the path both ways with signal per hop', async () => {
  const { mesh } = await connected();
  const r = await mesh.traceRoute(PEERS[1].num);
  assert.equal(r.ok, true);
  assert.deepEqual(r.towards.map((l) => [l.from, l.to, l.snr]), [[ME, PEERS[0].num, -6], [PEERS[0].num, PEERS[1].num, -4.25]]);
  assert.deepEqual(r.back.map((l) => [l.from, l.to, l.snr]), [[PEERS[1].num, PEERS[0].num, -5], [PEERS[0].num, ME, -7.75]]);
  assert.equal(mesh.traces.get(PEERS[1].num).ok, true);
  await assert.rejects(mesh.traceRoute(0x0badf00d), /MAX_RETRANSMIT/);
  assert.equal(mesh.traces.get(0x0badf00d).ok, false);
});

test('replies and reactions go out and come in with their ids', async () => {
  const { node, mesh } = await connected();
  const got = [];
  mesh.on('message', (m) => got.push(m));
  const theirs = node.receiveText(PEERS[1].num, 'Summit at noon');
  node.receiveText(PEERS[0].num, '👍', { replyId: theirs, emoji: true, hopsUsed: 0 });
  await waitFor(() => got.length === 2, 'two messages');
  assert.equal(got[1].replyId, theirs);
  assert.equal(got[1].emoji, true);
  assert.equal(got[0].replyId, 0);
  await mesh.sendText({ text: 'See you there', replyId: theirs });
  assert.equal(node.written.at(-1).packet.decoded.reply_id, theirs);
  assert.equal(node.written.at(-1).packet.decoded.emoji ?? 0, 0);
  await mesh.sendText({ text: '❤️', replyId: theirs, emoji: true });
  assert.equal(node.written.at(-1).packet.decoded.emoji, 1);
  assert.equal(mesh.textLimit({ to: BROADCAST, reply: true }), 227);
});

test('delivery details: times, the receipt hops and the last relay', async () => {
  const { mesh } = await connected();
  const o = await mesh.sendText({ text: 'Leaving at 7', to: PEERS[1].num });
  await waitFor(() => o.state === 'delivered', 'delivered');
  assert.ok(o.sentAt <= o.queuedAt && o.queuedAt <= o.relayedAt && o.relayedAt <= o.deliveredAt, 'times in order');
  assert.equal(o.ack.hops, 1);
  assert.equal(o.ack.snr, -8);
  assert.equal(mesh.relayGuess(o.ack.relay).name, 'Ridge Relay');
  assert.equal(o.hopLimit, 3);
  assert.ok(o.airMs > 500 && o.airMs < 900, `airtime ${o.airMs} ms`);
});

test('incoming messages keep hops, last relay and how they arrived', async () => {
  const { node, mesh } = await connected();
  const got = [];
  mesh.on('message', (m) => got.push(m));
  node.receiveText(PEERS[1].num, 'Two ways', { hopsUsed: 1 });
  node.receiveText(PEERS[2].num, 'Over the internet', { hopsUsed: 2, viaMqtt: true });
  await waitFor(() => got.length === 2, 'two messages');
  assert.equal(got[0].hops, 1);
  assert.equal(got[0].hopStart, 3);
  assert.equal(got[0].hopLimit, 2);
  assert.equal(got[0].transport, 'TRANSPORT_LORA');
  assert.equal(mesh.relayGuess(got[0].relay).name, 'Ridge Relay');
  assert.equal(got[1].viaMqtt, true);
  assert.equal(got[1].transport, 'TRANSPORT_MQTT');
  assert.equal(mesh.relayGuess(0), null, 'no relay recorded');
  assert.deepEqual(mesh.relayGuess(0x77), { byte: '77', name: '', num: null, matches: 0 });
});

test('airtime follows the LoRa settings', () => {
  // LongFast: SF11, 250 kHz, 4/5. A 49-byte text is 55 bytes of Data.
  assert.equal(Math.round(airtimeMs(55, { modem_preset: 0 })), 764);
  assert.equal(Math.round(airtimeMs(239, { modem_preset: 0 })), 2157, 'a full 232-byte channel message');
  assert.deepEqual(loraParams({ modem_preset: 0, region: 13 }), { bw: 812.5, sf: 11, cr: 5 }, '2.4 GHz uses wide bandwidths');
  assert.deepEqual(loraParams({ use_preset: false, bandwidth: 62, spread_factor: 12, coding_rate: 8 }), { bw: 62.5, sf: 12, cr: 8 });
  assert.ok(airtimeMs(55, { modem_preset: 1 }) > airtimeMs(55, { modem_preset: 0 }) * 3, 'LongSlow is much slower');
});

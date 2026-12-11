// SPDX-License-Identifier: GPL-3.0-only
// The Android app's link through its radio service (src/meshtastic/ble-service.js), against a
// stand-in for the service (fake-service.mjs) and the simulated node: connecting, messages
// while the app is open, messages while it is closed (saved, notified, taken in once when it
// opens, at the time they arrived), replies and "mark read" from a notification, a link that
// drops and comes back by itself, and disconnecting.

import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeNode, PEERS, ME } from './fake-node.mjs';
import { FakeService } from './fake-service.mjs';
import { ServiceTransport, sentMessage, fromBase64 } from '../src/meshtastic/ble-service.js';
import { MeshtasticAdapter } from '../src/meshtastic/adapter.js';
import { ChatStore } from '../src/core/chats.js';
import { Log } from '../src/core/log.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what, ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = fn();
    if (v) return v;
    await sleep(5);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
}

const ble = {
  async initialize() {},
  async isEnabled() { return true; },
  async requestEnable() {},
  async requestDevice() { return { deviceId: 'AA:BB:CC:DD:EE:FF', name: 'Meshtastic_4c11' }; },
};

/** One run of the app's screens: a transport and an adapter on the shared service. */
function session(service, storage) {
  const log = new Log();
  const transport = new ServiceTransport(log, { radio: service, ble, storage });
  const mesh = new MeshtasticAdapter({ transport, log, options: { queueTimeoutMs: 400, configTimeoutMs: 3000, nodesTimeoutMs: 5000 } });
  const s = { log, transport, mesh, messages: [], heard: [], journal: [], states: [] };
  mesh.on('message', (m) => s.messages.push(m));
  mesh.on('heard', (h) => s.heard.push(h));
  mesh.on('state', ({ state }) => s.states.push(state));
  transport.on('journal', (e) => s.journal.push(e));
  return s;
}

async function connected(opts = {}) {
  const node = new FakeNode();
  const service = new FakeService(node, opts);
  const storage = memoryStorage();
  const s = session(service, storage);
  await s.transport.replay(); // what the app does when it starts
  await s.mesh.connect();
  await waitFor(() => s.mesh.ready && !s.mesh.nodesLoading, 'connected with the node list');
  return { node, service, storage, s };
}

test('connects through the radio service and loads the radio; the screens do the setup', async () => {
  const { service, s } = await connected();
  assert.deepEqual(service.calls[0], ['connect', 'AA:BB:CC:DD:EE:FF']);
  assert.equal(s.mesh.summary().longName, 'Test Tracker');
  assert.equal(s.mesh.nodeList().length, PEERS.length + 1);
  assert.equal(service.ownSetups, 0, 'the service leaves setup to the open screens');
  assert.ok(s.transport.connected);
});

test('a message while the app is open arrives once, live, and the service can drop it once saved', async () => {
  const { node, service, storage, s } = await connected();
  const id = node.receiveText(PEERS[1].num, 'Live hello', { toMe: true });
  const m = await waitFor(() => s.messages.find((x) => x.id === id), 'the live message');
  assert.ok(!m.replayed);
  assert.ok(Math.abs(m.t - Date.now()) < 2000);
  assert.equal(service.notified.length, 0, 'no notification while the app is on screen');
  assert.ok(service.journal.some((e) => e.kind === 'rx'), 'the service journals it too');
  s.transport.commit();
  await sleep(5);
  assert.equal(service.journal.length, 0, 'saved by the screens: dropped by the service');
  assert.equal(Number(storage.getItem('mm.radio.seq')), service.lastSeq);
});

test('messages that arrive while the app is closed are saved, notified, and taken in once when it opens', async () => {
  const { node, service, storage, s } = await connected();
  s.transport.commit();
  service.closeApp();
  const dm = node.receiveText(PEERS[1].num, 'While you were away', { toMe: true });
  const group = node.receiveText(PEERS[0].num, 'Group news', { channel: 0 });
  await waitFor(() => service.notified.length === 2, 'two notifications');
  assert.deepEqual(service.notified.map((n) => n.key).sort(), [`ch:0`, `dm:${PEERS[1].num}`].sort());
  const savedAt = service.journal.filter((e) => e.kind === 'rx').map((e) => e.t);
  await sleep(60);

  service.openApp();
  const s2 = session(service, storage);
  const n = await s2.transport.replay();
  assert.ok(n >= 2, 'the saved packets come back');
  const a = s2.messages.find((m) => m.id === dm);
  const b = s2.messages.find((m) => m.id === group);
  assert.ok(a && b, 'both messages');
  assert.ok(a.replayed && b.replayed, 'marked as taken in later (no pop-up for them)');
  assert.ok(savedAt.includes(a.t) && savedAt.includes(b.t), 'placed at the time the phone got them, not when the app opened');
  assert.equal(s2.heard.length, 0, 'no "heard here" note for a packet saved earlier');

  // Connecting again doesn't bring them a second time.
  s2.mesh.device = { id: 'AA:BB:CC:DD:EE:FF', name: 'Meshtastic_4c11' };
  await s2.mesh.reconnect();
  await waitFor(() => s2.mesh.ready && !s2.mesh.nodesLoading, 'set up again');
  await sleep(30);
  assert.equal(s2.messages.filter((m) => m.id === dm).length, 1);
  assert.equal(s2.messages.filter((m) => m.id === group).length, 1);
});

test('without the screens, the service asks for the settings itself so packets keep coming', async () => {
  const { node, service, s } = await connected();
  service.closeApp();
  node.rebooting = true;
  node.drop();
  await waitFor(() => service.state === 'waiting', 'waiting for the radio');
  node.rebooting = false;
  await waitFor(() => service.state === 'linked' && service.configSeen, 'linked and set up by the service');
  assert.equal(service.ownSetups, 1);
  const id = node.receiveText(PEERS[1].num, 'Still arriving', { toMe: true });
  await waitFor(() => service.notified.some((x) => x.text === 'Still arriving'), 'notified');
  assert.ok(service.journal.some((e) => e.kind === 'rx'), 'and saved');
  assert.ok(!s.messages.some((m) => m.id === id), 'the closed screens got nothing');
});

test('a reply and "mark read" from a notification reach the radio and the chat history', async () => {
  const { node, service, storage, s } = await connected();
  s.transport.commit();
  service.closeApp();
  const key = `dm:${PEERS[1].num}`;
  const id = await service.replyFromNotification(key, 'On my way');
  service.markReadFromNotification('ch:0');
  await sleep(20);
  const sent = node.written.find((w) => w.packet?.id === id);
  assert.ok(sent, 'the radio got the reply');
  assert.equal(sent.packet.to >>> 0, PEERS[1].num);
  assert.equal(new TextDecoder().decode(sent.packet.decoded.payload), 'On my way');

  service.openApp();
  const s2 = session(service, storage);
  await s2.transport.replay();
  const kinds = s2.journal.map((e) => e.kind);
  assert.deepEqual(kinds, ['read', 'sent', 'read']);
  const e = s2.journal.find((x) => x.kind === 'sent');
  assert.equal(e.key, key);

  // The chat shows it as a sent message; its receipt then finds it by id.
  const store = new ChatStore(memoryStorage());
  store.open('!9e2a4c11');
  store.add(sentMessage(e, ME));
  const chat = store.chat(key);
  assert.equal(chat.messages.length, 1);
  const m = chat.messages[0];
  assert.equal(m.dir, 'out');
  assert.equal(m.text, 'On my way');
  assert.equal(m.id, id);
  assert.equal(m.state, 'queued');
  store.receipt({ id, error: '', implicit: false, ack: {} });
  assert.equal(m.state, 'delivered');
  store.markReadUpTo('ch:0', 1000);
  assert.equal(store.chat('ch:0').lastRead, 1000);
  assert.deepEqual(fromBase64(e.text), new TextEncoder().encode('On my way'));
});

test('live packets that arrive before the saved ones are taken in wait their turn', async () => {
  const { node, service, storage, s } = await connected();
  s.transport.commit();
  service.closeApp();
  const early = node.receiveText(PEERS[1].num, 'first', { toMe: true });
  await waitFor(() => service.journal.some((e) => e.kind === 'rx'), 'saved');

  service.openApp();
  const s2 = session(service, storage);
  // The new screens listen before taking in the saved packets; a live one arrives meanwhile.
  service.attachDelayMs = 80;
  const r = s2.transport.replay();
  const late = node.receiveText(PEERS[1].num, 'second', { toMe: true });
  await r;
  await waitFor(() => s2.messages.some((m) => m.id === late), 'the live one');
  const order = s2.messages.filter((m) => m.id === early || m.id === late).map((m) => m.text);
  assert.deepEqual(order, ['first', 'second'], 'in order, each once');
});

test('the link drops and comes back by itself: the app waits without retrying, then sets up again', async () => {
  const { node, s } = await connected();
  node.rebooting = true;
  node.drop();
  await waitFor(() => s.mesh.state === 'waiting', 'waiting');
  assert.match(s.mesh.stateDetail, /Reconnects by itself/);
  await sleep(100);
  assert.equal(s.mesh.reconnectAttempt, 0, 'the app counts no tries; the service does the trying');
  node.rebooting = false;
  await waitFor(() => s.mesh.ready && !s.mesh.nodesLoading, 'ready again');
  assert.ok(s.mesh.stats.drops >= 1);
});

test('a radio out of reach when you tap Connect: the app waits, and connects when it is back', async () => {
  const node = new FakeNode();
  const service = new FakeService(node);
  const s = session(service, memoryStorage());
  node.rebooting = true;
  await s.mesh.connect();
  assert.equal(s.mesh.state, 'waiting');
  assert.match(s.mesh.stateDetail, /connects by itself/);
  node.rebooting = false;
  await waitFor(() => s.mesh.ready && !s.mesh.nodesLoading, 'connected once the radio is back');
});

test('Disconnect stops the service, and nothing reconnects', async () => {
  const { node, service, s } = await connected();
  await s.mesh.disconnect();
  assert.ok(service.calls.some((c) => c[0] === 'disconnect'));
  assert.equal(service.keep, false);
  assert.equal(s.mesh.state, 'disconnected');
  await sleep(100);
  assert.equal(s.mesh.state, 'disconnected');
  assert.ok(!node.device.gatt.connected);
});

test('the service starting a stuck link over counts as a drop: the app sets the radio up again', async () => {
  const { node, service, s } = await connected();
  const setups = node.written.filter((w) => w.want_config_id !== undefined).length;
  // What RadioLink does when an operation hangs: straight to a direct reconnect, no "waiting".
  service.state = 'connecting';
  for (const cb of service.listeners.get('state') || []) cb({ state: 'connecting', detail: '' });
  await waitFor(() => s.mesh.state === 'waiting', 'the app noticed');
  assert.equal(s.mesh.stateDetail, 'Reconnecting to your radio.');
  service.state = 'linked';
  for (const cb of service.listeners.get('state') || []) cb({ state: 'linked', detail: '' });
  await waitFor(() => s.mesh.ready && !s.mesh.nodesLoading, 'set up again');
  assert.ok(node.written.filter((w) => w.want_config_id !== undefined).length > setups, 'asked the radio for its settings again');
});

// ---- 0.4.1: opening the app while the service holds the link, and the service's log ----------

const RADIO = { id: 'AA:BB:CC:DD:EE:FF', name: 'Meshtastic_4c11' };

/** What the app does when it starts: take in what was saved, then connect to the last radio. */
async function reopen(service, storage) {
  service.openApp();
  const s = session(service, storage);
  await s.transport.replay();
  s.mesh.device = RADIO;
  s.mesh.reconnect();
  return s;
}

test('opening the app while the service holds the link: connected at once, settings read again quietly', async () => {
  const { node, service, storage, s } = await connected();
  s.transport.commit();
  service.closeApp();
  const connects = service.calls.filter((c) => c[0] === 'connect').length;
  const setups = node.written.filter((w) => w.want_config_id !== undefined).length;

  const s2 = await reopen(service, storage);
  await waitFor(() => s2.mesh.ready && !s2.mesh.nodesLoading, 'ready with the node list');
  assert.deepEqual(s2.states.slice(0, 3), ['checking', 'syncing', 'ready'], 'no Connecting or Loading on the way');
  for (const busy of ['connecting', 'configuring', 'reconnecting', 'waiting']) assert.ok(!s2.states.includes(busy), `never ${busy}`);
  assert.equal(service.calls.filter((c) => c[0] === 'connect').length, connects, 'no new Bluetooth connection');
  assert.ok(node.written.filter((w) => w.want_config_id !== undefined).length > setups, 'the settings were read again');
  assert.equal(s2.mesh.summary().longName, 'Test Tracker');
});

test('the settings step is marked while it runs, so the screens can show the saved copy meanwhile', async () => {
  const { service, storage, s } = await connected();
  s.transport.commit();
  service.closeApp();
  const s2 = await reopen(service, storage);
  const seen = [];
  s2.mesh.on('progress', () => {
    if (s2.mesh.state === 'syncing') seen.push(s2.mesh.settingsLoading);
  });
  await waitFor(() => s2.mesh.ready, 'ready');
  assert.ok(seen.length && seen.every(Boolean), 'loading while the settings arrive');
  assert.equal(s2.mesh.settingsLoading, false, 'and not after');
});

test('the link dropped in the moment between: Connecting after all, then set up as usual', async () => {
  const node = new FakeNode();
  const service = new FakeService(node);
  const storage = memoryStorage();
  const s = session(service, storage);
  // The first question says the link is up; by the time the app opens it, it isn't.
  const real = service.status.bind(service);
  let first = true;
  service.status = async () => {
    const st = await real();
    if (!first) return st;
    first = false;
    return { ...st, running: true, state: 'linked', deviceId: RADIO.id };
  };
  s.mesh.device = RADIO;
  await s.mesh.reconnect();
  await waitFor(() => s.mesh.ready && !s.mesh.nodesLoading, 'ready');
  const i = s.states.indexOf('syncing');
  assert.ok(i >= 0, 'looked connected at first');
  assert.ok(s.states.indexOf('connecting', i) > i, 'then Connecting');
  assert.ok(s.states.includes('configuring'), 'and the usual setup');
  assert.deepEqual(service.calls.filter((c) => c[0] === 'connect').length, 1);
});

test("the service's log: lines written while the app was closed show once, in order, and never again", async () => {
  const { service, storage, s } = await connected();
  const lines = (sess) => {
    const out = [];
    sess.transport.on('log', (l) => out.push(l));
    return out;
  };
  const live = lines(s);
  service.log('while open');
  assert.deepEqual(live, ['while open']);
  s.transport.commit();
  service.closeApp();
  service.log('Last run ended 12-09 15:00:12: Android ended it to free memory');
  service.log('Radio service restarted by Android after the app was ended');

  service.openApp();
  const s2 = session(service, storage);
  const got2 = lines(s2);
  await s2.transport.replay();
  assert.deepEqual(got2, ['Last run ended 12-09 15:00:12: Android ended it to free memory', 'Radio service restarted by Android after the app was ended'], 'only the lines not shown before');
  service.log('after');
  assert.deepEqual(got2.at(-1), 'after');

  service.openApp();
  const s3 = session(service, storage);
  const got3 = lines(s3);
  await s3.transport.replay();
  assert.deepEqual(got3, [], 'nothing twice');
  assert.equal(Number(storage.getItem('mm.radio.logSeq')), service.logN);

  // The app's data was cleared on the service's side: its numbers start again, and still show.
  service.clearLog();
  service.log('fresh start');
  service.openApp();
  const s4 = session(service, storage);
  const got4 = lines(s4);
  await s4.transport.replay();
  assert.deepEqual(got4, ['fresh start']);
});

test('live log lines that arrive before the saved ones wait their turn', async () => {
  const { service, storage, s } = await connected();
  s.transport.commit();
  service.closeApp();
  service.log('one');
  service.openApp();
  const s2 = session(service, storage);
  const got = [];
  s2.transport.on('log', (l) => got.push(l));
  service.attachDelayMs = 60;
  const r = s2.transport.replay();
  await sleep(10);
  service.log('two'); // live, while the saved lines are on their way
  await r;
  assert.deepEqual(got, ['one', 'two']);
});

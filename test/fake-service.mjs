// SPDX-License-Identifier: GPL-3.0-only
//
// A stand-in for the Android app's radio service and its plugin (android/app/src/main/java/
// org/meshmessenger/app/radio/), run against the simulated node, so the screens' side of the
// link (src/meshtastic/ble-service.js) can be tested without a phone. It copies what the
// service does:
//  - holds the link while the app's screens are closed, and reconnects by itself while kept
//  - journals every packet (seq, time) and hands frames to the screens while they're open
//  - asks for the radio's settings itself when the screens don't, so packets keep coming
//  - notifies (here: records) text messages while the app isn't on screen
//  - Reply and Mark read from a notification: sends, and journals what it did
//  - keeps its own numbered log (a file on the phone), handed over once per line
// The plugin's API: addListener, status, connect, disconnect, attach, ack, write.

import { pb, BROADCAST, PORT } from '../src/meshtastic/proto.js';
import { UUID } from '../src/meshtastic/ble.js';
import { toBase64, fromBase64 } from '../src/meshtastic/ble-service.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NONCE_SERVICE = 0x4d4d5356;

export class FakeService {
  constructor(node, { ownSetupAfterMs = 2000, retryMs = 30 } = {}) {
    this.node = node;
    this.ownSetupAfterMs = ownSetupAfterMs;
    this.retryMs = retryMs;
    this.listeners = new Map();
    this.uiOpen = true; // the plugin is loaded: the app's screens are open
    this.onScreen = true;
    this.journal = [];
    this.lastSeq = 0;
    this.state = 'idle';
    this.detail = '';
    this.running = false;
    this.keep = false;
    this.address = null;
    this.name = '';
    this.myNum = 0;
    this.configSeen = false;
    this.ownSetups = 0;
    this.calls = [];
    this.notified = [];
    this.sentIds = new Set();
    this.queue = Promise.resolve();
    this.subscribed = false;
    this.logLines = [];
    this.logN = 0;
    node.device.addEventListener('gattserverdisconnected', () => this.#dropped());
  }

  // ---- the app's screens ----------------------------------------------------------------

  /** The app was swiped away: the plugin and its listeners are gone; the service runs on. */
  closeApp() {
    this.uiOpen = false;
    this.onScreen = false;
    this.listeners = new Map();
  }

  /** The app was opened again: a new plugin, no listeners yet. */
  openApp() {
    this.listeners = new Map();
    this.uiOpen = true;
    this.onScreen = true;
  }

  // ---- the plugin's methods ----------------------------------------------------------------

  async addListener(event, cb) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(cb);
    return { remove: () => this.listeners.get(event)?.delete(cb) };
  }

  async status() {
    return { running: this.running, state: this.state, detail: this.detail, deviceId: this.address || '', name: this.name, keep: this.keep, last: this.lastSeq };
  }

  async connect({ deviceId, name }) {
    this.calls.push(['connect', deviceId]);
    this.running = true;
    this.keep = true;
    this.address = deviceId;
    this.name = name;
    this.#link(true);
    return this.status();
  }

  async disconnect() {
    this.calls.push(['disconnect']);
    this.keep = false;
    this.running = false;
    clearTimeout(this.retryTimer);
    if (this.node.device.gatt.connected) this.node.device.gatt.disconnect();
    this.#setState('idle');
  }

  async attach({ fromSeq = 0, logFrom = 0 } = {}) {
    const reset = fromSeq > this.lastSeq;
    const from = reset ? 0 : fromSeq;
    const logReset = logFrom > this.logN;
    const log = this.logLines.filter((l) => l.n > (logReset ? 0 : logFrom));
    const res = { ...(await this.status()), entries: this.journal.filter((e) => e.seq > from), reset, log, logReset };
    if (this.attachDelayMs) await sleep(this.attachDelayMs); // a slow bridge: live frames overtake it
    return res;
  }

  async ack({ seq }) {
    this.journal = this.journal.filter((e) => e.seq > seq);
  }

  async write({ data }) {
    if (this.state !== 'linked') throw new Error('Not connected to the radio');
    const bytes = fromBase64(data);
    try {
      const tr = pb.decode('ToRadio', bytes);
      if (tr.packet?.decoded?.portnum === PORT.TEXT) this.sentIds.add(tr.packet.id >>> 0);
    } catch {
      /* not ours to read */
    }
    await this.#write(bytes);
  }

  /** A line in the service's log: kept (as in its file) and sent to open screens. */
  log(line) {
    const l = { n: ++this.logN, line };
    this.logLines.push(l);
    this.#emit('log', l);
    return l;
  }

  /** The app's data was cleared: the log file starts again from 1. */
  clearLog() {
    this.logLines = [];
    this.logN = 0;
  }

  // ---- what a person does on a notification ------------------------------------------------

  async replyFromNotification(key, text) {
    this.#journal('read', { key });
    const dm = key.startsWith('dm:');
    const to = dm ? Number(key.slice(3)) >>> 0 : BROADCAST;
    const ch = dm ? 0 : Number(key.slice(3));
    const id = (Math.random() * 0xfffffff + 1) >>> 0;
    const payload = new TextEncoder().encode(text);
    this.sentIds.add(id);
    this.#journal('sent', { key, to: String(to), ch: String(ch), id: String(id), text: toBase64(payload), hops: '0' });
    await this.#write(pb.encode('ToRadio', { packet: { to, channel: ch, id, want_ack: true, decoded: { portnum: PORT.TEXT, payload } } }));
    return id;
  }

  markReadFromNotification(key) {
    this.#journal('read', { key });
  }

  // ---- the link -----------------------------------------------------------------------------

  async #link(fast) {
    if (this.state === 'linked' || this.linking) {
      this.#setState(this.state, this.detail);
      return;
    }
    this.linking = true;
    clearTimeout(this.retryTimer);
    if (fast) this.#setState('connecting');
    try {
      await this.node.device.gatt.connect();
      this.#setState('setting-up');
      const svc = await this.node.device.gatt.getPrimaryService(UUID.service);
      this.toRadio = await svc.getCharacteristic(UUID.toRadio);
      this.fromRadio = await svc.getCharacteristic(UUID.fromRadio);
      this.fromNum = await svc.getCharacteristic(UUID.fromNum);
      if (!this.subscribed) {
        this.subscribed = true;
        this.fromNum.addEventListener('characteristicvaluechanged', () => this.#drain());
      }
      await this.fromNum.startNotifications();
      this.linking = false;
      this.configSeen = false;
      this.#setState('linked');
      clearTimeout(this.ownTimer);
      if (!this.uiOpen) this.#ownSetup();
      else this.ownTimer = setTimeout(() => this.#ownSetup(), this.ownSetupAfterMs);
      this.#drain();
    } catch {
      this.linking = false;
      if (this.keep) {
        this.#setState('waiting', 'Out of range or turned off. Reconnects by itself.');
        this.retryTimer = setTimeout(() => this.#link(false), this.retryMs);
      }
    }
  }

  #dropped() {
    if (!this.keep || this.state !== 'linked') return;
    this.#setState('waiting', 'Out of range or turned off. Reconnects by itself.');
    this.retryTimer = setTimeout(() => this.#link(true), this.retryMs);
  }

  #ownSetup() {
    if (this.configSeen || this.state !== 'linked') return;
    this.ownSetups++;
    this.#write(pb.encode('ToRadio', { want_config_id: NONCE_SERVICE })).catch(() => {});
  }

  #write(bytes) {
    const run = this.queue.then(() => this.toRadio.writeValueWithResponse(bytes));
    this.queue = run.catch(() => {});
    return run.then(() => this.#drain());
  }

  #drain() {
    if (this.draining) {
      this.again = true;
      return;
    }
    this.draining = true;
    this.queue = this.queue.then(async () => {
      try {
        do {
          this.again = false;
          while (this.state === 'linked') {
            const dv = await this.fromRadio.readValue();
            if (!dv || dv.byteLength === 0) break;
            this.#onFrame(new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength)));
          }
        } while (this.again && this.state === 'linked');
      } catch {
        /* the link dropped */
      } finally {
        this.draining = false;
      }
    });
  }

  #onFrame(bytes) {
    const t = Date.now();
    let fr = null;
    try {
      fr = pb.decode('FromRadio', bytes);
    } catch {
      fr = null;
    }
    let seq = 0;
    if (!fr || fr.packet) seq = this.#journal('rx', { data: toBase64(bytes) }, t, false).seq;
    if (fr?.my_info) this.myNum = fr.my_info.my_node_num >>> 0;
    if (fr?.config_complete_id !== undefined) {
      this.configSeen = true;
      clearTimeout(this.ownTimer);
    }
    this.#emit('frame', { data: toBase64(bytes), seq, t });
    if (fr?.packet) this.#notify(fr.packet);
  }

  #notify(p) {
    if (!p.decoded || p.decoded.portnum !== PORT.TEXT || this.onScreen) return;
    const from = p.from >>> 0;
    const to = p.to >>> 0;
    if (from === this.myNum) return;
    const key = to === BROADCAST ? `ch:${p.channel ?? 0}` : to === this.myNum ? `dm:${from}` : null;
    if (!key) return;
    if (p.decoded.emoji && p.decoded.reply_id && !this.sentIds.has(p.decoded.reply_id >>> 0)) return;
    this.notified.push({ key, text: new TextDecoder().decode(p.decoded.payload) });
  }

  #journal(kind, fields, t = Date.now(), emit = true) {
    const e = { seq: ++this.lastSeq, t, kind, ...fields };
    this.journal.push(e);
    if (emit) this.#emit('journal', { entry: e });
    return e;
  }

  #setState(state, detail = '') {
    this.state = state;
    this.detail = detail;
    this.#emit('state', { state, detail });
  }

  #emit(event, data) {
    if (!this.uiOpen) return;
    for (const cb of this.listeners.get(event) || []) cb(data);
  }
}

export async function settle(ms = 20) {
  await sleep(ms);
}

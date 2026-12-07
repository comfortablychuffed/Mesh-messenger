// SPDX-License-Identifier: GPL-3.0-only
//
// Bluetooth link to a Meshtastic node in the Android app, through Android's own Bluetooth
// (the @capacitor-community/bluetooth-le plugin) instead of Chrome's Web Bluetooth. Same
// events and rules as ble.js: one operation at a time, FromRadio drained after every write
// and whenever FromNum notifies, no polling. Android asks for the PIN when the app pairs.
//
// Events: frame (Uint8Array), lost (link dropped), closed (we closed it), error (Error)

import { BleClient, ConnectionPriority } from '@capacitor-community/bluetooth-le';
import { Emitter } from '../lib/emitter.js';
import { withTimeout } from '../lib/util.js';
import { UUID } from './ble.js';

const OP_TIMEOUT_MS = 15000;
const PAIRING_TIMEOUT_MS = 90000;
const CONNECT_TIMEOUT_MS = 30000;
const MAX_FRAMES_PER_DRAIN = 2000;

export class NativeBleTransport extends Emitter {
  #queue = Promise.resolve();
  #draining = false;
  #again = false;
  #expectClose = false;
  #ready = false;
  #initialized = false;
  #device = null;
  #lastNum = null;

  /** @param client  the plugin's BleClient; tests pass a stand-in */
  constructor(log, client = BleClient) {
    super();
    this.log = log;
    this.ble = client;
  }

  static support() {
    return 'ok';
  }

  get connected() {
    return this.#ready;
  }

  async #init() {
    if (this.#initialized) return;
    await this.ble.initialize({ androidNeverForLocation: true });
    this.#initialized = true;
  }

  /** Android's list of nearby Meshtastic radios. */
  async pick({ any = false } = {}) {
    await this.#init();
    if (!(await this.ble.isEnabled().catch(() => true))) {
      await this.ble.requestEnable().catch(() => {});
    }
    try {
      const d = await this.ble.requestDevice(any ? { optionalServices: [UUID.service] } : { services: [UUID.service] });
      return { id: d.deviceId, name: d.name || '' };
    } catch (e) {
      if (/cancel|no device/i.test(e?.message || '')) {
        const err = new Error('No node was picked');
        err.name = 'NotFoundError';
        throw err;
      }
      throw e;
    }
  }

  async open(device) {
    await this.#init();
    this.#device = device;
    this.#ready = false;
    this.#lastNum = null;
    this.#expectClose = true;
    await this.ble.disconnect(device.id).catch(() => {});
    this.#expectClose = false;
    this.log?.info('event', `Connecting to ${device.name || 'the node'}`);
    await this.ble.connect(device.id, () => this.#onDisconnect(), { timeout: CONNECT_TIMEOUT_MS });
    try {
      if (!(await this.ble.isBonded(device.id))) {
        this.log?.info('event', 'Pairing. Android asks for the PIN now.');
        await this.ble.createBond(device.id, { timeout: PAIRING_TIMEOUT_MS });
      }
    } catch (e) {
      // Nodes set to "no PIN" don't need pairing; anything else shows up on the first read.
      this.log?.warn('event', `Pairing: ${e?.message || e}`);
    }
    await this.#op(() => this.ble.startNotifications(device.id, UUID.service, UUID.fromNum, (dv) => this.#onFromNum(dv)), PAIRING_TIMEOUT_MS, 'Subscribing to notifications');
    await this.ble.requestConnectionPriority(device.id, ConnectionPriority.CONNECTION_PRIORITY_BALANCED).catch(() => {});
    this.#ready = true;
    this.log?.info('event', 'Bluetooth link ready');
  }

  async write(bytes) {
    if (!this.#ready) throw new Error('Not connected to a node');
    const id = this.#device.id;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    await this.#op(() => this.ble.write(id, UUID.service, UUID.toRadio, dv), OP_TIMEOUT_MS, 'Writing to the node');
    this.drain();
  }

  async drain() {
    if (this.#draining) {
      this.#again = true;
      return;
    }
    this.#draining = true;
    try {
      do {
        this.#again = false;
        for (let i = 0; i < MAX_FRAMES_PER_DRAIN && this.#ready; i++) {
          const id = this.#device.id;
          const dv = await this.#op(() => this.ble.read(id, UUID.service, UUID.fromRadio), OP_TIMEOUT_MS, 'Reading from the node');
          if (!dv || dv.byteLength === 0) break;
          this.emit('frame', new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength)));
        }
      } while (this.#again && this.#ready);
    } catch (e) {
      if (this.#ready) this.emit('error', e);
    } finally {
      this.#draining = false;
    }
  }

  async close() {
    this.#expectClose = true;
    const was = this.#ready;
    this.#ready = false;
    const id = this.#device?.id;
    if (!id) return;
    if (was) await withTimeout(this.ble.stopNotifications(id, UUID.service, UUID.fromNum), 2000, 'Stopping notifications').catch(() => {});
    await this.ble.disconnect(id).catch(() => {});
    if (!was) return;
    this.emit('closed');
  }

  #op(fn, ms, what) {
    const run = () => withTimeout(Promise.resolve().then(fn), ms, what);
    const p = this.#queue.then(run, run);
    this.#queue = p.catch(() => {});
    return p;
  }

  #onDisconnect() {
    const expected = this.#expectClose;
    const was = this.#ready;
    this.#ready = false;
    if (!expected && was) this.emit('lost');
  }

  #onFromNum(dv) {
    const n = dv && dv.byteLength >= 4 ? dv.getUint32(0, true) : null;
    if (n !== null && this.#lastNum !== null && n < this.#lastNum) {
      this.log?.warn('event', `New-data counter went down (${this.#lastNum} to ${n}); the node may have restarted`);
    }
    if (n !== null) this.#lastNum = n;
    this.drain();
  }
}

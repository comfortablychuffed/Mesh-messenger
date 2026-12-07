// SPDX-License-Identifier: GPL-3.0-only
//
// Web Bluetooth link to a Meshtastic node, using the Meshtastic client API over BLE.
// - One GATT operation at a time, because Chrome rejects overlapping ones.
// - FromRadio is read until it returns 0 bytes ("drain"): after every write, and whenever
//   FromNum notifies. There is no polling, so phone and radio can idle between packets.
// - Pairing is left to Android: the first secured operation brings up its PIN dialog,
//   so those operations get a long timeout.
//
// Events: frame (Uint8Array), lost (link dropped), closed (we closed it), error (Error)

import { Emitter } from '../lib/emitter.js';
import { withTimeout, sleep } from '../lib/util.js';

export const UUID = {
  service: '6ba1b218-15a8-461f-9fa8-5dcae273eafd',
  toRadio: 'f75c76d2-129e-4dad-a1dd-7866124401e7',
  fromRadio: '2c55e69e-4993-11ed-b878-0242ac120002',
  fromNum: 'ed9da18c-a800-4f66-a670-aa7547e34453',
};

const OP_TIMEOUT_MS = 15000;
const PAIRING_TIMEOUT_MS = 90000;
const CONNECT_TIMEOUT_MS = 30000;
const MAX_FRAMES_PER_DRAIN = 2000;

export class BleTransport extends Emitter {
  #queue = Promise.resolve();
  #draining = false;
  #again = false;
  #expectClose = false;
  #secured = false;
  #device = null;
  #chars = null;
  #lastNum = null;

  constructor(log) {
    super();
    this.log = log;
  }

  /** 'ok', or why Web Bluetooth can't be used on this page. */
  static support() {
    if (typeof navigator === 'undefined' || !navigator.bluetooth) return 'missing';
    if (typeof window !== 'undefined' && !window.isSecureContext) return 'insecure';
    try {
      // Only "blocked" when the browser knows the feature and denies it (an embedding page
      // without allow="bluetooth"). Some builds don't list the feature at all.
      const policy = document.permissionsPolicy || document.featurePolicy;
      if (policy && policy.features().includes('bluetooth') && !policy.allowsFeature('bluetooth')) return 'blocked';
    } catch {
      /* older browsers have no policy API */
    }
    return 'ok';
  }

  get connected() {
    return !!(this.#chars && this.#device?.gatt?.connected);
  }

  /** Shows Chrome's device picker. Must run from a tap. */
  pick({ any = false } = {}) {
    const options = any
      ? { acceptAllDevices: true, optionalServices: [UUID.service] }
      : { filters: [{ services: [UUID.service] }] };
    return navigator.bluetooth.requestDevice(options);
  }

  async open(device) {
    if (this.#device && this.#device !== device) this.#device.removeEventListener('gattserverdisconnected', this.#onGattDisconnected);
    this.#device = device;
    device.removeEventListener('gattserverdisconnected', this.#onGattDisconnected);
    device.addEventListener('gattserverdisconnected', this.#onGattDisconnected);
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.#setup(device);
        return;
      } catch (e) {
        lastError = e;
        this.log?.warn('event', `Bluetooth setup attempt ${attempt} failed: ${e.message}`, { name: e.name });
        if (attempt < 2) {
          this.#expectClose = true;
          try { device.gatt.disconnect(); } catch { /* already down */ }
          await sleep(1500);
        }
      }
    }
    throw lastError;
  }

  async #setup(device) {
    this.#expectClose = false;
    this.#secured = false;
    this.#chars = null;
    this.#lastNum = null;
    this.log?.info('event', `Connecting to ${device.name || 'the node'}`);
    const server = await withTimeout(device.gatt.connect(), CONNECT_TIMEOUT_MS, 'Bluetooth connect');
    const service = await this.#op(() => server.getPrimaryService(UUID.service), OP_TIMEOUT_MS, 'Finding the Meshtastic service');
    const toRadio = await this.#op(() => service.getCharacteristic(UUID.toRadio), OP_TIMEOUT_MS, 'Finding ToRadio');
    const fromRadio = await this.#op(() => service.getCharacteristic(UUID.fromRadio), OP_TIMEOUT_MS, 'Finding FromRadio');
    const fromNum = await this.#op(() => service.getCharacteristic(UUID.fromNum), OP_TIMEOUT_MS, 'Finding FromNum');
    fromNum.removeEventListener('characteristicvaluechanged', this.#onFromNum);
    fromNum.addEventListener('characteristicvaluechanged', this.#onFromNum);
    this.log?.info('event', 'Subscribing to new-data notices. Android may ask for the Bluetooth PIN now.');
    await this.#op(() => fromNum.startNotifications(), PAIRING_TIMEOUT_MS, 'Subscribing to notifications');
    this.#chars = { toRadio, fromRadio, fromNum };
    this.log?.info('event', 'Bluetooth link ready');
  }

  async write(bytes) {
    const c = this.#chars;
    if (!c || !this.connected) throw new Error('Not connected to a node');
    const ch = c.toRadio;
    await this.#op(
      () => (ch.writeValueWithResponse ? ch.writeValueWithResponse(bytes) : ch.writeValue(bytes)),
      this.#secured ? OP_TIMEOUT_MS : PAIRING_TIMEOUT_MS,
      'Writing to the node',
    );
    this.#secured = true;
    this.drain();
  }

  /** Read FromRadio until the node has nothing more. Safe to call any time. */
  async drain() {
    if (this.#draining) {
      this.#again = true;
      return;
    }
    this.#draining = true;
    try {
      do {
        this.#again = false;
        for (let i = 0; i < MAX_FRAMES_PER_DRAIN && this.connected; i++) {
          const ch = this.#chars.fromRadio;
          const dv = await this.#op(() => ch.readValue(), this.#secured ? OP_TIMEOUT_MS : PAIRING_TIMEOUT_MS, 'Reading from the node');
          this.#secured = true;
          if (!dv || dv.byteLength === 0) break;
          this.emit('frame', new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength)));
        }
      } while (this.#again && this.connected);
    } catch (e) {
      if (this.connected) this.emit('error', e);
    } finally {
      this.#draining = false;
    }
  }

  async close() {
    this.#expectClose = true;
    const c = this.#chars;
    this.#chars = null;
    const gatt = this.#device?.gatt;
    if (c && gatt?.connected) {
      try {
        await withTimeout(c.fromNum.stopNotifications(), 2000, 'Stopping notifications');
      } catch {
        /* closing anyway */
      }
    }
    if (gatt?.connected) gatt.disconnect();
  }

  #op(fn, ms, what) {
    const run = () => withTimeout(Promise.resolve().then(fn), ms, what);
    const p = this.#queue.then(run, run);
    this.#queue = p.catch(() => {});
    return p;
  }

  #onGattDisconnected = () => {
    const expected = this.#expectClose;
    this.#chars = null;
    this.emit(expected ? 'closed' : 'lost');
  };

  #onFromNum = (event) => {
    const dv = event.target?.value;
    const n = dv && dv.byteLength >= 4 ? dv.getUint32(0, true) : null;
    if (n !== null && this.#lastNum !== null && n < this.#lastNum) {
      this.log?.warn('event', `New-data counter went down (${this.#lastNum} to ${n}); the node may have restarted`);
    }
    if (n !== null) this.#lastNum = n;
    this.drain();
  };
}

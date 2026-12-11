// SPDX-License-Identifier: GPL-3.0-only
//
// The Android app's link to the radio, through the app's own radio service
// (android/app/src/main/java/org/meshmessenger/app/radio/). The service holds the Bluetooth
// link whether or not these screens are open, reconnects by itself, saves every packet in a
// journal until the screens have taken it in, and posts message notifications. This transport:
//  - picks a radio with Android's Bluetooth list (the @capacitor-community/bluetooth-le plugin)
//  - asks the service to connect; open() resolves once the link is up (true if it already was:
//    the service kept it while the app was closed, so the app is connected at once)
//  - passes frames on; packets carry their journal number (seq) and the time the service got them
//  - replay() hands over what the journal holds that these screens haven't taken in yet: packets
//    that arrived while the app was closed, and replies or "mark read" done from a notification.
//    Live packets wait until the first replay, so everything arrives once and in order.
//  - commit() tells the service what the screens saved, so it can drop it
//
//  - passes on the service's log: its lines are numbered and kept in a file on the phone, so
//    lines written while the app was closed show once, when it opens
//
// Events: frame ({bytes, t, seq, replay}), lost ({detail, keepsTrying}), back (the service
// reconnected by itself), closed, journal (entry), log (line from the service)

import { Emitter } from '../lib/emitter.js';
import { UUID } from './ble.js';

const OPEN_TIMEOUT_MS = 150000; // a connect (30 s), pairing (90 s) and setup
const SEQ_KEY = 'mm.radio.seq';
const LOG_SEQ_KEY = 'mm.radio.logSeq';
const HOLD_MAX_MS = 60000;
const ATTEMPT = new Set(['connecting', 'setting-up', 'pairing']);

export function fromBase64(s) {
  const bin = atob(s || '');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function toBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

const same = (a, b) => String(a || '').toUpperCase() === String(b || '').toUpperCase();

const BROADCAST = 0xffffffff;
const textDecoder = new TextDecoder();

/** A reply sent from a notification, as the message the chat shows (like one sendText makes). */
export function sentMessage(e, myNum = 0) {
  const to = Number(e.to) >>> 0;
  const bytes = fromBase64(e.text);
  return {
    id: Number(e.id) >>> 0, dir: 'out', from: myNum >>> 0, to, channel: Number(e.ch) || 0,
    text: textDecoder.decode(bytes), bytes: bytes.length, t: e.t, sentAt: e.t, state: 'queued', queuedAt: e.t,
    reason: '', dm: to !== BROADCAST, replyId: 0, emoji: false, hopLimit: Number(e.hops) || undefined,
  };
}

export class ServiceTransport extends Emitter {
  /** The service reconnects by itself; the adapter waits for 'back' instead of retrying. */
  autoReconnects = true;
  #radio;
  #ble;
  #storage;
  #listening = null;
  #linked = false;
  #state = 'idle';
  #opening = null;
  #seq = 0;
  #saved = 0;
  #holding = true;
  #holdSince = Date.now();
  #held = [];
  #closing = false;
  #logSeen = 0;
  #logHolding = true;
  #logHeld = [];

  /**
   * @param log   the app's log
   * @param radio the Radio plugin (or a stand-in in tests)
   * @param ble   the @capacitor-community/bluetooth-le BleClient, for picking a radio
   * @param storage  where the journal number the screens saved is kept
   */
  constructor(log, { radio, ble, storage }) {
    super();
    this.log = log;
    this.#radio = radio;
    this.#ble = ble;
    this.#storage = storage;
    this.#saved = Number(storage?.getItem(SEQ_KEY)) || 0;
    this.#seq = this.#saved;
    this.#logSeen = Number(storage?.getItem(LOG_SEQ_KEY)) || 0;
  }

  static support() {
    return 'ok';
  }

  get connected() {
    return this.#linked;
  }

  /** The service's state: idle, connecting, pairing, setting-up, linked, waiting, bluetooth-off, failed. */
  get serviceState() {
    return this.#state;
  }

  #listen() {
    if (!this.#listening) {
      const r = this.#radio;
      this.#listening = Promise.all([
        r.addListener('frame', (e) => this.#onFrame(e)),
        r.addListener('state', (e) => this.#onState(e)),
        r.addListener('journal', (e) => this.#take(e.entry)),
        r.addListener('log', (e) => this.#onLog(e)),
      ]);
    }
    return this.#listening;
  }

  /** Android's list of nearby Meshtastic radios. */
  async pick({ any = false } = {}) {
    await this.#ble.initialize({ androidNeverForLocation: true });
    if (!(await this.#ble.isEnabled().catch(() => true))) {
      await this.#ble.requestEnable().catch(() => {});
    }
    try {
      const d = await this.#ble.requestDevice(any ? { optionalServices: [UUID.service] } : { services: [UUID.service] });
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

  /** Whether the service holds the link to this radio right now. A quick question; it connects nothing. */
  async linkedTo(device) {
    await this.#listen();
    const st = await this.#radio.status();
    this.#state = st.state;
    return !!(st.running && st.state === 'linked' && same(st.deviceId, device?.id));
  }

  /**
   * Connect (or find the service already connected). Resolves when the link is up: true if it
   * already was, so the radio only needs its settings read again, not a new connection.
   * onConnecting runs when a real connect starts.
   */
  async open(device, { onConnecting } = {}) {
    await this.#listen();
    this.#closing = false;
    const st = await this.#radio.status();
    this.#state = st.state;
    if (st.running && st.state === 'linked' && same(st.deviceId, device.id)) {
      this.#linked = true;
      return true;
    }
    this.#linked = false;
    onConnecting?.();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#finishOpen(serviceError('The radio did not answer. It connects by itself when it is in range.', true)), OPEN_TIMEOUT_MS);
      this.#opening = { resolve, reject, timer, tried: false };
      this.#radio.connect({ deviceId: device.id, name: device.name || '' }).catch((e) => this.#finishOpen(serviceError(e?.message || String(e), false)));
    });
    return false;
  }

  #finishOpen(err) {
    const o = this.#opening;
    if (!o) return;
    this.#opening = null;
    clearTimeout(o.timer);
    if (err) o.reject(err);
    else o.resolve();
  }

  async write(bytes) {
    await this.#radio.write({ data: toBase64(bytes) });
  }

  /** Disconnect for good (the person tapped Disconnect): the service stops. */
  async close() {
    this.#closing = true;
    const was = this.#linked;
    this.#linked = false;
    this.#finishOpen(serviceError('Disconnected', false));
    await this.#radio.disconnect();
    if (was) this.emit('closed');
  }

  #onState({ state, detail = '' }) {
    this.#state = state;
    const o = this.#opening;
    if (o) {
      if (state === 'linked') {
        this.#linked = true;
        this.#finishOpen(null);
      } else if (ATTEMPT.has(state)) {
        o.tried = true;
      } else if (state === 'failed') {
        this.#finishOpen(serviceError(detail || "Couldn't connect to the radio.", false));
      } else if (state === 'bluetooth-off') {
        this.#finishOpen(serviceError('Bluetooth is off. Turn it on, and the app connects by itself.', true));
      } else if ((state === 'waiting' || state === 'idle') && o.tried) {
        this.#finishOpen(serviceError(state === 'idle' ? 'Disconnected' : 'Could not reach the radio. It connects by itself when it is in range and turned on.', state !== 'idle'));
      }
      return;
    }
    if (state === 'linked') {
      if (!this.#linked) {
        this.#linked = true;
        this.emit('back');
      }
      return;
    }
    // Any other state means the link is down, even when the service goes straight to
    // reconnecting (it starts a stuck link over that way): the radio needs setting up again.
    if (this.#linked) {
      this.#linked = false;
      if (this.#closing || state === 'idle') return;
      let text = detail || 'Out of range or turned off. Reconnects by itself.';
      if (state === 'bluetooth-off') text = 'Bluetooth is off. Turn it on, and the app reconnects by itself.';
      else if (ATTEMPT.has(state)) text = 'Reconnecting to your radio.';
      this.emit('lost', { detail: text, keepsTrying: state !== 'failed' });
    } else if (state === 'failed') {
      this.emit('lost', { detail: detail || "Couldn't connect to the radio.", keepsTrying: false });
    }
  }

  #onFrame({ data, seq = 0, t = Date.now() }) {
    const f = { bytes: fromBase64(data), t, seq };
    if (seq) {
      if (this.#holding) {
        this.#held.push({ seq, frame: f });
        if (Date.now() - this.#holdSince > HOLD_MAX_MS) this.#release();
        return;
      }
      if (seq <= this.#seq) return;
      this.#seq = seq;
    }
    this.emit('frame', f);
  }

  /** A journal entry made while the screens were open: a reply or "mark read" from a notification. */
  #take(entry) {
    if (!entry?.seq) return;
    if (this.#holding) {
      this.#held.push({ seq: entry.seq, entry });
      return;
    }
    if (entry.seq <= this.#seq) return;
    this.#seq = entry.seq;
    this.#emitEntry(entry, false);
  }

  #emitEntry(e, replay) {
    if (e.kind === 'rx') this.emit('frame', { bytes: fromBase64(e.data), t: e.t, seq: e.seq, replay });
    else this.emit('journal', e);
  }

  /**
   * Take in what the service saved after the last entry these screens took in. Returns how many
   * entries came. Safe to call any time; the app calls it at start and after each setup.
   */
  async replay() {
    await this.#listen();
    const res = await this.#radio.attach({ fromSeq: this.#seq, logFrom: this.#logSeen });
    if (res.logReset) this.#logSeen = 0;
    for (const l of res.log || []) this.#showLog(l);
    this.#releaseLog();
    if (res.reset) {
      this.#seq = 0;
      this.#saved = 0;
    }
    let n = 0;
    for (const e of res.entries || []) {
      if (e.seq <= this.#seq) continue;
      this.#seq = e.seq;
      this.#emitEntry(e, true);
      n++;
    }
    this.#release();
    if (res.state) this.#state = res.state;
    return n;
  }

  #release() {
    this.#holding = false;
    const held = this.#held.sort((a, b) => a.seq - b.seq);
    this.#held = [];
    for (const h of held) {
      if (h.seq <= this.#seq) continue;
      this.#seq = h.seq;
      if (h.frame) this.emit('frame', h.frame);
      else this.#emitEntry(h.entry, false);
    }
  }

  /** A line from the service's log. Until the first replay, live lines wait, so the log stays in order. */
  #onLog(e) {
    if (this.#logHolding && Date.now() - this.#holdSince < HOLD_MAX_MS) {
      this.#logHeld.push(e);
      return;
    }
    this.#releaseLog();
    this.#showLog(e);
  }

  #releaseLog() {
    if (!this.#logHolding) return;
    this.#logHolding = false;
    const held = this.#logHeld.sort((a, b) => (Number(a?.n) || 0) - (Number(b?.n) || 0));
    this.#logHeld = [];
    for (const l of held) this.#showLog(l);
  }

  /** Each numbered line shows once, also across app restarts; an unnumbered one (older service) always. */
  #showLog(l) {
    if (typeof l === 'string') {
      this.emit('log', l);
      return;
    }
    const n = Number(l?.n) || 0;
    if (n) {
      if (n <= this.#logSeen) return;
      this.#logSeen = n;
      try {
        this.#storage?.setItem(LOG_SEQ_KEY, String(n));
      } catch {
        /* the line may show again next time */
      }
    }
    this.emit('log', l?.line ?? '');
  }

  /** The screens saved everything taken in so far: the service may drop it. */
  commit() {
    if (this.#seq <= this.#saved) return;
    this.#saved = this.#seq;
    try {
      this.#storage?.setItem(SEQ_KEY, String(this.#saved));
    } catch {
      /* the service keeps the entries; they come again and are skipped as duplicates */
    }
    this.#radio.ack({ seq: this.#saved }).catch(() => {});
  }
}

/** An error whose message is ready to show; keepsTrying: the service goes on trying by itself. */
function serviceError(message, keepsTrying) {
  const e = new Error(message);
  e.name = 'ServiceError';
  e.keepsTrying = keepsTrying;
  return e;
}

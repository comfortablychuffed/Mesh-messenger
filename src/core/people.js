// SPDX-License-Identifier: GPL-3.0-only
//
// What the phone keeps about other radios, per radio of yours: saved contacts, nicknames,
// the last position each radio shared, and where your phone was when you heard it.
// Stored on this phone only, under mm.people.<your node ID>.

import { Emitter } from '../lib/emitter.js';
import { distance } from '../lib/geo.js';

const PREFIX = 'mm.people.';
const SAVE_DELAY_MS = 2000;
const MAX_HEARD = 20; // spots per radio
const MAX_PEOPLE = 600;
const HEARD_GAP_MS = 10 * 60 * 1000; // a new spot at most every 10 minutes per radio...
const HEARD_MOVE_M = 250; // ...unless the phone moved this far
export const NICK_MAX = 40;

export class PeopleStore extends Emitter {
  constructor(storage) {
    super();
    this.storage = storage;
    this.profile = null;
    this.map = new Map();
    this.timer = 0;
  }

  open(profile) {
    if (profile === this.profile) return;
    if (this.profile) this.saveNow();
    this.profile = profile;
    this.map = new Map();
    try {
      const raw = JSON.parse(this.storage.getItem(PREFIX + profile) || '{}');
      for (const [k, v] of Object.entries(raw)) if (v && typeof v === 'object') this.map.set(Number(k) >>> 0, v);
    } catch {
      /* start empty */
    }
    this.emit('changed');
  }

  get(num) {
    return this.map.get(num >>> 0) || null;
  }

  #entry(num) {
    num >>>= 0;
    let e = this.map.get(num);
    if (!e) {
      e = {};
      this.map.set(num, e);
    }
    return e;
  }

  nick(num) {
    return this.get(num)?.nick || '';
  }

  setNick(num, nick) {
    const clean = [...String(nick || '').replace(/\s+/g, ' ').trim()].slice(0, NICK_MAX).join('');
    const e = this.#entry(num);
    if (clean) e.nick = clean;
    else delete e.nick;
    this.#changed();
    return clean;
  }

  isSaved(num) {
    return !!this.get(num)?.saved;
  }

  /** Saved on the phone at once; `fav` says what the radio should hold once it can be told. */
  setSaved(num, saved) {
    const e = this.#entry(num);
    if (saved) {
      e.saved = true;
      e.savedAt = e.savedAt || Date.now();
    } else {
      delete e.saved;
      delete e.savedAt;
    }
    e.fav = !!saved; // wanted on the radio; cleared by favSynced()
    e.favPending = true;
    this.#changed();
  }

  /** The radio now holds what the phone wanted. */
  favSynced(num) {
    const e = this.get(num);
    if (!e?.favPending) return;
    delete e.favPending;
    this.#changed();
  }

  /** Saved contacts whose favourite flag still has to reach the radio. */
  pendingFavs() {
    const out = [];
    for (const [num, e] of this.map) if (e.favPending) out.push({ num, fav: !!e.fav });
    return out;
  }

  /** A radio marked as a favourite on the radio itself counts as saved here too. */
  adoptFavourite(num) {
    const e = this.#entry(num);
    if (e.saved || e.favPending) return false;
    e.saved = true;
    e.savedAt = Date.now();
    e.fav = true;
    this.#changed();
    return true;
  }

  /** Keep the newest position a radio shared. */
  notePosition(num, pos) {
    if (!pos) return false;
    const e = this.#entry(num);
    const t = pos.t || 0;
    if (e.pos && (e.pos.t || 0) > t) return false;
    if (e.pos && e.pos.lat === pos.lat && e.pos.lon === pos.lon && e.pos.t === t && e.pos.bits === pos.bits) return false;
    e.pos = { lat: round(pos.lat), lon: round(pos.lon), t, bits: pos.bits || 0, ...(pos.alt !== undefined ? { alt: pos.alt } : {}) };
    this.#changed();
    return true;
  }

  /** Where the phone was when it heard a radio over the air. */
  noteHeard(num, spot) {
    if (!spot || !Number.isFinite(spot.lat) || !Number.isFinite(spot.lon)) return false;
    const e = this.#entry(num);
    const list = e.heard || (e.heard = []);
    const last = list.at(-1);
    if (last && spot.t - last.t < HEARD_GAP_MS && distance(last, spot) < HEARD_MOVE_M) {
      // Same place, soon after: keep the better signal so the spot reads as the best heard there.
      if (spot.snr !== undefined && (last.snr === undefined || spot.snr > last.snr)) last.snr = spot.snr;
      last.t = spot.t;
      this.scheduleSave();
      return false;
    }
    list.push({
      lat: round(spot.lat), lon: round(spot.lon), t: spot.t,
      ...(spot.acc ? { acc: Math.round(spot.acc) } : {}),
      ...(spot.hops !== undefined ? { hops: spot.hops } : {}),
      ...(spot.snr !== undefined ? { snr: spot.snr } : {}),
    });
    if (list.length > MAX_HEARD) list.splice(0, list.length - MAX_HEARD);
    this.#changed();
    return true;
  }

  /** Forget where the phone heard radios, for everyone. Positions they shared stay. */
  clearHeard() {
    for (const e of this.map.values()) delete e.heard;
    this.#changed();
  }

  #changed() {
    this.emit('changed');
    this.scheduleSave();
  }

  scheduleSave() {
    if (!this.timer) this.timer = setTimeout(() => this.saveNow(), SAVE_DELAY_MS);
  }

  saveNow() {
    clearTimeout(this.timer);
    this.timer = 0;
    if (!this.profile) return;
    if (this.map.size > MAX_PEOPLE) this.#trim();
    const out = {};
    for (const [num, e] of this.map) if (Object.keys(e).length) out[num] = e;
    try {
      this.storage.setItem(PREFIX + this.profile, JSON.stringify(out));
    } catch {
      /* storage full: keeps working in memory */
    }
  }

  /** Drop the radios heard longest ago, never saved contacts or nicknames. */
  #trim() {
    const last = (e) => Math.max(e.pos?.t ? e.pos.t * 1000 : 0, e.heard?.at(-1)?.t || 0);
    const drop = [...this.map].filter(([, e]) => !e.saved && !e.nick).sort((a, b) => last(a[1]) - last(b[1]));
    for (const [num] of drop.slice(0, this.map.size - MAX_PEOPLE)) this.map.delete(num);
  }
}

const round = (x) => Math.round(x * 1e6) / 1e6;

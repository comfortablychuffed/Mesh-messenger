// SPDX-License-Identifier: GPL-3.0-only
//
// Chats kept on the phone, one set per radio, so history is there before the radio
// connects and survives a reload. Network-neutral: messages use the shared model from
// core/adapter.js. Writes are batched (one save a couple of seconds after a change, and
// when the page hides), so a busy mesh doesn't keep the phone writing.
//
// Chat keys: "ch:<channel index>" for a group, "dm:<node number>" for a direct chat.
// The outbox: a message written while the radio is away is kept with state "waiting" and
// sent, oldest first, when the radio is back.

import { Emitter } from '../lib/emitter.js';

const PREFIX = 'mm.chats.';
const KEEP_FIELDS = [
  'id', 'local', 'dir', 'from', 'fromName', 'fromShort', 'to', 'channel', 'text', 'bytes', 't', 'rxTime', 'held', 'dm', 'hops', 'snr', 'rssi',
  'viaMqtt', 'pkc', 'hopStart', 'hopLimit', 'relay', 'transport', 'replyId', 'emoji', 'state', 'reason', 'sentAt',
  'queuedAt', 'relayedAt', 'deliveredAt', 'failedAt', 'noreplyAt', 'ack', 'airMs', 'limit',
];
// States that can't change any more once the app is gone; others are unknown after a reload.
const SETTLED = new Set(['waiting', 'queued', 'relayed', 'delivered', 'failed', 'noreply', undefined]);

/** When a message happened: a message the radio held is placed at the time it arrived there. */
export const msgTime = (m) => (m.held && m.rxTime ? m.rxTime * 1000 : m.t);

/** Reactions are short messages that point at another one; they show under it. */
export const isReaction = (m) => !!(m.emoji && m.replyId);

/** A stable reference to a message for the screens (sent ones by id, unsent by local number). */
export const refOf = (m) => (m.id ? `i${m.id >>> 0}:${(m.from ?? 0) >>> 0}` : `l${m.local}`);

export class ChatStore extends Emitter {
  constructor(storage, { perChat = 300, saveDelayMs = 2000 } = {}) {
    super();
    this.storage = storage;
    this.perChat = perChat;
    this.saveDelayMs = saveDelayMs;
    this.profile = null;
    this.chats = new Map();
    this.timer = 0;
    this.localSeq = 0;
  }

  /** Switch to the chats of one radio ("!9e2a4c11"). Saves the current set first. */
  open(profile) {
    if (profile === this.profile) return;
    this.saveNow();
    this.profile = profile;
    this.chats = new Map();
    let data = null;
    try {
      data = JSON.parse(this.storage.getItem(PREFIX + profile) || 'null');
    } catch {
      data = null;
    }
    for (const c of data?.chats || []) {
      const chat = this.chat(c.key);
      Object.assign(chat, { lastRead: c.lastRead || 0, hops: c.hops || 0, muted: !!c.muted, draft: c.draft || '' });
      chat.messages = (c.messages || []).map((m) => (SETTLED.has(m.state) ? m : { ...m, state: 'unknown' }));
      this.localSeq = Math.max(this.localSeq, ...chat.messages.map((m) => m.local || 0));
    }
    this.emit('changed');
  }

  chat(key) {
    let c = this.chats.get(key);
    if (!c) {
      const [kind, v] = key.split(':');
      c = { key, kind: kind === 'dm' ? 'dm' : 'channel', index: kind === 'ch' ? Number(v) : null, peer: kind === 'dm' ? Number(v) >>> 0 : null, messages: [], lastRead: 0, hops: 0, muted: false, draft: '' };
      this.chats.set(key, c);
    }
    return c;
  }

  static keyFor(m) {
    if (!m.dm) return `ch:${m.channel ?? 0}`;
    return `dm:${(m.dir === 'in' ? m.from : m.to) >>> 0}`;
  }

  /** Add a message (incoming, or sent by the adapter). Duplicates are ignored. */
  add(m) {
    const chat = this.chat(ChatStore.keyFor(m));
    const dup = chat.messages.some((x) => (m.local && x.local === m.local) || (x.id && x.id === m.id && x.from === m.from && x.dir === m.dir));
    if (dup) return chat;
    const list = chat.messages;
    let i = list.length;
    const t = msgTime(m);
    while (i > 0 && msgTime(list[i - 1]) > t) i--;
    list.splice(i, 0, m);
    if (list.length > this.perChat) list.splice(0, list.length - this.perChat);
    this.changed(chat.key);
    return chat;
  }

  /** A message object changed in place (delivery state); just save and tell the screens. */
  touch(m) {
    this.changed(ChatStore.keyFor(m));
  }

  /** A receipt for a message sent before a reload. */
  receipt({ id, error, implicit, ack }) {
    for (const chat of this.chats.values()) {
      const m = chat.messages.find((x) => x.dir === 'out' && x.id === id);
      if (!m) continue;
      const now = Date.now();
      if (error) Object.assign(m, { state: 'failed', reason: error, failedAt: now });
      else if (implicit) {
        if (!['delivered'].includes(m.state)) Object.assign(m, { state: 'relayed', relayedAt: m.relayedAt || now });
      } else Object.assign(m, { state: 'delivered', deliveredAt: now, ack });
      this.changed(chat.key);
      return m;
    }
    return null;
  }

  /** A message written while the radio is away. */
  queue(key, { text, bytes, to, channel, dm, replyId = 0, emoji = false }) {
    const m = {
      local: ++this.localSeq, id: 0, dir: 'out', from: 0, to, channel, text, bytes, t: Date.now(), dm,
      state: 'waiting', reason: '', replyId, emoji,
    };
    this.chat(key);
    return this.add(m) && m;
  }

  waiting() {
    const out = [];
    for (const chat of this.chats.values()) for (const m of chat.messages) if (m.state === 'waiting') out.push({ chat, m });
    return out.sort((a, b) => a.m.t - b.m.t);
  }

  unread(chat) {
    let n = 0;
    for (let i = chat.messages.length - 1; i >= 0; i--) {
      const m = chat.messages[i];
      if (msgTime(m) <= chat.lastRead) break;
      if (m.dir === 'in' && !isReaction(m)) n++;
    }
    return n;
  }

  markRead(key) {
    const chat = this.chats.get(key);
    if (!chat) return;
    const last = chat.messages.at(-1);
    const t = Math.max(Date.now(), last ? msgTime(last) : 0);
    if (chat.lastRead >= t - 1000 && this.unread(chat) === 0) return;
    chat.lastRead = t;
    this.changed(key);
  }

  /** Marked read somewhere else (a notification's Mark read) at time t: only what came before counts. */
  markReadUpTo(key, t) {
    const chat = this.chat(key);
    if (chat.lastRead >= t) return;
    chat.lastRead = t;
    this.changed(key);
  }

  /** A message sent outside the screens (a reply from a notification) couldn't go out. */
  markFailed(id, reason = '') {
    for (const chat of this.chats.values()) {
      const m = chat.messages.find((x) => x.dir === 'out' && x.id === id);
      if (!m) continue;
      Object.assign(m, { state: 'failed', reason: reason || 'Not sent', failedAt: Date.now() });
      this.changed(chat.key);
      return m;
    }
    return null;
  }

  setMeta(key, patch) {
    Object.assign(this.chat(key), patch);
    this.changed(key);
  }

  changed(key) {
    this.emit('changed', key);
    this.scheduleSave();
  }

  /** Save soon without telling the screens (a draft being typed). */
  scheduleSave() {
    if (!this.timer) this.timer = setTimeout(() => this.saveNow(), this.saveDelayMs);
  }

  /** Find a message by the reference the screens use: "l<local>" or "i<id>:<from>". */
  find(chat, ref) {
    if (!chat || !ref) return null;
    if (ref[0] === 'l') return chat.messages.find((m) => m.local === Number(ref.slice(1))) || null;
    const [id, from] = ref.slice(1).split(':').map(Number);
    return chat.messages.find((m) => m.id === id && (m.from >>> 0) === (from >>> 0)) || null;
  }

  saveNow() {
    clearTimeout(this.timer);
    this.timer = 0;
    if (!this.profile) return;
    const chats = [...this.chats.values()].map((c) => ({
      key: c.key, lastRead: c.lastRead, hops: c.hops || undefined, muted: c.muted || undefined, draft: c.draft || undefined,
      messages: c.messages.map(slim),
    }));
    try {
      this.storage.setItem(PREFIX + this.profile, JSON.stringify({ v: 1, chats }));
    } catch {
      // Storage full: drop the oldest half of every chat and try once more.
      for (const c of chats) c.messages = c.messages.slice(Math.floor(c.messages.length / 2));
      try {
        this.storage.setItem(PREFIX + this.profile, JSON.stringify({ v: 1, chats }));
      } catch {
        /* history stays in memory for this session */
        return;
      }
    }
    this.emit('saved');
  }
}

// Zero means "none" for these, so it isn't stored; for hops it is a real value.
const ZERO_IS_NONE = new Set(['held', 'relay', 'replyId', 'local', 'rxTime']);

function slim(m) {
  const o = {};
  for (const k of KEEP_FIELDS) {
    const v = m[k];
    if (v === undefined || v === null || v === '' || v === false || (v === 0 && ZERO_IS_NONE.has(k))) continue;
    o[k] = v;
  }
  return o;
}

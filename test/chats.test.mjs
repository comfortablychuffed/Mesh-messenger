// SPDX-License-Identifier: GPL-3.0-only
// Chats kept on the phone: per radio, ordered by time, unread counts, the offline outbox,
// receipts that arrive after a reload, and the size cap.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatStore, msgTime, isReaction } from '../src/core/chats.js';

class MemoryStorage {
  constructor() { this.map = new Map(); this.writes = 0; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.writes++; this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

const BC = 0xffffffff;
const msg = (o) => ({ dir: 'in', from: 0x1a2b3c4d, to: BC, channel: 0, text: 'hi', bytes: 2, t: Date.now(), dm: false, id: Math.floor(Math.random() * 1e9), ...o });

test('messages land in the right chat, in time order, without duplicates', () => {
  const s = new ChatStore(new MemoryStorage(), { saveDelayMs: 1 });
  s.open('!9e2a4c11');
  const a = msg({ t: 2000 });
  s.add(a);
  s.add(msg({ t: 1500, text: 'earlier' }));
  s.add(a);
  s.add(msg({ dm: true, to: 0x9e2a4c11, from: 0x5e6f7081, t: 3000 }));
  s.add(msg({ dir: 'out', dm: true, from: 0x9e2a4c11, to: 0x5e6f7081, t: 4000 }));
  s.add(msg({ held: 3600, rxTime: 1, t: 5000, text: 'held' }));
  assert.deepEqual(s.chat('ch:0').messages.map((m) => m.text), ['held', 'earlier', 'hi'], 'a held message sorts by when the radio got it');
  assert.equal(s.chat('dm:1584361601').messages.length, 2, 'both directions of a DM share one chat');
  assert.equal(msgTime({ held: 10, rxTime: 5, t: 99 }), 5000);
});

test('history is saved per radio and comes back after a reload', async () => {
  const storage = new MemoryStorage();
  const s = new ChatStore(storage, { saveDelayMs: 5 });
  s.open('!9e2a4c11');
  s.add(msg({ text: 'kept', hops: 0, hopLimit: 0 }));
  const sending = msg({ dir: 'out', text: 'in flight', state: 'sending' });
  s.add(sending);
  s.setMeta('ch:0', { hops: 2, muted: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(storage.writes >= 1);
  const s2 = new ChatStore(storage);
  s2.open('!9e2a4c11');
  const ch = s2.chat('ch:0');
  assert.deepEqual(ch.messages.map((m) => m.text), ['kept', 'in flight']);
  assert.equal(ch.messages[0].hops, 0, 'zero hops is kept');
  assert.equal(ch.messages[0].hopLimit, 0);
  assert.equal(ch.messages[1].state, 'unknown', 'a message still sending when the app closed is unknown');
  assert.equal(ch.hops, 2);
  assert.equal(ch.muted, true);
  const other = new ChatStore(storage);
  other.open('!00000001');
  assert.equal(other.chats.size, 0, 'another radio has its own chats');
});

test('unread counts skip reactions and clear when read', () => {
  const s = new ChatStore(new MemoryStorage());
  s.open('!a');
  const first = msg({ text: 'one', t: Date.now() - 5000 });
  s.add(first);
  s.add(msg({ text: '👍', emoji: true, replyId: first.id, t: Date.now() - 4000 }));
  s.add(msg({ text: 'two', t: Date.now() - 3000 }));
  s.add(msg({ dir: 'out', text: 'mine', t: Date.now() - 2000 }));
  const chat = s.chat('ch:0');
  assert.equal(s.unread(chat), 2);
  assert.ok(isReaction(chat.messages[1]));
  s.markRead('ch:0');
  assert.equal(s.unread(chat), 0);
});

test('the outbox keeps messages written while away, oldest first', () => {
  const s = new ChatStore(new MemoryStorage());
  s.open('!a');
  const a = s.queue('ch:1', { text: 'first', bytes: 5, to: BC, channel: 1, dm: false });
  const b = s.queue('dm:42', { text: 'second', bytes: 6, to: 42, channel: 0, dm: true });
  assert.equal(a.state, 'waiting');
  assert.deepEqual(s.waiting().map((w) => w.m.text), ['first', 'second']);
  assert.equal(s.chat('dm:42').messages[0], b);
  Object.assign(a, { id: 777, state: 'sending' }); // what the adapter does with the record
  s.add(a);
  assert.equal(s.chat('ch:1').messages.length, 1, 'the sent record is the same message, not a copy');
  assert.deepEqual(s.waiting().map((w) => w.m.text), ['second']);
});

test('a receipt after a reload updates the old message', () => {
  const s = new ChatStore(new MemoryStorage());
  s.open('!a');
  const m = msg({ dir: 'out', dm: true, from: 1, to: 42, id: 555, state: 'queued' });
  s.add(m);
  assert.equal(s.receipt({ id: 555, from: 42, error: '', implicit: false, ack: { hops: 2 } }), m);
  assert.equal(m.state, 'delivered');
  assert.equal(m.ack.hops, 2);
  assert.equal(s.receipt({ id: 999, from: 42, error: '', implicit: false }), null);
});

test('each chat keeps its newest messages up to the cap', () => {
  const s = new ChatStore(new MemoryStorage(), { perChat: 50 });
  s.open('!a');
  for (let i = 0; i < 120; i++) s.add(msg({ text: `m${i}`, t: 1000 + i }));
  const list = s.chat('ch:0').messages;
  assert.equal(list.length, 50);
  assert.equal(list[0].text, 'm70');
  assert.equal(list.at(-1).text, 'm119');
});

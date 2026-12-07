// SPDX-License-Identifier: GPL-3.0-only
// When a message alerts and how: system notifications in the background (Android app),
// grouped per chat, silent for muted chats and your own messages, Reply and Mark read.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier, notificationId } from '../src/ui/notify.js';

function world({ visible = false, route = { name: 'chats', params: {} } } = {}) {
  globalThis.document = { visibilityState: visible ? 'visible' : 'hidden', getElementById: () => null };
  const shown = [];
  const cancelled = [];
  let onAction = null;
  const platform = {
    notify: {
      show: (n) => shown.push(n),
      cancel: (id) => cancelled.push(id),
      onAction: (cb) => { onAction = cb; },
    },
  };
  const chats = new Map();
  const sent = [];
  const read = [];
  const app = {
    stack: [route],
    muted: new Set(),
    nameOf: (n) => (n === 7 ? 'Trail Hiker' : `!${n}`),
    describe(key) {
      if (!chats.has(key)) chats.set(key, { messages: [] });
      const chat = chats.get(key);
      return key.startsWith('dm:') ? { kind: 'dm', title: 'Trail Hiker', chat, muted: app.muted.has(key) } : { kind: 'channel', title: 'LongFast', chat, muted: app.muted.has(key) };
    },
    store: { unread: (c) => c.messages.length, markRead: (k) => read.push(k) },
    send: (k, t) => sent.push([k, t]),
    openChat: () => {},
  };
  const n = createNotifier(app, platform);
  const msg = (m) => {
    const key = m.dm ? `dm:${m.from}` : `ch:${m.channel}`;
    app.describe(key).chat.messages.push(m);
    n.message(m);
  };
  return { n, app, shown, cancelled, sent, read, msg, act: (a) => onAction(a) };
}

test('background messages become one notification per chat, with the latest lines', () => {
  const w = world();
  w.msg({ dir: 'in', dm: true, from: 7, text: 'Leaving at 7', id: 1 });
  w.msg({ dir: 'in', dm: true, from: 7, text: 'Bring water', id: 2 });
  w.msg({ dir: 'in', dm: false, channel: 0, from: 7, text: 'Anyone copy?', id: 3 });
  assert.equal(w.shown.length, 3);
  const [a, b, c] = w.shown;
  assert.equal(a.id, b.id, 'the same chat keeps one notification');
  assert.notEqual(a.id, c.id);
  assert.deepEqual(b.lines, ['Leaving at 7', 'Bring water']);
  assert.equal(b.summary, '2 new messages');
  assert.equal(b.direct, true);
  assert.equal(c.body, 'Trail Hiker: Anyone copy?');
  assert.equal(c.direct, false);
  assert.equal(a.id, notificationId('dm:7'));
});

test('muted chats, your own messages and reactions to others stay silent', () => {
  const w = world();
  w.app.muted.add('ch:0');
  w.msg({ dir: 'in', dm: false, channel: 0, from: 7, text: 'muted group', id: 1 });
  w.msg({ dir: 'out', dm: true, from: 1, to: 7, text: 'mine', id: 2 });
  w.msg({ dir: 'in', dm: true, from: 7, text: '👍', emoji: true, replyId: 99, id: 3 });
  assert.equal(w.shown.length, 0);
  const chat = w.app.describe('dm:7').chat;
  chat.messages.push({ dir: 'out', id: 50, text: 'see you' });
  w.msg({ dir: 'in', dm: true, from: 7, text: '❤️', emoji: true, replyId: 50, id: 4 });
  assert.equal(w.shown.length, 1, 'a reaction to your own message alerts');
  assert.equal(w.shown[0].body, 'Reacted ❤️');
});

test('no notification for the chat you are looking at', () => {
  const w = world({ visible: true, route: { name: 'thread', params: { key: 'dm:7' } } });
  w.msg({ dir: 'in', dm: true, from: 7, text: 'hi', id: 1 });
  assert.equal(w.shown.length, 0);
});

test('Reply sends from the notification; Mark read clears it', () => {
  const w = world();
  w.msg({ dir: 'in', dm: true, from: 7, text: 'Dinner at 6?', id: 1 });
  w.act({ action: 'reply', input: ' Yes, see you ', extra: { key: 'dm:7' } });
  assert.deepEqual(w.sent, [['dm:7', 'Yes, see you']]);
  assert.deepEqual(w.read, ['dm:7']);
  assert.deepEqual(w.cancelled, [notificationId('dm:7')]);
  w.msg({ dir: 'in', dm: false, channel: 0, from: 7, text: 'Anyone?', id: 2 });
  w.act({ action: 'read', input: '', extra: { key: 'ch:0' } });
  assert.deepEqual(w.read, ['dm:7', 'ch:0']);
  assert.equal(w.cancelled.length, 2);
});

// SPDX-License-Identifier: GPL-3.0-only
// When a message alerts inside the app: a pop-up while the app is on screen, nothing while it
// is in the background (the Android radio service posts the notification then), silent for
// muted chats, your own messages, reactions to others, the open chat and saved messages taken
// in later. Opening a chat clears its notification.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../src/ui/notify.js';

function world({ visible = true, route = { name: 'chats', params: {} } } = {}) {
  const popup = { hidden: true, innerHTML: '' };
  globalThis.document = { visibilityState: visible ? 'visible' : 'hidden', getElementById: (id) => (id === 'popup' ? popup : null) };
  const cleared = [];
  const platform = { notificationCleared: (k) => cleared.push(k) };
  const chats = new Map();
  const app = {
    stack: [route],
    muted: new Set(),
    nameOf: (n) => (n === 7 ? 'Trail Hiker' : `!${n}`),
    describe(key) {
      if (!chats.has(key)) chats.set(key, { messages: [] });
      const chat = chats.get(key);
      return key.startsWith('dm:') ? { kind: 'dm', title: 'Trail Hiker', chat, muted: app.muted.has(key) } : { kind: 'channel', title: 'LongFast', chat, muted: app.muted.has(key) };
    },
  };
  const n = createNotifier(app, platform);
  const shown = () => (popup.hidden ? '' : popup.innerHTML);
  const msg = (m) => {
    const key = m.dm ? `dm:${m.from}` : `ch:${m.channel}`;
    app.describe(key).chat.messages.push(m);
    popup.hidden = true;
    popup.innerHTML = '';
    n.message(m);
    return shown();
  };
  return { n, app, msg, cleared };
}

test('on screen, a message in another chat pops up with who sent it', () => {
  const w = world();
  assert.match(w.msg({ dir: 'in', dm: true, from: 7, text: 'Leaving at 7', id: 1 }), /Trail Hiker.*Leaving at 7/);
  assert.match(w.msg({ dir: 'in', dm: false, channel: 0, from: 7, text: 'Anyone copy?', id: 2 }), /LongFast.*Trail Hiker: Anyone copy\?/);
});

test('in the background the app shows nothing itself: the radio service notifies', () => {
  const w = world({ visible: false });
  assert.equal(w.msg({ dir: 'in', dm: true, from: 7, text: 'hi', id: 1 }), '');
});

test('muted chats, your own messages and reactions to others stay silent', () => {
  const w = world();
  w.app.muted.add('ch:0');
  assert.equal(w.msg({ dir: 'in', dm: false, channel: 0, from: 7, text: 'muted group', id: 1 }), '');
  assert.equal(w.msg({ dir: 'out', dm: true, from: 1, to: 7, text: 'mine', id: 2 }), '');
  assert.equal(w.msg({ dir: 'in', dm: true, from: 7, text: '👍', emoji: true, replyId: 99, id: 3 }), '');
  w.app.describe('dm:7').chat.messages.push({ dir: 'out', id: 50, text: 'see you' });
  assert.match(w.msg({ dir: 'in', dm: true, from: 7, text: '❤️', emoji: true, replyId: 50, id: 4 }), /Reacted ❤️/, 'a reaction to your own message alerts');
});

test('no pop-up for the chat you are looking at, or for saved messages taken in later', () => {
  const w = world({ route: { name: 'thread', params: { key: 'dm:7' } } });
  assert.equal(w.msg({ dir: 'in', dm: true, from: 7, text: 'hi', id: 1 }), '');
  assert.equal(w.msg({ dir: 'in', dm: false, channel: 0, from: 7, text: 'while you were away', id: 2, replayed: true }), '', 'it was notified when it arrived');
});

test('opening a chat clears its notification', () => {
  const w = world();
  w.n.cleared('dm:7');
  assert.deepEqual(w.cleared, ['dm:7']);
});

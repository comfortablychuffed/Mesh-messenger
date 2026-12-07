// SPDX-License-Identifier: GPL-3.0-only
//
// New-message alerts, like a text: a pop-up at the top of the app when a message arrives in
// another chat, and in the Android app a system notification while the app is in the
// background, with Reply and Mark read. Sound, vibration and Do Not Disturb are the phone's
// own settings (Android notification categories "Direct messages" and "Group messages").
// Muted chats stay silent. Messages you sent from another app on the same radio don't alert.

import { esc, icon, $ } from './common.js';

const POPUP_MS = 4500;
const MAX_LINES = 5;

/** A stable notification number for a chat (Android wants a 32-bit integer). */
export function notificationId(key) {
  let h = 2166136261;
  for (const c of key) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return (h >>> 1) || 1;
}

export function createNotifier(app, platform) {
  const pending = new Map(); // chat key → lines shown in its notification
  let popupTimer = 0;

  function textFor(m, d) {
    const who = m.fromName || app.nameOf(m.from);
    if (m.emoji && m.replyId) return d.kind === 'dm' ? `Reacted ${m.text}` : `${who} reacted ${m.text}`;
    return d.kind === 'dm' ? m.text : `${who}: ${m.text}`;
  }

  function popup(key, title, text) {
    const el = $('popup');
    if (!el) return;
    el.innerHTML = `<button type="button" class="popup-card" data-act="open-chat" data-key="${esc(key)}">${icon('msg', 's20')}<span><b>${esc(title)}</b><span>${esc(text)}</span></span></button><button type="button" class="popup-x" data-act="popup-close" aria-label="Dismiss">${icon('x', 's18')}</button>`;
    el.hidden = false;
    clearTimeout(popupTimer);
    popupTimer = setTimeout(() => { el.hidden = true; }, POPUP_MS);
  }

  /** Called for every new message the radio hands over. */
  function message(m) {
    if (m.dir !== 'in') return;
    const key = m.dm ? `dm:${m.from >>> 0}` : `ch:${m.channel}`;
    const d = app.describe(key);
    if (d.muted) return;
    // A reaction only alerts when it is to something you wrote.
    if (m.emoji && m.replyId) {
      const target = d.chat.messages.find((x) => x.id === m.replyId);
      if (!target || target.dir !== 'out') return;
    }
    const route = app.stack.at(-1);
    const visible = document.visibilityState === 'visible';
    if (visible && route?.name === 'thread' && route.params.key === key) return;
    const text = textFor(m, d);
    if (visible) {
      popup(key, d.title, text);
      return;
    }
    if (!platform.notify) return;
    const lines = [...(pending.get(key) || []), text].slice(-MAX_LINES);
    pending.set(key, lines);
    const unread = app.store.unread(d.chat);
    platform.notify.show({
      id: notificationId(key),
      title: d.title,
      body: text,
      lines,
      summary: unread > 1 ? `${unread} new messages` : '',
      direct: d.kind === 'dm',
      extra: { key },
    });
  }

  /** The chat was opened or read: its notification goes. */
  function cleared(key) {
    if (!pending.has(key)) return;
    pending.delete(key);
    platform.notify?.cancel(notificationId(key));
  }

  platform.notify?.onAction(({ action, input, extra }) => {
    const key = extra?.key;
    if (!key) return;
    if (action === 'reply' && input.trim()) {
      app.send(key, input.trim());
      app.store.markRead(key);
      cleared(key);
    } else if (action === 'read') {
      app.store.markRead(key);
      cleared(key);
    } else if (action === 'tap') {
      app.openChat(key);
    }
  });

  return { message, cleared, popup };
}

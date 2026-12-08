// SPDX-License-Identifier: GPL-3.0-only
//
// New-message alerts, like a text. While the app is on screen: a pop-up at the top when a
// message arrives in another chat. Otherwise the Android app's radio service posts the system
// notification itself, with Reply and Mark read, whether or not these screens are open
// (android/app/src/main/java/org/meshmessenger/app/radio/MessageNotifier.java); sound,
// vibration and Do Not Disturb are the phone's own settings. Muted chats stay silent.
// Messages you sent from another app on the same radio don't alert.

import { esc, icon, $ } from './common.js';

const POPUP_MS = 4500;

export function createNotifier(app, platform) {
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
    // Off screen, the radio service notifies; a saved message taken in later was notified then.
    if (document.visibilityState !== 'visible' || m.replayed) return;
    const key = m.dm ? `dm:${m.from >>> 0}` : `ch:${m.channel}`;
    const d = app.describe(key);
    if (d.muted) return;
    // A reaction only alerts when it is to something you wrote.
    if (m.emoji && m.replyId) {
      const target = d.chat.messages.find((x) => x.id === m.replyId);
      if (!target || target.dir !== 'out') return;
    }
    const route = app.stack.at(-1);
    if (route?.name === 'thread' && route.params.key === key) return;
    popup(key, d.title, textFor(m, d));
  }

  /** The chat was opened or read: its notification goes. */
  function cleared(key) {
    platform.notificationCleared?.(key);
  }

  return { message, cleared, popup };
}

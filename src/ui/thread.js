// SPDX-License-Identifier: GPL-3.0-only
// One chat: a group (channel) or a direct chat. Bubbles with names, hops, replies,
// reactions and delivery ticks; tap a message for its delivery details, hold it to react
// or reply. The compose box counts UTF-8 bytes against the radio's real limit.

import { BROADCAST } from '../meshtastic/proto.js';
import { msgTime, isReaction, refOf } from '../core/chats.js';
import { utf8Length, ago } from '../lib/util.js';
import {
  $, esc, icon, pill, colorIndex, kindTag, timeOf, dayLabel, sameDay, hopsWord, awayText, gap, toast,
} from './common.js';

const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const TICK = {
  waiting: ['clock', 'tick', 'Waiting for your radio'],
  sending: ['clock', 'tick', 'Sending to your radio'],
  queued: ['check', 'tick', 'Your radio has it'],
  relayed: ['check2', 'tick', 'A relay repeated it'],
  delivered: ['check2', 'tick done', 'Their radio confirmed it'],
};

/** Bytes that fit, live from the radio when connected, else from what we know offline. */
export function limitFor(app, d, reply) {
  const to = d.kind === 'dm' ? d.peer : BROADCAST;
  if (app.mesh.ready) return app.mesh.textLimit({ to, reply });
  return (d.kind === 'dm' && d.pkc ? 220 : 232) - (reply ? 5 : 0);
}

export function noticeHtml(app, d) {
  const s = app.summary();
  if (d.kind === 'channel') {
    if (!d.exists) return `<p class="notice warn">${icon('alert')}This group isn't on your radio now. Its messages are kept here.</p>`;
    if (d.isPublic) {
      const online = s?.okToMqtt ? ', and internet gateways may post them online' : '';
      return `<p class="notice public">${icon('globe')}Public group. Anyone with a radio on ${esc(d.title)} can read these messages${online}.</p>`;
    }
    return `<p class="notice private">${icon('lock')}Private group. Only radios with this group's key can read these messages.</p>`;
  }
  if (d.pkc) return `<p class="notice private">${icon('lock')}Private. Only you and ${esc(d.title)} can read this. Your two radios encrypt it end to end.</p>`;
  const via = d.viaChannel ? d.viaChannel.name : 'the primary channel';
  const who = d.isPublic ? `anyone on ${esc(via)}` : `anyone with the ${esc(via)} key`;
  return `<p class="notice public">${icon('globe')}Not end to end. ${esc(d.title)}'s radio hasn't shared its key yet, so this uses the ${esc(via)} key and ${who} could read it.</p>`;
}

/** Max hops a message in this chat will use. */
export function effectiveHops(app, d) {
  return d.chat.hops || app.summary()?.hopLimit || 3;
}

export function ThreadScreen(app, { key }) {
  const { store } = app;
  const el = document.createElement('div');
  el.className = 'screen thread';
  el.innerHTML = `
    <div class="bar">
      <button type="button" class="icon-btn" data-act="back" aria-label="Back to chats">${icon('back', 's24')}</button>
      <button type="button" class="title" data-act="info"><span class="av-slot"></span><span class="lines"><span class="line1"><h1></h1><span class="pill-slot"></span></span><span class="sub"></span></span></button>
    </div>
    <div class="scroll" tabindex="-1"><div class="msgs" aria-live="polite"></div></div>
    <div class="compose">
      <div class="replying" hidden><div><b></b><span></span></div><button type="button" class="icon-btn" data-act="reply-cancel" aria-label="Cancel reply">${icon('x')}</button></div>
      <div class="row">
        <div class="box"><label class="sr" for="draft">Message</label><textarea id="draft" rows="1" enterkeyhint="enter"></textarea><span class="count" hidden></span></div>
        <button type="button" class="send" data-act="send" aria-label="Send" disabled>${icon('send')}</button>
      </div>
    </div>`;
  const scroll = el.querySelector('.scroll');
  const list = el.querySelector('.msgs');
  const ta = el.querySelector('#draft');
  const count = el.querySelector('.count');
  const sendBtn = el.querySelector('.send');
  let replyTo = null;
  let first = true;
  let press = null;
  let suppressUntil = 0; // the click that ends a long press must not also open Message info
  let sheetFor = null;

  const d0 = app.describe(key);
  ta.value = d0.chat.draft || '';
  ta.placeholder = `Message ${d0.title}`;

  function autosize() {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`;
  }

  function renderCompose() {
    const d = app.describe(key);
    const limit = limitFor(app, d, !!replyTo);
    const used = utf8Length(ta.value);
    const left = limit - used;
    count.hidden = used === 0;
    count.textContent = left >= 0 ? `${left} left` : `${-left} too long`;
    count.className = `count${left < 0 ? ' over' : left < 20 ? ' near' : ''}`;
    sendBtn.disabled = used === 0 || left < 0;
  }

  function renderHeader() {
    const d = app.describe(key);
    const s = app.summary();
    el.querySelector('.av-slot').innerHTML = d.avatar('md');
    el.querySelector('h1').textContent = d.title;
    el.querySelector('.pill-slot').innerHTML = pill(d.isPublic);
    let sub;
    if (d.kind === 'channel') {
      sub = app.mesh.ready && s?.online !== undefined ? `${s.online} radios heard in 2 h · tap for info` : 'Tap for group info';
    } else {
      const parts = [];
      if (d.hopsAway !== undefined) parts.push(awayText(d.hopsAway).replace(/^in/, 'In'));
      if (d.lastHeard) parts.push(`heard ${ago(d.lastHeard)}`);
      sub = parts.join(' · ') || 'Tap for contact info';
    }
    if (d.muted) sub = `Muted · ${sub}`;
    el.querySelector('.sub').textContent = sub;
  }

  function tickHtml(m) {
    const t = TICK[m.state];
    if (t) return `<span class="${t[1]}" role="img" aria-label="${t[2]}">${icon(t[0], 's16')}</span>`;
    if (m.state === 'failed' || m.state === 'noreply') return `<span class="bad" role="img" aria-label="Not delivered">${icon('alert', 's16')}</span>`;
    return '';
  }

  function quoteHtml(chat, m) {
    if (!m.replyId) return '';
    const target = chat.messages.find((x) => x.id === m.replyId);
    if (!target) return `<span class="quote"><b>Reply</b><span>to a message that isn't on this phone</span></span>`;
    const who = target.dir === 'out' ? 'You' : app.people.nick(target.from) || target.fromName || app.nameOf(target.from);
    return `<span class="quote"><b>${esc(who)}</b><span>${esc(target.text)}</span></span>`;
  }

  function reactsHtml(list2) {
    if (!list2?.length) return '';
    const groups = new Map();
    for (const r of list2) {
      const g = groups.get(r.text) || { n: 0, mine: false };
      g.n++;
      if (r.dir === 'out') g.mine = true;
      groups.set(r.text, g);
    }
    return `<div class="reacts">${[...groups].map(([e, g]) => `<span class="react${g.mine ? ' mine' : ''}">${esc(e)}${g.n > 1 ? ` ${g.n}` : ''}</span>`).join('')}</div>`;
  }

  function bubbleHtml(d, m, prev, reacts) {
    const t = msgTime(m);
    const mine = m.dir === 'out';
    const group = d.kind === 'channel';
    const cont = !mine && prev && prev.dir === 'in' && prev.from === m.from && t - msgTime(prev) < 5 * 60000;
    const ref = refOf(m);
    const meta = [timeOf(t)];
    if (!mine) {
      if (group && m.hops !== undefined && !m.viaMqtt) meta.push(hopsWord(m.hops));
      if (m.viaMqtt) meta.push('via internet');
      if (m.held) meta.push(`waited ${gap(m.held * 1000)}`);
    } else if (m.state === 'unknown') {
      meta.push('status unknown');
    }
    let who = '';
    let avatar = '';
    if (group && !mine) {
      const c = app.contact(m.from);
      const name = c.nick || m.fromName || c.name;
      if (!cont) who = `<span class="who n${colorIndex(m.from)}">${esc(name)}${kindTag(c.kind)}</span>`;
      avatar = cont ? '<span class="av-space"></span>' : `<button type="button" class="av-btn" data-act="open-profile" data-num="${m.from >>> 0}" aria-label="Profile of ${esc(name)}">${app.avatarOf(m.from, 'sm')}</button>`;
    }
    const fail = mine && (m.state === 'failed' || m.state === 'noreply')
      ? `<button type="button" class="fail-note" data-act="retry" data-ref="${ref}">${icon('alert', 's14')}Not delivered. Tap to retry</button>` : '';
    return `<div class="msg ${mine ? 'out' : 'in'}${cont ? ' cont' : ''}">${avatar}<div class="col">
      <button type="button" class="bubble" data-act="msg" data-ref="${ref}">${who}${quoteHtml(d.chat, m)}<span class="text">${esc(m.text)}</span><span class="meta">${esc(meta.join(' · '))}${mine ? tickHtml(m) : ''}</span></button>
      ${reactsHtml(reacts)}${fail}</div></div>`;
  }

  function renderMessages() {
    const d = app.describe(key);
    const chat = d.chat;
    const parts = [noticeHtml(app, d)];
    if (d.kind === 'dm' && d.hopsAway !== undefined && d.hopsAway > effectiveHops(app, d)) {
      parts.push(`<p class="notice warn">${icon('alert')}${esc(d.title)} is ${awayText(d.hopsAway)}, more than your max hops (${effectiveHops(app, d)}). Messages may not reach them. <button type="button" class="link-btn" data-act="info">Change</button></p>`);
    }
    const reacts = new Map();
    for (const m of chat.messages) {
      if (!isReaction(m)) continue;
      if (!reacts.has(m.replyId)) reacts.set(m.replyId, []);
      reacts.get(m.replyId).push(m);
    }
    let prev = null;
    let prevT = 0;
    let shown = 0;
    for (const m of chat.messages) {
      if (isReaction(m)) continue;
      const t = msgTime(m);
      if (!prevT || !sameDay(prevT, t)) {
        parts.push(`<div class="day">${esc(dayLabel(t))}</div>`);
        prev = null;
      }
      parts.push(bubbleHtml(d, m, prev, m.id ? reacts.get(m.id) : null));
      prev = m;
      prevT = t;
      shown++;
    }
    if (!shown) parts.push(`<p class="empty">${d.kind === 'channel' ? 'No messages in this group yet.' : 'No messages yet. Say hello.'}</p>`);
    const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120;
    list.innerHTML = parts.join('');
    if (first || nearBottom) scroll.scrollTop = scroll.scrollHeight;
    first = false;
    if (document.visibilityState === 'visible') store.markRead(key);
  }

  function setReply(m) {
    replyTo = m;
    const bar = el.querySelector('.replying');
    bar.hidden = !m;
    if (m) {
      bar.querySelector('b').textContent = m.dir === 'out' ? 'Replying to yourself' : `Replying to ${app.people.nick(m.from) || m.fromName || app.nameOf(m.from)}`;
      bar.querySelector('span').textContent = m.text;
      ta.focus();
    }
    renderCompose();
  }

  async function send() {
    const text = ta.value;
    if (!text.trim()) return;
    const d = app.describe(key);
    if (utf8Length(text) > limitFor(app, d, !!replyTo)) return;
    const replyId = replyTo?.id || 0;
    ta.value = '';
    d.chat.draft = '';
    store.scheduleSave();
    setReply(null);
    autosize();
    renderCompose();
    try {
      await app.send(key, text, { replyId });
      scroll.scrollTop = scroll.scrollHeight;
    } catch (e) {
      ta.value = text;
      renderCompose();
      toast(e.message);
    }
  }

  // ---- hold a message: react, reply, copy, info --------------------------------------

  function openSheet(ref) {
    const chat = store.chat(key);
    const m = store.find(chat, ref);
    if (!m) return;
    sheetFor = ref;
    const sent = !!m.id;
    const sheet = $('sheet');
    sheet.innerHTML = `<div class="sheet" role="dialog" aria-label="Message actions">
      <div class="reactions">${QUICK.map((e) => `<button type="button" data-act="react" data-e="${e}" aria-label="React ${e}"${sent ? '' : ' disabled'}>${e}</button>`).join('')}</div>
      <button type="button" class="item" data-act="reply"${sent ? '' : ' disabled'}>${icon('reply')}Reply</button>
      <button type="button" class="item" data-act="copy">${icon('copy')}Copy text</button>
      <button type="button" class="item" data-act="info-msg">${icon('info')}Message info</button>
    </div>`;
    sheet.hidden = false;
  }

  function closeSheet() {
    $('sheet').hidden = true;
    $('sheet').innerHTML = '';
    sheetFor = null;
    suppressUntil = 0;
  }

  const onSheetClick = (ev) => {
    if (ev.target.id === 'sheet') closeSheet();
  };
  $('sheet').addEventListener('click', onSheetClick);

  list.addEventListener('pointerdown', (ev) => {
    const b = ev.target.closest('.bubble');
    if (!b) return;
    press = { x: ev.clientX, y: ev.clientY, timer: setTimeout(() => { suppressUntil = Date.now() + 700; openSheet(b.dataset.ref); }, 480) };
  });
  const cancelPress = () => {
    if (press) clearTimeout(press.timer);
    press = null;
  };
  list.addEventListener('pointerup', cancelPress);
  list.addEventListener('pointercancel', cancelPress);
  list.addEventListener('pointermove', (ev) => {
    if (press && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > 10) cancelPress();
  });
  list.addEventListener('contextmenu', (ev) => {
    const b = ev.target.closest('.bubble');
    if (!b) return;
    ev.preventDefault();
    cancelPress();
    suppressUntil = Date.now() + 700;
    openSheet(b.dataset.ref);
  });

  ta.addEventListener('input', () => {
    autosize();
    renderCompose();
    store.chat(key).draft = ta.value;
    store.scheduleSave();
  });

  return {
    el,
    shown() {
      autosize();
      renderCompose();
      scroll.scrollTop = scroll.scrollHeight;
    },
    update(dirty) {
      if (dirty.has('all') || dirty.has('device') || dirty.has('nodes') || dirty.has('status')) {
        renderHeader();
        renderCompose();
      }
      if (dirty.has('all') || dirty.has('chats') || dirty.has('device') || dirty.has('nodes')) renderMessages();
    },
    act(name, target) {
      const chat = store.chat(key);
      switch (name) {
        case 'send': send(); return true;
        case 'info': {
          const d = app.describe(key);
          if (d.kind === 'dm') app.go('profile', { num: d.peer });
          else app.go('chatinfo', { key });
          return true;
        }
        case 'close-sheet': closeSheet(); return true;
        case 'msg':
          if (Date.now() < suppressUntil) return true;
          app.go('msginfo', { key, ref: target.dataset.ref });
          return true;
        case 'retry': {
          const m = store.find(chat, target.dataset.ref);
          if (m) app.retry(key, m);
          return true;
        }
        case 'react': {
          const m = store.find(chat, sheetFor);
          closeSheet();
          if (m) app.react(key, m, target.dataset.e);
          return true;
        }
        case 'reply': {
          const m = store.find(chat, sheetFor);
          closeSheet();
          if (m) setReply(m);
          return true;
        }
        case 'copy': {
          const m = store.find(chat, sheetFor);
          closeSheet();
          if (m) navigator.clipboard?.writeText(m.text).then(() => toast('Copied'), () => toast("Couldn't copy"));
          return true;
        }
        case 'info-msg': {
          const ref = sheetFor;
          closeSheet();
          app.go('msginfo', { key, ref });
          return true;
        }
        case 'reply-cancel': setReply(null); return true;
        default: return false;
      }
    },
    destroy() {
      closeSheet();
      $('sheet').removeEventListener('click', onSheetClick);
      const chat = store.chat(key);
      if (chat.draft !== ta.value) {
        chat.draft = ta.value;
        store.scheduleSave();
      }
    },
  };
}

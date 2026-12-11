// SPDX-License-Identifier: GPL-3.0-only
// The Chats tab: one list of group chats (channels) and direct chats, newest first, each
// labelled Public or Private, with unread counts, mute and the last message.

import { isReaction } from '../core/chats.js';
import { esc, icon, pill, listTime } from './common.js';

const FILTERS = [['all', 'All'], ['unread', 'Unread'], ['groups', 'Groups'], ['direct', 'Direct']];
const BUSY = new Set(['picking', 'connecting', 'configuring', 'reconnecting']);
// The Android radio service kept the link while the app was closed: the app checks that for a
// moment ('checking'), then is connected and quietly reads the radio's settings ('syncing').
const UP = new Set(['ready', 'syncing']);

/** The radio chip and banner text for the connection state. */
export function radioStatus(app) {
  const mesh = app.mesh;
  const s = app.summary();
  const st = mesh.state;
  let dot = '';
  let label = s ? s.shortName || s.longName || 'Radio' : 'No radio';
  if (UP.has(st)) dot = 'ok';
  else if (BUSY.has(st) || st === 'waiting') dot = 'busy';
  else if (st === 'error') dot = 'bad';
  if (st === 'checking') label = s ? label : 'Connecting';
  else if (!UP.has(st)) label = BUSY.has(st) ? 'Connecting' : st === 'waiting' ? 'Reconnecting' : 'Not connected';
  const battery = st === 'ready' && s?.battery !== undefined ? (s.battery > 100 ? 'USB' : `${s.battery}%`) : '';
  return { dot, label, battery };
}

export function statusBanner(app) {
  const mesh = app.mesh;
  const st = mesh.state;
  const known = !!app.summary();
  if (st === 'checking' || st === 'syncing') return backgroundBanner(app);
  if (st === 'picking') return { text: app.platform.native ? 'Pick your radio in the list.' : 'Pick your radio in the list Chrome shows.' };
  if (st === 'connecting' || st === 'reconnecting') return { text: 'Connecting to your radio. If Android asks for a PIN, enter it.' };
  if (st === 'configuring') return { text: `Loading your radio's settings${app.ui.progress ? ` · ${app.ui.progress}` : ''}.` };
  if (st === 'waiting') return { text: mesh.stateDetail || 'The link dropped. Reconnecting.', act: 'reconnect', button: 'Now' };
  if (st === 'error') return { warn: true, text: mesh.stateDetail || "Couldn't connect.", act: 'reconnect', button: 'Try again' };
  if (st === 'ready') {
    const s = mesh.summary();
    if (s?.regionUnset) return { warn: true, text: "This radio has no region set, so it won't send anything. Set the region in the Meshtastic app." };
    return backgroundBanner(app);
  }
  if (known) return { text: "Radio not connected. Messages you write wait here and send when it's back.", act: 'reconnect', button: 'Connect' };
  return null;
}

/**
 * Asked once, after connecting: with the battery set to Optimized, Android may stop the app and
 * it can't start again by itself, so messages stop arriving. The Radio tab keeps the setting.
 */
function backgroundBanner(app) {
  const b = app.ui.background;
  if (!app.platform.native || !b || b.unrestricted || app.prefs.backgroundAsked) return null;
  return { text: 'Android may stop Mesh Messenger to save battery, and then messages stop arriving. Let it run in the background?', act: 'allow-background', button: 'Allow' };
}

export function bannerHtml(b) {
  if (!b) return '';
  return `<div class="banner${b.warn ? ' warn' : ''}" role="status"><span>${esc(b.text)}</span>${b.act ? `<button type="button" class="btn-text" data-act="${b.act}">${esc(b.button)}</button>` : ''}</div>`;
}

function environmentNotes(app) {
  const support = app.platform.transportSupport();
  if (support === 'missing') return "This browser can't use Bluetooth from a web page. Open this page in Chrome on Android. iPhone and iPad browsers don't support it.";
  if (support === 'insecure') return 'Bluetooth only works on secure pages. Open the address that starts with https://.';
  if (support === 'blocked') return 'Bluetooth is blocked because this page is shown inside another page. Open it directly in Chrome.';
  return '';
}

function welcome(app) {
  const env = environmentNotes(app);
  const native = app.platform.native;
  return `<div class="welcome">
    <h2>Connect your radio</h2>
    <ol>
      <li>Disconnect the Meshtastic app from your radio first. A radio talks to one app at a time.</li>
      <li>Turn on Bluetooth. ${native ? 'Android asks to find nearby devices; allow it.' : 'Chrome may ask to find nearby devices; allow it.'}</li>
      <li>Have the PIN ready. A radio with a screen shows it. One without a screen, like the T1000-E, uses 123456 unless someone changed it.</li>
    </ol>
    ${env ? `<p class="note-box warn">${esc(env)}</p>` : ''}
    <button type="button" class="btn primary wide" data-act="connect"${env ? ' disabled' : ''}>Connect</button>
    <button type="button" class="link-btn" data-act="connect-any"${env ? ' disabled' : ''}>Radio not in the list? Show all Bluetooth devices</button>
  </div>`;
}

/** The second line of a chat row. */
export function preview(app, row) {
  const m = row.last;
  if (!m) return { html: `<span>${row.kind === 'channel' ? (row.isPublic ? 'Public group' : 'Private group') : 'No messages yet'}</span>` };
  const mine = m.dir === 'out';
  const who = mine ? 'You' : app.people.nick(m.from) || m.fromName || app.nameOf(m.from);
  let lead = '';
  if (mine) {
    if (m.state === 'failed' || m.state === 'noreply') lead = `<b class="fail">${icon('alert', 's16')}</b>`;
    else if (m.state === 'waiting') lead = `<b class="tick">${icon('clock', 's16')}</b>`;
    else if (m.state === 'delivered') lead = `<b class="tick done">${icon('check2', 's16')}</b>`;
    else if (m.state === 'relayed') lead = `<b class="tick">${icon('check2', 's16')}</b>`;
    else if (m.state === 'queued') lead = `<b class="tick">${icon('check', 's16')}</b>`;
  }
  let text;
  if (isReaction(m)) {
    text = `${who} reacted ${m.text}`;
  } else {
    // Groups name the sender ("You: ", "Kate: "); in a direct chat the ticks show it's yours.
    const prefix = row.kind === 'channel' ? `${who}: ` : '';
    text = prefix + (mine && (m.state === 'failed' || m.state === 'noreply') ? `Not delivered · ${m.text}` : m.text);
  }
  return { html: `${lead}<span>${esc(text)}</span>` };
}

export function ChatsScreen(app) {
  const el = document.createElement('div');
  el.className = 'screen';
  let filter = 'all';
  el.innerHTML = `
    <div class="top"><h1>Chats</h1>
      <button type="button" class="radio-chip" data-act="go-radio" aria-label="Radio status and settings"><span class="dot"></span><span class="name"></span><span class="muted bat"></span></button>
    </div>
    <div class="banners"></div>
    <div class="search">${icon('search', 's18')}<label class="sr" for="chat-q">Search chats</label><input id="chat-q" type="search" placeholder="Search chats" autocomplete="off"></div>
    <div class="chips" role="group" aria-label="Show">${FILTERS.map(([f, label]) => `<button type="button" class="chip" data-act="filter" data-f="${f}" aria-pressed="${f === 'all'}"><span>${label}</span></button>`).join('')}</div>
    <div class="scroll"><ul class="list"></ul><div class="spacer"></div></div>
    <button type="button" class="fab" data-act="go-contacts" aria-label="New chat">${icon('msg-plus', 's24')}</button>`;
  const q = el.querySelector('#chat-q');
  const list = el.querySelector('.list');
  q.addEventListener('input', () => renderList());

  function renderTop() {
    const st = radioStatus(app);
    const chip = el.querySelector('.radio-chip');
    chip.querySelector('.dot').className = `dot ${st.dot}`;
    chip.querySelector('.name').textContent = st.label;
    chip.querySelector('.bat').textContent = st.battery;
    el.querySelector('.banners').innerHTML = bannerHtml(statusBanner(app));
  }

  function renderList() {
    const rows = app.chatRows();
    const unreadChats = rows.filter((r) => r.unread > 0).length;
    el.querySelector('[data-f="unread"] span').textContent = unreadChats ? `Unread ${unreadChats}` : 'Unread';
    const term = q.value.trim().toLowerCase();
    const shown = rows.filter((r) => {
      if (filter === 'unread' && !r.unread) return false;
      if (filter === 'groups' && r.kind !== 'channel') return false;
      if (filter === 'direct' && r.kind !== 'dm') return false;
      if (term && !r.title.toLowerCase().includes(term) && !(r.last?.text || '').toLowerCase().includes(term)) return false;
      return true;
    });
    if (!rows.length && !app.summary()) {
      list.innerHTML = `<li>${welcome(app)}</li>`;
      return;
    }
    list.innerHTML = shown.map((r) => {
      const p = preview(app, r);
      const badge = r.unread ? `<span class="badge${r.muted ? ' dim' : ''}">${r.unread > 99 ? '99+' : r.unread}</span>` : '';
      const mute = r.muted ? `<span class="muted" title="Muted">${icon('bell-off', 's16')}<span class="sr">Muted</span></span>` : '';
      return `<li><button type="button" class="chat-row" data-act="open-chat" data-key="${esc(r.key)}">
        ${r.avatar('')}
        <span class="mid">
          <span class="l1"><span class="name">${esc(r.title)}</span>${pill(r.isPublic)}<span class="time${r.unread && !r.muted ? ' new' : ''}">${esc(listTime(r.time))}</span></span>
          <span class="l2"><span class="prev">${p.html}</span>${mute}${badge}</span>
        </span></button></li>`;
    }).join('') || `<li class="empty">${term || filter !== 'all' ? 'No chats match.' : 'No chats yet.'}</li>`;
  }

  return {
    el,
    update() {
      renderTop();
      renderList();
    },
    act(name, target) {
      if (name !== 'filter') return false;
      filter = target.dataset.f;
      for (const b of el.querySelectorAll('[data-act="filter"]')) b.setAttribute('aria-pressed', String(b.dataset.f === filter));
      renderList();
      return true;
    },
  };
}

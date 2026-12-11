// SPDX-License-Identifier: GPL-3.0-only
//
// Mesh Messenger: a messaging app over the network adapter. This file holds the app's
// state and the rules the screens share (who a chat is with, who can read it, sending and
// the outbox, contacts), plus navigation. The screens live in src/ui/. Rendering is batched
// to one pass per animation frame, so a busy mesh doesn't keep the phone working.
// Radio setup (region, channels, keys) happens in the Meshtastic app; this app changes only
// what belongs to messaging: max hops, mutes and favourites.

import { Log } from './core/log.js';
import { ChatStore, msgTime, isReaction } from './core/chats.js';
import { PeopleStore } from './core/people.js';
import { kindOf } from './core/kinds.js';
import { MeshtasticAdapter } from './meshtastic/adapter.js';
import { BROADCAST, PROTO_VERSION, nodeId } from './meshtastic/proto.js';
import { sentMessage } from './meshtastic/ble-service.js';
import { utf8Length } from './lib/util.js';
import { fromPosition } from './lib/geo.js';
import { platform } from './platform/index.js';
import { $, toast, groupAvatar, nodeAvatar } from './ui/common.js';
import { ChatsScreen } from './ui/chats.js';
import { ThreadScreen } from './ui/thread.js';
import { ChatInfoScreen, MessageInfoScreen } from './ui/info.js';
import { ContactsScreen } from './ui/contacts.js';
import { ProfileScreen } from './ui/profile.js';
import { RadioScreen } from './ui/radio.js';
import { DiagnosticsScreen, saveLog, setupLogStorage } from './ui/diag.js';
import { createNotifier } from './ui/notify.js';

/* global __APP_VERSION__, __BUILD_TIME__ */
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
const BUILD_TIME = typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : '';

const storage = {
  getItem(k) { try { return localStorage.getItem(k); } catch { return null; } },
  setItem(k, v) { localStorage.setItem(k, v); },
  removeItem(k) { try { localStorage.removeItem(k); } catch { /* unavailable */ } },
};
const prefsKey = 'mm.prefs';
const PREF_DEFAULTS = { autoReconnect: true, keepRaw: false, recordHeard: false, notifyAsked: false, lastDevice: null, backgroundAsked: false };
function loadPrefs() {
  try {
    return { ...PREF_DEFAULTS, ...JSON.parse(storage.getItem(prefsKey) || '{}') };
  } catch {
    return { ...PREF_DEFAULTS };
  }
}

const log = new Log();
const transport = platform.makeTransport(log);
const mesh = new MeshtasticAdapter({ transport, log });
const store = new ChatStore(storage);
const people = new PeopleStore(storage);

const SCREENS = {
  chats: ChatsScreen, contacts: ContactsScreen, radio: RadioScreen,
  thread: ThreadScreen, chatinfo: ChatInfoScreen, msginfo: MessageInfoScreen, profile: ProfileScreen, diag: DiagnosticsScreen,
};
const TABS = new Set(['chats', 'contacts', 'radio']);

export const app = {
  version: APP_VERSION, built: BUILD_TIME, protobufs: PROTO_VERSION,
  log, mesh, store, people, transport, storage, platform,
  prefs: loadPrefs(),
  snap: null,
  stack: [],
  screen: null,
  // background: Android's battery and unused-app settings for this app (Android app only), or null
  ui: { progress: 0, waitingWorker: null, updating: false, radioView: 'radio', background: null },
  dirty: new Set(),
  raf: 0,
  fix: null, // the phone's last rough position, when location is allowed

  get connected() {
    return mesh.ready;
  },

  savePrefs() {
    try {
      storage.setItem(prefsKey, JSON.stringify(this.prefs));
    } catch {
      /* settings just won't stick */
    }
  },

  /**
   * The radio as last seen: live while connected, else the copy kept on the phone. While the
   * radio's settings are loading, the copy shows instead of a half-loaded radio (same radio only).
   */
  summary() {
    const live = mesh.summary();
    if (live && mesh.settingsLoading && this.snap?.id === live.id) return this.snap;
    return live || this.snap;
  },

  /** Everything the screens show about another radio: live details, or the copy kept on the phone. */
  contact(num) {
    num >>>= 0;
    const live = mesh.radio.nodes.has(num) ? mesh.nodeInfo(num) : null;
    const peer = this.snap?.peers?.[num] || null;
    const kept = people.get(num) || {};
    const roleName = live?.roleName || peer?.role || '';
    const kind = kindOf(roleName, live ? live.unmessagable : !!peer?.unmsg);
    const long = live?.longName || peer?.long || '';
    const short = live?.shortName || peer?.short || '';
    const pos = fromPosition(live?.position) || kept.pos || null;
    return {
      num, id: nodeId(num), live, peer, kind, roleName,
      long, short, nick: kept.nick || '',
      name: kept.nick || long || short || nodeId(num),
      saved: !!kept.saved,
      favorite: !!live?.favorite,
      hops: live?.hops ?? peer?.hops,
      lastHeard: live?.lastHeard || peer?.heard || 0,
      pkc: live ? live.pkc : !!peer?.pkc,
      pos: pos && (!kept.pos || (pos.t || 0) >= (kept.pos.t || 0)) ? pos : kept.pos || null,
      heard: kept.heard || [],
      messagable: !(live?.unmessagable ?? peer?.unmsg),
    };
  },

  nameOf(num) {
    num >>>= 0;
    if (num === BROADCAST) return 'everyone';
    if (num === mesh.radio.myNodeNum) return 'You';
    const nick = people.nick(num);
    if (nick) return nick;
    const u = mesh.radio.nodes.get(num)?.user;
    if (u?.long_name || u?.short_name) return u.long_name || u.short_name;
    const p = this.snap?.peers?.[num];
    return p?.long || p?.short || nodeId(num);
  },

  shortOf(num) {
    num >>>= 0;
    return mesh.radio.nodes.get(num)?.user?.short_name || this.snap?.peers?.[num]?.short || '';
  },

  avatarOf(num, size = '') {
    const c = this.contact(num);
    return nodeAvatar({ seed: num >>> 0, short: c.short, long: c.long, kind: c.kind, size });
  },

  /** Everything the screens need to show one chat: name, who can read it, mute, avatar. */
  describe(key) {
    const chat = store.chat(key);
    const s = this.summary();
    if (chat.kind === 'channel') {
      const ch = s?.channels?.find((c) => c.index === chat.index) || null;
      const seed = `ch${chat.index}:${ch?.name || ''}`;
      return {
        key, chat, kind: 'channel', index: chat.index, channel: ch, exists: !!ch,
        title: ch ? ch.name : `Channel ${chat.index}`,
        isPublic: ch ? ch.publicKey : false,
        radioMuted: !!ch?.muted, muted: !!ch?.muted || chat.muted,
        avatar: (size) => groupAvatar({ seed, size }),
      };
    }
    const num = chat.peer;
    const node = mesh.radio.nodes.get(num) || null;
    const c = this.contact(num);
    const pkc = this.connected || node ? mesh.encryptsDirect(num) : c.pkc;
    const via = s?.channels?.find((x) => x.index === (node?.channel ?? 0));
    return {
      key, chat, kind: 'dm', peer: num, node, pkc, title: c.name, short: c.short, nodeKind: c.kind,
      isPublic: !pkc && (via ? via.publicKey : true),
      viaChannel: via || null,
      hopsAway: c.hops,
      lastHeard: c.lastHeard,
      radioMuted: !!node?.is_muted, muted: !!node?.is_muted || chat.muted,
      avatar: (size) => nodeAvatar({ seed: num, short: c.short, long: c.long, kind: c.kind, size }),
    };
  },

  /** Rows for the chat list: every group on the radio and every direct chat with messages. */
  chatRows() {
    const s = this.summary();
    const keys = new Set((s?.channels || []).map((c) => `ch:${c.index}`));
    for (const chat of store.chats.values()) if (chat.messages.length || chat.draft) keys.add(chat.key);
    const rows = [...keys].map((key) => {
      const d = this.describe(key);
      const msgs = d.chat.messages;
      const last = msgs.at(-1) || null;
      return { ...d, last, time: last ? msgTime(last) : 0, unread: store.unread(d.chat) };
    });
    return rows.sort((a, b) => b.time - a.time || (a.kind === b.kind ? (a.index ?? 0) - (b.index ?? 0) : a.kind === 'channel' ? -1 : 1));
  },

  unreadTotal() {
    let n = 0;
    for (const r of this.chatRows()) if (!r.muted) n += r.unread ? 1 : 0;
    return n;
  },

  /** Messages are written to the outbox when the radio is away, or while older ones wait. */
  async send(key, text, { replyId = 0, emoji = false } = {}) {
    const d = this.describe(key);
    const to = d.kind === 'dm' ? d.peer : BROADCAST;
    const channel = d.kind === 'channel' ? d.index : 0;
    if (mesh.ready && !mesh.nodesLoading && store.waiting().length === 0) {
      return mesh.sendText({ text, to, channel, replyId, emoji, hopLimit: d.chat.hops || 0 });
    }
    const m = store.queue(key, { text, bytes: utf8Length(text), to, channel, dm: d.kind === 'dm', replyId, emoji });
    this.flushOutbox();
    return m;
  },

  async flushOutbox() {
    if (this.flushing || !mesh.ready || mesh.nodesLoading) return;
    this.flushing = true;
    try {
      for (const { chat, m } of store.waiting()) {
        if (!mesh.ready) break;
        await mesh.sendText({ text: m.text, to: m.to, channel: m.channel, replyId: m.replyId, emoji: m.emoji, hopLimit: chat.hops || 0, record: m });
        store.touch(m);
      }
    } catch (e) {
      log.warn('app', `Outbox paused: ${e.message}`);
    } finally {
      this.flushing = false;
    }
  },

  retry(key, m) {
    const chat = store.chat(key);
    chat.messages = chat.messages.filter((x) => x !== m);
    store.changed(key);
    return this.send(key, m.text, { replyId: m.replyId, emoji: m.emoji });
  },

  react(key, target, emoji) {
    if (!target.id) return toast("This message hasn't been sent yet.");
    return this.send(key, emoji, { replyId: target.id, emoji: true });
  },

  /** Reactions and replies that point at a message, for its bubble and Message info. */
  responsesTo(chat, id) {
    if (!id) return { reactions: [], replies: [] };
    const reactions = [];
    const replies = [];
    for (const m of chat.messages) {
      if (m.replyId !== id) continue;
      (isReaction(m) ? reactions : replies).push(m);
    }
    return { reactions, replies };
  },

  async setMuted(key, muted) {
    const d = this.describe(key);
    if (d.kind === 'channel') {
      if (!mesh.ready) return toast('Connect your radio to change this. Mute is saved on the radio.');
      if (!mesh.canMuteOnRadio) {
        store.setMeta(key, { muted });
        return toast(muted ? 'Muted in this app.' : 'Unmuted.');
      }
      try {
        await mesh.setChannelMuted(d.index, muted);
        store.setMeta(key, { muted });
        toast(muted ? 'Muted. Your radio stays quiet for this group too.' : 'Unmuted.');
      } catch (e) {
        toast(`Couldn't change mute: ${e.message}`);
      }
      return;
    }
    if (mesh.ready && mesh.canMuteOnRadio && d.node) {
      try {
        await mesh.setNodeMuted(d.peer, muted);
      } catch (e) {
        return toast(`Couldn't change mute: ${e.message}`);
      }
    }
    store.setMeta(key, { muted });
    toast(muted ? 'Muted.' : 'Unmuted.');
  },

  /** Save a contact on the phone, and mark it as a favourite on the radio so the radio keeps it. */
  async setSaved(num, saved) {
    num >>>= 0;
    people.setSaved(num, saved);
    saveSnapshotSoon();
    if (!mesh.ready || !mesh.canFavorite || !mesh.radio.nodes.has(num)) {
      toast(saved ? 'Saved. Your radio marks it as a favourite next time it connects.' : 'Removed from saved contacts.');
      return;
    }
    try {
      await mesh.setFavorite(num, saved);
      people.favSynced(num);
      toast(saved ? 'Saved, and marked as a favourite on your radio.' : 'Removed from saved contacts and your radio\'s favourites.');
    } catch (e) {
      toast(`Saved on this phone. The radio didn't take it: ${e.message}`);
    }
  },

  setNick(num, nick) {
    const n = people.setNick(num, nick);
    saveSnapshotSoon();
    toast(n ? `Nickname set: ${n}` : 'Nickname removed.');
  },

  /** Turn on noting where the phone is when a radio is heard (asks for location once). */
  async enableHeardMap() {
    const ok = await platform.requestLocation();
    this.prefs.recordHeard = ok;
    this.savePrefs();
    if (ok) {
      toast('Location on. The app notes roughly where you are when it hears a radio.');
      locateSoon(true);
    } else {
      toast('Location is off for this app, so it can\'t note where you hear radios.');
    }
    this.mark('nodes', 'prefs');
    return ok;
  },

  disableHeardMap() {
    this.prefs.recordHeard = false;
    this.savePrefs();
    this.mark('nodes', 'prefs');
  },

  openChat(key) {
    const top = this.stack.at(-1);
    if (top?.name === 'thread' && top.params.key === key) return;
    this.go('thread', { key });
  },

  // ---- navigation --------------------------------------------------------------------

  go(name, params = {}) {
    this.stack.push({ name, params });
    history.pushState({ depth: this.stack.length - 1 }, '');
    this.mount();
  },

  /** Replace the current screen (one step of a flow) without adding a back step. */
  replace(name, params = {}) {
    this.stack[this.stack.length - 1] = { name, params };
    this.mount();
  },

  back(steps = 1) {
    if (this.stack.length <= 1) return;
    history.go(-Math.min(steps, this.stack.length - 1));
  },

  tab(name) {
    const extra = this.stack.length - 1;
    this.stack = [{ name, params: {} }];
    if (extra > 0) {
      this.ignorePop = true;
      history.go(-extra);
    }
    history.replaceState({ depth: 0 }, '');
    this.mount();
  },

  mount() {
    const route = this.stack.at(-1);
    this.screen?.destroy?.();
    this.screen = SCREENS[route.name](this, route.params);
    $('screen').replaceChildren(this.screen.el);
    const isTab = TABS.has(route.name);
    $('tabs').hidden = !isTab;
    for (const b of document.querySelectorAll('#tabs button')) {
      if (b.dataset.tab === route.name) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    if (route.name === 'thread') notifier.cleared(route.params.key);
    this.screen.update?.(new Set(['all']));
    this.screen.shown?.();
    this.renderBadge();
  },

  mark(...parts) {
    for (const p of parts) this.dirty.add(p);
    if (!this.raf) this.raf = requestAnimationFrame(() => this.flush());
  },

  flush() {
    this.raf = 0;
    const d = this.dirty;
    this.dirty = new Set();
    if (document.visibilityState === 'hidden') {
      for (const p of d) this.dirty.add(p);
      return;
    }
    this.screen?.update?.(d);
    this.renderBadge();
  },

  renderBadge() {
    const n = this.unreadTotal();
    const b = $('tab-badge');
    b.hidden = n === 0;
    b.textContent = n > 99 ? '99+' : String(n);
  },
};

const notifier = createNotifier(app, platform);

// ---- the radio and its chats ----------------------------------------------------------

const SNAP_PREFIX = 'mm.radio.';
let snapTimer = 0;

function profileFor(num) {
  return num == null ? null : nodeId(num);
}

/** Open this radio's chats and contacts as soon as its node number is known. */
function followProfile() {
  const p = profileFor(mesh.radio.myNodeNum);
  if (!p || p === store.profile) return;
  store.open(p);
  people.open(p);
  try {
    storage.setItem('mm.lastRadio', p);
    app.snap = JSON.parse(storage.getItem(SNAP_PREFIX + p) || 'null');
  } catch {
    app.snap = null;
  }
  app.mark('all');
}

/** Keep what the screens need while the radio is away: names, channels, settings. */
function saveSnapshotNow() {
  clearTimeout(snapTimer);
  snapTimer = 0;
  if (mesh.settingsLoading) {
    saveSnapshotSoon(); // half loaded: keep the last full copy for now
    return;
  }
  const s = mesh.summary();
  if (!s || !store.profile) return;
  const peers = { ...(app.snap?.peers || {}) };
  const keep = new Set();
  for (const chat of store.chats.values()) if (chat.kind === 'dm') keep.add(chat.peer);
  for (const [num, e] of people.map) if (e.saved || e.nick) keep.add(num);
  for (const num of keep) {
    const n = mesh.nodeInfo(num);
    if (!n) continue;
    peers[num] = {
      long: n.longName, short: n.shortName, pkc: n.pkc, hops: n.hops, heard: n.lastHeard,
      role: n.roleName, ...(n.unmessagable ? { unmsg: true } : {}), hw: n.hardwareName,
    };
  }
  app.snap = { ...s, nodesLoading: false, peers, savedAt: Date.now() };
  try {
    storage.setItem(SNAP_PREFIX + store.profile, JSON.stringify(app.snap));
  } catch {
    /* storage full; the live view still works */
  }
}

function saveSnapshotSoon() {
  if (!snapTimer) snapTimer = setTimeout(saveSnapshotNow, 3000);
}

/** Everything that must survive the page closing: chats, contacts, the radio snapshot, the log. */
function saveAll() {
  saveLog(app);
  store.saveNow();
  people.saveNow();
  saveSnapshotNow();
}

/** After the node list arrives: favourites from the radio count as saved, and saves made offline reach the radio. */
async function syncFavourites() {
  if (!mesh.ready) return;
  for (const n of mesh.nodeList()) if (n.favorite && !n.me) people.adoptFavourite(n.num);
  if (!mesh.canFavorite) return;
  for (const { num, fav } of people.pendingFavs()) {
    if (!mesh.radio.nodes.has(num)) continue;
    try {
      await mesh.setFavorite(num, fav);
      people.favSynced(num);
    } catch (e) {
      log.warn('app', `Favourite for ${nodeId(num)} not set: ${e.message}`);
      break;
    }
  }
}

/** Positions the radio already knows, kept on the phone for when it's away. */
function keepPositions() {
  for (const n of mesh.nodeList()) {
    if (n.me || !n.position) continue;
    people.notePosition(n.num, fromPosition(n.position));
  }
}

// ---- where the phone is, roughly, when a radio is heard --------------------------------

let locating = null;
let lastTry = 0;
function locateSoon(force = false) {
  if (!app.prefs.recordHeard) return Promise.resolve(null);
  if (app.fix && Date.now() - app.fix.at < 5 * 60000) return Promise.resolve(app.fix);
  if (locating) return locating;
  if (!force && Date.now() - lastTry < 60000) return Promise.resolve(app.fix);
  lastTry = Date.now();
  locating = platform.locate({ maxAgeMs: 5 * 60000 }).then((f) => {
    locating = null;
    if (f) app.fix = { ...f, at: Date.now() };
    return app.fix;
  });
  return locating;
}

mesh.on('heard', async (h) => {
  if (!app.prefs.recordHeard) return;
  const fix = await locateSoon();
  if (!fix || Date.now() - fix.at > 10 * 60000) return;
  people.noteHeard(h.num, { lat: fix.lat, lon: fix.lon, acc: fix.acc, t: Date.now(), hops: h.hops, snr: h.snr });
});
mesh.on('position', ({ num, position }) => people.notePosition(num, fromPosition(position)));

// ---- the radio's events -----------------------------------------------------------------

mesh.autoReconnect = app.prefs.autoReconnect;
log.keepRaw = app.prefs.keepRaw;

async function askNotificationsOnce() {
  if (!platform.notify || app.prefs.notifyAsked) return;
  app.prefs.notifyAsked = true;
  app.savePrefs();
  if ((await platform.notify.permission()) === 'prompt') await platform.notify.request();
}

mesh.on('state', ({ state }) => {
  if (state !== 'configuring') app.ui.progress = 0;
  followProfile();
  app.mark('status', 'device');
  if (state === 'ready' || state === 'waiting' || state === 'error') saveLog(app);
  if (state === 'ready') {
    app.flushOutbox();
    if (platform.native && mesh.device) {
      app.prefs.lastDevice = { id: mesh.device.id, name: mesh.device.name || '' };
      app.savePrefs();
    }
    askNotificationsOnce();
    syncNativeSoon();
    checkBackground();
  }
});
mesh.on('progress', (n) => {
  app.ui.progress = n;
  app.mark('status');
});
mesh.on('device', () => {
  followProfile();
  saveSnapshotSoon();
  app.mark('device');
  if (!mesh.nodesLoading) app.flushOutbox();
});
mesh.on('nodes', () => {
  saveSnapshotSoon();
  app.mark('nodes');
});
mesh.on('nodelist', () => {
  keepPositions();
  syncFavourites();
  syncNativeSoon();
});
mesh.on('message', (m) => {
  followProfile();
  if (m.dir === 'in' && !m.fromName) {
    const u = mesh.radio.nodes.get(m.from)?.user;
    if (u?.long_name) m.fromName = u.long_name;
    if (u?.short_name) m.fromShort = u.short_name;
  }
  store.add(m);
  notifier.message(m);
});
mesh.on('delivery', (o) => store.touch(o));
mesh.on('receipt', (r) => store.receipt(r));
mesh.on('trace', () => app.mark('trace'));
mesh.on('notice', (text) => toast(text));
store.on('changed', () => {
  app.mark('chats');
  syncNativeSoon();
});
// Chats saved on the phone: the radio service may drop the packets they came from.
store.on('saved', () => transport.commit?.());
people.on('changed', () => {
  app.mark('people');
  syncNativeSoon();
});

// ---- the Android radio service ---------------------------------------------------------------
// It stays connected and notifies while these screens are closed. It hands over what it saved
// (packets, and replies or "mark read" done from a notification) and is told what the screens
// call each chat, so its notifications say the same.

transport.on('journal', (e) => takeJournal(e));
transport.on('log', (line) => log.info('event', `Radio service: ${line}`));

function takeJournal(e) {
  if (e.kind === 'sent') {
    const m = sentMessage(e, mesh.radio.myNodeNum ?? 0);
    followProfile();
    store.add(m);
    log.info('event', `Reply sent from a notification to ${app.nameOf(m.to)}`);
  } else if (e.kind === 'read') {
    store.markReadUpTo(e.key, e.t);
  } else if (e.kind === 'failed') {
    store.markFailed(Number(e.id) >>> 0, e.reason);
  }
}

let syncTimer = 0;
function syncNativeSoon() {
  if (!platform.setChats || syncTimer) return;
  syncTimer = setTimeout(() => {
    syncTimer = 0;
    syncNative();
  }, 1500);
}

function syncNative() {
  const chats = {};
  for (const row of app.chatRows()) {
    const c = { title: row.title, muted: !!row.muted };
    if (row.kind === 'dm') {
      const node = mesh.radio.nodes.get(row.peer);
      // The channel a direct message goes on, as sendText picks it.
      if (node) c.ch = mesh.encryptsDirect(row.peer) ? 0 : node.channel ?? 0;
      if (mesh.ready) c.limit = mesh.textLimit({ to: row.peer });
    } else if (mesh.ready) {
      c.limit = mesh.textLimit({});
    }
    if (row.chat.hops) c.hops = row.chat.hops;
    chats[row.key] = c;
  }
  const names = {};
  const me = mesh.radio.myNodeNum;
  for (const n of mesh.nodeList()) {
    if (n.num === me) continue;
    const name = app.nameOf(n.num);
    if (name && !name.startsWith('!')) names[n.num] = name;
  }
  for (const [num, e] of people.map) if (e.nick) names[num] = e.nick;
  platform.setChats({ myNum: me ?? 0, chats, names });
}
log.on('entry', () => app.mark('log'));

// ---- staying connected in the background (Android) ----------------------------------------
// With the battery set to Unrestricted, Android lets the radio service start again by itself if
// Android ended the app; "Pause app activity if unused" would take the app's permissions away.

async function checkBackground() {
  if (!platform.backgroundStatus) return;
  const b = await platform.backgroundStatus();
  if (!b) return;
  const was = app.ui.background;
  app.ui.background = b;
  if (!was || was.unrestricted !== b.unrestricted || was.unusedPause !== b.unusedPause) {
    log.info('app', `Background: battery ${b.unrestricted ? 'Unrestricted' : 'Optimized (Android may stop the app)'}${b.canFixUnused ? `, pause if unused ${b.unusedPause ? 'on' : 'off'}` : ''}`);
  }
  app.mark('status');
}

// ---- clicks ---------------------------------------------------------------------------

const GLOBAL_ACTS = {
  back: () => app.back(),
  connect: () => mesh.connect(), // opens the Bluetooth picker inside this tap
  'connect-any': () => mesh.connect({ any: true }),
  reconnect: () => (mesh.device ? mesh.reconnect() : mesh.connect()),
  disconnect: () => mesh.disconnect(),
  'open-chat': (el) => {
    $('popup').hidden = true;
    app.openChat(el.dataset.key);
  },
  'open-profile': (el) => app.go('profile', { num: Number(el.dataset.num) >>> 0 }),
  'popup-close': () => { $('popup').hidden = true; },
  'open-diag': () => app.go('diag'),
  'go-radio': () => app.tab('radio'),
  'allow-background': () => {
    app.prefs.backgroundAsked = true;
    app.savePrefs();
    app.mark('status');
    platform.allowBackground?.();
  },
  'open-unused-settings': () => platform.openUnusedSettings?.(),
  'go-contacts': () => app.tab('contacts'),
  reload: () => {
    app.ui.updating = true;
    saveAll();
    if (app.ui.waitingWorker) app.ui.waitingWorker.postMessage('skipWaiting');
    else location.reload();
  },
};

document.addEventListener('click', (ev) => {
  const tabButton = ev.target.closest('#tabs button');
  if (tabButton) {
    app.tab(tabButton.dataset.tab);
    return;
  }
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const name = el.dataset.act;
  if (app.screen?.act?.(name, el, ev)) return;
  GLOBAL_ACTS[name]?.(el, ev);
});

window.addEventListener('popstate', (ev) => {
  if (app.ignorePop) {
    app.ignorePop = false;
    history.replaceState({ depth: 0 }, '');
    return;
  }
  const depth = ev.state?.depth ?? 0;
  if (depth >= app.stack.length - 1) return;
  app.stack.length = depth + 1;
  app.mount();
});

// Android's back button: one screen back, and on a tab the app goes to the background
// (it keeps running, so messages still arrive) instead of closing.
platform.onBack?.(() => {
  if (!$('sheet').hidden) return app.screen?.act?.('close-sheet');
  if (app.stack.length > 1) return app.back();
  if (app.stack[0].name !== 'chats') return app.tab('chats');
  platform.minimize?.();
});
platform.onResume?.(() => {
  app.mark('all');
  checkBackground(); // back from Android's settings, maybe changed
});

// ---- page life ------------------------------------------------------------------------

document.addEventListener('visibilitychange', () => {
  const hidden = document.visibilityState === 'hidden';
  log.info('app', hidden ? 'App hidden (screen off or another app in front)' : 'App visible again');
  if (hidden) {
    saveAll();
  } else {
    app.mark('all');
  }
});
document.addEventListener('freeze', () => {
  log.info('app', 'The page was frozen to save power');
  saveAll();
});
document.addEventListener('resume', () => log.info('app', 'The page was resumed'));
window.addEventListener('pagehide', saveAll);
setInterval(() => {
  if (document.visibilityState === 'visible' && mesh.ready) app.mark('device', 'nodes');
}, 30000);
setInterval(() => saveLog(app), 30000);

function registerServiceWorker() {
  if (platform.native || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const offer = (worker) => {
      if (!worker || !navigator.serviceWorker.controller) return;
      app.ui.waitingWorker = worker;
      $('update').hidden = false;
      log.info('app', 'A new version is downloaded and ready');
    };
    offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !mesh.ready) reg.update().catch(() => {});
    });
  }).catch((e) => log.warn('app', `Offline support unavailable: ${e.message}`));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (app.ui.updating) location.reload();
  });
}

// ---- start ----------------------------------------------------------------------------

setupLogStorage(app);
const last = storage.getItem('mm.lastRadio');
if (last) {
  store.open(last);
  people.open(last);
  try {
    app.snap = JSON.parse(storage.getItem(SNAP_PREFIX + last) || 'null');
  } catch {
    app.snap = null;
  }
}
log.info('app', `Mesh Messenger ${APP_VERSION} started (${platform.name}). Bluetooth: ${platform.transportSupport()}.`);
app.stack = [{ name: 'chats', params: {} }];
history.replaceState({ depth: 0 }, '');
app.mount();
registerServiceWorker();
// The Android app takes in what the radio service saved while it was closed, then connects
// to the last radio by itself; a web page has to wait for a tap.
if (platform.native) {
  transport.replay?.().then((n) => {
    if (n) log.info('event', `${n} saved item${n === 1 ? '' : 's'} taken in from the radio service`);
  }).catch((e) => log.warn('event', `Saved packets weren't read: ${e.message}`));
  platform.onOpenChat?.((key) => app.openChat(key));
  syncNativeSoon();
  checkBackground();
}
if (platform.native && app.prefs.lastDevice?.id) {
  mesh.device = app.prefs.lastDevice;
  mesh.reconnect();
}
if (app.prefs.recordHeard) locateSoon(true);
window.__app = app; // for the headless browser check; harmless in normal use

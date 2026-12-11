// SPDX-License-Identifier: GPL-3.0-only
// The Radio tab. Radio: connection, battery, the region (read-only; it's set in the Meshtastic
// app), max hops, privacy settings and this app's settings. Map: every radio you've heard,
// where it said it is or where you were when you heard it. Tap one to open its profile.

import { regionInfo } from '../meshtastic/regions.js';
import { esc, icon, toast, awayText } from './common.js';
import { radioStatus, statusBanner, bannerHtml } from './chats.js';
import { createMap } from './map.js';
import { overviewItems } from './mapdata.js';

const section = (title, body, cls = 'card') => `<section class="section"><h2>${esc(title)}</h2><div class="${cls}">${body}</div></section>`;
const navRow = ({ act = '', iconName, title, sub = '', cls = '', subCls = '' }) => {
  const tag = act ? 'button' : 'div';
  return `<${tag}${act ? ' type="button"' : ''} class="nav-row ${cls}"${act ? ` data-act="${act}"` : ''}>${icon(iconName)}<span class="lines"><span>${esc(title)}</span>${sub ? `<span class="${subCls}">${esc(sub)}</span>` : ''}</span>${act ? icon('chevron', 'chev') : ''}</${tag}>`;
};

export function regionLabel(s) {
  if (!s) return '';
  if (s.regionUnset) return "Not set: this radio won't send";
  const info = regionInfo(s.region);
  return info ? `${info.name} (${info.code}) · ${info.band}` : s.region;
}

function regionCard(s) {
  if (s.regionUnset) {
    return `<div class="nav-row">${icon('map')}<span class="lines"><span>Not set</span><span class="warn">Your radio won't transmit until a region is set. Set it in the Meshtastic app.</span></span></div>`;
  }
  const info = regionInfo(s.region);
  const facts = info ? [info.band, `up to ${info.powerText}`, info.dutyText].join(' · ') : '';
  return `<div class="nav-row">${icon('map')}<span class="lines"><span>${esc(info ? `${info.name} (${info.code})` : s.region)}</span>${facts ? `<span>${esc(facts)}</span>` : ''}</span></div>
    <p class="small muted pad-x">Radio setup, the region included, is done in the Meshtastic app.</p>`;
}

function pairingText(s) {
  switch (s.pairing) {
    case 'RANDOM_PIN': return ["Random PIN shown on the radio's screen", ''];
    case 'FIXED_PIN': return s.defaultPin ? ['Still the factory PIN 123456. Change it in the Meshtastic app.', 'warn'] : ['Fixed PIN (changed from the default)', ''];
    case 'NO_PIN': return ['No PIN: any phone nearby can connect', 'warn'];
    default: return [s.pairing || 'Unknown', ''];
  }
}

const PERIODS = [['day', '24 h', 86400000], ['week', '7 days', 7 * 86400000], ['all', 'All', 0]];

export function RadioScreen(app) {
  const el = document.createElement('div');
  el.className = 'screen';
  el.innerHTML = `<div class="top"><h1>Radio</h1></div>
    <div class="seg view-seg" role="tablist"><button type="button" role="tab" data-act="rview" data-v="radio">${icon('radio', 's18')}Radio</button><button type="button" role="tab" data-act="rview" data-v="map">${icon('map', 's18')}Map</button></div>
    <div class="banners"></div>
    <div class="scroll radio-pane"><div class="pad"></div></div>
    <div class="map-pane" hidden>
      <div class="map-tools">
        <div class="chips" role="group" aria-label="Show"><button type="button" class="chip" data-act="mmode" data-v="shared"><span>Where they are</span></button><button type="button" class="chip" data-act="mmode" data-v="heard"><span>Where I heard them</span></button></div>
        <div class="chips small-chips" role="group" aria-label="Time">${PERIODS.map(([v, label]) => `<button type="button" class="chip" data-act="mperiod" data-v="${v}"><span>${label}</span></button>`).join('')}</div>
      </div>
      <div class="map-box"></div>
      <div class="map-foot small"></div>
    </div>`;
  const body = el.querySelector('.pad');
  const radioPane = el.querySelector('.radio-pane');
  const mapPane = el.querySelector('.map-pane');
  const mapFoot = el.querySelector('.map-foot');
  let saving = 0;
  let map = null;
  const ui = app.ui;
  ui.mapMode ||= 'shared';
  ui.mapPeriod ||= 'week';

  function renderView() {
    const v = ui.radioView;
    for (const b of el.querySelectorAll('[data-act="rview"]')) b.setAttribute('aria-selected', String(b.dataset.v === v));
    radioPane.hidden = v !== 'radio';
    mapPane.hidden = v !== 'map';
    if (v === 'map') renderMap(true);
  }

  function renderMap(refit = false) {
    if (ui.radioView !== 'map') return;
    if (!map) {
      map = createMap(el.querySelector('.map-box'), { onPick: (id) => app.go('profile', { num: Number(id) >>> 0 }) });
      refit = true;
      const hadFix = !!app.fix;
      app.platform.locate().then((f) => {
        if (f) {
          app.fix = { ...f, at: Date.now() };
          renderMap(!hadFix);
        }
      });
    }
    for (const b of el.querySelectorAll('[data-act="mmode"]')) b.setAttribute('aria-pressed', String(b.dataset.v === ui.mapMode));
    for (const b of el.querySelectorAll('[data-act="mperiod"]')) b.setAttribute('aria-pressed', String(b.dataset.v === ui.mapPeriod));
    const ms = PERIODS.find((p) => p[0] === ui.mapPeriod)[2];
    const { items, without } = overviewItems(app, ui.mapMode, ms ? Date.now() - ms : 0);
    map.setData(items, { me: app.fix, refit });
    const lines = [];
    if (ui.mapMode === 'shared') {
      lines.push(`${items.length} radio${items.length === 1 ? '' : 's'} with a shared position${without ? `; ${without} more without one in this time` : ''}. Shared positions are blurred to each channel's precision.`);
    } else if (!app.prefs.recordHeard) {
      lines.push('To see where you were when you heard each radio, the app needs your rough location. It checks only when a packet arrives and keeps it on this phone.');
    } else {
      lines.push(`${items.length} radio${items.length === 1 ? '' : 's'} heard at a place you were${without ? `; ${without} more not noted in this time` : ''}. Each shows the last place.`);
    }
    lines.push('Round markers are people; square ones are relays and devices.');
    mapFoot.innerHTML = `${lines.map((l) => `<p>${esc(l)}</p>`).join('')}${ui.mapMode === 'heard' && !app.prefs.recordHeard ? '<button type="button" class="btn primary small" data-act="heard-on">Turn on</button>' : ''}`;
  }

  function render() {
    const mesh = app.mesh;
    const s = app.summary();
    const live = mesh.ready;
    const st = radioStatus(app);
    el.querySelector('.banners').innerHTML = bannerHtml(statusBanner(app));

    // syncing: the radio service kept the link while the app was closed; settings are re-read quietly.
    const up = live || mesh.state === 'syncing';
    let action;
    if (up || mesh.state === 'waiting') action = '<button type="button" class="btn small" data-act="disconnect">Disconnect</button>';
    else if (['picking', 'checking', 'connecting', 'configuring', 'reconnecting'].includes(mesh.state)) action = '<button type="button" class="btn small" disabled>Connecting</button>';
    else action = `<button type="button" class="btn small primary" data-act="${mesh.device ? 'reconnect' : 'connect'}">Connect</button>`;
    const statusText = up ? 'Connected · Bluetooth' : mesh.state === 'checking' ? 'Connecting' : st.label;
    const name = s?.longName || mesh.device?.name || 'No radio yet';
    let tiles = '';
    if (s) {
      const battery = s.battery === undefined ? '—' : s.battery > 100 ? 'Powered' : `${s.battery}%`;
      tiles = `<div class="tiles"><div class="tile"><span>Battery</span><span>${esc(live ? battery : '—')}</span></div><div class="tile"><span>Firmware</span><span>${esc((s.firmware || '—').split('.').slice(0, 3).join('.'))}</span></div><div class="tile"><span>Preset</span><span>${esc(s.preset)}</span></div></div>`;
    }
    const radioCard = `<div class="card"><div class="radio-head"><span class="ic">${icon('radio')}</span><span class="lines"><b>${esc(name)}</b><span><span class="dot ${st.dot}"></span>${esc(statusText)}</span></span>${action}</div>
      ${tiles ? `<div class="sp"></div>${tiles}` : ''}
      ${!live && !mesh.device ? '<button type="button" class="link-btn" data-act="connect-any">Radio not in the list? Show all Bluetooth devices</button>' : ''}</div>`;

    let parts = radioCard;
    if (s) {
      parts += section('Region', regionCard(s), 'card rows');

      const hop = s.hopLimit || 3;
      const known = [];
      for (const chat of app.store.chats.values()) {
        if (chat.kind !== 'dm') continue;
        const hopsAway = mesh.radio.nodes.get(chat.peer)?.hops_away ?? app.snap?.peers?.[chat.peer]?.hops;
        if (hopsAway !== undefined && chat.messages.length) known.push({ name: app.nameOf(chat.peer), hops: hopsAway, own: chat.hops });
      }
      const out = known.filter((k) => k.hops > (k.own || hop)).sort((a, b) => b.hops - a.hops);
      const far = known.filter((k) => !k.own).sort((a, b) => b.hops - a.hops)[0];
      let reach = '';
      if (out.length) reach = `<div class="status-line warn">${icon('alert')}<span>${esc(`Probably out of reach: ${out.map((k) => `${k.name} (${awayText(k.hops)})`).join(', ')}. Their chats show a warning.`)}</span></div>`;
      else if (far) reach = `<div class="status-line ok">${icon('check')}<span>${esc(`Reaches everyone you've messaged. Farthest: ${far.name}, ${awayText(far.hops)}.`)}</span></div>`;
      const buttons = [1, 2, 3, 4, 5, 6, 7].map((n) => `<button type="button" data-act="set-hops" data-n="${n}" aria-pressed="${n === hop}" class="${n < hop ? 'below' : ''}"${live && !saving ? '' : ' disabled'}>${n}</button>`).join('');
      const hopsCard = `<div class="switch-row"><span id="hops-label"><b>Max hops</b></span><span class="small muted">Meshtastic default is 3</span></div>
        <div class="hops" role="group" aria-labelledby="hops-label">${buttons}</div>
        <p class="small">Your messages can pass through up to ${hop} relay${hop === 1 ? '' : 's'}.${saving ? ' Saving…' : ''}</p>
        ${reach}
        <p class="small muted">${live ? 'Saved on your radio, so it also covers its own position and status updates. More hops reach farther but add traffic for everyone nearby.' : 'Connect your radio to change this.'}</p>`;
      parts += section('Messages', hopsCard, 'card stack');

      const chans = s.channels || [];
      const exact = chans.filter((c) => c.exact);
      const loc = chans.map((c) => `${c.name}: ${c.precisionBits ? c.precision : 'not shared'}`).join('; ');
      const [pin, pinCls] = pairingText(s);
      parts += section('Privacy', [
        navRow({ iconName: 'pin', title: 'Location sharing', sub: exact.length ? `Exact position shared in ${exact.map((c) => c.name).join(', ')}. ${loc}` : loc || 'No channels', subCls: exact.length ? 'warn' : '' }),
        navRow({ iconName: 'cloud', title: 'Internet upload', sub: s.okToMqtt ? 'On: gateways may post your messages online' : 'Off: your messages are marked not for the internet', subCls: s.okToMqtt ? 'warn' : '' }),
        navRow({ iconName: 'lock', title: 'Bluetooth PIN', sub: pin, subCls: pinCls }),
      ].join(''), 'card rows');
    }
    const bg = app.platform.native ? app.ui.background : null;
    if (bg) {
      // With the battery set to Unrestricted, the radio service may start again by itself if
      // Android ended the app. Without it, Android 12 and later don't allow that.
      const rows = [bg.unrestricted
        ? navRow({ iconName: 'battery', title: 'Battery: Unrestricted', sub: 'Android lets the app keep your radio connected, and start again by itself if it was stopped.' })
        : navRow({ act: 'allow-background', iconName: 'battery', title: 'Battery: Optimized', sub: 'Android may stop the app to save battery, and then messages stop arriving. Tap to let it run in the background.', subCls: 'warn' })];
      if (bg.canFixUnused) {
        rows.push(bg.unusedPause
          ? navRow({ act: 'open-unused-settings', iconName: 'clock', title: 'Manage app if unused: On', sub: "If you don't open the app for a few months, Android may take away its permissions and stop its notifications. Tap to turn it off.", subCls: 'warn' })
          : navRow({ iconName: 'clock', title: 'Manage app if unused: Off', sub: "Android keeps the app's permissions even if you don't open it for a while." }));
      }
      parts += section('Staying connected', rows.join(''), 'card rows');
    }
    const appRows = [
      // The Android app's radio service always reconnects by itself; the web page can be told not to.
      app.platform.native ? '' : `<label class="toggle"><input type="checkbox" data-pref="autoReconnect"${app.prefs.autoReconnect ? ' checked' : ''}> Reconnect by itself if the link drops</label>`,
      `<label class="toggle"><input type="checkbox" data-pref="recordHeard"${app.prefs.recordHeard ? ' checked' : ''}> Note where I hear radios <span class="small muted">(rough location, only when a packet arrives, kept on this phone)</span></label>`,
      app.platform.native ? navRow({ act: 'open-notify-settings', iconName: 'bell', title: 'Notifications', sub: 'Messages notify even when the app is closed. Sound, vibration and pop-ups follow your phone; tap to change them.' }) : '',
      navRow({ act: 'open-diag', iconName: 'pulse', title: 'Diagnostics', sub: 'Radio details, log, size test' }),
    ];
    parts += section('This app', appRows.join(''), 'card rows');
    parts += `<p class="about">Mesh Messenger ${esc(app.version)}${app.built ? ` · built ${esc(app.built.slice(0, 10))}` : ''} · Meshtastic protobufs ${esc(app.protobufs)} · free and open source, GPL-3.0 · map data © OpenStreetMap contributors</p>`;
    body.innerHTML = parts;
    body.querySelector('[data-pref="autoReconnect"]')?.addEventListener('change', (e) => {
      app.prefs.autoReconnect = e.target.checked;
      app.mesh.autoReconnect = e.target.checked;
      app.savePrefs();
      app.log.info('app', `Reconnect by itself: ${e.target.checked ? 'on' : 'off'}`);
    });
    body.querySelector('[data-pref="recordHeard"]')?.addEventListener('change', (e) => {
      if (e.target.checked) app.enableHeardMap();
      else app.disableHeardMap();
    });
  }

  return {
    el,
    update(dirty) {
      if (dirty.has('all')) renderView();
      render();
      if (dirty.has('all') || dirty.has('nodes') || dirty.has('people') || dirty.has('prefs')) renderMap();
    },
    act(name, target) {
      switch (name) {
        case 'rview':
          ui.radioView = target.dataset.v;
          renderView();
          return true;
        case 'mmode':
          ui.mapMode = target.dataset.v;
          renderMap(true);
          return true;
        case 'mperiod':
          ui.mapPeriod = target.dataset.v;
          renderMap(true);
          return true;
        case 'heard-on':
          app.enableHeardMap();
          return true;
        case 'open-settings':
          app.platform.openSettings?.();
          return true;
        case 'open-notify-settings':
          (app.platform.openNotificationSettings || app.platform.openSettings)?.();
          return true;
        case 'set-hops': {
          const n = Number(target.dataset.n);
          if (n === app.summary()?.hopLimit) return true;
          saving++;
          render();
          app.mesh.setHopLimit(n)
            .then((got) => toast(`Max hops is now ${got}.`))
            .catch((e) => toast(`Couldn't change max hops: ${e.message}`))
            .finally(() => {
              saving--;
              render();
            });
          return true;
        }
        default: return false;
      }
    },
    destroy() {
      map?.destroy();
    },
  };
}

// SPDX-License-Identifier: GPL-3.0-only
//
// A contact's profile: who it is (a person, or a relay or device), what their radio says
// about itself, when and how you last heard it, a map of where it said it is and where you
// were when you heard it, and the buttons: Message, Save, Nickname. For a direct chat it also
// holds the chat's mute and hops settings, and the trace route.

import { nodeId } from '../meshtastic/proto.js';
import { roleText } from '../core/kinds.js';
import { NICK_MAX } from '../core/people.js';
import { duration, ago } from '../lib/util.js';
import { esc, icon, kindTag, exactTime, awayText, snrQuality, snrText } from './common.js';
import { traceHtml, runTrace, muteCardHtml, hopsCardHtml, chatSettingsAct } from './info.js';
import { createMap } from './map.js';
import { profileItems, profileNotes } from './mapdata.js';

const bar = (title) => `<div class="bar"><button type="button" class="icon-btn" data-act="back" aria-label="Back">${icon('back', 's24')}</button><h1>${esc(title)}</h1></div>`;
const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><span>${v}</span></div>`;
const section = (title, body, cls = 'card') => `<section class="section"><h2>${esc(title)}</h2><div class="${cls}">${body}</div></section>`;

export function ProfileScreen(app, { num }) {
  num >>>= 0;
  const key = `dm:${num}`;
  const el = document.createElement('div');
  el.className = 'screen';
  const c0 = app.contact(num);
  el.innerHTML = `${bar(c0.kind.kind === 'person' ? 'Contact' : c0.kind.tag)}<div class="scroll"><div class="pad">
      <div class="p-top"></div>
      <section class="section"><h2>Where</h2><div class="card map-card"><div class="map-box small-map"></div><div class="map-notes small"></div></div></section>
      <div class="p-rest"></div></div></div>`;
  const top = el.querySelector('.p-top');
  const rest = el.querySelector('.p-rest');
  const mapBox = el.querySelector('.map-box');
  const notes = el.querySelector('.map-notes');
  let editing = false;
  let map = null;

  function renderTop() {
    const c = app.contact(num);
    const sub = [c.nick && c.long ? c.long : '', c.short, nodeId(num)].filter(Boolean).join(' · ');
    const isMe = num === app.mesh.radio.myNodeNum;
    const buttons = isMe ? '' : `<div class="p-actions">
        <button type="button" class="btn primary" data-act="message"${c.messagable ? '' : ' disabled'}>${icon('msg', 's18')}Message</button>
        <button type="button" class="btn outline" data-act="save" aria-pressed="${c.saved}">${icon(c.saved ? 'star-on' : 'star', 's18')}${c.saved ? 'Saved' : 'Save'}</button>
        <button type="button" class="btn outline" data-act="nick">${icon('edit', 's18')}Nickname</button></div>`;
    const editor = editing ? `<div class="card nick-edit"><label for="nick-in">Nickname for ${esc(c.long || c.short || nodeId(num))}</label>
        <input id="nick-in" type="text" maxlength="${NICK_MAX}" autocomplete="off" value="${esc(c.nick)}" placeholder="${esc(c.long || 'A name you know them by')}">
        <p class="small muted">Only on this phone. Their radio keeps its own name.</p>
        <div class="row-gap"><button type="button" class="btn primary small" data-act="nick-save">Save</button><button type="button" class="btn small" data-act="nick-cancel">Cancel</button>${c.nick ? '<button type="button" class="btn small" data-act="nick-clear">Remove nickname</button>' : ''}</div></div>` : '';
    const notMsg = !c.messagable ? '<p class="small muted center">This radio is set not to take messages.</p>' : '';
    top.innerHTML = `<div class="hero">${app.avatarOf(num, 'lg')}<h1>${esc(c.name)}</h1><div class="meta">${kindTag(c.kind)}<span>${esc(sub)}</span></div></div>${buttons}${notMsg}${editor}`;
    if (editing) {
      const input = top.querySelector('#nick-in');
      input.focus();
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          app.setNick(num, input.value);
          editing = false;
          renderTop();
        }
      });
    }
  }

  function renderMap() {
    const c = app.contact(num);
    const items = profileItems(c);
    if (items.length) {
      mapBox.hidden = false;
      if (!map) map = createMap(mapBox, {});
      map.setData(items, { me: app.fix });
    } else {
      mapBox.hidden = true;
    }
    const lines = profileNotes(app, c);
    notes.innerHTML = lines.map((l) => `<p>${esc(l)}</p>`).join('')
      + (!app.prefs.recordHeard ? '<p class="muted">Turn on "Note where I hear radios" to see where you were each time you heard it.</p><button type="button" class="btn outline small" data-act="heard-on">Turn on</button>' : '');
  }

  function renderRest() {
    const c = app.contact(num);
    const n = c.live;
    const heardRows = [
      kv('Last heard', esc(c.lastHeard ? `${ago(c.lastHeard)} · ${exactTime(c.lastHeard * 1000)}` : 'Not yet')),
      kv('Distance', esc(c.hops === undefined ? 'Not known yet' : c.hops === 0 ? 'In direct range, no relays' : awayText(c.hops).replace(/^./, (x) => x.toUpperCase()))),
      n?.snr !== undefined ? kv('Signal', esc(`${snrText(n.snr)} · ${snrQuality(n.snr)}`)) : '',
      n?.viaMqtt ? kv('Came over', 'The internet (MQTT), not your radio') : '',
    ].join('');
    const battery = n?.battery ?? undefined;
    const radioRows = [
      kv('Model', esc(n?.hardwareName || c.peer?.hw || 'Not known')),
      kv('Role', esc(roleText(c.roleName) || 'Not known')),
      battery !== undefined ? kv('Battery', esc(battery > 100 ? 'Powered' : `${battery}%`)) : '',
      n?.voltage ? kv('Voltage', esc(`${n.voltage.toFixed(2)} V`)) : '',
      n?.uptime ? kv('Running for', esc(duration(n.uptime * 1000))) : '',
      n?.channelUtil !== undefined ? kv('Channel busy', esc(`${n.channelUtil.toFixed(1)}%`)) : '',
      kv('Key', esc(n?.hasKey || c.pkc ? 'On file: direct messages are encrypted end to end' : 'Not received yet')),
      n?.licensed ? kv('Licensed', 'Amateur radio operator: messages to them are not encrypted') : '',
      kv('Node ID', `<span class="mono">${esc(nodeId(num))}</span>`),
    ].join('');
    const parts = [section('Last heard', heardRows, 'card rows'), section('Their radio', `${radioRows}<p class="small muted">Their firmware version isn't shared over the mesh.</p>`, 'card rows')];
    if (num !== app.mesh.radio.myNodeNum && c.messagable) {
      const d = app.describe(key);
      parts.push(section('Notifications', muteCardHtml(app, d)));
      parts.push(section('Hops for messages you send', hopsCardHtml(app, d)));
    }
    parts.push(section('Route', traceHtml(app, num)));
    rest.innerHTML = parts.join('');
  }

  return {
    el,
    update(dirty) {
      const all = dirty.has('all');
      if (all || dirty.has('nodes') || dirty.has('people') || dirty.has('device')) {
        if (!editing) renderTop();
        renderMap();
      }
      if (all || dirty.has('nodes') || dirty.has('device') || dirty.has('chats') || dirty.has('trace') || dirty.has('status') || dirty.has('people')) renderRest();
      if (dirty.has('prefs')) renderMap();
    },
    shown() {
      if (app.prefs.recordHeard || !app.fix) {
        app.platform.locate().then((f) => {
          if (f) {
            app.fix = { ...f, at: Date.now() };
            renderMap();
          }
        });
      }
    },
    act(name) {
      const c = app.contact(num);
      switch (name) {
        case 'message': app.openChat(key); return true;
        case 'save': app.setSaved(num, !c.saved); return true;
        case 'nick': editing = !editing; renderTop(); return true;
        case 'nick-cancel': editing = false; renderTop(); return true;
        case 'nick-save': app.setNick(num, top.querySelector('#nick-in')?.value || ''); editing = false; renderTop(); return true;
        case 'nick-clear': app.setNick(num, ''); editing = false; renderTop(); return true;
        case 'trace': runTrace(app, num); return true;
        case 'heard-on': app.enableHeardMap(); return true;
        default: return chatSettingsAct(app, key, name);
      }
    },
    destroy() {
      map?.destroy();
    },
  };
}

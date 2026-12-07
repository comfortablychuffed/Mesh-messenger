// SPDX-License-Identifier: GPL-3.0-only
// The Contacts tab: saved contacts first, then everyone else your radio has heard, then
// relays and devices, so it's clear which radios have a person behind them. Tap a row for
// the profile (details, map, Message, Save, Nickname).

import { ago } from '../lib/util.js';
import { esc, icon, kindTag, hopsWord } from './common.js';
import { knownNums } from './mapdata.js';

export function ContactsScreen(app) {
  const el = document.createElement('div');
  el.className = 'screen';
  el.innerHTML = `
    <div class="top"><h1>Contacts</h1></div>
    <div class="search">${icon('search', 's18')}<label class="sr" for="contact-q">Search contacts</label><input id="contact-q" type="search" placeholder="Search names, nicknames or IDs" autocomplete="off"></div>
    <p class="small muted sum pad"></p>
    <div class="scroll"><div class="lists"></div></div>`;
  const q = el.querySelector('#contact-q');
  const lists = el.querySelector('.lists');
  const sum = el.querySelector('.sum');
  q.addEventListener('input', () => render());

  function row(c) {
    const n = c.live;
    const meta = [
      c.hops === undefined ? '' : c.hops === 0 ? 'direct' : hopsWord(c.hops),
      c.lastHeard ? `heard ${ago(c.lastHeard)}` : '',
      n?.battery !== undefined ? (n.battery > 100 ? 'powered' : `${n.battery}%`) : '',
      n?.viaMqtt ? 'via internet' : '',
    ].filter(Boolean).join(' · ');
    const marks = [
      c.saved ? `<span class="star" title="Saved">${icon('star-on', 's14')}<span class="sr">Saved</span></span>` : '',
      c.pkc ? `<span class="muted" title="Has a key">${icon('lock', 's14')}<span class="sr">Has a key</span></span>` : '',
      n?.muted ? `<span class="muted">${icon('bell-off', 's14')}<span class="sr">Muted</span></span>` : '',
    ].join('');
    const second = c.nick && c.long ? `${c.long}${meta ? ` · ${meta}` : ''}` : meta || c.id;
    return `<li><button type="button" class="chat-row" data-act="open-profile" data-num="${c.num}">
        ${app.avatarOf(c.num)}
        <span class="mid">
          <span class="l1"><span class="name">${esc(c.name)}</span>${kindTag(c.kind)}${marks}<span class="time">${esc(c.short)}</span></span>
          <span class="l2"><span class="prev"><span>${esc(second)}</span></span></span>
        </span></button></li>`;
  }

  function group(title, rows, cls = '') {
    if (!rows.length) return '';
    return `<section class="c-group ${cls}"><h2 class="label-caps pad">${esc(title)} · ${rows.length}</h2><ul class="list">${rows.map(row).join('')}</ul></section>`;
  }

  function render() {
    const mesh = app.mesh;
    const s = app.summary();
    const term = q.value.trim().toLowerCase();
    const all = knownNums(app).map((num) => app.contact(num));
    const shown = all.filter((c) => !term || [c.name, c.long, c.short, c.nick, c.id].some((x) => x && x.toLowerCase().includes(term)));
    const recent = (a, b) => (b.lastHeard || 0) - (a.lastHeard || 0);
    const saved = shown.filter((c) => c.saved).sort((a, b) => a.name.localeCompare(b.name));
    const people = shown.filter((c) => !c.saved && c.kind.kind === 'person').sort(recent).slice(0, 300);
    const devices = shown.filter((c) => !c.saved && c.kind.kind !== 'person').sort(recent).slice(0, 300);
    if (mesh.ready && s) sum.textContent = `${s.nodeCount} known · ${s.online} heard in the last 2 hours · ${s.direct} in direct range${s.nodesLoading ? ' · still loading' : ''}`;
    else sum.textContent = all.length ? 'Radio not connected: showing what this phone remembers.' : 'Connect your radio to see who is around.';
    const html = group('Saved', saved, 'saved') + group('People', people) + group('Relays and devices', devices, 'devices');
    lists.innerHTML = html || `<ul class="list"><li class="empty">${term ? 'No contacts match.' : 'No other radios heard yet.'}</li></ul>`;
  }

  return {
    el,
    update(dirty) {
      if (dirty.has('all') || dirty.has('nodes') || dirty.has('device') || dirty.has('status') || dirty.has('people')) render();
    },
  };
}

// SPDX-License-Identifier: GPL-3.0-only
// What the maps show: radios where they said they are (their shared position, blurred to
// their channel's precision), and where your phone was when it heard them.

import { precisionMetres, distance, direction } from '../lib/geo.js';
import { formatDistance, ago } from '../lib/util.js';
import { esc, icon, colorIndex, initials, exactTime } from './common.js';

export function glyphFor(c) {
  if (c.kind.kind !== 'person') return icon(c.kind.icon, 's16');
  return `<span class="g">${esc(initials(c.short, c.long))}</span>`;
}

const markCls = (c) => `k-${c.kind.kind} c${colorIndex(c.num)}`;

/** Every radio the phone knows about, once: from the radio's node list and the phone's own notes. */
export function knownNums(app) {
  const nums = new Set();
  for (const n of app.mesh.nodeList()) if (!n.me) nums.add(n.num);
  for (const num of app.people.map.keys()) nums.add(num);
  nums.delete(app.mesh.radio.myNodeNum);
  return [...nums];
}

/**
 * @param {'shared'|'heard'} mode
 * @param {number} sinceMs  only what is newer than this (0 = everything)
 */
export function overviewItems(app, mode, sinceMs = 0) {
  const items = [];
  let without = 0;
  for (const num of knownNums(app)) {
    const c = app.contact(num);
    if (mode === 'shared') {
      if (!c.pos || (sinceMs && (c.pos.t || 0) * 1000 < sinceMs)) {
        without++;
        continue;
      }
      items.push({ id: String(num), lat: c.pos.lat, lon: c.pos.lon, label: c.name, title: c.name, cls: markCls(c), glyph: glyphFor(c) });
    } else {
      const spot = c.heard.at(-1);
      if (!spot || (sinceMs && spot.t < sinceMs)) {
        without++;
        continue;
      }
      items.push({ id: String(num), lat: spot.lat, lon: spot.lon, label: c.name, title: `${c.name}, heard here ${exactTime(spot.t)}`, cls: `${markCls(c)} heard`, glyph: glyphFor(c) });
    }
  }
  return { items, without };
}

/** One radio: its shared position with how exact it is, and each place you heard it. */
export function profileItems(c) {
  const items = [];
  if (c.pos) {
    items.push({ id: `p${c.num}`, lat: c.pos.lat, lon: c.pos.lon, label: 'Shared', title: `${c.name}, shared position`, cls: markCls(c), glyph: glyphFor(c), radius: precisionMetres(c.pos.bits) });
  }
  c.heard.forEach((s, i) => {
    items.push({ id: `h${i}`, lat: s.lat, lon: s.lon, label: '', title: `You heard ${c.name} here, ${exactTime(s.t)}`, cls: 'spot' });
  });
  return items;
}

/** Plain lines under a radio's map. */
export function profileNotes(app, c) {
  const lines = [];
  const me = app.fix;
  if (c.pos) {
    const away = me ? `${formatDistance(distance(me, c.pos))} ${direction(me, c.pos)} of you` : '';
    const exact = c.pos.bits && c.pos.bits < 32 ? `within about ${formatDistance(precisionMetres(c.pos.bits))}` : 'exact';
    lines.push(`Shared position${away ? `: ${away}` : ''} · ${exact} · ${c.pos.t ? `reported ${ago(c.pos.t)}` : 'time not given'}.`);
  } else {
    lines.push(`${c.name} hasn't shared a position${c.kind.kind === 'person' ? ', or shares it only on a channel you don\'t have' : ''}.`);
  }
  if (c.heard.length) {
    const last = c.heard.at(-1);
    lines.push(`You heard ${c.kind.kind === 'person' ? 'them' : 'it'} at ${c.heard.length} place${c.heard.length === 1 ? '' : 's'} (dots). Last: ${exactTime(last.t)}${last.hops !== undefined ? `, ${last.hops === 0 ? 'direct' : `${last.hops} hop${last.hops === 1 ? '' : 's'}`}` : ''}.`);
  } else if (app.prefs.recordHeard) {
    lines.push('No places noted yet. The app notes roughly where you are each time it hears this radio.');
  }
  return lines;
}

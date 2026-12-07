// SPDX-License-Identifier: GPL-3.0-only
// Small helpers shared by the screens: markup bits, names, avatars and times.
// Everything that comes from a radio goes through esc() before it reaches the page.

import { esc } from '../lib/util.js';

export { esc };
export const $ = (id) => document.getElementById(id);

export const icon = (name, cls = '') => `<svg class="i${cls ? ` ${cls}` : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

/** A stable colour (0 to 7) for a node or chat, so a person keeps one colour everywhere. */
export function colorIndex(seed) {
  let h = typeof seed === 'number' ? seed >>> 0 : [...String(seed)].reduce((a, c) => (Math.imul(a, 31) + c.codePointAt(0)) >>> 0, 7);
  h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) % 8;
}

/** Up to four characters for an avatar: the node's short name, else initials. */
export function initials(short, long, fallback = '?') {
  const s = (short || '').trim();
  if (s) return [...s].slice(0, 4).join('');
  const words = (long || '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return [...words[0]].slice(0, 2).join('').toUpperCase();
  return fallback;
}

export function personAvatar({ seed, short, long, size = '' }) {
  const text = initials(short, long);
  const longText = [...text].length > 2 ? ' long' : '';
  return `<span class="av ${size} c${colorIndex(seed)}${longText}" aria-hidden="true">${esc(text)}</span>`;
}

/**
 * A radio's avatar. People: a round avatar with their initials. Relays, trackers and sensors:
 * a square avatar with an icon, so nobody mistakes a relay for a person.
 */
export function nodeAvatar({ seed, short, long, kind, size = '' }) {
  if (!kind || kind.kind === 'person') return personAvatar({ seed, short, long, size });
  const ic = icon(kind.icon, size === 'lg' ? '' : size === 'md' ? '' : 's20');
  return `<span class="av sq ${size} k-${kind.kind}" aria-hidden="true">${ic}</span>`;
}

/** "Relay", "Tracker" or "Sensor" next to a name; nothing for people. */
export const kindTag = (kind) => (kind && kind.kind !== 'person' ? `<span class="kind-tag k-${kind.kind}">${esc(kind.tag)}</span>` : '');

export function groupAvatar({ seed, size = '' }) {
  const ic = size === 'lg' ? icon('users') : size === 'md' ? icon('users') : icon('users', 's24');
  return `<span class="av ${size} c${colorIndex(seed)}" aria-hidden="true">${ic}</span>`;
}

export const pill = (isPublic, big = false) => (isPublic
  ? `<span class="pill public${big ? ' big' : ''}">${icon('globe')}Public</span>`
  : `<span class="pill private${big ? ' big' : ''}">${icon('lock')}Private</span>`);

// ---- times ---------------------------------------------------------------------------

const fmt = (o) => new Intl.DateTimeFormat(undefined, o);
const F = {
  time: fmt({ hour: 'numeric', minute: '2-digit' }),
  seconds: fmt({ hour: 'numeric', minute: '2-digit', second: '2-digit' }),
  weekday: fmt({ weekday: 'short' }),
  date: fmt({ month: 'numeric', day: 'numeric', year: '2-digit' }),
  long: fmt({ weekday: 'long', month: 'long', day: 'numeric' }),
  dateTime: fmt({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }),
};
const dayStart = (ms) => new Date(new Date(ms).toDateString()).getTime();
const DAY = 86400000;

export const timeOf = (ms) => F.time.format(ms);

/** Time with seconds; adds the date when it isn't today. */
export function exactTime(ms) {
  if (!ms) return '—';
  return dayStart(ms) === dayStart(Date.now()) ? F.seconds.format(ms) : F.dateTime.format(ms);
}

/** Chat list: "6:41 PM", "Yesterday", "Mon", "12/1/26". */
export function listTime(ms) {
  if (!ms) return '';
  const today = dayStart(Date.now());
  const d = dayStart(ms);
  if (d === today) return F.time.format(ms);
  if (d === today - DAY) return 'Yesterday';
  if (d > today - 6 * DAY) return F.weekday.format(ms);
  return F.date.format(ms);
}

/** Thread day dividers. */
export function dayLabel(ms) {
  const today = dayStart(Date.now());
  const d = dayStart(ms);
  if (d === today) return 'Today';
  if (d === today - DAY) return 'Yesterday';
  return F.long.format(ms);
}

export const sameDay = (a, b) => dayStart(a) === dayStart(b);

/** "45 s", "4 min", "2 h 5 min" between two times. */
export function gap(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function hopsWord(h) {
  if (h === undefined || h === null) return '';
  return `${h} hop${h === 1 ? '' : 's'}`;
}

/** "in direct range", "1 hop away", "3 hops away". */
export function awayText(h) {
  if (h === undefined || h === null) return '';
  return h === 0 ? 'in direct range' : `${hopsWord(h)} away`;
}

/** Plain words for the SNR of one LoRa hop (LongFast decodes down to about -17.5 dB). */
export function snrQuality(snr) {
  if (snr === undefined || snr === null) return '';
  if (snr >= -7) return 'good';
  if (snr >= -13) return 'fair';
  return 'weak';
}

export const snrText = (snr) => (snr === undefined || snr === null ? 'not measured' : `${snr > 0 ? '+' : ''}${Number(snr.toFixed(2))} dB`);

let toastTimer = 0;
export function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3800);
}

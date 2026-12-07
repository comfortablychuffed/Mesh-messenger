// SPDX-License-Identifier: GPL-3.0-only
// Small shared helpers. No network- or UI-specific code here.

export const utf8 = new TextEncoder();
export const utf8Decode = new TextDecoder();

/** Bytes a string takes as UTF-8, which is what the radio limit counts. */
export const utf8Length = (s) => utf8.encode(s).length;

export function hex(u8, max = Infinity) {
  let s = '';
  const n = Math.min(u8.length, max);
  for (let i = 0; i < n; i++) s += u8[i].toString(16).padStart(2, '0');
  return n < u8.length ? `${s}…` : s;
}

/** Random non-zero 32-bit number (packet ids, config nonces). */
export function randomU32() {
  const a = new Uint32Array(1);
  do crypto.getRandomValues(a);
  while (a[0] === 0);
  return a[0];
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function withTimeout(promise, ms, what = 'Operation') {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error(`${what} timed out after ${Math.round(ms / 1000)} s`);
        e.name = 'TimeoutError';
        reject(e);
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escape text for HTML. Everything that comes from a radio goes through this. */
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export function duration(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} days`;
}

/** "5 min ago" from a Unix time in seconds; "—" when the clock value is unusable. */
export function ago(unixSeconds, nowMs = Date.now()) {
  if (!unixSeconds) return '—';
  const diff = nowMs - unixSeconds * 1000;
  if (diff < -120000 || diff > 400 * 86400000) return '—';
  if (diff < 60000) return 'just now';
  return `${duration(diff).replace(/ \d+ s$/, '').replace(/ \d+ min$/, '')} ago`;
}

export function clock(ms) {
  const d = new Date(ms);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/** An ASCII test message of exactly n bytes, easy to recognise on any screen. */
export function fillToBytes(n) {
  const head = `Size test ${n} bytes `;
  if (n <= head.length) return head.slice(0, n);
  let s = head;
  const digits = '0123456789';
  while (s.length < n) s += digits[(s.length - head.length) % 10];
  return s;
}

export function formatDistance(m) {
  const mi = m / 1609.344;
  const metric = m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
  const imperial = mi < 0.1 ? `${Math.round(m * 3.28084)} ft` : `${mi.toFixed(1)} mi`;
  return `${metric} (${imperial})`;
}

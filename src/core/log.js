// SPDX-License-Identifier: GPL-3.0-only
//
// In-app log. Every connection event and every frame in and out is recorded so a test
// session can be copied or downloaded and read later. Keys, PINs and passwords are always
// hidden; positions are rounded to about 11 km. Raw frames are kept only when the user
// turns them on, because they contain everything (keys and exact positions included).

import { Emitter } from '../lib/emitter.js';
import { hex, clock } from '../lib/util.js';

const SECRET = new Set([
  'psk', 'private_key', 'admin_key', 'session_passkey', 'fixed_pin', 'wifi_psk', 'password',
  'macaddr', 'device_id',
]);
const ROUNDED_COORD = new Set(['latitude_i', 'longitude_i']);
const ROUNDED_ALT = new Set(['altitude', 'altitude_hae']);

export function redact(value, key) {
  if (value === null || value === undefined) return value;
  if (key && SECRET.has(key)) {
    if (Array.isArray(value)) return value.map(() => '<hidden>');
    return value instanceof Uint8Array ? `<hidden ${value.length} bytes>` : '<hidden>';
  }
  if (key && ROUNDED_COORD.has(key) && typeof value === 'number') return `≈${(value / 1e7).toFixed(1)}`;
  if (key && ROUNDED_ALT.has(key) && typeof value === 'number') return Math.round(value / 100) * 100;
  if (value instanceof Uint8Array) return value.length <= 16 ? hex(value) : `<${value.length} bytes>`;
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map((v) => redact(v, key));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redact(v, k);
    return out;
  }
  return value;
}

/**
 * Log entries as plain text, one line each, with a "--- Thu Dec 10 2026 ---" line wherever the
 * day changes, so a log that spans days (the app stays open for days) reads right.
 */
export function logText(entries, headerLines = []) {
  const lines = [...headerLines, ''];
  let day = '';
  for (const e of entries || []) {
    const d = new Date(e.t).toDateString();
    if (d !== day) {
      day = d;
      lines.push(`--- ${d} ---`);
    }
    lines.push(`${clock(e.t)} ${String(e.level || 'info').toUpperCase().padEnd(5)} ${String(e.kind || '').padEnd(5)} ${e.text}`);
  }
  return lines.join('\n');
}

export class Log extends Emitter {
  constructor(max = 3000) {
    super();
    this.max = max;
    this.entries = [];
    this.seq = 0;
    this.keepRaw = false;
  }

  /**
   * @param {'debug'|'info'|'warn'|'error'} level
   * @param {'event'|'rx'|'tx'|'app'} kind
   */
  add(level, kind, text, data, raw, forceRaw = false) {
    const e = { id: ++this.seq, t: Date.now(), level, kind, text };
    if (data !== undefined) e.data = redact(data);
    if (raw && (this.keepRaw || forceRaw)) e.raw = hex(raw);
    this.entries.push(e);
    if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max);
    this.emit('entry', e);
    return e;
  }

  debug(kind, text, data, raw) { return this.add('debug', kind, text, data, raw); }
  info(kind, text, data, raw) { return this.add('info', kind, text, data, raw); }
  warn(kind, text, data, raw) { return this.add('warn', kind, text, data, raw); }
  error(kind, text, data, raw) { return this.add('error', kind, text, data, raw); }

  clear() {
    this.entries = [];
    this.emit('entry', null);
  }

  /** Plain text for pasting into a chat or an issue. */
  toText(headerLines = []) {
    return logText(this.entries, headerLines);
  }

  /**
   * Full JSON, with the decoded data of every entry. With maxChars, the oldest entries are
   * dropped until it fits (used to keep a copy in browser storage).
   */
  toJSON(meta = {}, { maxChars = Infinity, indent = 1 } = {}) {
    let entries = this.entries;
    for (;;) {
      const s = JSON.stringify({ ...meta, exportedAt: new Date().toISOString(), entries }, null, indent);
      if (s.length <= maxChars || entries.length <= 50) return s;
      entries = entries.slice(Math.floor(entries.length / 2));
    }
  }
}

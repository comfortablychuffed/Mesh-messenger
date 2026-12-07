// SPDX-License-Identifier: GPL-3.0-only
//
// Small protobuf wire-format codec driven by a generated schema table
// (see scripts/gen-schema.mjs). It covers everything the Meshtastic definitions use:
// varints, zigzag, fixed 32/64-bit, floats, strings, bytes, enums, nested messages,
// packed and unpacked repeated fields, oneofs and proto3 optional fields.
//
// Decoding skips unknown fields and keeps unknown enum numbers, so newer firmware
// never breaks the app. 64-bit values come back as Number when safe, else BigInt.
// Decoded objects hold only the fields that were on the wire (absent = proto default).

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
const TWO32 = 4294967296;
const WIRE = { d: 1, f: 5, i64: 0, u64: 0, i32: 0, x64: 1, x32: 5, b: 0, s: 2, y: 2, u32: 0, sx32: 5, sx64: 1, si32: 0, si64: 0, e: 0, m: 2 };

const truncated = () => new Error('Protobuf data is truncated');

// ---- reading -------------------------------------------------------------------------

function need(r, n, end) {
  if (r.p + n > end) throw truncated();
}

/** Reads a varint of up to 10 bytes and returns its low 32 bits, unsigned. */
function readVarint32(r, end) {
  const b = r.b;
  let p = r.p;
  let v = 0;
  for (let i = 0; i < 10; i++) {
    if (p >= end) throw truncated();
    const byte = b[p++];
    if (i < 5) v |= (byte & 0x7f) << (7 * i);
    if (byte < 0x80) {
      r.p = p;
      return v >>> 0;
    }
  }
  throw new Error('Invalid varint');
}

/** Reads a varint as two unsigned 32-bit halves [lo, hi]. */
function readVarint64(r, end) {
  const b = r.b;
  let p = r.p;
  let lo = 0;
  let hi = 0;
  let byte;
  for (let i = 0; i < 4; i++) {
    if (p >= end) throw truncated();
    byte = b[p++];
    lo |= (byte & 0x7f) << (7 * i);
    if (byte < 0x80) { r.p = p; return [lo >>> 0, 0]; }
  }
  if (p >= end) throw truncated();
  byte = b[p++];
  lo |= (byte & 0x7f) << 28;
  hi = (byte & 0x7f) >>> 4;
  if (byte < 0x80) { r.p = p; return [lo >>> 0, hi >>> 0]; }
  for (let i = 0; i < 5; i++) {
    if (p >= end) throw truncated();
    byte = b[p++];
    hi |= (byte & 0x7f) << (7 * i + 3);
    if (byte < 0x80) { r.p = p; return [lo >>> 0, hi >>> 0]; }
  }
  throw new Error('Invalid varint');
}

function toNumber64(hi, lo, signed) {
  if (signed && hi & 0x80000000) {
    const nlo = (~lo + 1) >>> 0;
    const nhi = (~hi + (nlo === 0 ? 1 : 0)) >>> 0;
    const mag = nhi * TWO32 + nlo;
    return mag <= Number.MAX_SAFE_INTEGER ? -mag : -((BigInt(nhi) << 32n) | BigInt(nlo));
  }
  const v = hi * TWO32 + lo;
  return v <= Number.MAX_SAFE_INTEGER ? v : (BigInt(hi) << 32n) | BigInt(lo);
}

function zigzag64(lo, hi) {
  const negative = lo & 1;
  let nlo = ((lo >>> 1) | (hi << 31)) >>> 0;
  let nhi = hi >>> 1;
  if (negative) { nlo = ~nlo >>> 0; nhi = ~nhi >>> 0; }
  return toNumber64(nhi, nlo, true);
}

function readScalar(r, kind, end) {
  switch (kind) {
    case 'u32': return readVarint32(r, end);
    case 'i32':
    case 'e': return readVarint32(r, end) | 0;
    case 'b': { const [lo, hi] = readVarint64(r, end); return lo !== 0 || hi !== 0; }
    case 'si32': { const n = readVarint32(r, end); return (n >>> 1) ^ -(n & 1); }
    case 'u64': { const [lo, hi] = readVarint64(r, end); return toNumber64(hi, lo, false); }
    case 'i64': { const [lo, hi] = readVarint64(r, end); return toNumber64(hi, lo, true); }
    case 'si64': { const [lo, hi] = readVarint64(r, end); return zigzag64(lo, hi); }
    case 'x32': { need(r, 4, end); const v = r.dv.getUint32(r.p, true); r.p += 4; return v; }
    case 'sx32': { need(r, 4, end); const v = r.dv.getInt32(r.p, true); r.p += 4; return v; }
    case 'f': { need(r, 4, end); const v = r.dv.getFloat32(r.p, true); r.p += 4; return v; }
    case 'x64':
    case 'sx64': {
      need(r, 8, end);
      const lo = r.dv.getUint32(r.p, true);
      const hi = r.dv.getUint32(r.p + 4, true);
      r.p += 8;
      return toNumber64(hi, lo, kind === 'sx64');
    }
    case 'd': { need(r, 8, end); const v = r.dv.getFloat64(r.p, true); r.p += 8; return v; }
    default: throw new Error(`Unknown scalar kind ${kind}`);
  }
}

function skipField(r, wireType, end) {
  switch (wireType) {
    case 0: readVarint64(r, end); return;
    case 1: need(r, 8, end); r.p += 8; return;
    case 2: { const len = readVarint32(r, end); need(r, len, end); r.p += len; return; }
    case 5: need(r, 4, end); r.p += 4; return;
    case 3:
      for (;;) {
        const tag = readVarint32(r, end);
        if ((tag & 7) === 4) return;
        skipField(r, tag & 7, end);
      }
    default: throw new Error(`Invalid wire type ${wireType}`);
  }
}

// ---- writing -------------------------------------------------------------------------

class Writer {
  constructor() {
    this.buf = new Uint8Array(64);
    this.len = 0;
  }
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }
  varint(lo, hi = 0) {
    this.ensure(10);
    lo >>>= 0;
    hi >>>= 0;
    while (hi || lo > 127) {
      this.buf[this.len++] = (lo & 0x7f) | 0x80;
      lo = ((lo >>> 7) | (hi << 25)) >>> 0;
      hi >>>= 7;
    }
    this.buf[this.len++] = lo;
  }
  fixed32(v) {
    this.ensure(4);
    new DataView(this.buf.buffer).setUint32(this.len, v >>> 0, true);
    this.len += 4;
  }
  float32(v) {
    this.ensure(4);
    new DataView(this.buf.buffer).setFloat32(this.len, v, true);
    this.len += 4;
  }
  float64(v) {
    this.ensure(8);
    new DataView(this.buf.buffer).setFloat64(this.len, v, true);
    this.len += 8;
  }
  bytes(u8) {
    this.varint(u8.length);
    this.ensure(u8.length);
    this.buf.set(u8, this.len);
    this.len += u8.length;
  }
  finish() {
    return this.buf.slice(0, this.len);
  }
}

function split64(v) {
  const b = BigInt.asUintN(64, typeof v === 'bigint' ? v : BigInt(typeof v === 'number' ? Math.trunc(v) : v));
  return [Number(b & 0xffffffffn), Number(b >> 32n)];
}

function writeScalar(w, kind, v) {
  switch (kind) {
    case 'u32': w.varint(Number(v) >>> 0); return;
    case 'i32':
    case 'e': { const n = Number(v) | 0; w.varint(n >>> 0, n < 0 ? 0xffffffff : 0); return; }
    case 'b': w.varint(v ? 1 : 0); return;
    case 'si32': { const n = Number(v) | 0; w.varint(((n << 1) ^ (n >> 31)) >>> 0); return; }
    case 'u64':
    case 'i64': { const [lo, hi] = split64(v); w.varint(lo, hi); return; }
    case 'si64': {
      const n = BigInt.asIntN(64, typeof v === 'bigint' ? v : BigInt(Math.trunc(Number(v))));
      const z = BigInt.asUintN(64, (n << 1n) ^ (n >> 63n));
      w.varint(Number(z & 0xffffffffn), Number(z >> 32n));
      return;
    }
    case 'x32':
    case 'sx32': w.fixed32(Number(v)); return;
    case 'f': w.float32(Number(v)); return;
    case 'x64':
    case 'sx64': { const [lo, hi] = split64(v); w.fixed32(lo); w.fixed32(hi); return; }
    case 'd': w.float64(Number(v)); return;
    default: throw new Error(`Unknown scalar kind ${kind}`);
  }
}

function isDefault(kind, v) {
  switch (kind) {
    case 's': return v === '';
    case 'y': return v.length === 0;
    case 'b': return !v;
    default: return typeof v === 'bigint' ? v === 0n : Number(v) === 0;
  }
}

// ---- codec -----------------------------------------------------------------------------

/**
 * @param {{MESSAGES: object, ENUMS: object}} schema generated table
 */
export function createCodec({ MESSAGES, ENUMS }) {
  const cache = new Map();

  function info(type) {
    let t = cache.get(type);
    if (t) return t;
    const defs = MESSAGES[type];
    if (!defs) throw new Error(`Unknown message type ${type}`);
    const list = defs.map(([no, name, kind, ref = 0, flags = '']) => ({
      no, name, kind, ref,
      repeated: flags.includes('r'),
      packed: flags.includes('p'),
      presence: flags.includes('o'),
      wire: WIRE[kind],
    }));
    t = { list, byNo: new Map(list.map((f) => [f.no, f])) };
    cache.set(type, t);
    return t;
  }

  function readValue(r, f, end) {
    if (f.kind === 's' || f.kind === 'y' || f.kind === 'm') {
      const len = readVarint32(r, end);
      need(r, len, end);
      const stop = r.p + len;
      let v;
      if (f.kind === 's') v = utf8Decoder.decode(r.b.subarray(r.p, stop));
      else if (f.kind === 'y') v = r.b.slice(r.p, stop);
      else v = readMessage(r, f.ref, stop);
      r.p = stop;
      return v;
    }
    return readScalar(r, f.kind, end);
  }

  function readMessage(r, type, end) {
    const { byNo } = info(type);
    const out = {};
    while (r.p < end) {
      const tag = readVarint32(r, end);
      const no = tag >>> 3;
      const wt = tag & 7;
      if (no === 0) throw new Error('Invalid field number 0');
      const f = byNo.get(no);
      if (!f) { skipField(r, wt, end); continue; }
      if (f.repeated) {
        const arr = out[f.name] || (out[f.name] = []);
        if (wt === 2 && f.wire !== 2) {
          const len = readVarint32(r, end);
          need(r, len, end);
          const stop = r.p + len;
          while (r.p < stop) arr.push(readScalar(r, f.kind, stop));
        } else if (wt === f.wire) {
          arr.push(readValue(r, f, end));
        } else {
          skipField(r, wt, end);
        }
      } else if (wt === f.wire) {
        out[f.name] = readValue(r, f, end);
      } else {
        skipField(r, wt, end);
      }
    }
    if (r.p !== end) throw truncated();
    return out;
  }

  function writeValue(w, f, v) {
    if (f.kind === 's') w.bytes(utf8Encoder.encode(String(v)));
    else if (f.kind === 'y') w.bytes(v instanceof Uint8Array ? v : Uint8Array.from(v));
    else if (f.kind === 'm') w.bytes(encode(f.ref, v));
    else writeScalar(w, f.kind, v);
  }

  /** Encode a plain object as the given message type. */
  function encode(type, obj) {
    const w = new Writer();
    for (const f of info(type).list) {
      const v = obj[f.name];
      if (v === undefined || v === null) continue;
      if (f.repeated) {
        if (!v.length) continue;
        if (f.packed) {
          const inner = new Writer();
          for (const x of v) writeScalar(inner, f.kind, x);
          w.varint(f.no * 8 + 2);
          w.bytes(inner.finish());
        } else {
          for (const x of v) { w.varint(f.no * 8 + f.wire); writeValue(w, f, x); }
        }
        continue;
      }
      if (!f.presence && f.kind !== 'm' && isDefault(f.kind, v)) continue;
      w.varint(f.no * 8 + f.wire);
      writeValue(w, f, v);
    }
    return w.finish();
  }

  /** Decode bytes as the given message type. */
  function decode(type, bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const r = { b, p: 0, dv: new DataView(b.buffer, b.byteOffset, b.byteLength) };
    return readMessage(r, type, b.length);
  }

  const reverse = new Map();
  /** Name of an enum number, or "Unknown (n)" for numbers newer than the pinned schema. */
  function enumName(type, n = 0) {
    const name = ENUMS[type]?.[n];
    return name ?? `Unknown (${n})`;
  }
  /** Number for an enum name, or undefined. */
  function enumValue(type, name) {
    let m = reverse.get(type);
    if (!m) {
      m = new Map(Object.entries(ENUMS[type] || {}).map(([num, label]) => [label, Number(num)]));
      reverse.set(type, m);
    }
    return m.get(name);
  }

  return { encode, decode, enumName, enumValue, fields: (type) => info(type).list };
}

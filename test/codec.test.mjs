// SPDX-License-Identifier: GPL-3.0-only
// Checks the small codec against protobufjs (the reference implementation) for every
// message type in the generated schema, with random values, unicode text, negative
// numbers, 64-bit values, unknown enum numbers, oneofs and packed repeated fields.

import test from 'node:test';
import assert from 'node:assert/strict';
import protobuf from 'protobufjs';
import { loadRoot, readConfig } from '../scripts/gen-schema.mjs';
import * as schema from '../src/meshtastic/schema.gen.js';
import { createCodec } from '../src/lib/protobuf.js';

const pb = createCodec(schema);
const root = loadRoot(readConfig());

let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const pick = (a) => a[Math.floor(rnd() * a.length)];
const TEXT = ['hi', 'Hello mesh', 'ñandú', 'Привет', '日本語', 'emoji 📡🏔️', 'a'.repeat(int(1, 120)), 'x'];
const big = (signed) => {
  const v = (BigInt(int(0, 0xffffffff)) << 32n) | BigInt(int(0, 0xffffffff));
  return signed ? BigInt.asIntN(64, v) : v;
};

function value(field, presence, depth) {
  const t = field.resolvedType;
  if (t instanceof protobuf.Enum) {
    const nums = Object.values(t.values).filter((n) => presence || n !== 0);
    if (rnd() < 0.1) return int(200, 900); // a number newer than the schema
    return nums.length ? pick(nums) : 1;
  }
  if (t instanceof protobuf.Type) return depth > 3 ? undefined : message(t, depth + 1);
  const nz = (v) => (presence || v !== 0 ? v : 1);
  switch (field.type) {
    case 'string': return pick(TEXT);
    case 'bytes': return Uint8Array.from({ length: int(1, 40) }, () => int(0, 255));
    case 'bool': return presence ? rnd() < 0.5 : true;
    case 'int32': case 'sint32': case 'sfixed32': return nz(pick([int(-2147483648, 2147483647), int(-5, 5), -1]));
    case 'uint32': case 'fixed32': return nz(pick([int(0, 0xffffffff), int(0, 300)]));
    case 'int64': case 'sint64': case 'sfixed64': return pick([big(true), BigInt(int(-1000, 1000)) || 7n, -1n]);
    case 'uint64': case 'fixed64': return pick([big(false), BigInt(int(1, 1000))]);
    case 'float': return nz(Math.fround((rnd() - 0.5) * 1e6));
    case 'double': return nz((rnd() - 0.5) * 1e12);
    default: throw new Error('unhandled ' + field.type);
  }
}

function message(type, depth = 0) {
  const obj = {};
  const chosen = new Map();
  for (const oneof of type.oneofsArray) chosen.set(oneof, rnd() < 0.8 ? pick(oneof.fieldsArray) : null);
  for (const f of type.fieldsArray) {
    f.resolve();
    if (f.partOf && chosen.get(f.partOf) !== f) continue;
    if (!f.partOf && rnd() < 0.3) continue;
    if (f.repeated) {
      const arr = Array.from({ length: int(1, 4) }, () => value(f, false, depth)).filter((v) => v !== undefined);
      if (arr.length) obj[f.name] = arr;
    } else {
      const v = value(f, !!f.partOf, depth);
      if (v !== undefined) obj[f.name] = v;
    }
  }
  return obj;
}

// protobufjs wants 64-bit values as strings and plain numbers elsewhere.
function forPbjs(v) {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return v;
  if (Array.isArray(v)) return v.map(forPbjs);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, forPbjs(x)]));
  return v;
}

const pbjsEncode = (type, obj) => type.encode(type.fromObject(forPbjs(obj))).finish();
const hex = (u8) => Buffer.from(u8).toString('hex');

test('every schema message encodes byte-for-byte like protobufjs and round-trips', () => {
  const names = Object.keys(schema.MESSAGES);
  assert.ok(names.length > 50);
  let checked = 0;
  for (const name of names) {
    const type = root.lookupType('meshtastic.' + name);
    for (let i = 0; i < 25; i++) {
      const obj = message(type);
      const ref = pbjsEncode(type, obj);
      const mine = pb.encode(name, obj);
      assert.equal(hex(mine), hex(ref), `${name} encode mismatch for ${JSON.stringify(forPbjs(obj))}`);
      const decoded = pb.decode(name, ref);
      assert.equal(hex(pb.encode(name, decoded)), hex(ref), `${name} decode/encode round trip`);
      assert.equal(hex(pbjsEncode(type, decoded)), hex(ref), `${name} protobufjs re-encode of decoded value`);
      checked++;
    }
  }
  assert.ok(checked > 1000);
});

test('every scalar kind works, including 64-bit kinds Meshtastic does not use yet', async () => {
  const { buildSchema } = await import('../scripts/gen-schema.mjs');
  const proto = `syntax = "proto3"; package meshtastic;
    enum Color { RED = 0; GREEN = 1; BLUE = 2; }
    message Inner { sint64 z = 1; repeated sfixed64 zs = 2; }
    message All {
      double d = 1; float f = 2; int64 i64 = 3; uint64 u64 = 4; int32 i32 = 5; fixed64 x64 = 6;
      fixed32 x32 = 7; bool b = 8; string s = 9; bytes y = 10; uint32 u32 = 11; sfixed32 sx32 = 12;
      sfixed64 sx64 = 13; sint32 si32 = 14; sint64 si64 = 15; Color c = 16; Inner m = 17;
      repeated double rd = 21; repeated int64 ri64 = 23; repeated sint64 rsi64 = 25; repeated fixed64 rx64 = 26;
      repeated sint32 rsi32 = 27; repeated Color rc = 28; repeated string rs = 29; repeated Inner rm = 30;
      optional int64 oi64 = 31; oneof pick { sfixed64 one_a = 32; double one_b = 33; }
    }`;
  const synthRoot = protobuf.parse(proto, { keepCase: true }).root;
  synthRoot.resolveAll();
  const synth = buildSchema(synthRoot, ['All']);
  const codec = createCodec({ MESSAGES: synth.messages, ENUMS: synth.enums });
  const type = synthRoot.lookupType('meshtastic.All');
  for (let i = 0; i < 400; i++) {
    const obj = message(type);
    const ref = pbjsEncode(type, obj);
    assert.equal(hex(codec.encode('All', obj)), hex(ref), `All encode mismatch ${JSON.stringify(forPbjs(obj))}`);
    const decoded = codec.decode('All', ref);
    assert.equal(hex(pbjsEncode(type, decoded)), hex(ref), 'All decoded value re-encodes the same');
  }
  // Edge values
  const edges = { i64: -9007199254740993n, u64: 18446744073709551615n, sx64: -1n, si64: -9223372036854775808n, x64: 1n << 63n, d: -0.5 };
  assert.equal(hex(codec.encode('All', edges)), hex(pbjsEncode(type, edges)));
  assert.deepEqual(codec.decode('All', codec.encode('All', { i64: -5, si64: -5, sx64: -5 })), { i64: -5, sx64: -5, si64: -5 });
  // Negative values whose low 32 bits are zero need the carry into the high word.
  for (const v of [-4294967296, -8589934592, -9223372036854775808n, 4294967296, 9007199254740993n]) {
    const back = codec.decode('All', codec.encode('All', { i64: v, sx64: v, si64: v }));
    assert.deepEqual(back, { i64: v, sx64: v, si64: v }, `64-bit edge ${v}`);
  }
});

test('known vectors', () => {
  assert.equal(hex(pb.encode('ToRadio', { want_config_id: 12345 })), '18b960');
  assert.deepEqual(pb.decode('ToRadio', Uint8Array.from([0x18, 0xb9, 0x60])), { want_config_id: 12345 });
  assert.equal(hex(pb.encode('ToRadio', { disconnect: true })), '2001');
  const pkt = { to: 0xffffffff, channel: 0, id: 0x01020304, want_ack: true, decoded: { portnum: 1, payload: new TextEncoder().encode('hi') } };
  const bytes = pb.encode('ToRadio', { packet: pkt });
  const back = root.lookupType('meshtastic.ToRadio').decode(bytes);
  assert.equal(back.packet.to, 0xffffffff);
  assert.equal(back.packet.id, 0x01020304);
  assert.equal(back.packet.want_ack, true);
  assert.equal(Buffer.from(back.packet.decoded.payload).toString(), 'hi');
});

test('negative int32 uses 10 bytes and decodes back', () => {
  const bytes = pb.encode('QueueStatus', { res: -1 });
  assert.equal(bytes.length, 11);
  assert.deepEqual(pb.decode('QueueStatus', bytes), { res: -1 });
});

test('unpacked repeated scalars are accepted', () => {
  // RouteDiscovery.route (fixed32, field 1) sent unpacked: two separate fields.
  const raw = Uint8Array.from([0x0d, 1, 0, 0, 0, 0x0d, 2, 0, 0, 0]);
  assert.deepEqual(pb.decode('RouteDiscovery', raw), { route: [1, 2] });
});

test('unknown fields are skipped and unknown enums kept', () => {
  const w = protobuf.Writer.create();
  w.uint32((99 << 3) | 2).bytes(Uint8Array.from([1, 2, 3])); // unknown length-delimited field 99
  w.uint32((98 << 3) | 0).uint64(123456789012); // unknown varint
  w.uint32((97 << 3) | 5).fixed32(7); // unknown 32-bit
  w.uint32((96 << 3) | 1).fixed64(9); // unknown 64-bit
  w.uint32((1 << 3) | 0).uint32(42); // my_node_num
  assert.deepEqual(pb.decode('MyNodeInfo', w.finish()), { my_node_num: 42 });
  assert.equal(pb.enumName('HardwareModel', 71), 'TRACKER_T1000_E');
  assert.equal(pb.enumName('HardwareModel', 99999), 'Unknown (99999)');
  assert.equal(pb.enumValue('PortNum', 'TEXT_MESSAGE_APP'), 1);
});

test('truncated data throws instead of returning garbage', () => {
  const bytes = pb.encode('FromRadio', { my_info: { my_node_num: 0x12345678, pio_env: 'tracker-t1000-e' } });
  assert.throws(() => pb.decode('FromRadio', bytes.subarray(0, bytes.length - 3)), /truncated/);
});

// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

/**
 * The Protocol Buffers wire format, as much as the radio service needs: read the fields of
 * a message one at a time, write a few, and base64 for the packet journal and the bridge to
 * the screens. Plain Java with no Android classes, so its tests run on any JVM.
 *
 * Bad input throws IllegalArgumentException; callers treat such a frame as "not understood
 * here" and still pass the raw bytes to the screens, whose full decoder may read it.
 */
final class Wire {
    static final int VARINT = 0;
    static final int I64 = 1;
    static final int LEN = 2;
    static final int I32 = 5;

    private Wire() {}

    /** Reads one message. Call next() before each field. */
    static final class Reader {
        private final byte[] buf;
        private final int end;
        private int pos;
        int field;
        int wire;

        Reader(byte[] buf) {
            this(buf, 0, buf.length);
        }

        Reader(byte[] buf, int off, int len) {
            if (off < 0 || len < 0 || off + len > buf.length) throw new IllegalArgumentException("bad range");
            this.buf = buf;
            this.pos = off;
            this.end = off + len;
        }

        /** Moves to the next field. False at the end of the message. */
        boolean next() {
            if (pos >= end) return false;
            long tag = rawVarint();
            field = (int) (tag >>> 3);
            wire = (int) (tag & 7);
            if (field <= 0) throw new IllegalArgumentException("bad field number");
            return true;
        }

        /** A varint field (uint32, int32, enum, bool) as its raw 64-bit value. */
        long uint() {
            expect(VARINT);
            return rawVarint();
        }

        boolean bool() {
            return uint() != 0;
        }

        /** An unsigned 32-bit field, written as a varint or as fixed32, as a long 0 to 2^32-1. */
        long u32() {
            if (wire == I32) return fixed32() & 0xffffffffL;
            return uint() & 0xffffffffL;
        }

        int fixed32() {
            expect(I32);
            if (end - pos < 4) throw new IllegalArgumentException("truncated fixed32");
            int v = (buf[pos] & 0xff) | (buf[pos + 1] & 0xff) << 8 | (buf[pos + 2] & 0xff) << 16 | (buf[pos + 3] & 0xff) << 24;
            pos += 4;
            return v;
        }

        byte[] bytes() {
            int n = length();
            byte[] out = new byte[n];
            System.arraycopy(buf, pos, out, 0, n);
            pos += n;
            return out;
        }

        String string() {
            return new String(bytes(), StandardCharsets.UTF_8);
        }

        /** A nested message, read with its own Reader. */
        Reader message() {
            int n = length();
            Reader r = new Reader(buf, pos, n);
            pos += n;
            return r;
        }

        void skip() {
            switch (wire) {
                case VARINT:
                    rawVarint();
                    break;
                case I64:
                    advance(8);
                    break;
                case LEN:
                    advance(length());
                    break;
                case I32:
                    advance(4);
                    break;
                default:
                    throw new IllegalArgumentException("unsupported wire type " + wire);
            }
        }

        private void advance(int n) {
            if (n < 0 || end - pos < n) throw new IllegalArgumentException("truncated field");
            pos += n;
        }

        private int length() {
            expect(LEN);
            long n = rawVarint();
            if (n < 0 || n > end - pos) throw new IllegalArgumentException("bad length");
            return (int) n;
        }

        private void expect(int w) {
            if (wire != w) throw new IllegalArgumentException("field " + field + " has wire type " + wire + ", expected " + w);
        }

        private long rawVarint() {
            long v = 0;
            for (int shift = 0; shift < 64; shift += 7) {
                if (pos >= end) throw new IllegalArgumentException("truncated varint");
                int b = buf[pos++] & 0xff;
                v |= (long) (b & 0x7f) << shift;
                if ((b & 0x80) == 0) return v;
            }
            throw new IllegalArgumentException("varint too long");
        }
    }

    /** Writes fields in the order they are added; callers add them by field number. */
    static final class Writer {
        private final ByteArrayOutputStream out = new ByteArrayOutputStream();

        Writer uint(int field, long v) {
            tag(field, VARINT);
            raw(v);
            return this;
        }

        Writer bool(int field, boolean v) {
            return uint(field, v ? 1 : 0);
        }

        Writer fixed32(int field, long v) {
            tag(field, I32);
            int x = (int) v;
            out.write(x & 0xff);
            out.write((x >>> 8) & 0xff);
            out.write((x >>> 16) & 0xff);
            out.write((x >>> 24) & 0xff);
            return this;
        }

        Writer bytes(int field, byte[] b) {
            tag(field, LEN);
            raw(b.length);
            out.write(b, 0, b.length);
            return this;
        }

        Writer message(int field, Writer w) {
            return bytes(field, w.toByteArray());
        }

        byte[] toByteArray() {
            return out.toByteArray();
        }

        private void tag(int field, int wire) {
            raw(((long) field << 3) | wire);
        }

        private void raw(long v) {
            while ((v & ~0x7fL) != 0) {
                out.write((int) ((v & 0x7f) | 0x80));
                v >>>= 7;
            }
            out.write((int) v);
        }
    }

    // ---- base64 (RFC 4648 with padding). java.util.Base64 needs Android 8; this app runs on 7.

    private static final char[] ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray();
    private static final int[] VALUES = new int[128];

    static {
        java.util.Arrays.fill(VALUES, -1);
        for (int i = 0; i < ALPHABET.length; i++) VALUES[ALPHABET[i]] = i;
    }

    static String base64(byte[] b) {
        StringBuilder sb = new StringBuilder((b.length + 2) / 3 * 4);
        for (int i = 0; i < b.length; i += 3) {
            int n = (b[i] & 0xff) << 16;
            if (i + 1 < b.length) n |= (b[i + 1] & 0xff) << 8;
            if (i + 2 < b.length) n |= b[i + 2] & 0xff;
            sb.append(ALPHABET[(n >>> 18) & 63]).append(ALPHABET[(n >>> 12) & 63]);
            sb.append(i + 1 < b.length ? ALPHABET[(n >>> 6) & 63] : '=');
            sb.append(i + 2 < b.length ? ALPHABET[n & 63] : '=');
        }
        return sb.toString();
    }

    static byte[] unbase64(String s) {
        int len = s.length();
        while (len > 0 && s.charAt(len - 1) == '=') len--;
        ByteArrayOutputStream out = new ByteArrayOutputStream(len * 3 / 4);
        int acc = 0;
        int bits = 0;
        for (int i = 0; i < len; i++) {
            char c = s.charAt(i);
            int v = c < 128 ? VALUES[c] : -1;
            if (v < 0) throw new IllegalArgumentException("not base64");
            acc = (acc << 6) | v;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.write((acc >>> bits) & 0xff);
            }
        }
        return out.toByteArray();
    }
}

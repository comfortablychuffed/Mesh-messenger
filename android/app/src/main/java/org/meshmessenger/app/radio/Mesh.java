// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * The few Meshtastic messages the radio service reads and writes itself: enough to know who
 * this radio is, name chats in notifications, and send a reply from a notification. The
 * screens decode everything else with the full protobuf schema (src/meshtastic/).
 * Field numbers are from the vendored protobufs (vendor/meshtastic-protobufs, mesh.proto,
 * channel.proto, config.proto). Plain Java, so its tests run on any JVM.
 */
final class Mesh {
    static final long BROADCAST = 0xffffffffL;
    static final int PORT_TEXT = 1;
    static final int PORT_NODEINFO = 4;
    static final int PORT_ROUTING = 5;
    /** Firmware PhoneAPI.h: the settings-only and node-list-only setup requests the screens use. */
    static final long NONCE_SETTINGS = 69420;
    static final long NONCE_NODES = 69421;
    /** The service's own setup request, when the screens aren't open: settings and node list at once. */
    static final long NONCE_SERVICE = 0x4d4d5356L;
    /** One text payload at most (DATA_PAYLOAD_LEN). */
    static final int MAX_TEXT_BYTES = 233;

    static final int KIND_OTHER = 0;
    static final int KIND_PACKET = 1;
    static final int KIND_MY_INFO = 2;
    static final int KIND_NODE_INFO = 3;
    static final int KIND_CHANNEL = 4;
    static final int KIND_LORA = 5;
    static final int KIND_COMPLETE = 6;
    static final int KIND_QUEUE = 7;
    static final int KIND_REBOOTED = 8;

    private Mesh() {}

    /** A MeshPacket, as far as the service needs it. Node numbers and ids are unsigned. */
    static final class Packet {
        long from;
        long to;
        long id;
        long rxTime;
        long replyId;
        long emoji;
        long requestId;
        int channel;
        int portnum;
        int hopLimit;
        int hopStart;
        boolean decoded;
        boolean wantAck;
        boolean viaMqtt;
        boolean pki;
        byte[] payload = new byte[0];

        String text() {
            return new String(payload, StandardCharsets.UTF_8);
        }
    }

    static final class Node {
        long num;
        String longName = "";
        String shortName = "";
        int channel;
        boolean hasKey;
    }

    static final class Chan {
        int index;
        String name = "";
        int role;
    }

    /** One FromRadio frame. Only the part named by kind is filled in. */
    static final class Frame {
        int kind = KIND_OTHER;
        Packet packet;
        Node node;
        Chan channel;
        long myNodeNum;
        int hopLimit;
        long completeId;
        long queueId;
        int queueResult;
    }

    // ---- reading ---------------------------------------------------------------------------

    static Frame decodeFromRadio(byte[] bytes) {
        Frame f = new Frame();
        Wire.Reader r = new Wire.Reader(bytes);
        while (r.next()) {
            switch (r.field) {
                case 2:
                    f.kind = KIND_PACKET;
                    f.packet = packet(r.message());
                    break;
                case 3:
                    f.kind = KIND_MY_INFO;
                    f.myNodeNum = myInfo(r.message());
                    break;
                case 4:
                    f.kind = KIND_NODE_INFO;
                    f.node = nodeInfo(r.message());
                    break;
                case 5:
                    config(r.message(), f);
                    break;
                case 7:
                    f.kind = KIND_COMPLETE;
                    f.completeId = r.u32();
                    break;
                case 8:
                    r.skip();
                    f.kind = KIND_REBOOTED;
                    break;
                case 10:
                    f.kind = KIND_CHANNEL;
                    f.channel = channel(r.message());
                    break;
                case 11:
                    f.kind = KIND_QUEUE;
                    queueStatus(r.message(), f);
                    break;
                default:
                    r.skip();
            }
        }
        return f;
    }

    static Packet packet(Wire.Reader m) {
        Packet p = new Packet();
        while (m.next()) {
            switch (m.field) {
                case 1: p.from = m.u32(); break;
                case 2: p.to = m.u32(); break;
                case 3: p.channel = (int) m.uint(); break;
                case 4:
                    data(m.message(), p);
                    p.decoded = true;
                    break;
                case 6: p.id = m.u32(); break;
                case 7: p.rxTime = m.u32(); break;
                case 9: p.hopLimit = (int) m.uint(); break;
                case 10: p.wantAck = m.bool(); break;
                case 14: p.viaMqtt = m.bool(); break;
                case 15: p.hopStart = (int) m.uint(); break;
                case 17: p.pki = m.bool(); break;
                default: m.skip();
            }
        }
        return p;
    }

    private static void data(Wire.Reader d, Packet p) {
        while (d.next()) {
            switch (d.field) {
                case 1: p.portnum = (int) d.uint(); break;
                case 2: p.payload = d.bytes(); break;
                case 6: p.requestId = d.u32(); break;
                case 7: p.replyId = d.u32(); break;
                case 8: p.emoji = d.u32(); break;
                default: d.skip();
            }
        }
    }

    private static long myInfo(Wire.Reader m) {
        long num = 0;
        while (m.next()) {
            if (m.field == 1) num = m.u32();
            else m.skip();
        }
        return num;
    }

    static Node nodeInfo(Wire.Reader n) {
        Node o = new Node();
        while (n.next()) {
            switch (n.field) {
                case 1: o.num = n.u32(); break;
                case 2: user(n.message(), o); break;
                case 7: o.channel = (int) n.uint(); break;
                default: n.skip();
            }
        }
        return o;
    }

    /** User: long_name 2, short_name 3, public_key 8. Also the payload of a NODEINFO_APP packet. */
    static void user(Wire.Reader u, Node o) {
        while (u.next()) {
            switch (u.field) {
                case 2: o.longName = u.string(); break;
                case 3: o.shortName = u.string(); break;
                case 8: o.hasKey = u.bytes().length == 32; break;
                default: u.skip();
            }
        }
    }

    private static Chan channel(Wire.Reader c) {
        Chan ch = new Chan();
        while (c.next()) {
            switch (c.field) {
                case 1: ch.index = (int) c.uint(); break;
                case 2: {
                    Wire.Reader s = c.message();
                    while (s.next()) {
                        if (s.field == 3) ch.name = s.string();
                        else s.skip();
                    }
                    break;
                }
                case 3: ch.role = (int) c.uint(); break;
                default: c.skip();
            }
        }
        return ch;
    }

    /** Config is a oneof; only lora (6) matters here, for its hop_limit (8). */
    private static void config(Wire.Reader c, Frame f) {
        while (c.next()) {
            if (c.field == 6) {
                f.kind = KIND_LORA;
                Wire.Reader l = c.message();
                while (l.next()) {
                    if (l.field == 8) f.hopLimit = (int) l.uint();
                    else l.skip();
                }
            } else {
                c.skip();
            }
        }
    }

    private static void queueStatus(Wire.Reader q, Frame f) {
        while (q.next()) {
            switch (q.field) {
                case 1: f.queueResult = (int) q.uint(); break;
                case 4: f.queueId = q.u32(); break;
                default: q.skip();
            }
        }
    }

    /** The packet id of a text message in a ToRadio frame from the screens, or 0. */
    static long sentTextId(byte[] toRadio) {
        try {
            Wire.Reader r = new Wire.Reader(toRadio);
            while (r.next()) {
                if (r.field == 1) {
                    Packet p = packet(r.message());
                    return p.decoded && p.portnum == PORT_TEXT ? p.id : 0;
                }
                r.skip();
            }
        } catch (IllegalArgumentException e) {
            // not ours to understand
        }
        return 0;
    }

    // ---- writing ---------------------------------------------------------------------------

    /** ToRadio.want_config_id: the radio sends its settings, then config_complete_id with the same number. */
    static byte[] wantConfig(long nonce) {
        return new Wire.Writer().uint(3, nonce).toByteArray();
    }

    /**
     * A text message, written the way the screens write it (adapter.js sendText): to, channel
     * (left out when 0), decoded {portnum, payload}, id, hop_limit (left out when 0, so the
     * radio uses its own setting), want_ack.
     */
    static byte[] text(long to, int channel, long id, byte[] payload, int hopLimit) {
        Wire.Writer data = new Wire.Writer().uint(1, PORT_TEXT).bytes(2, payload);
        Wire.Writer p = new Wire.Writer().fixed32(2, to);
        if (channel != 0) p.uint(3, channel);
        p.message(4, data).fixed32(6, id);
        if (hopLimit > 0) p.uint(9, hopLimit);
        p.bool(10, true);
        return new Wire.Writer().message(1, p).toByteArray();
    }

    // ---- text --------------------------------------------------------------------------------

    static int utf8Length(String s) {
        return s.getBytes(StandardCharsets.UTF_8).length;
    }

    /**
     * Splits a reply into messages of at most maxBytes of UTF-8 each, at a space when one is in
     * the second half of a piece, and never inside a character.
     */
    static List<String> split(String text, int maxBytes) {
        List<String> out = new ArrayList<>();
        String rest = text.trim();
        if (maxBytes < 4) maxBytes = 4;
        while (!rest.isEmpty()) {
            if (utf8Length(rest) <= maxBytes) {
                out.add(rest);
                break;
            }
            int bytes = 0;
            int cut = 0;
            int space = -1;
            for (int i = 0; i < rest.length(); ) {
                int cp = rest.codePointAt(i);
                int n = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
                if (bytes + n > maxBytes) break;
                bytes += n;
                i += Character.charCount(cp);
                cut = i;
                if (Character.isWhitespace(cp)) space = i;
            }
            int at = space > cut / 2 ? space : cut;
            String piece = rest.substring(0, at).trim();
            if (!piece.isEmpty()) out.add(piece);
            rest = rest.substring(at).trim();
        }
        return out;
    }
}

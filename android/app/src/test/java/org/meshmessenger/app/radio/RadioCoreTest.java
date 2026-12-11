// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Tests for the radio service's plain-Java parts: the wire format, the Meshtastic messages it
 * reads and writes, the alert rules, the packet journal, the service's log file and the words
 * for why Android ended the app. The expected bytes come from the
 * screens' own encoder (src/meshtastic/proto.js), so both sides are checked against each other.
 * Runs on any JVM without Android or JUnit: npm run test:java
 */
public final class RadioCoreTest {
    // Generated with the app's protobuf codec from the vendored Meshtastic protobufs.
    static final String dm = "0807123c0d81706f5e15114c2a9e22100801120a48656c6c6f20f09f918b480135785634123d40c33369450000c8404802500160a6ffffffffffffffff017803";
    static final String reaction = "12270d81706f5e15ffffffff1801221208011204f09f918d3d040302014501000000350df0ad0b7001";
    static final String myInfo = "1a1b089198a9f10940046a0f747261636b65722d74313030302d65780c";
    static final String nodeInfo = "22570881e1bdf30512410a09213565366637303831120b547261696c2048696b65721a0354483228044220000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f250000b0402d40c3336938014801";
    static final String channel = "5217080112111201011a0646616d696c793a04080d10011802";
    static final String lora = "2a0a32080801380140054801";
    static final String complete = "38ac9e04";
    static final String queue = "5a0a100f18102081deb7de0a";
    static final String wantService = "18d6a6b5ea04";
    static final String textDm = "0a1c1581706f5e220c080112084869207468657265350403020148035001";
    static final String textCh = "0a1d15ffffffff1802220d080112094f6e206d79207761793598badcfe5001";
    static final String nodeinfoPacket = "12320d4d3c2b1a15ffffffff22210804121d0a09213161326233633464120b52696467652052656c61791a035252313563000000";

    static final long ME = 0x9e2a4c11L;
    static final long PEER = 0x5e6f7081L;

    private static int passed;

    public static void main(String[] args) throws Exception {
        wireRoundTrips();
        base64MatchesTheStandard();
        decodesATextMessage();
        decodesAReaction();
        decodesSetupFrames();
        decodesANodeInfoPacket();
        encodesLikeTheScreens();
        findsTheIdOfASentText();
        refusesBrokenFrames();
        chatKeysAndAlerts();
        splitsLongReplies();
        journalKeepsAndDropsEntries();
        journalSurvivesARestart();
        journalCapsItsSize();
        logNumbersLinesAndOutlivesTheApp();
        logCutsItsFileBack();
        logSkipsDamagedLines();
        exitWordsCoverAndroidsReasons();
        System.out.println("RadioCoreTest: " + passed + " checks passed");
    }

    static void wireRoundTrips() {
        byte[] b = new Wire.Writer().uint(1, 300).fixed32(2, 0xffffffffL).bytes(3, "hé".getBytes(StandardCharsets.UTF_8)).bool(4, true).uint(5, 0x4d4d5356L).toByteArray();
        Wire.Reader r = new Wire.Reader(b);
        check(r.next() && r.field == 1 && r.uint() == 300, "varint 300");
        check(r.next() && r.field == 2 && r.u32() == 0xffffffffL, "fixed32 all ones stays unsigned");
        check(r.next() && r.field == 3 && r.string().equals("hé"), "UTF-8 string");
        check(r.next() && r.field == 4 && r.bool(), "bool");
        check(r.next() && r.field == 5 && r.u32() == 0x4d4d5356L, "uint32 as varint read with u32");
        check(!r.next(), "end of message");
    }

    static void base64MatchesTheStandard() {
        java.util.Random rnd = new java.util.Random(7);
        for (int len = 0; len < 40; len++) {
            byte[] b = new byte[len];
            rnd.nextBytes(b);
            String mine = Wire.base64(b);
            check(mine.equals(java.util.Base64.getEncoder().encodeToString(b)), "base64 of " + len + " bytes");
            check(Arrays.equals(Wire.unbase64(mine), b), "unbase64 of " + len + " bytes");
        }
    }

    static void decodesATextMessage() {
        Mesh.Frame f = Mesh.decodeFromRadio(hex(dm));
        check(f.kind == Mesh.KIND_PACKET, "a packet frame");
        Mesh.Packet p = f.packet;
        check(p.from == PEER && p.to == ME, "from and to, unsigned");
        check(p.id == 0x12345678L && p.rxTime == 1765000000L, "id and receive time");
        check(p.decoded && p.portnum == Mesh.PORT_TEXT && p.text().equals("Hello 👋"), "decoded text with an emoji");
        check(p.hopLimit == 2 && p.hopStart == 3 && p.wantAck, "hops and want_ack");
        check(p.replyId == 0 && p.emoji == 0, "not a reaction");
    }

    static void decodesAReaction() {
        Mesh.Packet p = Mesh.decodeFromRadio(hex(reaction)).packet;
        check(p.to == Mesh.BROADCAST && p.channel == 1, "a group message on channel 1");
        check(p.replyId == 0x01020304L && p.emoji == 1 && Rules.isReaction(p), "a reaction to 0x01020304");
        check(p.viaMqtt, "via MQTT");
        check(Rules.line(p, false).equals("reacted 👍") && Rules.line(p, true).equals("Reacted 👍"), "reaction lines");
    }

    static void decodesSetupFrames() {
        Mesh.Frame f = Mesh.decodeFromRadio(hex(myInfo));
        check(f.kind == Mesh.KIND_MY_INFO && f.myNodeNum == ME, "my_info node number");
        f = Mesh.decodeFromRadio(hex(nodeInfo));
        check(f.kind == Mesh.KIND_NODE_INFO && f.node.num == PEER, "node_info number");
        check(f.node.longName.equals("Trail Hiker") && f.node.shortName.equals("TH2"), "node names");
        check(f.node.channel == 1 && f.node.hasKey, "node channel and public key");
        f = Mesh.decodeFromRadio(hex(channel));
        check(f.kind == Mesh.KIND_CHANNEL && f.channel.index == 1 && f.channel.name.equals("Family") && f.channel.role == 2, "channel 1 Family, secondary");
        f = Mesh.decodeFromRadio(hex(lora));
        check(f.kind == Mesh.KIND_LORA && f.hopLimit == 5, "LoRa hop limit");
        f = Mesh.decodeFromRadio(hex(complete));
        check(f.kind == Mesh.KIND_COMPLETE && f.completeId == Mesh.NONCE_SETTINGS, "config_complete_id 69420");
        f = Mesh.decodeFromRadio(hex(queue));
        check(f.kind == Mesh.KIND_QUEUE && f.queueId == 0xabcdef01L && f.queueResult == 0, "queue status");
    }

    static void decodesANodeInfoPacket() {
        Mesh.Packet p = Mesh.decodeFromRadio(hex(nodeinfoPacket)).packet;
        check(p.portnum == Mesh.PORT_NODEINFO, "NODEINFO_APP");
        Mesh.Node n = new Mesh.Node();
        Mesh.user(new Wire.Reader(p.payload), n);
        check(n.longName.equals("Ridge Relay") && n.shortName.equals("RR1"), "names from a NODEINFO_APP packet");
    }

    static void encodesLikeTheScreens() {
        check(Arrays.equals(Mesh.wantConfig(Mesh.NONCE_SERVICE), hex(wantService)), "want_config_id matches the screens' encoder");
        byte[] mine = Mesh.text(PEER, 0, 0x01020304L, "Hi there".getBytes(StandardCharsets.UTF_8), 3);
        check(Arrays.equals(mine, hex(textDm)), "a direct text matches the screens' encoder: " + toHex(mine));
        mine = Mesh.text(Mesh.BROADCAST, 2, 0xfedcba98L, "On my way".getBytes(StandardCharsets.UTF_8), 0);
        check(Arrays.equals(mine, hex(textCh)), "a group text matches the screens' encoder: " + toHex(mine));
    }

    static void findsTheIdOfASentText() {
        check(Mesh.sentTextId(hex(textDm)) == 0x01020304L, "id of a text the screens send");
        check(Mesh.sentTextId(hex(wantService)) == 0, "no id in a setup request");
        check(Mesh.sentTextId(new byte[] { (byte) 0xff, 1 }) == 0, "no id in garbage");
    }

    static void refusesBrokenFrames() {
        byte[] good = hex(dm);
        int refused = 0;
        for (int cut = 1; cut < good.length; cut++) {
            try {
                Mesh.decodeFromRadio(Arrays.copyOf(good, cut));
            } catch (IllegalArgumentException e) {
                refused++;
            }
        }
        check(refused > good.length / 2, "most truncated frames are refused, none crash");
        try {
            Mesh.decodeFromRadio(new byte[] { 0x12, 0x05, 0x08 });
            check(false, "a length past the end is refused");
        } catch (IllegalArgumentException e) {
            check(true, "a length past the end is refused");
        }
    }

    static void chatKeysAndAlerts() {
        Mesh.Packet dmP = Mesh.decodeFromRadio(hex(dm)).packet;
        Mesh.Packet react = Mesh.decodeFromRadio(hex(reaction)).packet;
        check("dm:1584361601".equals(Rules.chatKey(dmP, ME)), "direct chat key uses the unsigned decimal number");
        check("ch:1".equals(Rules.chatKey(react, ME)), "group chat key");
        check(Rules.chatKey(dmP, 0) == null, "a direct message can't be placed before the radio's number is known");
        check(Rules.chatKey(dmP, PEER) == null, "a message from this radio itself doesn't alert");
        Set<String> muted = new HashSet<>();
        Set<Long> sent = new HashSet<>();
        check(Rules.alerts(dmP, "dm:1584361601", false, muted, sent), "a direct message alerts");
        check(!Rules.alerts(dmP, "dm:1584361601", true, muted, sent), "not while the app is on screen");
        muted.add("dm:1584361601");
        check(!Rules.alerts(dmP, "dm:1584361601", false, muted, sent), "not in a muted chat");
        check(!Rules.alerts(react, "ch:1", false, Collections.<String>emptySet(), sent), "a reaction to someone else's message doesn't alert");
        sent.add(0x01020304L);
        check(Rules.alerts(react, "ch:1", false, Collections.<String>emptySet(), sent), "a reaction to my message alerts");
    }

    static void splitsLongReplies() {
        check(Mesh.split("  short  ", 200).equals(Collections.singletonList("short")), "short text is one message, trimmed");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 60; i++) sb.append("word").append(i).append(' ');
        List<String> parts = Mesh.split(sb.toString(), 100);
        check(parts.size() > 1, "long text is split");
        for (String p : parts) check(Mesh.utf8Length(p) <= 100 && !p.startsWith(" ") && !p.endsWith(" "), "each piece fits and is trimmed: " + p);
        check(String.join(" ", parts).equals(sb.toString().trim()), "splitting at spaces keeps every word");
        String emoji = new String(new char[50]).replace("\0", "👋");
        for (String p : Mesh.split(emoji, 30)) {
            check(Mesh.utf8Length(p) <= 30 && p.equals(new String(p.getBytes(StandardCharsets.UTF_8), StandardCharsets.UTF_8)), "never cuts inside a character");
        }
        check(String.join("", Mesh.split(emoji, 30)).equals(emoji), "nothing lost without spaces");
    }

    static void journalKeepsAndDropsEntries() throws Exception {
        File f = Files.createTempFile("journal", ".tsv").toFile();
        f.delete();
        Journal j = new Journal(f, 100);
        Journal.Entry a = j.add(1000, Journal.RX, Wire.base64(hex(dm)));
        Journal.Entry b = j.add(2000, Journal.SENT, "dm:1584361601", "1584361601", "0", "16909060", Wire.base64("Hi".getBytes(StandardCharsets.UTF_8)), "3");
        Journal.Entry c = j.add(3000, Journal.READ, "ch:1");
        check(a.seq == 1 && b.seq == 2 && c.seq == 3, "numbers count up from 1");
        check(j.since(0).size() == 3 && j.since(2).size() == 1 && j.since(3).isEmpty(), "since() returns what comes after");
        check(Arrays.equals(Wire.unbase64(j.since(0).get(0).field(0)), hex(dm)), "a frame comes back byte for byte");
        j.ack(2);
        check(j.size() == 1 && j.since(0).get(0).seq == 3, "ack drops what the screens saved");
        try {
            j.add(4000, Journal.READ, "a\tb");
            check(false, "a field with a tab is refused");
        } catch (IllegalArgumentException e) {
            check(true, "a field with a tab is refused");
        }
        f.delete();
    }

    static void journalSurvivesARestart() throws Exception {
        File f = Files.createTempFile("journal", ".tsv").toFile();
        f.delete();
        Journal j = new Journal(f, 100);
        for (int i = 0; i < 5; i++) j.add(i, Journal.RX, "AA==");
        j.ack(5); // everything taken: the file keeps only the counter
        j.add(10, Journal.READ, "ch:0");
        Journal again = new Journal(f, 100);
        check(again.lastSeq() == 6 && again.size() == 1, "after a restart the numbers go on from 6, not 1");
        Journal.Entry e = again.add(11, Journal.RX, "AA==");
        check(e.seq == 7, "the next entry is 7");
        // A line cut short by a power cut is skipped.
        Files.write(f.toPath(), "8\t12\trx\tAA==\n9\t1".getBytes(StandardCharsets.UTF_8), java.nio.file.StandardOpenOption.APPEND);
        Journal third = new Journal(f, 100);
        check(third.lastSeq() == 8 && third.size() == 3, "a half-written last line is skipped");
        f.delete();
    }

    static void journalCapsItsSize() throws Exception {
        File f = Files.createTempFile("journal", ".tsv").toFile();
        f.delete();
        Journal j = new Journal(f, 10);
        for (int i = 0; i < 25; i++) j.add(i, Journal.RX, "AA==");
        check(j.size() == 10 && j.since(0).get(0).seq == 16, "only the newest 10 are kept");
        check(new Journal(f, 10).size() == 10, "and the file holds the same");
        f.delete();
    }

    static void logNumbersLinesAndOutlivesTheApp() throws Exception {
        File f = Files.createTempFile("radio-log", ".txt").toFile();
        f.delete();
        RadioLog log = new RadioLog(f, 5, 100000);
        check(log.last() == 0 && log.since(0).isEmpty(), "a new log is empty");
        RadioLog.Line a = log.add("12-09 14:59:56 Connected");
        RadioLog.Line b = log.add("tabs\tand\nbreaks\rgo");
        check(a.n == 1 && b.n == 2, "lines are numbered from 1");
        check(b.text.equals("tabs and breaks go"), "a line never holds a tab or a line break");
        check(log.since(1).size() == 1 && log.since(1).get(0).n == 2, "since(n) gives the lines after n");
        check(log.since(2).isEmpty(), "nothing after the newest");

        // The app is ended and starts again: the lines and the numbering carry on.
        RadioLog again = new RadioLog(f, 5, 100000);
        check(again.last() == 2, "the number carries on after a restart");
        check(again.since(0).size() == 2 && again.since(0).get(0).text.equals("12-09 14:59:56 Connected"), "the lines are still there");
        check(again.add("next").n == 3, "and the next line is 3");
        check(again.since(99).size() == 3, "screens ahead of the log (it was cleared) get every line");
        for (int i = 0; i < 10; i++) again.add("line " + i);
        check(again.since(0).size() == 5 && again.since(0).get(4).text.equals("line 9"), "memory keeps the newest 5");
        check(new RadioLog(f, 5, 100000).last() == 13, "the file keeps the count");
        f.delete();
    }

    static void logCutsItsFileBack() throws Exception {
        File f = Files.createTempFile("radio-log", ".txt").toFile();
        f.delete();
        RadioLog log = new RadioLog(f, 3, 200);
        for (int i = 0; i < 40; i++) log.add("a line long enough to fill the file quickly " + i);
        check(f.length() < 400, "the file is cut back to the newest lines (" + f.length() + " bytes)");
        RadioLog again = new RadioLog(f, 3, 200);
        check(again.last() == 40, "the numbering survives the cut");
        List<RadioLog.Line> kept = again.since(0);
        check(kept.get(kept.size() - 1).text.endsWith(" 39"), "the newest line is kept");
        check(!new File(f.getPath() + ".tmp").exists(), "no temporary file is left");
        f.delete();
    }

    static void logSkipsDamagedLines() throws Exception {
        File f = Files.createTempFile("radio-log", ".txt").toFile();
        Files.write(f.toPath(), "1\tfirst\nnot a line\n2\tsecond\nx\tbad number\n2\tout of order\n3\tthird\n4".getBytes(StandardCharsets.UTF_8));
        RadioLog log = new RadioLog(f, 10, 100000);
        List<RadioLog.Line> lines = log.since(0);
        check(lines.size() == 3, "damaged, cut-short and out-of-order lines are skipped");
        check(lines.get(2).text.equals("third") && log.last() == 3, "the good lines and their numbers stay");
        check(log.add("fourth").n == 4, "numbering goes on from the last good line");
        f.delete();
    }

    static void exitWordsCoverAndroidsReasons() {
        Set<String> seen = new HashSet<>();
        for (int r = 1; r <= 16; r++) {
            String w = ExitText.reason(r);
            check(!w.isEmpty() && !w.contains("reason " + r), "reason " + r + " has words");
            seen.add(w);
        }
        check(seen.size() == 16, "each reason has its own words");
        check(ExitText.reason(3).contains("memory"), "low memory says memory");
        check(ExitText.reason(99).contains("99"), "an unknown reason keeps its number");
        check(ExitText.importance(125).contains("foreground service"), "125 is the foreground service");
        check(ExitText.importance(100).equals("on screen") && ExitText.importance(400).startsWith("cached"), "on screen and cached");
    }

    // ---- helpers

    static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError("FAILED: " + what);
        passed++;
    }

    static byte[] hex(String s) {
        byte[] b = new byte[s.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(s.substring(i * 2, i * 2 + 2), 16);
        return b;
    }

    static String toHex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x & 0xff));
        return sb.toString();
    }
}

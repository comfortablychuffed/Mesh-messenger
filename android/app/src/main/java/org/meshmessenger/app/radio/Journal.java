// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Everything the radio handed over that the screens haven't taken in yet, kept in a file on
 * the phone so nothing is lost while the app is closed, the phone restarts, or Android ends
 * the app. The screens read it when they open (since(seq)) and confirm what they saved
 * (ack(seq)); confirmed entries are dropped. Entries also record what was done from a
 * notification: a reply sent, a chat marked read.
 *
 * One entry per line, fields separated by tabs: seq, time (ms), kind, then the kind's fields.
 * Text and frames are base64, so no field holds a tab or a line break. The first line of a
 * rewritten file is "=\t<last seq>", so numbers keep counting up after everything was taken.
 * Plain Java, so its tests run on any JVM.
 */
final class Journal {
    static final String RX = "rx";     // a FromRadio frame: base64
    static final String SENT = "sent"; // a reply sent from a notification: key, to, channel, id, base64 text, hops
    static final String READ = "read"; // a chat marked read from a notification: key
    static final String FAILED = "failed"; // a reply that couldn't be sent: key, id, reason

    static final class Entry {
        final long seq;
        final long t;
        final String kind;
        final String[] fields;

        Entry(long seq, long t, String kind, String[] fields) {
            this.seq = seq;
            this.t = t;
            this.kind = kind;
            this.fields = fields;
        }

        String field(int i) {
            return i < fields.length ? fields[i] : "";
        }

        String line() {
            StringBuilder sb = new StringBuilder().append(seq).append('\t').append(t).append('\t').append(kind);
            for (String f : fields) sb.append('\t').append(f);
            return sb.toString();
        }
    }

    private final File file;
    private final int max;
    private final ArrayList<Entry> entries = new ArrayList<>();
    private long lastSeq;

    Journal(File file, int max) {
        this.file = file;
        this.max = max;
        load();
    }

    synchronized long lastSeq() {
        return lastSeq;
    }

    synchronized int size() {
        return entries.size();
    }

    /** Adds an entry and writes it to the file before returning. */
    synchronized Entry add(long t, String kind, String... fields) {
        for (String f : fields) {
            if (f.indexOf('\t') >= 0 || f.indexOf('\n') >= 0 || f.indexOf('\r') >= 0) throw new IllegalArgumentException("field holds a separator");
        }
        Entry e = new Entry(++lastSeq, t, kind, fields.clone());
        entries.add(e);
        if (entries.size() > max) {
            entries.subList(0, entries.size() - max).clear();
            rewrite();
        } else {
            append(e);
        }
        return e;
    }

    /** Entries after this one, oldest first. */
    synchronized List<Entry> since(long seq) {
        List<Entry> out = new ArrayList<>();
        for (Entry e : entries) if (e.seq > seq) out.add(e);
        return out;
    }

    /** The screens saved everything up to this entry: drop it and those before it. */
    synchronized void ack(long seq) {
        int n = 0;
        while (n < entries.size() && entries.get(n).seq <= seq) n++;
        if (n == 0) return;
        entries.subList(0, n).clear();
        rewrite();
    }

    private void load() {
        if (!file.exists()) return;
        long newest = 0;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                String[] parts = line.split("\t", -1);
                try {
                    if (parts.length == 2 && parts[0].equals("=")) {
                        lastSeq = Math.max(lastSeq, Long.parseLong(parts[1]));
                    } else if (parts.length >= 3) {
                        Entry e = new Entry(Long.parseLong(parts[0]), Long.parseLong(parts[1]), parts[2], Arrays.copyOfRange(parts, 3, parts.length));
                        if (e.seq <= newest) continue; // out of order: skip
                        entries.add(e);
                        newest = e.seq;
                    }
                } catch (NumberFormatException bad) {
                    // a line cut short when the phone lost power: skip it
                }
            }
        } catch (IOException e) {
            // unreadable: start again from what was read
        }
        lastSeq = Math.max(lastSeq, newest);
        if (entries.size() > max) {
            entries.subList(0, entries.size() - max).clear();
            rewrite();
        }
    }

    private void append(Entry e) {
        try (Writer w = new OutputStreamWriter(new FileOutputStream(file, true), StandardCharsets.UTF_8)) {
            w.write(e.line());
            w.write('\n');
        } catch (IOException ex) {
            // storage full: the entry still goes to the screens if they're open
        }
    }

    /** Writes the whole file again, through a temporary file so a power cut can't lose it. */
    private void rewrite() {
        File tmp = new File(file.getPath() + ".tmp");
        try (Writer w = new OutputStreamWriter(new FileOutputStream(tmp, false), StandardCharsets.UTF_8)) {
            w.write("=\t" + lastSeq + "\n");
            for (Entry e : entries) {
                w.write(e.line());
                w.write('\n');
            }
        } catch (IOException ex) {
            tmp.delete();
            return;
        }
        if (!tmp.renameTo(file)) {
            file.delete();
            tmp.renameTo(file);
        }
    }
}

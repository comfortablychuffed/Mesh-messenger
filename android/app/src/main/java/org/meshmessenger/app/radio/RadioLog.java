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
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/**
 * The radio service's own log, kept in a file so it outlives the app being ended: when Android
 * stops the app, the next start still shows what happened before. Every line has a number that
 * only grows, so the screens ask for the lines they haven't shown yet and show each one once.
 *
 * One line per entry: "<n>\t<text>". Text holds no tab or line break. When the file grows past
 * maxBytes it is written again with only the newest lines. Plain Java, so its tests run on any JVM.
 */
final class RadioLog {
    static final class Line {
        final long n;
        final String text;

        Line(long n, String text) {
            this.n = n;
            this.text = text;
        }
    }

    private final File file;
    private final int keep;
    private final long maxBytes;
    private final ArrayDeque<Line> lines = new ArrayDeque<>();
    private long last;

    /** keep: lines held in memory (and kept when the file is cut back); maxBytes: when to cut it back. */
    RadioLog(File file, int keep, long maxBytes) {
        this.file = file;
        this.keep = keep;
        this.maxBytes = maxBytes;
        load();
    }

    /** Adds a line and writes it to the file before returning, so a crash right after can't lose it. */
    synchronized Line add(String text) {
        Line l = new Line(++last, clean(text));
        lines.addLast(l);
        while (lines.size() > keep) lines.removeFirst();
        if (file.length() > maxBytes) rewrite();
        else append(l);
        return l;
    }

    synchronized long last() {
        return last;
    }

    /** The lines after n, oldest first. If n is ahead of the log (its file was cleared), all of them. */
    synchronized List<Line> since(long n) {
        if (n > last) n = 0;
        List<Line> out = new ArrayList<>();
        for (Line l : lines) if (l.n > n) out.add(l);
        return out;
    }

    static String clean(String s) {
        return s == null ? "" : s.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ');
    }

    private void load() {
        if (!file.exists()) return;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8))) {
            String s;
            while ((s = r.readLine()) != null) {
                int tab = s.indexOf('\t');
                if (tab <= 0) continue;
                long n;
                try {
                    n = Long.parseLong(s.substring(0, tab));
                } catch (NumberFormatException bad) {
                    continue; // a line cut short when the app was ended mid-write
                }
                if (n <= last) continue; // out of order: skip
                last = n;
                lines.addLast(new Line(n, s.substring(tab + 1)));
                if (lines.size() > keep) lines.removeFirst();
            }
        } catch (IOException e) {
            // unreadable: keep what was read
        }
    }

    private void append(Line l) {
        try (Writer w = new OutputStreamWriter(new FileOutputStream(file, true), StandardCharsets.UTF_8)) {
            w.write(l.n + "\t" + l.text + "\n");
        } catch (IOException e) {
            // storage full: the line still reaches the screens if they're open
        }
    }

    /** Writes the newest lines again, through a temporary file so a power cut can't lose the log. */
    private void rewrite() {
        File tmp = new File(file.getPath() + ".tmp");
        try (Writer w = new OutputStreamWriter(new FileOutputStream(tmp, false), StandardCharsets.UTF_8)) {
            for (Line l : lines) w.write(l.n + "\t" + l.text + "\n");
        } catch (IOException e) {
            tmp.delete();
            return;
        }
        if (!tmp.renameTo(file)) {
            file.delete();
            tmp.renameTo(file);
        }
    }
}

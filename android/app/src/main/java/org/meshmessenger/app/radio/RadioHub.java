// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import java.io.File;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * What the radio service and the screens share inside the app's process: the packet journal,
 * the saved settings, whether the app is on screen, and the screens' listener while they are
 * open. The service runs without the screens; the screens may run before the service starts.
 */
final class RadioHub {
    /** The screens, while they are open (RadioPlugin). */
    interface UiListener {
        void onFrame(long seq, long t, byte[] frame);
        void onState(String state, String detail);
        void onJournal(Journal.Entry e);
        void onLog(String line);
    }

    static final String PREFS = "radio";
    private static final String TAG = "MeshRadio";
    private static final int LOG_LINES = 300;
    private static final int JOURNAL_MAX = 3000;

    static volatile UiListener listener;
    /** The app's screen is visible (between Activity onStart and onStop). */
    static volatile boolean onScreen;
    /** The chat open on screen, or null. */
    static volatile String openChat;

    private static Journal journal;
    private static MessageNotifier notifier;
    private static final ArrayDeque<String> log = new ArrayDeque<>();
    private static final SimpleDateFormat CLOCK = new SimpleDateFormat("HH:mm:ss", Locale.US);

    private RadioHub() {}

    static synchronized Journal journal(Context ctx) {
        if (journal == null) journal = new Journal(new File(ctx.getApplicationContext().getFilesDir(), "radio-journal.tsv"), JOURNAL_MAX);
        return journal;
    }

    static synchronized MessageNotifier notifier(Context ctx) {
        if (notifier == null) notifier = new MessageNotifier(ctx.getApplicationContext());
        return notifier;
    }

    static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** A line for the app's Diagnostics log; kept here while the screens are closed. */
    static void log(String msg) {
        Log.i(TAG, msg);
        String line;
        synchronized (log) {
            line = CLOCK.format(new Date()) + " " + msg;
            log.addLast(line);
            while (log.size() > LOG_LINES) log.removeFirst();
        }
        UiListener l = listener;
        if (l != null) l.onLog(line);
    }

    static List<String> logLines() {
        synchronized (log) {
            return new ArrayList<>(log);
        }
    }

    static void frame(long seq, long t, byte[] bytes) {
        UiListener l = listener;
        if (l != null) l.onFrame(seq, t, bytes);
    }

    static void state(String state, String detail) {
        UiListener l = listener;
        if (l != null) l.onState(state, detail);
    }

    static void journalEntry(Journal.Entry e) {
        UiListener l = listener;
        if (l != null) l.onJournal(e);
    }
}

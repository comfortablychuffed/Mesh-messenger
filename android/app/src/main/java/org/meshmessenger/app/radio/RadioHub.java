// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;
import java.io.File;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * What the radio service and the screens share inside the app's process: the packet journal,
 * the saved settings, whether the app is on screen, the screens' listener while they are open,
 * and the service's log. The service runs without the screens; the screens may run before the
 * service starts.
 *
 * The log is kept in a file (RadioLog), so it survives Android ending the app. Each time the
 * app's process starts, it notes why the last one ended, as Android recorded it, and a crash
 * is written to the log before the app goes.
 */
final class RadioHub {
    /** The screens, while they are open (RadioPlugin). */
    interface UiListener {
        void onFrame(long seq, long t, byte[] frame);
        void onState(String state, String detail);
        void onJournal(Journal.Entry e);
        void onLog(long n, String line);
    }

    static final String PREFS = "radio";
    private static final String TAG = "MeshRadio";
    private static final int LOG_KEEP = 400;
    private static final long LOG_FILE_MAX = 200 * 1024;
    private static final int JOURNAL_MAX = 3000;
    private static final String P_EXIT_SEEN = "exitSeen";

    static volatile UiListener listener;
    /** The app's screen is visible (between Activity onStart and onStop). */
    static volatile boolean onScreen;
    /** The chat open on screen, or null. */
    static volatile String openChat;

    private static Journal journal;
    private static MessageNotifier notifier;
    private static RadioLog log;
    private static boolean started;
    private static final SimpleDateFormat CLOCK = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.US);

    private RadioHub() {}

    /**
     * Once per app process, before anything else runs (MeshApplication): open the log, write a
     * crash to it before the app goes, and note why the last run ended.
     */
    static synchronized void startup(Context ctx) {
        if (started) return;
        started = true;
        Context app = ctx.getApplicationContext();
        log = new RadioLog(new File(app.getFilesDir(), "radio-log.txt"), LOG_KEEP, LOG_FILE_MAX);
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            try {
                problem("The app crashed (" + thread.getName() + ")", error, false);
            } catch (Throwable ignored) {
                // the crash goes on to Android as before
            }
            if (previous != null) previous.uncaughtException(thread, error);
        });
        log("App started (version " + versionOf(app) + ", Android " + Build.VERSION.RELEASE + ", " + Build.MANUFACTURER + " " + Build.MODEL + ")");
        noteExits(app);
    }

    private static String versionOf(Context app) {
        try {
            return app.getPackageManager().getPackageInfo(app.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    /** Android keeps a short history of why the app's process ended (Android 11 and later). */
    private static void noteExits(Context app) {
        if (Build.VERSION.SDK_INT < 30) return;
        try {
            ActivityManager am = (ActivityManager) app.getSystemService(Context.ACTIVITY_SERVICE);
            SharedPreferences p = prefs(app);
            long seen = p.getLong(P_EXIT_SEEN, 0);
            long newest = seen;
            // The first time, everything Android kept (it may still know about stops from before
            // this version); after that, the few since the last start.
            List<ApplicationExitInfo> exits = am.getHistoricalProcessExitReasons(app.getPackageName(), 0, seen == 0 ? 0 : 8);
            for (int i = exits.size() - 1; i >= 0; i--) { // oldest first
                ApplicationExitInfo e = exits.get(i);
                if (e.getTimestamp() <= seen) continue;
                newest = Math.max(newest, e.getTimestamp());
                String desc = e.getDescription();
                String process = e.getProcessName();
                StringBuilder sb = new StringBuilder("Last run ended ")
                    .append(stamp(e.getTimestamp())).append(": ")
                    .append(ExitText.reason(e.getReason()));
                if (e.getReason() == ApplicationExitInfo.REASON_SIGNALED) sb.append(" ").append(e.getStatus());
                if (desc != null && !desc.isEmpty()) sb.append(" (").append(desc).append(')');
                sb.append(". The app was ").append(ExitText.importance(e.getImportance()));
                if (e.getRss() > 0) sb.append(", using ").append(e.getRss() / 1024).append(" MB");
                if (process != null && !process.equals(app.getPackageName())) sb.append(", process ").append(process);
                log(sb.toString());
            }
            if (newest > seen) p.edit().putLong(P_EXIT_SEEN, newest).apply();
        } catch (RuntimeException e) {
            log("Couldn't read why the last run ended: " + e);
        }
    }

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

    private static String stamp(long ms) {
        synchronized (CLOCK) {
            return CLOCK.format(new Date(ms));
        }
    }

    /** A line for the app's Diagnostics log. Written to a file first, so it outlives the app being ended. */
    static void log(String msg) {
        write(msg, true);
    }

    private static void write(String msg, boolean toScreens) {
        Log.i(TAG, msg);
        RadioLog l = log;
        if (l == null) return; // before startup: logcat only
        RadioLog.Line line = l.add(stamp(System.currentTimeMillis()) + " " + msg);
        UiListener ui = toScreens ? listener : null;
        if (ui != null) ui.onLog(line.n, line.text);
    }

    /** Something went wrong in the app's own code: the error and where, so it can be fixed. */
    static void problem(String what, Throwable e) {
        problem(what, e, true);
    }

    /** toScreens false while the app is crashing: only the file, nothing that could fail on the way. */
    private static void problem(String what, Throwable e, boolean toScreens) {
        StringBuilder sb = new StringBuilder(what).append(": ").append(e);
        int frames = 0;
        int depth = 0;
        for (Throwable t = e; t != null && depth < 4; t = t.getCause(), depth++) {
            if (t != e) sb.append(" | caused by ").append(t);
            for (StackTraceElement f : t.getStackTrace()) {
                if (frames >= 16) break;
                frames++;
                sb.append(" | at ").append(f);
            }
        }
        Log.e(TAG, what, e);
        write(sb.toString(), toScreens);
    }

    /** The lines after n, for screens that showed up to n. */
    static List<RadioLog.Line> logSince(long n) {
        RadioLog l = log;
        return l == null ? new ArrayList<>() : l.since(n);
    }

    static long logLast() {
        RadioLog l = log;
        return l == null ? 0 : l.last();
    }

    /** The screens went away without the usual goodbye (Android ended their WebView): stop sending to them. */
    static void screensClosed() {
        listener = null;
        onScreen = false;
        openChat = null;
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

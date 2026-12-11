// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;

/**
 * A safety net while a radio is connected: about every 15 minutes a quiet alarm checks that the
 * radio service is running, and starts it again if Android ended it. The alarm is inexact and
 * never wakes the phone more often than Android allows, so it costs next to nothing.
 *
 * Android 12 and later let a background app start its service only if the app may run in the
 * background (battery set to Unrestricted). Without that, this posts a notification instead,
 * whose Reconnect button starts the service: a tap is allowed to.
 */
public class WatchdogReceiver extends BroadcastReceiver {
    static final String ACTION = "org.meshmessenger.app.radio.WATCHDOG";
    static final long EVERY_MS = 15 * 60 * 1000L;

    private static PendingIntent pending(Context ctx) {
        Intent i = new Intent(ctx, WatchdogReceiver.class).setAction(ACTION);
        return PendingIntent.getBroadcast(ctx, 11, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Sets the next check, replacing any earlier one. */
    static void arm(Context ctx) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + EVERY_MS, pending(ctx));
        } catch (RuntimeException e) {
            RadioHub.log("The restart check couldn't be set: " + e.getMessage());
        }
    }

    /** No radio to keep connected: no more checks. */
    static void disarm(Context ctx) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.cancel(pending(ctx));
        } catch (RuntimeException ignored) {
            // nothing was set
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION.equals(intent.getAction())) return;
        if (!RadioService.shouldRun(context)) return;
        arm(context);
        if (RadioService.get() != null) return;
        RadioHub.log("The radio service wasn't running; starting it again");
        try {
            RadioService.start(context, new Intent(context, RadioService.class).setAction(RadioService.ACTION_RESUME));
        } catch (RuntimeException e) {
            // ForegroundServiceStartNotAllowedException: the battery setting is Optimized.
            RadioHub.log("Android didn't let the radio service start from the background: " + e.getMessage());
            RadioHub.notifier(context).stopped(RadioService.savedName(context));
        }
    }
}

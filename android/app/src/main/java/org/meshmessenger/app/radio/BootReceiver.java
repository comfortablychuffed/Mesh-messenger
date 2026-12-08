// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * After the phone restarts, and after the app is updated (which ends it), the radio service
 * starts again by itself if a radio was connected: messages keep arriving without opening the app.
 * Android allows a foreground service to start from these two broadcasts.
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        if (!RadioService.shouldRun(context)) return;
        try {
            RadioService.start(context, new Intent(context, RadioService.class).setAction(RadioService.ACTION_RESUME));
        } catch (RuntimeException e) {
            RadioHub.log("Couldn't start the radio service after " + (Intent.ACTION_BOOT_COMPLETED.equals(action) ? "the restart" : "the update") + ": " + e.getMessage());
        }
    }
}

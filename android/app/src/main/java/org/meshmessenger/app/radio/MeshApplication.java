// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.app.Application;

/**
 * Runs first whenever Android starts the app's process, for any reason: the app opened, the
 * radio service restarted, a phone restart, the restart check. It opens the radio log and
 * notes why the last run ended, so a stop that happened while nobody watched can be explained.
 */
public class MeshApplication extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        RadioHub.startup(this);
    }
}

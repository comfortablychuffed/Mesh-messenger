// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

/**
 * Plain words for why Android ended the app's last run (ApplicationExitInfo, Android 11 and
 * later) and what the app was doing then. The numbers are Android's own constants, copied here
 * so this stays plain Java and its tests run on any JVM.
 */
final class ExitText {
    private ExitText() {}

    /** ApplicationExitInfo.REASON_*. */
    static String reason(int reason) {
        switch (reason) {
            case 1: return "the app closed itself";
            case 2: return "it was ended by a signal";
            case 3: return "Android ended it to free memory";
            case 4: return "it crashed";
            case 5: return "it crashed (native code)";
            case 6: return "it stopped responding";
            case 7: return "it failed to start";
            case 8: return "a permission changed";
            case 9: return "Android ended it for using too much (battery, CPU or memory)";
            case 10: return "it was stopped by you or for you (Force stop, a cleaner app, or swiped away on some phones)";
            case 11: return "the phone's user profile was stopped";
            case 12: return "something it depended on ended";
            case 13: return "Android ended it";
            case 14: return "Android's app freezer ended it";
            case 15: return "the app was disabled or changed";
            case 16: return "the app was updated";
            default: return "Android didn't say why (reason " + reason + ")";
        }
    }

    /** ActivityManager.RunningAppProcessInfo.IMPORTANCE_* at the moment it ended. */
    static String importance(int importance) {
        if (importance <= 100) return "on screen";
        if (importance <= 125) return "running its foreground service";
        if (importance <= 200) return "visible";
        if (importance <= 230) return "noticeable";
        if (importance <= 300) return "running a background service";
        if (importance <= 350) return "in the background";
        if (importance <= 400) return "cached in the background";
        return "not running";
    }
}

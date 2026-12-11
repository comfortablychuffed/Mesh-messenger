// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.Manifest;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * The screens' side of the radio service (src/meshtastic/ble-service.js, src/platform/native.js).
 *
 * Events: frame {data: base64 FromRadio, seq, t}, state {state, detail}, journal {entry},
 * log {n, line}, openChat {key} (a message notification was tapped).
 * Journal entries: {seq, t, kind: rx|sent|read|failed, ...} (see entryJson).
 */
@CapacitorPlugin(
    name = "Radio",
    permissions = { @Permission(alias = RadioPlugin.NOTIFICATIONS, strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class RadioPlugin extends Plugin implements RadioHub.UiListener {
    static final String NOTIFICATIONS = "notifications";

    /**
     * Android ended the WebView that shows the screens (to free memory, or it crashed). The
     * activity closes or opens again with new screens; the radio service carries on.
     */
    public static void screensGone(boolean crashed, boolean reopening) {
        RadioHub.screensClosed(); // first: nothing more goes to the dead screens, this line included
        RadioHub.log("The app's screens " + (crashed ? "crashed" : "were ended by Android to free memory")
            + (reopening ? "; opening them again" : "; they open again when you open the app")
            + ". The radio stays connected.");
    }

    @Override
    public void load() {
        RadioHub.listener = this;
    }

    // ---- the app's screen: on it, the app shows its own pop-ups instead of notifications ------

    @Override
    protected void handleOnStart() {
        RadioHub.onScreen = true;
    }

    @Override
    protected void handleOnResume() {
        RadioHub.onScreen = true;
        RadioService s = RadioService.get();
        if (s != null) s.appShown();
    }

    @Override
    protected void handleOnStop() {
        RadioHub.onScreen = false;
    }

    @Override
    protected void handleOnDestroy() {
        if (RadioHub.listener == this) RadioHub.listener = null;
        RadioHub.onScreen = false;
    }

    /** A message notification was tapped (also called with the intent that started the app). */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        String key = intent.getStringExtra(MessageNotifier.EXTRA_OPEN_CHAT);
        if (key == null) return;
        intent.removeExtra(MessageNotifier.EXTRA_OPEN_CHAT);
        JSObject o = new JSObject();
        o.put("key", key);
        notifyListeners("openChat", o, true);
    }

    // ---- connecting ---------------------------------------------------------------------------

    @PluginMethod
    public void connect(PluginCall call) {
        String id = call.getString("deviceId");
        if (id == null || id.isEmpty()) {
            call.reject("No radio to connect to");
            return;
        }
        RadioHub.listener = this;
        Intent i = new Intent(getContext(), RadioService.class)
            .setAction(RadioService.ACTION_CONNECT)
            .putExtra(RadioService.EXTRA_ADDRESS, id)
            .putExtra(RadioService.EXTRA_NAME, call.getString("name", ""));
        try {
            RadioService.start(getContext(), i);
            call.resolve(status());
        } catch (RuntimeException e) {
            call.reject("Android didn't start the radio connection: " + e.getMessage());
        }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        RadioHub.prefs(getContext()).edit().putBoolean(RadioService.P_KEEP, false).apply();
        if (RadioService.get() != null) {
            try {
                RadioService.start(getContext(), new Intent(getContext(), RadioService.class).setAction(RadioService.ACTION_DISCONNECT));
            } catch (RuntimeException e) {
                getContext().stopService(new Intent(getContext(), RadioService.class));
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(status());
    }

    private JSObject status() {
        RadioService s = RadioService.get();
        SharedPreferences p = RadioHub.prefs(getContext());
        JSObject o = new JSObject();
        o.put("running", s != null);
        o.put("state", s != null ? s.state() : "idle");
        o.put("detail", s != null ? s.detail() : "");
        o.put("deviceId", p.getString(RadioService.P_ADDRESS, ""));
        o.put("name", p.getString(RadioService.P_NAME, ""));
        o.put("keep", p.getBoolean(RadioService.P_KEEP, false));
        o.put("last", RadioHub.journal(getContext()).lastSeq());
        return o;
    }

    // ---- packets ----------------------------------------------------------------------------------

    /**
     * Everything saved after fromSeq, oldest first, and the service's log lines after logFrom
     * (each {n, line}), so lines written while the app was closed show once.
     */
    @PluginMethod
    public void attach(PluginCall call) {
        RadioHub.listener = this;
        Journal j = RadioHub.journal(getContext());
        long from = number(call, "fromSeq");
        long last = j.lastSeq();
        boolean reset = from > last; // the journal was cleared (app data wiped): start over
        if (reset) from = 0;
        JSArray entries = new JSArray();
        for (Journal.Entry e : j.since(from)) entries.put(entryJson(e));
        JSObject o = status();
        o.put("entries", entries);
        o.put("reset", reset);
        long logFrom = number(call, "logFrom");
        boolean logReset = logFrom > RadioHub.logLast(); // the log file was cleared: start over
        JSArray log = new JSArray();
        for (RadioLog.Line l : RadioHub.logSince(logReset ? 0 : logFrom)) {
            JSObject line = new JSObject();
            line.put("n", l.n);
            line.put("line", l.text);
            log.put(line);
        }
        o.put("log", log);
        o.put("logReset", logReset);
        call.resolve(o);
    }

    /** The screens saved everything up to seq. */
    @PluginMethod
    public void ack(PluginCall call) {
        RadioHub.journal(getContext()).ack(number(call, "seq"));
        call.resolve();
    }

    @PluginMethod
    public void write(final PluginCall call) {
        RadioService s = RadioService.get();
        String data = call.getString("data");
        if (s == null || data == null) {
            call.reject("Not connected to the radio");
            return;
        }
        byte[] bytes;
        try {
            bytes = Wire.unbase64(data);
        } catch (IllegalArgumentException e) {
            call.reject("Bad frame");
            return;
        }
        s.write(bytes, (ok, error) -> {
            if (ok) call.resolve();
            else call.reject(error == null ? "Writing to the radio failed" : error);
        });
    }

    // ---- notifications -----------------------------------------------------------------------------

    /** Chat titles, mutes and names as the screens show them: {myNum, chats: {key: {title, muted, ch, limit, hops}}, names: {num: name}}. */
    @PluginMethod
    public void setChats(PluginCall call) {
        String json = call.getData().toString();
        RadioHub.prefs(getContext()).edit().putString(RadioService.P_APP, json).apply();
        RadioService s = RadioService.get();
        if (s != null) s.appInfoChanged(json);
        call.resolve();
    }

    /** A chat was opened in the app: its notification goes. */
    @PluginMethod
    public void cleared(PluginCall call) {
        String key = call.getString("key");
        if (key != null) RadioHub.notifier(getContext()).cancel(key);
        call.resolve();
    }

    @PluginMethod
    public void checkNotifications(PluginCall call) {
        call.resolve(notificationState());
    }

    @PluginMethod
    public void requestNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState(NOTIFICATIONS) == PermissionState.GRANTED) {
            call.resolve(notificationState());
            return;
        }
        requestPermissionForAlias(NOTIFICATIONS, call, "notificationsAnswered");
    }

    @PermissionCallback
    private void notificationsAnswered(PluginCall call) {
        call.resolve(notificationState());
    }

    private JSObject notificationState() {
        String s;
        if (RadioHub.notifier(getContext()).enabled()) s = "granted";
        else if (Build.VERSION.SDK_INT >= 33 && getPermissionState(NOTIFICATIONS) != PermissionState.DENIED) s = "prompt";
        else s = "denied";
        JSObject o = new JSObject();
        o.put("display", s);
        return o;
    }

    /** Android's notification settings for this app: sound, vibration and pop-ups per category. */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Intent i;
        if (Build.VERSION.SDK_INT >= 26) {
            i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
        } else {
            i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
        }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("Couldn't open settings: " + e.getMessage());
        }
    }

    // ---- staying connected: Android's battery and unused-app settings ----------------------------

    /**
     * unrestricted: Android won't hold the app back to save battery (needed for the radio
     * service to start again by itself after Android ended it). unusedPause: "Pause app activity
     * if unused" is on. canFixUnused: Android 11 or later, where that setting exists.
     */
    @PluginMethod
    public void backgroundStatus(PluginCall call) {
        call.resolve(backgroundState());
    }

    private JSObject backgroundState() {
        Context ctx = getContext();
        JSObject o = new JSObject();
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        o.put("unrestricted", pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName()));
        boolean pause = false;
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                pause = !ctx.getPackageManager().isAutoRevokeWhitelisted();
            } catch (RuntimeException ignored) {
                // unknown: say nothing
            }
        }
        o.put("unusedPause", pause);
        o.put("canFixUnused", Build.VERSION.SDK_INT >= 30);
        return o;
    }

    /** Android's "Let app always run in background?" question; its battery list if that can't open. */
    @PluginMethod
    public void allowBackground(PluginCall call) {
        Context ctx = getContext();
        RadioHub.log("Asking Android to let the app run in the background");
        Intent ask = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + ctx.getPackageName()))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            ctx.startActivity(ask);
            call.resolve();
            return;
        } catch (RuntimeException e) {
            // some phones leave the question out
        }
        try {
            ctx.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("Couldn't open the battery settings: " + e.getMessage());
        }
    }

    /** Android's "Pause app activity if unused" setting for this app (Android 11 and later). */
    @PluginMethod
    public void openUnusedSettings(PluginCall call) {
        Context ctx = getContext();
        Uri pkg = Uri.parse("package:" + ctx.getPackageName());
        Intent i = Build.VERSION.SDK_INT >= 30
            ? new Intent(Intent.ACTION_AUTO_REVOKE_PERMISSIONS, pkg)
            : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg);
        try {
            ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            call.resolve();
        } catch (RuntimeException e) {
            try {
                ctx.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                call.resolve();
            } catch (RuntimeException e2) {
                call.reject("Couldn't open settings: " + e2.getMessage());
            }
        }
    }

    // ---- sharing a log -------------------------------------------------------------------------------

    /** Saves text as a file and opens Android's share sheet for it: {name, text}. */
    @PluginMethod
    public void shareText(PluginCall call) {
        Context ctx = getContext();
        String name = call.getString("name", "mesh-messenger-log.txt");
        if (name == null || name.isEmpty()) name = "mesh-messenger-log.txt";
        name = name.replaceAll("[^A-Za-z0-9._-]", "_");
        String text = call.getString("text", "");
        if (text == null) text = "";
        try {
            File dir = new File(ctx.getCacheDir(), "shared");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no folder for the file");
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) f.delete(); // only the newest shared file is kept
            File file = new File(dir, name);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
            }
            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND)
                .setType("text/plain")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .putExtra(Intent.EXTRA_SUBJECT, name)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            send.setClipData(ClipData.newRawUri(name, uri)); // so the app it goes to may read the file
            Intent chooser = Intent.createChooser(send, "Share log").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);
            call.resolve();
        } catch (IOException | RuntimeException e) {
            call.reject("Couldn't share the log: " + e.getMessage());
        }
    }

    // ---- from the service --------------------------------------------------------------------------

    @Override
    public void onFrame(long seq, long t, byte[] frame) {
        JSObject o = new JSObject();
        o.put("data", Wire.base64(frame));
        o.put("seq", seq);
        o.put("t", t);
        notifyListeners("frame", o);
    }

    @Override
    public void onState(String state, String detail) {
        JSObject o = new JSObject();
        o.put("state", state);
        o.put("detail", detail);
        notifyListeners("state", o);
    }

    @Override
    public void onJournal(Journal.Entry e) {
        JSObject o = new JSObject();
        o.put("entry", entryJson(e));
        notifyListeners("journal", o);
    }

    @Override
    public void onLog(long n, String line) {
        JSObject o = new JSObject();
        o.put("n", n);
        o.put("line", line);
        notifyListeners("log", o);
    }

    /** Numbers stay strings where they may pass 2^31 (node numbers, packet ids). */
    private static JSObject entryJson(Journal.Entry e) {
        JSObject o = new JSObject();
        o.put("seq", e.seq);
        o.put("t", e.t);
        o.put("kind", e.kind);
        switch (e.kind) {
            case Journal.RX:
                o.put("data", e.field(0));
                break;
            case Journal.SENT:
                o.put("key", e.field(0));
                o.put("to", e.field(1));
                o.put("ch", e.field(2));
                o.put("id", e.field(3));
                o.put("text", e.field(4));
                o.put("hops", e.field(5));
                break;
            case Journal.READ:
                o.put("key", e.field(0));
                break;
            case Journal.FAILED:
                o.put("key", e.field(0));
                o.put("id", e.field(1));
                o.put("reason", e.field(2));
                break;
            default:
                break;
        }
        return o;
    }

    private static long number(PluginCall call, String name) {
        Object v = call.getData().opt(name);
        if (v instanceof Number) return ((Number) v).longValue();
        if (v instanceof String) {
            try {
                return Long.parseLong((String) v);
            } catch (NumberFormatException ignored) {
                return 0;
            }
        }
        return 0;
    }
}

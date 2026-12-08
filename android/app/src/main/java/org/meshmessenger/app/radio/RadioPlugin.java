// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.Manifest;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * The screens' side of the radio service (src/meshtastic/ble-service.js, src/platform/native.js).
 *
 * Events: frame {data: base64 FromRadio, seq, t}, state {state, detail}, journal {entry},
 * log {line}, openChat {key} (a message notification was tapped).
 * Journal entries: {seq, t, kind: rx|sent|read|failed, ...} (see entryJson).
 */
@CapacitorPlugin(
    name = "Radio",
    permissions = { @Permission(alias = RadioPlugin.NOTIFICATIONS, strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class RadioPlugin extends Plugin implements RadioHub.UiListener {
    static final String NOTIFICATIONS = "notifications";
    private boolean logSent;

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

    /** Everything saved after fromSeq, oldest first, and the service's log the first time. */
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
        if (!logSent) {
            JSArray log = new JSArray();
            for (String line : RadioHub.logLines()) log.put(line);
            o.put("log", log);
            logSent = true;
        }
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
    public void onLog(String line) {
        JSObject o = new JSObject();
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

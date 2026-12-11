// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.meshmessenger.app.R;

/**
 * Keeps the app connected to the radio whether or not its screens are open: through the app
 * being swiped away, the screen off, Android ending the app, and a phone restart. It holds the
 * Bluetooth link, saves every packet in the journal until the screens have taken it in, and
 * posts message notifications, with Reply and Mark read handled here without opening the app.
 *
 * Android shows it as one quiet "Connected" notification. It runs until the person taps
 * Disconnect, in the app or on that notification. The screens decode packets themselves
 * (src/meshtastic/); this service reads only what notifications need (Mesh.java).
 *
 * All radio state below is used on the link's thread (RadioLink.post).
 */
public class RadioService extends Service implements RadioLink.Listener {
    static final String ACTION_CONNECT = "org.meshmessenger.app.radio.CONNECT";
    static final String ACTION_RESUME = "org.meshmessenger.app.radio.RESUME";
    static final String ACTION_DISCONNECT = "org.meshmessenger.app.radio.DISCONNECT";
    static final String ACTION_REPLY = "org.meshmessenger.app.radio.REPLY";
    static final String ACTION_READ = "org.meshmessenger.app.radio.READ";
    static final String EXTRA_ADDRESS = "address";
    static final String EXTRA_NAME = "name";
    static final String EXTRA_KEY = "key";
    static final String EXTRA_REPLY = "reply";
    static final int STATUS_ID = 7001;

    static final String P_KEEP = "keep";
    static final String P_ADDRESS = "address";
    static final String P_NAME = "name";
    static final String P_APP = "appInfo";
    private static final String P_MY_NUM = "myNum";
    private static final String P_HOPS = "hopLimit";
    private static final String P_NAMES = "nodeNames";
    private static final String P_NODE_CHANNELS = "nodeChannels";
    private static final String P_CHANNELS = "channelNames";
    private static final String P_PENDING = "pendingReplies";
    private static final String P_SENT = "sentIds";
    private static final int MAX_NAMES = 600;
    private static final int MAX_SENT_IDS = 300;
    private static final long OWN_SETUP_AFTER_MS = 15000;

    private static volatile RadioService running;

    static RadioService get() {
        return running;
    }

    /** The person connected a radio and hasn't disconnected: run after a restart or an update. */
    static boolean shouldRun(Context ctx) {
        SharedPreferences p = RadioHub.prefs(ctx);
        return p.getBoolean(P_KEEP, false) && p.getString(P_ADDRESS, null) != null;
    }

    static void start(Context ctx, Intent i) {
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    /** The connected radio's name, for notifications shown while the service isn't running. */
    static String savedName(Context ctx) {
        String n = RadioHub.prefs(ctx).getString(P_NAME, "");
        return n == null || n.isEmpty() ? "your radio" : n;
    }

    private SharedPreferences prefs;
    private RadioLink link;
    private Journal journal;
    private MessageNotifier notifier;
    private final SecureRandom random = new SecureRandom();

    private volatile String state = "idle";
    private volatile String detail = "";
    private volatile String radioName = "";
    private volatile String address;
    private volatile long myNum;
    private int hopLimit;
    private final Map<Integer, String> channelNames = new HashMap<>();
    private final Map<Long, String> nodeNames = new HashMap<>();
    private final Map<Long, Integer> nodeChannels = new HashMap<>();
    private JSONObject appChats = new JSONObject();
    private final Map<Long, String> appNames = new HashMap<>();
    private final Set<String> muted = new HashSet<>();
    private final LinkedHashSet<Long> sentIds = new LinkedHashSet<>();
    private JSONArray pending = new JSONArray();
    private boolean configSeen;
    private boolean factsDirty;
    private volatile boolean locationType;

    @Override
    public void onCreate() {
        super.onCreate();
        prefs = RadioHub.prefs(this);
        journal = RadioHub.journal(this);
        notifier = RadioHub.notifier(this);
        link = new RadioLink(this, this);
        link.post(this::loadFacts);
        running = this;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (intent == null) RadioHub.log("Radio service restarted by Android after the app was ended");
        else if (!ACTION_REPLY.equals(action) && !ACTION_READ.equals(action)) RadioHub.log("Radio service started (" + shortAction(action) + ")");
        if (!goForeground()) {
            // Without its notification the service can't run. If the person still wants the radio
            // connected, say so; Reconnect on that notification is allowed to start it.
            if (shouldRun(this)) {
                notifier.stopped(savedName(this));
                WatchdogReceiver.arm(this);
            }
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_CONNECT.equals(action)) {
            final String addr = intent.getStringExtra(EXTRA_ADDRESS);
            final String name = intent.getStringExtra(EXTRA_NAME);
            link.post(() -> connect(addr, name));
        } else if (ACTION_DISCONNECT.equals(action)) {
            link.post(this::disconnect);
        } else if (ACTION_REPLY.equals(action)) {
            final String key = intent.getStringExtra(EXTRA_KEY);
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            CharSequence typed = results != null ? results.getCharSequence(EXTRA_REPLY) : null;
            final String text = typed == null ? "" : typed.toString();
            link.post(() -> reply(key, text));
        } else if (ACTION_READ.equals(action)) {
            final String key = intent.getStringExtra(EXTRA_KEY);
            link.post(() -> {
                markRead(key);
                stopIfUnwanted();
            });
        } else {
            // Started again by Android: after a restart, an update, or the app being ended.
            link.post(this::resume);
        }
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        RadioHub.log("The app was swiped away; the radio stays connected");
    }

    @Override
    public void onDestroy() {
        RadioHub.log("Radio service ended");
        running = null;
        link.post(this::saveFacts);
        link.shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ---- what the screens ask for (RadioPlugin), from any thread -------------------------------

    /** Send a frame from the screens. Text ids are noted, so reactions to them can alert. */
    void write(byte[] frame, RadioLink.WriteDone done) {
        final long id = Mesh.sentTextId(frame);
        if (id != 0) link.post(() -> rememberSent(id));
        link.write(frame, done);
    }

    void appInfoChanged(final String json) {
        link.post(() -> applyAppInfo(json));
    }

    /** The app came to the front: the service may now also use location (for the "heard" map). */
    void appShown() {
        if (!locationType && locationAllowed()) goForeground();
    }

    String state() {
        return state;
    }

    String detail() {
        return detail;
    }

    String radioName() {
        return radioName;
    }

    String address() {
        return address;
    }

    long myNum() {
        return myNum;
    }

    // ---- connecting ---------------------------------------------------------------------------

    private void connect(String addr, String name) {
        if (addr == null || addr.isEmpty()) return;
        if (!addr.equalsIgnoreCase(address)) {
            // Another radio: what was learned about the old one doesn't apply.
            myNum = 0;
            hopLimit = 0;
            channelNames.clear();
            nodeChannels.clear();
            factsDirty = true;
            saveFactsSoon();
        }
        address = addr;
        if (name != null && !name.isEmpty()) radioName = name;
        prefs.edit().putBoolean(P_KEEP, true).putString(P_ADDRESS, address).putString(P_NAME, radioName).apply();
        notifier.clearProblem();
        WatchdogReceiver.arm(this);
        updateStatus();
        link.open(address, true);
    }

    private void resume() {
        if (!prefs.getBoolean(P_KEEP, false) || address == null) {
            stopNow();
            return;
        }
        RadioHub.log("Connecting to " + displayName() + " by itself");
        notifier.clearProblem();
        WatchdogReceiver.arm(this);
        link.open(address, true);
    }

    private void disconnect() {
        RadioHub.log("Disconnected by you");
        prefs.edit().putBoolean(P_KEEP, false).apply();
        WatchdogReceiver.disarm(this);
        link.close();
        notifier.cancelAll();
        notifier.clearProblem();
        stopNow();
    }

    private void stopIfUnwanted() {
        if (!prefs.getBoolean(P_KEEP, false)) stopNow();
    }

    private void stopNow() {
        if (!prefs.getBoolean(P_KEEP, false)) WatchdogReceiver.disarm(this);
        RadioHub.log("Radio service stopping");
        stopForeground(Service.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private static String shortAction(String action) {
        if (action == null) return "no request";
        if (ACTION_CONNECT.equals(action)) return "connect";
        if (ACTION_RESUME.equals(action)) return "reconnect by itself";
        if (ACTION_DISCONNECT.equals(action)) return "disconnect";
        return action.substring(action.lastIndexOf('.') + 1).toLowerCase(Locale.US);
    }

    @Override
    public void onLinkState(int s, String d) {
        String name = stateName(s);
        boolean changed = !name.equals(state) || !d.equals(detail);
        state = name;
        detail = d;
        if (changed) updateStatus();
        RadioHub.state(name, d);
        if (s == RadioLink.FAILED) {
            // Pairing failed, not a Meshtastic radio, or Nearby devices turned off: a new try
            // won't fix it by itself. Say so if the app isn't open to show it.
            if (!link.wanted()) prefs.edit().putBoolean(P_KEEP, false).apply();
            if (!RadioHub.onScreen) notifier.failed(displayName(), d);
            stopNow();
        }
    }

    @Override
    public void onLinked() {
        RadioHub.log("Connected to " + displayName());
        configSeen = false;
        link.cancel(ownSetup);
        // The screens ask for the settings when they're open; otherwise this service does, so
        // the radio starts handing over packets.
        if (RadioHub.listener == null) ownSetup.run();
        else link.postDelayed(ownSetup, OWN_SETUP_AFTER_MS);
    }

    private final Runnable ownSetup = () -> {
        if (configSeen || link.state() != RadioLink.LINKED) return;
        RadioHub.log("Asking the radio for its settings and node list");
        link.write(Mesh.wantConfig(Mesh.NONCE_SERVICE), null);
    };

    // ---- packets -------------------------------------------------------------------------------

    @Override
    public void onFrame(byte[] bytes) {
        long t = System.currentTimeMillis();
        Mesh.Frame f = null;
        try {
            f = Mesh.decodeFromRadio(bytes);
        } catch (IllegalArgumentException e) {
            RadioHub.log("A " + bytes.length + "-byte frame didn't decode here: " + e.getMessage());
        }
        long seq = 0;
        // Packets are kept until the screens have them; settings come again on every setup.
        if (f == null || f.kind == Mesh.KIND_PACKET) seq = journal.add(t, Journal.RX, Wire.base64(bytes)).seq;
        if (f != null) learn(f);
        RadioHub.frame(seq, t, bytes);
        if (f == null) return;
        if (f.kind == Mesh.KIND_PACKET) alert(f.packet, t);
        else if (f.kind == Mesh.KIND_COMPLETE) setupDone(f.completeId);
    }

    private void learn(Mesh.Frame f) {
        switch (f.kind) {
            case Mesh.KIND_MY_INFO:
                if (f.myNodeNum != 0 && f.myNodeNum != myNum) {
                    myNum = f.myNodeNum;
                    factsDirty = true;
                }
                break;
            case Mesh.KIND_NODE_INFO:
                rememberName(f.node);
                if (f.node.num != 0) nodeChannels.put(f.node.num, f.node.channel);
                factsDirty = true;
                break;
            case Mesh.KIND_CHANNEL:
                if (f.channel.role != 0) channelNames.put(f.channel.index, f.channel.name);
                else channelNames.remove(f.channel.index);
                factsDirty = true;
                break;
            case Mesh.KIND_LORA:
                hopLimit = f.hopLimit;
                factsDirty = true;
                break;
            case Mesh.KIND_PACKET: {
                Mesh.Packet p = f.packet;
                if (p.decoded && p.portnum == Mesh.PORT_NODEINFO && p.payload.length > 0) {
                    try {
                        Mesh.Node n = new Mesh.Node();
                        n.num = p.from;
                        Mesh.user(new Wire.Reader(p.payload), n);
                        rememberName(n);
                        factsDirty = true;
                    } catch (IllegalArgumentException ignored) {
                        // the screens log it
                    }
                }
                break;
            }
            default:
                break;
        }
        if (factsDirty) saveFactsSoon();
    }

    private void rememberName(Mesh.Node n) {
        String name = !n.longName.isEmpty() ? n.longName : n.shortName;
        if (n.num == 0 || name.isEmpty()) return;
        nodeNames.put(n.num, name);
        if (nodeNames.size() > MAX_NAMES) {
            Iterator<Long> it = nodeNames.keySet().iterator();
            it.next();
            it.remove();
        }
    }

    private void setupDone(long id) {
        configSeen = true;
        link.cancel(ownSetup);
        if (id == Mesh.NONCE_SERVICE) RadioHub.log("Radio settings and node list received");
        sendPending();
    }

    private void alert(Mesh.Packet p, long t) {
        String key = Rules.chatKey(p, myNum);
        if (!Rules.alerts(p, key, RadioHub.onScreen, muted, sentIds)) return;
        boolean dm = key.startsWith("dm:");
        String sender = nameOf(p.from);
        String title = dm ? sender : chatTitle(key, p.channel);
        notifier.message(key, title, dm, sender, Rules.line(p, dm), t);
    }

    private String nameOf(long num) {
        String n = appNames.get(num);
        if (n != null && !n.isEmpty()) return n;
        n = nodeNames.get(num);
        if (n != null && !n.isEmpty()) return n;
        return String.format(Locale.US, "!%08x", num);
    }

    private String chatTitle(String key, int channel) {
        JSONObject c = appChats.optJSONObject(key);
        String title = c != null ? c.optString("title", "") : "";
        if (!title.isEmpty()) return title;
        String name = channelNames.get(channel);
        return name != null && !name.isEmpty() ? name : "Channel " + channel;
    }

    // ---- what was done from a notification ------------------------------------------------------

    private void reply(String key, String text) {
        if (key == null) return;
        markRead(key);
        text = text.trim();
        if (!text.isEmpty()) {
            if (link.state() == RadioLink.LINKED && configSeen) {
                send(key, text);
            } else {
                try {
                    pending.put(new JSONObject().put("key", key).put("text", text));
                    prefs.edit().putString(P_PENDING, pending.toString()).apply();
                } catch (JSONException ignored) {
                    // can't happen with plain strings
                }
                RadioHub.log("Your reply waits until the radio is connected");
            }
        }
        stopIfUnwanted();
    }

    private void sendPending() {
        if (pending.length() == 0) return;
        JSONArray list = pending;
        pending = new JSONArray();
        prefs.edit().putString(P_PENDING, "[]").apply();
        for (int i = 0; i < list.length(); i++) {
            JSONObject o = list.optJSONObject(i);
            if (o != null) send(o.optString("key"), o.optString("text"));
        }
    }

    /** A reply, sent the way the screens send a message (adapter.js sendText). */
    private void send(final String key, String text) {
        long to;
        int ch;
        JSONObject c = appChats.optJSONObject(key);
        try {
            if (key.startsWith("dm:")) {
                to = Long.parseLong(key.substring(3));
                Integer known = nodeChannels.get(to);
                ch = c != null && c.has("ch") ? c.optInt("ch", 0) : known != null ? known : 0;
            } else if (key.startsWith("ch:")) {
                to = Mesh.BROADCAST;
                ch = Integer.parseInt(key.substring(3));
            } else {
                return;
            }
        } catch (NumberFormatException e) {
            return;
        }
        int limit = c != null ? c.optInt("limit", 200) : 200;
        limit = Math.max(20, Math.min(Mesh.MAX_TEXT_BYTES, limit));
        int hops = c != null && c.optInt("hops", 0) > 0 ? c.optInt("hops", 0) : hopLimit;
        for (String part : Mesh.split(text, limit)) {
            byte[] payload = part.getBytes(StandardCharsets.UTF_8);
            final long id = newPacketId();
            rememberSent(id);
            Journal.Entry e = journal.add(System.currentTimeMillis(), Journal.SENT, key, Long.toString(to), Integer.toString(ch), Long.toString(id), Wire.base64(payload), Integer.toString(hops));
            RadioHub.journalEntry(e);
            link.write(Mesh.text(to, ch, id, payload, hops), (ok, error) -> {
                if (ok) return;
                RadioHub.log("Your reply wasn't sent: " + error);
                Journal.Entry fail = journal.add(System.currentTimeMillis(), Journal.FAILED, key, Long.toString(id), error == null ? "" : error.replace('\t', ' ').replace('\n', ' '));
                RadioHub.journalEntry(fail);
            });
        }
    }

    private void markRead(String key) {
        if (key == null) return;
        Journal.Entry e = journal.add(System.currentTimeMillis(), Journal.READ, key);
        RadioHub.journalEntry(e);
        notifier.cancel(key);
    }

    private long newPacketId() {
        long id;
        do id = random.nextInt() & 0xffffffffL;
        while (id == 0 || id == Mesh.NONCE_SETTINGS || id == Mesh.NONCE_NODES);
        return id;
    }

    private void rememberSent(long id) {
        sentIds.add(id);
        if (sentIds.size() > MAX_SENT_IDS) {
            Iterator<Long> it = sentIds.iterator();
            it.next();
            it.remove();
        }
        factsDirty = true;
        saveFactsSoon();
    }

    // ---- the screens' view of chats: titles, mutes, nicknames ---------------------------------------

    private void applyAppInfo(String json) {
        try {
            JSONObject o = new JSONObject(json);
            JSONObject chats = o.optJSONObject("chats");
            appChats = chats != null ? chats : new JSONObject();
            muted.clear();
            Iterator<String> keys = appChats.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                JSONObject c = appChats.optJSONObject(k);
                if (c != null && c.optBoolean("muted", false)) muted.add(k);
            }
            appNames.clear();
            JSONObject names = o.optJSONObject("names");
            if (names != null) {
                Iterator<String> nums = names.keys();
                while (nums.hasNext()) {
                    String k = nums.next();
                    try {
                        appNames.put(Long.parseLong(k), names.optString(k, ""));
                    } catch (NumberFormatException ignored) {
                        // not a node number
                    }
                }
            }
            long me = o.optLong("myNum", 0);
            if (me != 0 && me != myNum) {
                myNum = me;
                factsDirty = true;
                saveFactsSoon();
            }
        } catch (JSONException e) {
            RadioHub.log("Chat details from the app weren't understood: " + e.getMessage());
        }
    }

    // ---- kept on the phone between runs ----------------------------------------------------------------

    private void loadFacts() {
        address = prefs.getString(P_ADDRESS, null);
        radioName = prefs.getString(P_NAME, "");
        myNum = prefs.getLong(P_MY_NUM, 0);
        hopLimit = prefs.getInt(P_HOPS, 0);
        try {
            JSONObject names = new JSONObject(prefs.getString(P_NAMES, "{}"));
            for (Iterator<String> it = names.keys(); it.hasNext(); ) {
                String k = it.next();
                nodeNames.put(Long.parseLong(k), names.optString(k, ""));
            }
            JSONObject nc = new JSONObject(prefs.getString(P_NODE_CHANNELS, "{}"));
            for (Iterator<String> it = nc.keys(); it.hasNext(); ) {
                String k = it.next();
                nodeChannels.put(Long.parseLong(k), nc.optInt(k, 0));
            }
            JSONObject chans = new JSONObject(prefs.getString(P_CHANNELS, "{}"));
            for (Iterator<String> it = chans.keys(); it.hasNext(); ) {
                String k = it.next();
                channelNames.put(Integer.parseInt(k), chans.optString(k, ""));
            }
            pending = new JSONArray(prefs.getString(P_PENDING, "[]"));
        } catch (JSONException | NumberFormatException e) {
            RadioHub.log("Saved radio details were unreadable; starting fresh");
        }
        for (String s : prefs.getString(P_SENT, "").split(",")) {
            try {
                if (!s.isEmpty()) sentIds.add(Long.parseLong(s));
            } catch (NumberFormatException ignored) {
                // skip
            }
        }
        String app = prefs.getString(P_APP, null);
        if (app != null) applyAppInfo(app);
    }

    private final Runnable saveFactsTask = this::saveFacts;

    private void saveFactsSoon() {
        link.cancel(saveFactsTask);
        link.postDelayed(saveFactsTask, 5000);
    }

    private void saveFacts() {
        if (!factsDirty) return;
        factsDirty = false;
        JSONObject names = new JSONObject();
        JSONObject nc = new JSONObject();
        JSONObject chans = new JSONObject();
        try {
            for (Map.Entry<Long, String> e : nodeNames.entrySet()) names.put(Long.toString(e.getKey()), e.getValue());
            for (Map.Entry<Long, Integer> e : nodeChannels.entrySet()) nc.put(Long.toString(e.getKey()), (int) e.getValue());
            for (Map.Entry<Integer, String> e : channelNames.entrySet()) chans.put(Integer.toString(e.getKey()), e.getValue());
        } catch (JSONException ignored) {
            // can't happen with these types
        }
        StringBuilder sent = new StringBuilder();
        for (Long id : sentIds) {
            if (sent.length() > 0) sent.append(',');
            sent.append(id);
        }
        prefs.edit()
            .putLong(P_MY_NUM, myNum)
            .putInt(P_HOPS, hopLimit)
            .putString(P_NAMES, names.toString())
            .putString(P_NODE_CHANNELS, nc.toString())
            .putString(P_CHANNELS, chans.toString())
            .putString(P_SENT, sent.toString())
            .apply();
    }

    // ---- the "Connected" notification ---------------------------------------------------------------

    private boolean goForeground() {
        Notification n = statusNotification();
        boolean withLocation = RadioHub.onScreen && locationAllowed();
        if (Build.VERSION.SDK_INT < 29) {
            try {
                startForeground(STATUS_ID, n);
                return true;
            } catch (RuntimeException e) {
                RadioHub.log("Android didn't let the radio service start: " + e.getMessage());
                return false;
            }
        }
        if (withLocation && foreground(n, true)) return true;
        return foreground(n, false);
    }

    private boolean foreground(Notification n, boolean location) {
        int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
        if (location) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
        try {
            startForeground(STATUS_ID, n, type);
            locationType = location;
            return true;
        } catch (RuntimeException e) {
            // SecurityException (a permission is off) or, from the background, ForegroundServiceStartNotAllowedException.
            if (!location) RadioHub.log("Android didn't let the radio service start: " + e.getMessage());
            return false;
        }
    }

    private boolean locationAllowed() {
        return checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void updateStatus() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            nm.notify(STATUS_ID, statusNotification());
        } catch (RuntimeException ignored) {
            // notifications off: the service still runs
        }
    }

    private String displayName() {
        String n = radioName;
        return n == null || n.isEmpty() ? "your radio" : n;
    }

    @SuppressWarnings("deprecation")
    private Notification statusNotification() {
        String name = displayName();
        String title;
        String text;
        switch (state) {
            case "linked":
                title = "Connected to " + name;
                text = "Messages arrive and notify even when the app is closed.";
                break;
            case "connecting":
            case "setting-up":
                title = "Connecting to " + name;
                text = "Reaching your radio over Bluetooth.";
                break;
            case "pairing":
                title = "Pairing with " + name;
                text = "Enter the PIN Android asks for.";
                break;
            case "waiting":
                title = "Waiting for " + name;
                text = "Out of range or turned off. Reconnects by itself.";
                break;
            case "bluetooth-off":
                title = "Bluetooth is off";
                text = "Turn it on to reconnect to " + name + ".";
                break;
            case "failed":
                title = "Can't connect to " + name;
                text = detail;
                break;
            default:
                title = "Mesh Messenger";
                text = "Starting the radio connection.";
        }
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, MessageNotifier.CONNECTION)
            : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_mesh)
            .setColor(0xff14b8a6)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setContentIntent(notifier.openApp());
        if (Build.VERSION.SDK_INT < 26) b.setPriority(Notification.PRIORITY_LOW);
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        Intent stop = new Intent(this, RadioService.class).setAction(ACTION_DISCONNECT);
        PendingIntent stopPi = notifier.servicePending(stop, 2, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        b.addAction(new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_stat_mesh), "Disconnect", stopPi).build());
        return b.build();
    }

    static String stateName(int s) {
        switch (s) {
            case RadioLink.CONNECTING: return "connecting";
            case RadioLink.PAIRING: return "pairing";
            case RadioLink.SETTING_UP: return "setting-up";
            case RadioLink.LINKED: return "linked";
            case RadioLink.WAITING: return "waiting";
            case RadioLink.BLUETOOTH_OFF: return "bluetooth-off";
            case RadioLink.FAILED: return "failed";
            default: return "idle";
        }
    }
}

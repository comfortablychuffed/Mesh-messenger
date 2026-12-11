// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.app.RemoteInput;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.os.Build;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.meshmessenger.app.MainActivity;
import org.meshmessenger.app.R;

/**
 * Message notifications, like a texting app's: one per chat, the last few messages in it,
 * with Reply and Mark read. Sound, vibration, pop-up and Do Not Disturb are the phone's own
 * settings for the categories "Direct messages" and "Group messages".
 */
final class MessageNotifier {
    static final String DIRECT = "direct";
    static final String GROUP = "group";
    static final String CONNECTION = "connection";
    static final String PROBLEMS = "problems";
    /** Even, so never a chat's number (those are odd); not the status notification's. */
    static final int PROBLEM_ID = 7002;
    static final String EXTRA_OPEN_CHAT = "org.meshmessenger.app.OPEN_CHAT";
    private static final int MAX_LINES = 6;
    private static final int COLOR = 0xff14b8a6;

    private static final class Line {
        final String sender;
        final String text;
        final long t;

        Line(String sender, String text, long t) {
            this.sender = sender;
            this.text = text;
            this.t = t;
        }
    }

    private final Context ctx;
    private final NotificationManager nm;
    private final Map<String, ArrayDeque<Line>> chats = new HashMap<>();

    MessageNotifier(Context context) {
        ctx = context.getApplicationContext();
        nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        createChannels();
    }

    /** Same names as version 0.3 used, so settings people changed are kept. */
    private void createChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationChannel direct = new NotificationChannel(DIRECT, "Direct messages", NotificationManager.IMPORTANCE_HIGH);
        direct.setDescription("Messages sent to you");
        direct.enableVibration(true);
        direct.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        NotificationChannel group = new NotificationChannel(GROUP, "Group messages", NotificationManager.IMPORTANCE_HIGH);
        group.setDescription("Messages in groups you have not muted");
        group.enableVibration(true);
        group.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        NotificationChannel connection = new NotificationChannel(CONNECTION, "Radio connection", NotificationManager.IMPORTANCE_LOW);
        connection.setDescription("Shows while the app keeps your radio connected");
        connection.setShowBadge(false);
        NotificationChannel problems = new NotificationChannel(PROBLEMS, "Connection problems", NotificationManager.IMPORTANCE_DEFAULT);
        problems.setDescription("When the app can't keep your radio connected by itself");
        nm.createNotificationChannels(Arrays.asList(direct, group, connection, problems));
    }

    boolean enabled() {
        return nm.areNotificationsEnabled();
    }

    /** A new message in a chat: add it to the chat's notification and alert. */
    synchronized void message(String key, String title, boolean dm, String sender, String text, long t) {
        ArrayDeque<Line> lines = chats.get(key);
        if (lines == null) {
            lines = new ArrayDeque<>();
            chats.put(key, lines);
        }
        lines.addLast(new Line(sender, text, t));
        while (lines.size() > MAX_LINES) lines.removeFirst();
        try {
            nm.notify(id(key), build(key, title, dm, new ArrayList<>(lines)));
        } catch (RuntimeException e) {
            RadioHub.log("Notification not shown: " + e);
        }
    }

    /**
     * Android ended the app and it couldn't start its radio service again by itself (from the
     * background, Android 12 and later allow that only with the battery set to Unrestricted).
     * Reconnect starts it: a tap on a notification is allowed to.
     */
    void stopped(String radioName) {
        Intent resume = new Intent(ctx, RadioService.class).setAction(RadioService.ACTION_RESUME);
        PendingIntent pi = servicePending(resume, 3, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Action reconnect = new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_stat_mesh), "Reconnect", pi).build();
        problem("Not connected to " + radioName, "Android stopped the app, so messages aren't arriving. Tap Reconnect.", reconnect);
    }

    /** The radio service stopped for something a new try won't fix by itself, such as a pairing that failed. */
    void failed(String radioName, String why) {
        problem("Can't connect to " + radioName, why == null || why.isEmpty() ? "Open the app to connect again." : why, null);
    }

    @SuppressWarnings("deprecation")
    private void problem(String title, String text, Notification.Action action) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(ctx, PROBLEMS) : new Notification.Builder(ctx);
        b.setSmallIcon(R.drawable.ic_stat_mesh)
            .setColor(COLOR)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_ERROR)
            .setContentIntent(openApp());
        if (action != null) b.addAction(action);
        if (Build.VERSION.SDK_INT < 26) b.setPriority(Notification.PRIORITY_DEFAULT);
        try {
            nm.notify(PROBLEM_ID, b.build());
        } catch (RuntimeException e) {
            RadioHub.log("Notification not shown: " + e);
        }
    }

    /** Connected again (or disconnected on purpose): the problem notification goes. */
    void clearProblem() {
        try {
            nm.cancel(PROBLEM_ID);
        } catch (RuntimeException ignored) {
            // already gone
        }
    }

    synchronized void cancel(String key) {
        chats.remove(key);
        nm.cancel(id(key));
    }

    synchronized void cancelAll() {
        for (String key : new ArrayList<>(chats.keySet())) nm.cancel(id(key));
        chats.clear();
    }

    @SuppressWarnings("deprecation")
    private Notification build(String key, String title, boolean dm, List<Line> lines) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(ctx, dm ? DIRECT : GROUP)
            : new Notification.Builder(ctx);
        Line last = lines.get(lines.size() - 1);
        Notification.MessagingStyle style;
        if (Build.VERSION.SDK_INT >= 28) {
            style = new Notification.MessagingStyle(new Person.Builder().setName("You").setKey("me").build());
            for (Line l : lines) {
                Person who = new Person.Builder().setName(l.sender).setKey("node:" + l.sender).build();
                style.addMessage(new Notification.MessagingStyle.Message(l.text, l.t, who));
            }
            if (!dm) {
                style.setConversationTitle(title);
                style.setGroupConversation(true);
            }
        } else {
            style = new Notification.MessagingStyle("You");
            for (Line l : lines) style.addMessage(l.text, l.t, l.sender);
            if (!dm) style.setConversationTitle(title);
        }
        b.setStyle(style)
            .setSmallIcon(R.drawable.ic_stat_mesh)
            .setColor(COLOR)
            .setContentTitle(title)
            .setContentText(dm ? last.text : last.sender + ": " + last.text)
            .setWhen(last.t)
            .setShowWhen(true)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setContentIntent(openChat(key))
            .addAction(replyAction(key))
            .addAction(readAction(key));
        if (Build.VERSION.SDK_INT < 26) {
            b.setPriority(Notification.PRIORITY_HIGH).setDefaults(Notification.DEFAULT_ALL);
        }
        return b.build();
    }

    private PendingIntent openChat(String key) {
        Intent i = new Intent(ctx, MainActivity.class)
            .putExtra(EXTRA_OPEN_CHAT, key)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(ctx, code(key, 0), i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification.Action replyAction(String key) {
        Intent i = new Intent(ctx, RadioService.class).setAction(RadioService.ACTION_REPLY).putExtra(RadioService.EXTRA_KEY, key);
        // Android fills in the typed reply, so this one has to be mutable.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        PendingIntent pi = servicePending(i, code(key, 1), flags);
        RemoteInput input = new RemoteInput.Builder(RadioService.EXTRA_REPLY).setLabel("Reply").build();
        Notification.Action.Builder a = new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_stat_mesh), "Reply", pi)
            .addRemoteInput(input)
            .setAllowGeneratedReplies(true);
        if (Build.VERSION.SDK_INT >= 28) a.setSemanticAction(Notification.Action.SEMANTIC_ACTION_REPLY);
        return a.build();
    }

    private Notification.Action readAction(String key) {
        Intent i = new Intent(ctx, RadioService.class).setAction(RadioService.ACTION_READ).putExtra(RadioService.EXTRA_KEY, key);
        PendingIntent pi = servicePending(i, code(key, 2), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Action.Builder a = new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_stat_mesh), "Mark read", pi);
        if (Build.VERSION.SDK_INT >= 28) a.setSemanticAction(Notification.Action.SEMANTIC_ACTION_MARK_AS_READ);
        return a.build();
    }

    /** The radio service runs in the foreground, so it is started as one (allowed from a notification). */
    PendingIntent servicePending(Intent i, int requestCode, int flags) {
        if (Build.VERSION.SDK_INT >= 26) return PendingIntent.getForegroundService(ctx, requestCode, i, flags);
        return PendingIntent.getService(ctx, requestCode, i, flags);
    }

    /** The app, opened at its chat list. */
    PendingIntent openApp() {
        Intent i = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(ctx, 1, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** A stable notification number for a chat: FNV-1a, never the status notification's. */
    static int id(String key) {
        int h = 0x811c9dc5;
        for (int i = 0; i < key.length(); i++) {
            h ^= key.charAt(i);
            h *= 16777619;
        }
        int id = (h >>> 1) | 1; // odd, so never PROBLEM_ID
        return id == RadioService.STATUS_ID ? id + 2 : id;
    }

    private static int code(String key, int action) {
        return id(key) * 3 + action;
    }
}

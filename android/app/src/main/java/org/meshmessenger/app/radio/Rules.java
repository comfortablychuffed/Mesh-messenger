// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import java.util.Set;

/**
 * Which messages make the phone alert, the same rules the screens follow (src/ui/notify.js):
 * a text to this radio or to a group, not one this radio sent, not in a muted chat, and a
 * reaction only when it is to something you wrote. While the app is on screen it shows its
 * own pop-up instead. Plain Java, so its tests run on any JVM.
 */
final class Rules {
    private Rules() {}

    /**
     * The chat a packet belongs to, keyed the way the screens key chats: "dm:<node number>" or
     * "ch:<channel index>". Null when it isn't a text message for this radio.
     */
    static String chatKey(Mesh.Packet p, long myNum) {
        if (!p.decoded || p.portnum != Mesh.PORT_TEXT) return null;
        if (myNum != 0 && p.from == myNum) return null;
        if (p.to == Mesh.BROADCAST) return "ch:" + p.channel;
        if (myNum != 0 && p.to == myNum) return "dm:" + p.from;
        return null;
    }

    static boolean isReaction(Mesh.Packet p) {
        return p.emoji != 0 && p.replyId != 0;
    }

    static boolean alerts(Mesh.Packet p, String key, boolean appOnScreen, Set<String> muted, Set<Long> sentIds) {
        if (key == null || appOnScreen || muted.contains(key)) return false;
        if (isReaction(p)) return sentIds.contains(p.replyId);
        return true;
    }

    /** The line shown for a message: reactions say so. */
    static String line(Mesh.Packet p, boolean dm) {
        String text = p.text();
        if (!isReaction(p)) return text;
        return (dm ? "Reacted " : "reacted ") + text;
    }
}

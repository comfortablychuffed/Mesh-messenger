// SPDX-License-Identifier: GPL-3.0-only
//
// The Android app. The app's own radio service (android/app/src/main/java/org/meshmessenger/
// app/radio/) holds the link to the radio and posts message notifications whether or not
// these screens are open: through the app being swiped away, the screen off and a phone
// restart. Android shows it as one quiet "Connected" notification. Also here: the phone's
// location, the back button, Android's settings (notifications, battery, unused apps) and
// sharing a file. Only the Android build includes this file.

import { registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Geolocation } from '@capacitor/geolocation';
import { BleClient } from '@capacitor-community/bluetooth-le';
import { ServiceTransport } from '../meshtastic/ble-service.js';

const Radio = registerPlugin('Radio');

const storage = {
  getItem(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* full: the service keeps the entries and sends them again */
    }
  },
};

async function locationGranted() {
  try {
    const p = await Geolocation.checkPermissions();
    return p.coarseLocation === 'granted' || p.location === 'granted';
  } catch {
    return false;
  }
}

export function nativePlatform() {
  return {
    native: true,
    name: 'android',
    makeTransport: (log) => new ServiceTransport(log, { radio: Radio, ble: BleClient, storage }),
    transportSupport: () => 'ok',

    async locationState() {
      try {
        const p = await Geolocation.checkPermissions();
        const s = p.coarseLocation || p.location;
        return s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'prompt';
      } catch {
        return 'unsupported';
      }
    },
    async locate({ maxAgeMs = 5 * 60000 } = {}) {
      if (!(await locationGranted())) return null;
      try {
        const p = await Geolocation.getCurrentPosition({ enableHighAccuracy: false, maximumAge: maxAgeMs, timeout: 20000 });
        return { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp || Date.now() };
      } catch {
        return null;
      }
    },
    async requestLocation() {
      try {
        const p = await Geolocation.requestPermissions({ permissions: ['coarseLocation'] });
        return p.coarseLocation === 'granted' || p.location === 'granted';
      } catch {
        return false;
      }
    },

    notify: {
      async permission() {
        try {
          return (await Radio.checkNotifications()).display;
        } catch {
          return 'denied';
        }
      },
      async request() {
        try {
          return (await Radio.requestNotifications()).display === 'granted';
        } catch {
          return false;
        }
      },
    },
    /** What the screens call each chat, which are muted, nicknames: the service's notifications match. */
    setChats(info) {
      Radio.setChats(info).catch(() => {});
    },
    /** A chat was opened: its notification goes. */
    notificationCleared(key) {
      Radio.cleared({ key }).catch(() => {});
    },
    /** A message notification was tapped (also when it started the app). */
    onOpenChat(cb) {
      Promise.resolve()
        .then(() => Radio.addListener('openChat', (e) => cb(e.key)))
        .catch(() => {});
    },
    openNotificationSettings() {
      Radio.openNotificationSettings().catch(() => BleClient.openAppSettings().catch(() => {}));
    },

    /** {unrestricted, unusedPause, canFixUnused}: Android's battery and unused-app settings for this app. */
    async backgroundStatus() {
      try {
        return await Radio.backgroundStatus();
      } catch {
        return null;
      }
    },
    /** Android's "Let app always run in background?" question. */
    allowBackground() {
      Radio.allowBackground().catch(() => BleClient.openAppSettings().catch(() => {}));
    },
    /** Android's "Pause app activity if unused" setting. */
    openUnusedSettings() {
      Radio.openUnusedSettings().catch(() => BleClient.openAppSettings().catch(() => {}));
    },
    /** A text file through Android's share sheet: save it, or send it in a chat or an email. */
    async shareText(name, text) {
      await Radio.shareText({ name, text });
    },

    onBack(cb) {
      App.addListener('backButton', () => cb());
    },
    onResume(cb) {
      App.addListener('resume', () => cb());
    },
    minimize() {
      App.minimizeApp().catch(() => {});
    },
    openSettings() {
      BleClient.openAppSettings().catch(() => {});
    },
  };
}

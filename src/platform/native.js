// SPDX-License-Identifier: GPL-3.0-only
//
// The Android app: Android's own Bluetooth, notifications that follow the phone's sound,
// vibration and Do Not Disturb settings, a foreground service that keeps the radio link
// open in the background (Android shows it as one quiet "Connected" notification), the
// phone's location, and the back button. Only the Android build includes this file.

import { App } from '@capacitor/app';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Geolocation } from '@capacitor/geolocation';
import { ForegroundService } from '@capawesome-team/capacitor-android-foreground-service';
import { BleClient } from '@capacitor-community/bluetooth-le';
import { NativeBleTransport } from '../meshtastic/ble-native.js';

const SMALL_ICON = 'ic_stat_mesh';
const ICON_COLOR = '#14b8a6';
const SERVICE_ID = 7001;
// Android ServiceInfo.FOREGROUND_SERVICE_TYPE_*: the link to a Bluetooth device, and
// location so a rough fix can be taken when a packet arrives with the screen off.
const TYPE_CONNECTED_DEVICE = 16;
const TYPE_LOCATION = 8;

async function locationGranted() {
  try {
    const p = await Geolocation.checkPermissions();
    return p.coarseLocation === 'granted' || p.location === 'granted';
  } catch {
    return false;
  }
}

export function nativePlatform() {
  let channelsReady = null;
  const ensureChannels = () => {
    if (!channelsReady) {
      channelsReady = Promise.all([
        LocalNotifications.createChannel({ id: 'direct', name: 'Direct messages', description: 'Messages sent to you', importance: 4, visibility: 0, vibration: true }),
        LocalNotifications.createChannel({ id: 'group', name: 'Group messages', description: 'Messages in groups you have not muted', importance: 4, visibility: 0, vibration: true }),
        LocalNotifications.registerActionTypes({
          types: [{ id: 'msg', actions: [{ id: 'reply', title: 'Reply', input: true }, { id: 'read', title: 'Mark read' }] }],
        }),
        ForegroundService.createNotificationChannel({ id: 'connection', name: 'Radio connection', description: 'Shows while the app keeps your radio connected', importance: 2 }),
      ]).catch(() => {});
    }
    return channelsReady;
  };

  let serviceOn = false;

  return {
    native: true,
    name: 'android',
    makeTransport: (log) => new NativeBleTransport(log),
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
          return (await LocalNotifications.checkPermissions()).display;
        } catch {
          return 'denied';
        }
      },
      async request() {
        try {
          return (await LocalNotifications.requestPermissions()).display === 'granted';
        } catch {
          return false;
        }
      },
      async show({ id, title, body, lines = [], summary = '', direct = false, extra = {} }) {
        await ensureChannels();
        await LocalNotifications.schedule({
          notifications: [{
            id, title, body,
            largeBody: lines.length > 1 ? lines.join('\n') : undefined,
            summaryText: summary || undefined,
            channelId: direct ? 'direct' : 'group',
            actionTypeId: 'msg',
            smallIcon: SMALL_ICON,
            iconColor: ICON_COLOR,
            autoCancel: true,
            extra,
          }],
        }).catch(() => {});
      },
      async cancel(id) {
        await LocalNotifications.cancel({ notifications: [{ id }] }).catch(() => {});
      },
      onAction(cb) {
        LocalNotifications.addListener('localNotificationActionPerformed', (a) => {
          cb({ action: a.actionId, input: a.inputValue || '', extra: a.notification?.extra || {} });
        });
      },
    },

    keepAlive: {
      async start(title, body) {
        await ensureChannels();
        const type = TYPE_CONNECTED_DEVICE | ((await locationGranted()) ? TYPE_LOCATION : 0);
        const opts = { id: SERVICE_ID, title, body, smallIcon: SMALL_ICON, silent: true, notificationChannelId: 'connection', serviceType: type };
        try {
          if (serviceOn) await ForegroundService.updateForegroundService(opts);
          else await ForegroundService.startForegroundService(opts);
          serviceOn = true;
        } catch {
          /* Android refused (it can while the app is in the background); the link still works on screen */
        }
      },
      async stop() {
        if (!serviceOn) return;
        serviceOn = false;
        await ForegroundService.stopForegroundService().catch(() => {});
      },
      /** Start again, so the service can use location once it is allowed. */
      async restart(title, body) {
        if (!serviceOn) return;
        await this.stop();
        await this.start(title, body);
      },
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

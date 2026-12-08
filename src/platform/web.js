// SPDX-License-Identifier: GPL-3.0-only
//
// The browser version: Web Bluetooth in Chrome and the browser's location. Since 0.4 it is
// kept for the simulator and the tests; people use the Android app, whose radio service stays
// connected and notifies in the background, which a web page can't.

import { BleTransport } from '../meshtastic/ble.js';

async function geolocationState() {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return 'unsupported';
  try {
    const s = await navigator.permissions?.query({ name: 'geolocation' });
    return s?.state || 'prompt';
  } catch {
    return 'prompt';
  }
}

function currentPosition(maxAgeMs) {
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp || Date.now() }),
      () => resolve(null),
      { enableHighAccuracy: false, maximumAge: maxAgeMs, timeout: 20000 },
    );
  });
}

export function webPlatform() {
  return {
    native: false,
    name: 'web',
    makeTransport: (log) => new BleTransport(log),
    transportSupport: () => BleTransport.support(),
    locationState: geolocationState,
    /** A rough fix, without asking: null unless location is already allowed. */
    async locate({ maxAgeMs = 5 * 60000 } = {}) {
      if ((await geolocationState()) !== 'granted') return null;
      return currentPosition(maxAgeMs);
    },
    /** Asks for location (the browser shows its prompt). */
    async requestLocation() {
      if ((await geolocationState()) === 'unsupported') return false;
      return !!(await currentPosition(5 * 60000));
    },
    notify: null,
    onBack: null,
    onResume: null,
    minimize: null,
  };
}

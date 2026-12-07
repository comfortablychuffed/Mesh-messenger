// SPDX-License-Identifier: GPL-3.0-only
// Which platform the app runs on. The build sets __NATIVE__: false for the web version,
// true for the Android app. The web build leaves the Android code out entirely.

import { webPlatform } from './web.js';

/* global __NATIVE__ */
export const platform = __NATIVE__ ? (await import('./native.js')).nativePlatform() : webPlatform();

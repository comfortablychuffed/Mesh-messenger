// SPDX-License-Identifier: GPL-3.0-only
// The app with a simulated node instead of Bluetooth. Built by `npm run sim`.
import './fake-bluetooth.mjs';
import '../src/main.js';

const note = document.createElement('div');
note.className = 'update';
note.textContent = 'Simulator: a fake radio, for testing the screens.';
document.body.prepend(note);

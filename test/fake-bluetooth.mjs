// SPDX-License-Identifier: GPL-3.0-only
// Replaces navigator.bluetooth with the simulated node, for `npm run sim` and browser
// checks. Never part of the real app build. The simulated mesh sends a message, position
// or telemetry every few seconds so the screens have something to show.

import { FakeNode, PEERS } from './fake-node.mjs';
import { pb, PORT, BROADCAST } from '../src/meshtastic/proto.js';

const node = new FakeNode({ opDelayMs: 4, pairingDelayMs: 400 });
const LINES = ['Anyone on?', 'Heading up the ridge trail', 'Copy that', 'Signal check from the overlook', 'Back at camp in 30', 'Weather turning, heading down'];

const params = new URLSearchParams(location.search);
const trafficMs = Number(params.get('traffic') || 7000);
let tick = 0;
if (trafficMs > 0) {
  setInterval(() => {
    if (node.session !== 'packets') return;
    const peer = PEERS[tick % 3];
    if (tick % 3 === 0) node.receiveText(peer.num, LINES[tick % LINES.length], { hopsUsed: peer.hops });
    else if (tick % 3 === 1) node.receivePosition(peer.num);
    else {
      node.queuePacket({
        packet: {
          from: peer.num, to: BROADCAST, channel: 0, id: (Math.random() * 0xffffffff) >>> 0, rx_time: Math.floor(Date.now() / 1000),
          rx_snr: 3.5, rx_rssi: -108, hop_limit: 1, hop_start: 3,
          decoded: { portnum: PORT.TELEMETRY, payload: pb.encode('Telemetry', { time: Math.floor(Date.now() / 1000), device_metrics: { battery_level: 50 + (tick % 40), voltage: 3.8, uptime_seconds: 3600 + tick } }) },
        },
      });
    }
    tick++;
  }, trafficMs);
}

Object.defineProperty(navigator, 'bluetooth', {
  configurable: true,
  value: {
    async requestDevice(options) {
      window.__lastRequestOptions = options;
      await new Promise((r) => setTimeout(r, 250));
      return node.device;
    },
    async getAvailability() {
      return true;
    },
  },
});

window.__fakeNode = node;
window.__simulated = true;

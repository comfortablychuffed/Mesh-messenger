// SPDX-License-Identifier: GPL-3.0-only
//
// A simulated Meshtastic node that speaks the client API through objects shaped like Web
// Bluetooth (device → gatt → service → characteristics). Used by the unit tests and by the
// headless-browser check, so the app can be exercised without a radio.
//
// It copies the firmware behaviour the app depends on (checked against firmware 2.6.11):
//  - want_config_id → my_info, own node_info, metadata, channels, config, module config,
//    other node_infos, then config_complete_id with the same number (PhoneAPI.cpp)
//  - want_config_id 69420 skips the other node_infos; 69421 sends only node_infos
//    (firmware 2.6 and later; `legacy: true` acts like older firmware and ignores them)
//  - packets that arrived while no app was connected wait in a queue (up to 32) and are
//    handed over after setup with their original receive time
//  - every packet from the app gets a QueueStatus (MeshService::sendToMesh)
//  - text whose encoded Data + 16-byte header exceeds 255 bytes (12 more for public-key
//    DMs) gets a TOO_LARGE NAK (Router.cpp perhapsEncode / abortSendAndNak)
//  - a payload over 233 bytes fails to decode on the node, so nothing comes back
//  - a broadcast with want_ack gets an implicit ack when a neighbour repeats it
//  - a DM gets an ack from the destination
//  - FromRadio returns 0 bytes when empty; FromNum notifies when packets are waiting
//  - overlapping GATT operations fail the way Chrome fails them
//  - admin messages from the app to this node (AdminModule.cpp): set_config lora (a new
//    region restarts the node), set_channel, toggle_muted_node, get_config_request and
//    get_channel_request, which answer with an admin reply from this node
//  - a trace route to a known peer comes back with the route both ways and SNR × 4
// Fixture names and positions are made up.

import { pb, BROADCAST, PORT } from '../src/meshtastic/proto.js';
import { UUID } from '../src/meshtastic/ble.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = new TextEncoder();
const hw = (name) => pb.enumValue('HardwareModel', name);
const key = (seed) => Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 7) & 255);
const now = () => Math.floor(Date.now() / 1000);

export const ME = 0x9e2a4c11;
export const PEERS = [
  { num: 0x1a2b3c4d, long: 'Ridge Relay', short: 'RR1', hw: 'RAK4631', role: 2, hops: 0, key: true, battery: 101, ago: 40 },
  { num: 0x5e6f7081, long: 'Trail Hiker', short: 'TH2', hw: 'TBEAM', role: 0, hops: 1, key: true, battery: 64, ago: 900 },
  { num: 0x22334455, long: 'Old Firmware Node', short: 'OLD', hw: 'HELTEC_V3', role: 0, hops: 2, key: false, battery: 88, ago: 5400 },
  { num: 0x66778899, long: '<img src=x onerror=alert(1)>', short: '<b>', hw: 'TRACKER_T1000_E', role: 5, hops: 3, key: true, battery: 12, ago: 86400 * 3 },
  { num: 0x0a0b0c0d, long: 'Old Neighbour', short: 'ON', hw: 'HELTEC_V3', role: 0, hops: 0, key: true, battery: 50, ago: 86400 * 97 },
];

class FakeCharacteristic extends EventTarget {
  constructor(node, uuid) {
    super();
    this.node = node;
    this.uuid = uuid;
    this.value = null;
    this.notifying = false;
  }
  async readValue() {
    return this.node.op(() => {
      this.value = this.node.read(this.uuid);
      return this.value;
    });
  }
  async writeValueWithResponse(v) {
    const bytes = v instanceof Uint8Array ? v : new Uint8Array(v.buffer || v);
    return this.node.op(() => this.node.write(this.uuid, bytes.slice()));
  }
  async startNotifications() {
    await this.node.op(async () => {
      if (this.node.pairingDelayMs && !this.node.paired) await sleep(this.node.pairingDelayMs);
      this.node.paired = true;
      this.notifying = true;
    });
    return this;
  }
  async stopNotifications() {
    this.notifying = false;
    return this;
  }
}

export class FakeNode {
  constructor({ opDelayMs = 2, neighbourRepeats = true, pairingDelayMs = 0, firmware = '2.7.26.54e0d8d', peers = PEERS, legacy = false, channel1Name = 'Family', region = 1, rebootMs = 150 } = {}) {
    this.legacy = legacy;
    this.rebootMs = rebootMs;
    this.rebooting = false;
    this.reboots = 0;
    this.lora = { use_preset: true, modem_preset: 0, region, hop_limit: 3, tx_enabled: region > 0, tx_power: 22, config_ok_to_mqtt: true };
    this.channels = [
      { index: 0, role: 1, settings: { psk: Uint8Array.of(1), name: '', module_settings: { position_precision: 13 } } },
      { index: 1, role: 2, settings: { psk: key(5), name: channel1Name, module_settings: { position_precision: 32 } } },
      ...[2, 3, 4, 5, 6, 7].map((index) => ({ index, role: 0, settings: {} })),
    ];
    this.mutedNodes = new Set([0x22334455]);
    this.favorites = new Set([0x0a0b0c0d]); // starred in the Meshtastic app before
    this.opDelayMs = opDelayMs;
    this.neighbourRepeats = neighbourRepeats;
    this.pairingDelayMs = pairingDelayMs;
    this.firmware = firmware;
    this.peers = peers;
    this.paired = false;
    this.busy = false;
    this.overlapErrors = 0;
    this.configQueue = [];
    this.packetQueue = [];
    this.session = 'nothing'; // nothing | config | packets
    this.fromNum = 0;
    this.frameId = 0;
    this.written = []; // decoded ToRadio frames, for assertions
    this.connectCount = 0;
    this.chars = {
      [UUID.toRadio]: new FakeCharacteristic(this, UUID.toRadio),
      [UUID.fromRadio]: new FakeCharacteristic(this, UUID.fromRadio),
      [UUID.fromNum]: new FakeCharacteristic(this, UUID.fromNum),
    };
    const node = this;
    const service = {
      uuid: UUID.service,
      getCharacteristic: async (uuid) => node.op(() => {
        const c = node.chars[uuid];
        if (!c) throw new DOMException('No Characteristics matching UUID found in Service.', 'NotFoundError');
        return c;
      }),
    };
    const device = new EventTarget();
    device.id = 'fake-device-id';
    device.name = 'Meshtastic_4c11';
    device.gatt = {
      device,
      connected: false,
      async connect() {
        await sleep(5);
        if (node.rebooting) throw new DOMException('Connection attempt failed.', 'NetworkError');
        this.connected = true;
        node.connectCount++;
        return this;
      },
      disconnect() {
        if (!this.connected) return;
        this.connected = false;
        node.onDisconnect();
        setTimeout(() => device.dispatchEvent(new Event('gattserverdisconnected')), 0);
      },
      async getPrimaryService(uuid) {
        return node.op(() => {
          if (uuid !== UUID.service) throw new DOMException('No Services matching UUID found in Device.', 'NotFoundError');
          return service;
        });
      },
    };
    this.device = device;
  }

  /** Chrome rejects a GATT operation while another is running. */
  async op(fn) {
    if (!this.device.gatt.connected) throw new DOMException('GATT Server is disconnected. Cannot perform GATT operations.', 'NetworkError');
    if (this.busy) {
      this.overlapErrors++;
      throw new DOMException('GATT operation already in progress.', 'NetworkError');
    }
    this.busy = true;
    try {
      await sleep(this.opDelayMs);
      return await fn();
    } finally {
      this.busy = false;
    }
  }

  /** The link drops without either side asking (out of range, node off). */
  drop() {
    if (!this.device.gatt.connected) return;
    this.device.gatt.connected = false;
    this.onDisconnect();
    this.device.dispatchEvent(new Event('gattserverdisconnected'));
  }

  onDisconnect() {
    // PhoneAPI::close(): the API session ends; packets waiting for the phone stay queued.
    this.session = 'nothing';
    this.configQueue = [];
    this.chars[UUID.fromNum].notifying = false;
  }

  read(uuid) {
    if (uuid !== UUID.fromRadio) return new DataView(new Uint32Array([this.fromNum]).buffer);
    let frame;
    if (this.session === 'config') {
      frame = this.configQueue.shift();
      if (!this.configQueue.length) this.session = 'packets';
    } else if (this.session === 'packets') {
      frame = this.packetQueue.shift();
    }
    if (!frame) return new DataView(new ArrayBuffer(0));
    const bytes = pb.encode('FromRadio', { id: ++this.frameId, ...frame });
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  write(uuid, bytes) {
    if (uuid !== UUID.toRadio) return;
    let tr;
    try {
      tr = pb.decode('ToRadio', bytes);
    } catch {
      return; // "Error: ignore malformed toradio"
    }
    // nanopb refuses a Data.payload over max_size 233, so the whole ToRadio fails to decode.
    if ((tr.packet?.decoded?.payload?.length ?? 0) > 233) return;
    this.written.push(tr);
    if (tr.want_config_id !== undefined) this.sendConfig(tr.want_config_id);
    else if (tr.packet) this.onAppPacket(tr.packet);
    else if (tr.disconnect) this.session = 'nothing';
  }

  notify() {
    const c = this.chars[UUID.fromNum];
    if (!c.notifying || !this.device.gatt.connected) return;
    this.fromNum++;
    c.value = new DataView(new Uint32Array([this.fromNum]).buffer);
    setTimeout(() => c.dispatchEvent(new Event('characteristicvaluechanged')), 0);
  }

  queuePacket(frame) {
    this.packetQueue.push(frame);
    if (this.session === 'packets') this.notify();
  }

  ownUser() {
    return { id: '!9e2a4c11', long_name: 'Test Tracker', short_name: 'TT01', hw_model: hw('TRACKER_T1000_E'), role: 5, public_key: key(1) };
  }

  sendConfig(nonce) {
    const settingsOnly = !this.legacy && nonce === 69420;
    const nodesOnly = !this.legacy && nonce === 69421;
    const q = [];
    const own = { node_info: { num: ME, user: this.ownUser(), last_heard: now(), device_metrics: { battery_level: 87, voltage: 4.02, channel_utilization: 4.2, air_util_tx: 0.3, uptime_seconds: 11520 } } };
    if (nodesOnly) {
      q.push(own);
    } else {
      q.push({ my_info: { my_node_num: ME, reboot_count: 7, min_app_version: 30200, device_id: key(9).slice(0, 16), pio_env: 'tracker-t1000-e', nodedb_count: this.peers.length + 1 } });
      q.push(own);
      q.push({ metadata: { firmware_version: this.firmware, device_state_version: 24, canShutdown: true, hasBluetooth: true, role: 5, position_flags: 811, hw_model: hw('TRACKER_T1000_E'), hasPKC: true } });
      for (const channel of this.channels) q.push({ channel });
      q.push({ config: { device: { role: 5, node_info_broadcast_secs: 10800 } } });
      q.push({ config: { position: { position_broadcast_secs: 900, position_broadcast_smart_enabled: true, gps_mode: 1 } } });
      q.push({ config: { power: {} } });
      q.push({ config: { network: {} } });
      q.push({ config: { display: { screen_on_secs: 60 } } });
      q.push({ config: { lora: { ...this.lora } } });
      q.push({ config: { bluetooth: { enabled: true, mode: 1, fixed_pin: 123456 } } });
      q.push({ config: { security: { public_key: key(1), private_key: key(2), serial_enabled: true } } });
      q.push({ moduleConfig: { mqtt: { address: 'mqtt.meshtastic.org', username: 'meshdev', password: 'large4cats' } } });
      q.push({ moduleConfig: { telemetry: { device_update_interval: 1800 } } });
      q.push({ moduleConfig: { range_test: {} } });
    }
    if (!settingsOnly) {
      for (const p of this.peers) {
        q.push({
          node_info: {
            num: p.num,
            user: { id: `!${p.num.toString(16).padStart(8, '0')}`, long_name: p.long, short_name: p.short, hw_model: hw(p.hw), role: p.role, ...(p.key ? { public_key: key(p.num & 255) } : {}) },
            position: { latitude_i: 440800000 + (p.num & 0xffff) * 10, longitude_i: -1035000000 - (p.num & 0xfff) * 10, altitude: 1650, time: now() - p.ago },
            snr: 6.25, last_heard: now() - p.ago,
            device_metrics: { battery_level: p.battery, voltage: 3.9 },
            hops_away: p.hops,
            ...(this.mutedNodes.has(p.num) ? { is_muted: true } : {}),
            ...(this.favorites.has(p.num) ? { is_favorite: true } : {}),
          },
        });
      }
    }
    if (!nodesOnly) q.push({ fileInfo: { file_name: 'nodes.proto', size_bytes: 8026 } });
    q.push({ config_complete_id: nonce });
    this.configQueue = q;
    this.session = 'config';
  }

  /** A position broadcast from a peer, as it arrives over the air. */
  sendPosition(from, { lat, lon, bits = 32, hopsUsed = 0, viaMqtt = false } = {}) {
    const id = (Math.random() * 0xffffffff) >>> 0;
    this.queuePacket({
      packet: {
        from, to: BROADCAST, channel: 0, id, rx_time: now(), rx_snr: 5.5, rx_rssi: -90, hop_start: 3, hop_limit: 3 - hopsUsed,
        ...(viaMqtt ? { via_mqtt: true } : {}),
        decoded: { portnum: PORT.POSITION, payload: pb.encode('Position', { latitude_i: Math.round(lat * 1e7), longitude_i: Math.round(lon * 1e7), time: now(), precision_bits: bits }) },
      },
    });
    return id;
  }

  /** Packets that reached the node hours ago, while no app was connected (like a real node's queue). */
  holdOldPackets(agoSeconds = 3 * 3600) {
    const t = now() - agoSeconds;
    this.packetQueue.push({
      packet: {
        from: PEERS[0].num, to: BROADCAST, channel: 0, id: 0x0dd0dd01, rx_time: t, rx_snr: -20, rx_rssi: -120, hop_limit: 0, hop_start: 4,
        decoded: { portnum: PORT.NODEINFO, payload: pb.encode('User', { id: '!1a2b3c4d', long_name: 'Ridge Relay', short_name: 'RR1', hw_model: hw('RAK4631'), role: 2, public_key: key(PEERS[0].num & 255) }) },
      },
    });
    this.packetQueue.push({
      packet: {
        from: PEERS[1].num, to: BROADCAST, channel: 0, id: 0x0dd0dd02, rx_time: t, rx_snr: -12, rx_rssi: -115, hop_limit: 1, hop_start: 3,
        decoded: { portnum: PORT.TEXT, payload: enc.encode('Sent while nobody was connected') },
      },
    });
  }

  routing(from, requestId, error, channel = 0) {
    const peer = this.peers.find((x) => x.num === from);
    // A receipt from another node travelled over the mesh, so it has hops and signal.
    const travel = peer ? { hop_start: 3, hop_limit: 3 - Math.max(peer.hops, 0), relay_node: peer.hops > 0 ? PEERS[0].num & 0xff : from & 0xff, rx_snr: -8, rx_rssi: -112 } : {};
    return {
      packet: {
        from, to: ME, channel, id: (Math.random() * 0xffffffff) >>> 0, rx_time: now(), priority: 120, ...travel,
        decoded: { portnum: PORT.ROUTING, payload: pb.encode('Routing', { error_reason: error }), request_id: requestId },
      },
    };
  }

  /** The node restarts (to apply a new region): the link drops and it can't be reached for a moment. */
  reboot() {
    this.reboots++;
    this.rebooting = true;
    setTimeout(() => {
      this.drop();
      setTimeout(() => { this.rebooting = false; }, this.rebootMs);
    }, 30);
  }

  onAdmin(p) {
    const a = pb.decode('AdminMessage', p.decoded.payload);
    const reply = (msg) => this.queuePacket({
      packet: {
        from: ME, to: ME, channel: 0, id: (Math.random() * 0xffffffff) >>> 0, rx_time: now(),
        decoded: { portnum: PORT.ADMIN, payload: pb.encode('AdminMessage', msg), request_id: p.id >>> 0 },
      },
    });
    if (a.set_config?.lora) {
      const regionChanged = (a.set_config.lora.region ?? 0) !== (this.lora.region ?? 0);
      const wasUnset = !(this.lora.region > 0);
      this.lora = { ...a.set_config.lora };
      if (wasUnset && this.lora.region > 0) this.lora.tx_enabled = true;
      if (regionChanged) this.reboot();
    } else if (a.set_channel) {
      this.channels[a.set_channel.index ?? 0] = a.set_channel;
    } else if (a.set_favorite_node !== undefined) {
      this.favorites.add(a.set_favorite_node >>> 0);
    } else if (a.remove_favorite_node !== undefined) {
      this.favorites.delete(a.remove_favorite_node >>> 0);
    } else if (a.toggle_muted_node !== undefined) {
      const num = a.toggle_muted_node >>> 0;
      if (this.mutedNodes.has(num)) this.mutedNodes.delete(num);
      else this.mutedNodes.add(num);
    } else if (a.get_config_request !== undefined && p.decoded.want_response) {
      if (a.get_config_request === 5) reply({ get_config_response: { lora: { ...this.lora } } });
    } else if (a.get_channel_request !== undefined && p.decoded.want_response) {
      reply({ get_channel_response: this.channels[a.get_channel_request - 1] });
    }
  }

  onTraceRoute(p) {
    const id = p.id >>> 0;
    const to = (p.to ?? 0) >>> 0;
    const peer = this.peers.find((x) => x.num === to);
    if (!peer) {
      setTimeout(() => this.queuePacket(this.routing(ME, id, pb.enumValue('Routing.Error', 'MAX_RETRANSMIT'))), 40);
      return;
    }
    const relays = peer.hops > 0 ? [PEERS[0].num, ...PEERS.slice(1, peer.hops).map((x) => x.num)].slice(0, peer.hops) : [];
    const rd = {
      route: relays, snr_towards: [...relays.map((_, i) => -24 - i * 14), -17],
      route_back: [...relays].reverse(), snr_back: [-20, ...relays.map((_, i) => -31 - i * 4)],
    };
    setTimeout(() => this.queuePacket({
      packet: {
        from: to, to: ME, channel: p.channel ?? 0, id: (Math.random() * 0xffffffff) >>> 0, rx_time: now(), rx_snr: -7.75, rx_rssi: -110,
        hop_start: 3, hop_limit: 3 - peer.hops,
        decoded: { portnum: PORT.TRACEROUTE, payload: pb.encode('RouteDiscovery', rd), request_id: id },
      },
    }), 50);
  }

  onAppPacket(p) {
    const id = p.id >>> 0;
    const to = (p.to ?? 0) >>> 0;
    if (p.decoded?.portnum === PORT.ADMIN && to === ME) {
      this.onAdmin(p);
      return;
    }
    if (p.decoded?.portnum === PORT.TRACEROUTE) {
      this.queuePacket({ queueStatus: { res: 0, free: 15, maxlen: 16, mesh_packet_id: id } });
      this.onTraceRoute(p);
      return;
    }
    const peer = this.peers.find((x) => x.num === to);
    const pkc = to !== BROADCAST && (p.channel ?? 0) === 0 && !!peer?.key;
    // The firmware always sets the bitfield on packets it originates, then checks the size.
    const size = pb.encode('Data', { ...p.decoded, bitfield: 0 }).length;
    const tooLarge = size + 16 > 255 || (pkc && size + 16 + 12 > 255);
    const TOO_LARGE = pb.enumValue('Routing.Error', 'TOO_LARGE');
    const MAX_RETRANSMIT = pb.enumValue('Routing.Error', 'MAX_RETRANSMIT');
    if (tooLarge) {
      this.queuePacket(this.routing(ME, id, TOO_LARGE, p.channel ?? 0));
      this.queuePacket({ queueStatus: { res: TOO_LARGE, free: 15, maxlen: 16, mesh_packet_id: id } });
      return;
    }
    this.queuePacket({ queueStatus: { res: 0, free: 15, maxlen: 16, mesh_packet_id: id } });
    if (to === BROADCAST) {
      setTimeout(() => this.queuePacket(this.routing(ME, id, this.neighbourRepeats ? 0 : MAX_RETRANSMIT, p.channel ?? 0)), 30);
    } else if (peer) {
      setTimeout(() => this.queuePacket(this.routing(ME, id, 0, p.channel ?? 0)), 20);
      setTimeout(() => this.queuePacket(this.routing(peer.num, id, 0, p.channel ?? 0)), 60);
    } else {
      setTimeout(() => this.queuePacket(this.routing(ME, id, MAX_RETRANSMIT, p.channel ?? 0)), 60);
    }
  }

  /** A text from one of the peers, as the node would hand it to the app. Returns its id. */
  receiveText(fromNum, text, { channel = 0, toMe = false, hopsUsed = 1, replyId = 0, emoji = false, viaMqtt = false } = {}) {
    const id = (Math.random() * 0xffffffff) >>> 0;
    const decoded = { portnum: PORT.TEXT, payload: enc.encode(text) };
    if (replyId) decoded.reply_id = replyId;
    if (emoji) decoded.emoji = 1;
    this.queuePacket({
      packet: {
        from: fromNum, to: toMe ? ME : BROADCAST, channel, id, rx_time: now(),
        rx_snr: 5.75, rx_rssi: -97, hop_limit: 3 - hopsUsed, hop_start: 3, pki_encrypted: toMe,
        relay_node: hopsUsed > 0 ? PEERS[0].num & 0xff : fromNum & 0xff,
        transport_mechanism: viaMqtt ? 5 : 1, via_mqtt: viaMqtt,
        decoded,
      },
    });
    return id;
  }

  receivePosition(fromNum) {
    this.queuePacket({
      packet: {
        from: fromNum, to: BROADCAST, channel: 0, id: (Math.random() * 0xffffffff) >>> 0, rx_time: now(), rx_snr: 4.5, rx_rssi: -101,
        hop_limit: 2, hop_start: 3,
        decoded: { portnum: PORT.POSITION, payload: pb.encode('Position', { latitude_i: 440812345, longitude_i: -1035123456, altitude: 1702, time: now(), precision_bits: 13 }) },
      },
    });
  }

  /** A frame using a FromRadio field number this build doesn't know (newer firmware). */
  receiveFromFuture() {
    this.queuePacket({ __raw: true });
  }
}

// Frames marked __raw are encoded by hand with an unknown field number 99.
const originalRead = FakeNode.prototype.read;
FakeNode.prototype.read = function read(uuid) {
  if (uuid === UUID.fromRadio && this.session === 'packets' && this.packetQueue[0]?.__raw) {
    this.packetQueue.shift();
    const bytes = Uint8Array.of(0x08, 0x2a, 0x9a, 0x06, 0x02, 0x01, 0x02); // id 42, field 99 = [1, 2]
    return new DataView(bytes.buffer);
  }
  return originalRead.call(this, uuid);
};

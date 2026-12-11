// SPDX-License-Identifier: GPL-3.0-only
//
// Meshtastic adapter: the only code that knows the Meshtastic client API.
//
// Setup happens in two steps, as the official apps do (firmware PhoneAPI.cpp):
//   1. want_config_id 69420: the node's settings, channels and config, without the node list
//   2. want_config_id 69421: the node list
// Each step ends when config_complete_id comes back with the same number. The app is
// usable after step 1; step 2 runs in the background. Firmware that predates the special
// numbers sends everything in step 1, and step 2 is then skipped.
// Each FromRadio read costs about 98 ms on Chrome for Android (two Bluetooth connection
// intervals), so on a node that knows 80 others this cuts the wait from ~13 s to ~4 s.

import { NetworkAdapter } from '../core/adapter.js';
import {
  pb, CONSTANTS, BROADCAST, PORT, PAYLOAD_TYPE, TEXT_PORTS, nodeId, packetId, presetName, label,
  pskKind, precisionText, parseVersion, airtimeMs,
} from './proto.js';
import { TESTED_FIRMWARE, hardwareName } from './text.js';
import { utf8, utf8Decode, duration, ago, sleep } from '../lib/util.js';

// One LoRa packet holds 255 bytes, and the firmware's header takes 16 (Router.cpp,
// perhapsEncode). Direct messages sent with public-key encryption carry 12 bytes more.
// A text message adds 7 bytes inside the encrypted part: portnum (2), payload tag and
// 2-byte length (3) and the bitfield the firmware always sets (2).
const LORA_MAX = 255;
const HEADER = 16;
const PKC_OVERHEAD = 12;
const TEXT_OVERHEAD = 7;
const REPLY_ID = 5; // Data.reply_id: tag and a fixed 4-byte id
const ONLINE_SECONDS = 2 * 3600; // Meshtastic counts a node as online if heard in 2 hours
const LATE_SECONDS = 120; // a packet the node held this long before handing it over is "late"

// Firmware PhoneAPI.h: SPECIAL_NONCE_ONLY_CONFIG and SPECIAL_NONCE_ONLY_NODES.
export const NONCE_SETTINGS = 69420;
export const NONCE_NODES = 69421;

const DEFAULTS = {
  configTimeoutMs: 45000,
  nodesTimeoutMs: 120000,
  queueTimeoutMs: 20000,
  adminTimeoutMs: 8000,
  traceTimeoutMs: 60000,
  reconnectDelays: [1, 2, 5, 10, 20, 30, 60, 60, 60, 60],
};
const HOP_MAX = 7; // firmware MeshTypes.h
const LORA_CONFIG = 5; // AdminMessage.ConfigType.LORA_CONFIG
const SNR_UNKNOWN = -128; // RouteDiscovery: INT8_MIN marks a hop whose SNR wasn't measured

const RANK = { sending: 0, queued: 1, relayed: 2, delivered: 3 };
const STAMP = { queued: 'queuedAt', relayed: 'relayedAt', delivered: 'deliveredAt', failed: 'failedAt', noreply: 'noreplyAt' };
const MAX_MESSAGES = 2000; // kept in memory per session; storage comes in a later version
// checking: asking the Android radio service whether it holds the link already (a moment).
// syncing: it does, so the app is connected and only reads the radio's settings again, quietly.
const BUSY = new Set(['picking', 'checking', 'connecting', 'configuring', 'syncing', 'reconnecting']);

export class MeshtasticAdapter extends NetworkAdapter {
  #configWait = null;
  #reconnectTimer = null;
  #closing = false;
  #adminWaits = [];
  #traceWaits = new Map();

  constructor({ transport, log, options = {} }) {
    super();
    this.t = transport;
    this.log = log;
    this.opts = { ...DEFAULTS, ...options };
    this.capabilities = {
      network: 'meshtastic', maxChannels: 8, textBytes: CONSTANTS.DATA_PAYLOAD_LEN,
      traceroute: true, positionPrecision: true, ackForDirect: true,
    };
    this.autoReconnect = true;
    this.device = null;
    this.reconnectAttempt = 0;
    this.messages = [];
    this.outbox = new Map();
    this.traces = new Map(); // node number → latest trace route result
    this.nodesLoading = false;
    this.nodesDoneAt = 0;
    this.settingsLoading = false; // step 1 is running: the radio's settings are half loaded
    this.stepItems = 0;
    this.stats = {
      framesIn: 0, bytesIn: 0, framesOut: 0, bytesOut: 0, drops: 0, reconnects: 0,
      configMs: null, configItems: 0, nodesMs: null, nodesItems: 0, connectedAt: null, lastFrameAt: null,
    };
    this.#resetRadio();
    // A frame is bytes, or { bytes, t, replay } from a transport that saves packets (the
    // Android radio service): t is when it arrived, replay that it waited while the app was closed.
    transport.on('frame', (f) => (f instanceof Uint8Array ? this.#onFrame(f) : this.#onFrame(f.bytes, f)));
    transport.on('lost', (info) => this.#onLost(info));
    transport.on('back', () => this.#onBack());
    transport.on('closed', () => this.log.info('event', 'Bluetooth link closed'));
    transport.on('error', (e) => this.#onTransportError(e));
  }

  #resetRadio() {
    this.radio = { myNodeNum: null, myInfo: null, metadata: null, config: {}, moduleConfig: {}, channels: [], nodes: new Map() };
  }

  // ---- connection ----------------------------------------------------------------------

  /** Pick a node in Chrome's list, then connect. Call from a tap. */
  async connect({ any = false } = {}) {
    if (BUSY.has(this.state)) return;
    this.#cancelReconnect();
    this.setState('picking');
    let device;
    try {
      device = await this.t.pick({ any });
    } catch (e) {
      if (e.name === 'NotFoundError') {
        this.log.info('event', 'No node was picked');
        this.setState(this.device ? 'disconnected' : 'idle');
      } else {
        this.log.error('event', `Bluetooth picker failed: ${e.message}`, { name: e.name });
        this.setState('error', explain(e));
      }
      return;
    }
    if (this.device && this.device !== device) {
      this.#resetRadio();
      this.messages = [];
      this.outbox.clear();
    }
    this.device = device;
    this.log.info('event', `Picked "${device.name || 'unnamed device'}"`);
    await this.#open(false);
  }

  /** Connect again to the node picked before, without the picker. */
  async reconnect() {
    if (!this.device) return this.connect();
    if (BUSY.has(this.state)) return;
    this.#cancelReconnect();
    this.reconnectAttempt = 0;
    await this.#open(false);
  }

  async disconnect() {
    this.#cancelReconnect();
    this.#closing = true;
    this.#configWait?.reject(new Error('Disconnected'));
    try {
      if (this.t.connected) await Promise.race([this.#send({ disconnect: true }, 'disconnect'), sleep(1500)]);
    } catch {
      /* closing anyway */
    }
    await this.t.close().catch(() => {});
    this.#closing = false;
    this.setState('disconnected');
  }

  async #open(isReconnect) {
    // The Android radio service keeps the link while the app is closed. If it holds it now, the
    // app is connected at once and only reads the radio's settings again, without "Connecting".
    let up = false;
    if (this.t.linkedTo) {
      this.setState('checking');
      up = await within(this.t.linkedTo(this.device).catch(() => false), 2000, false);
    }
    const connecting = isReconnect ? 'reconnecting' : 'connecting';
    this.setState(up ? 'syncing' : connecting);
    try {
      // The link may drop in the moment between: then it is a real connect after all.
      const wasUp = (await this.t.open(this.device, { onConnecting: () => this.state === 'syncing' && this.setState(connecting) })) === true;
      const next = wasUp ? 'syncing' : 'configuring';
      if (this.state !== next) this.setState(next);
      const othersSent = await this.#loadSettings();
      this.reconnectAttempt = 0;
      this.stats.connectedAt = Date.now();
      this.setState('ready');
      this.emit('device', this.summary());
      this.emit('nodes');
      if (!othersSent) this.#loadNodes();
      else this.emit('nodelist');
      this.#replay();
    } catch (e) {
      this.log.error('event', `Could not connect: ${e.message}`, { name: e.name });
      if (this.t.autoReconnects) {
        // The radio service keeps the link and reconnects by itself: don't close it.
        if (this.t.connected) this.#scheduleReconnect(); // linked, but setup failed: ask again
        else if (e.keepsTrying !== false) this.setState('waiting', explain(e));
        else this.setState('error', explain(e));
        return;
      }
      this.#closing = true;
      await this.t.close().catch(() => {});
      this.#closing = false;
      if (isReconnect && this.autoReconnect) this.#scheduleReconnect();
      else this.setState('error', explain(e));
    }
  }

  /** Take in what the radio service saved while the app was closed (after setup, so names are known). */
  async #replay() {
    if (!this.t.replay) return;
    try {
      const n = await this.t.replay();
      if (n) this.log.info('event', `${n} saved item${n === 1 ? '' : 's'} taken in from the radio service`);
    } catch (e) {
      this.log.warn('event', `Saved packets weren't read: ${e.message}`);
    }
  }

  /** The radio service got the link back by itself: set up again. */
  #onBack() {
    if (!this.device || BUSY.has(this.state) || this.state === 'ready' || this.state === 'disconnected') return;
    this.log.info('event', 'The radio service reconnected');
    this.#cancelReconnect();
    this.#open(true);
  }

  /** One setup step: send want_config_id and wait for config_complete_id with the same number. */
  async #configStep(nonce, timeoutMs) {
    this.nonce = nonce;
    this.stepItems = 0;
    this.othersInStep = 0;
    const done = new Promise((resolve, reject) => {
      this.#configWait = { resolve, reject };
    });
    done.catch(() => {});
    const timer = setTimeout(() => {
      const e = new Error(nonce === NONCE_NODES ? 'The node did not finish sending its node list' : 'The node did not finish sending its settings');
      e.name = 'TimeoutError';
      this.#configWait?.reject(e);
    }, timeoutMs);
    try {
      await this.#send({ want_config_id: nonce }, `want_config_id ${nonce} (${nonce === NONCE_SETTINGS ? 'settings' : nonce === NONCE_NODES ? 'node list' : 'everything'})`);
      await done;
    } finally {
      clearTimeout(timer);
      this.#configWait = null;
    }
  }

  /** Step 1. Returns true when the node also sent its node list (older firmware). */
  async #loadSettings() {
    const started = Date.now();
    this.settingsLoading = true;
    try {
      await this.#configStep(NONCE_SETTINGS, this.opts.configTimeoutMs);
    } finally {
      this.settingsLoading = false;
    }
    this.stats.configMs = Date.now() - started;
    this.stats.configItems = this.stepItems;
    const othersSent = this.othersInStep > 0;
    this.log.info('event', `Settings received: ${this.stepItems} items in ${(this.stats.configMs / 1000).toFixed(1)} s${othersSent ? ', node list included (this firmware sends it all at once)' : ''}`);
    this.#checkFirmware();
    return othersSent;
  }

  /** Step 2, in the background while the app is already usable. */
  async #loadNodes() {
    this.nodesLoading = true;
    this.emit('progress', 0);
    const started = Date.now();
    try {
      await this.#configStep(NONCE_NODES, this.opts.nodesTimeoutMs);
      this.stats.nodesMs = Date.now() - started;
      this.stats.nodesItems = this.stepItems;
      this.log.info('event', `Node list received: ${this.othersInStep} other nodes in ${(this.stats.nodesMs / 1000).toFixed(1)} s`);
    } catch (e) {
      this.log.warn('event', `Node list did not finish: ${e.message}`);
    } finally {
      this.nodesLoading = false;
      this.nodesDoneAt = Date.now();
      this.emit('nodes');
      this.emit('device', this.summary());
      this.emit('nodelist');
    }
  }

  #scheduleReconnect() {
    const delays = this.opts.reconnectDelays;
    if (this.reconnectAttempt >= delays.length) {
      this.setState('disconnected', 'Stopped trying to reconnect. Tap Reconnect.');
      return;
    }
    const s = delays[this.reconnectAttempt++];
    this.setState('waiting', `Reconnecting in ${s} s (try ${this.reconnectAttempt} of ${delays.length})`);
    this.log.info('event', `Reconnect try ${this.reconnectAttempt} in ${s} s`);
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      this.stats.reconnects++;
      this.#open(true);
    }, s * 1000);
  }

  #cancelReconnect() {
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
  }

  #onLost(info) {
    if (this.#closing) return;
    const wasReady = this.state === 'ready';
    this.stats.drops++;
    const after = wasReady && this.stats.connectedAt ? ` after ${duration(Date.now() - this.stats.connectedAt)}` : '';
    this.log.warn('event', `Bluetooth link dropped${after}`);
    // A setup step in progress fails; during connect, #open handles the retry.
    this.#configWait?.reject(new Error('Bluetooth link dropped during setup'));
    this.#failAdminWaits('The Bluetooth link dropped');
    if (this.t.autoReconnects) {
      // The radio service reconnects by itself and says so with 'back'.
      if (wasReady || this.state === 'waiting' || this.state === 'error') {
        this.#cancelReconnect();
        if (info?.keepsTrying === false) this.setState('error', info.detail || "Couldn't connect to the radio.");
        else this.setState('waiting', info?.detail || 'Out of range or turned off. Reconnects by itself.');
      }
      return;
    }
    if (!wasReady) return;
    if (this.autoReconnect) this.#scheduleReconnect();
    else this.setState('disconnected', 'The Bluetooth link dropped.');
  }

  #onTransportError(e) {
    this.log.warn('event', `Bluetooth error: ${e.message}`, { name: e.name });
    if (e.name !== 'TimeoutError' || this.state !== 'ready') return;
    // A stuck GATT operation blocks every later one, so start the link over.
    this.log.warn('event', 'The node stopped answering; restarting the link');
    this.#closing = true;
    this.#configWait?.reject(e);
    this.t.close().catch(() => {}).finally(() => {
      this.#closing = false;
      this.stats.drops++;
      if (this.autoReconnect) this.#scheduleReconnect();
      else this.setState('disconnected', 'The node stopped answering.');
    });
  }

  async #send(toRadio, summary, logData = toRadio) {
    const bytes = pb.encode('ToRadio', toRadio);
    this.stats.framesOut++;
    this.stats.bytesOut += bytes.length;
    this.log.info('tx', `${summary} (${bytes.length} B frame)`, logData, bytes);
    await this.t.write(bytes);
  }

  #checkFirmware() {
    const v = parseVersion(this.radio.metadata?.firmware_version);
    if (!v) {
      this.log.warn('event', 'The node did not report its firmware version');
      return;
    }
    const short = v.join('.');
    if (TESTED_FIRMWARE.includes(short)) this.log.info('event', `Firmware ${short} is on this build's tested list`);
    else this.log.info('event', `Firmware ${short} has not been tested with this build yet`);
    if (v[0] < 2 || (v[0] === 2 && v[1] < 5)) this.log.warn('event', `Firmware ${short} is older than 2.5; some features may be missing`);
  }

  // ---- incoming frames ------------------------------------------------------------------

  #onFrame(bytes, info) {
    this.stats.framesIn++;
    this.stats.bytesIn += bytes.length;
    this.stats.lastFrameAt = Date.now();
    let fr;
    try {
      fr = pb.decode('FromRadio', bytes);
    } catch (e) {
      this.log.add('warn', 'rx', `A ${bytes.length}-byte frame did not decode: ${e.message}`, undefined, bytes, true);
      return;
    }
    const kind = Object.keys(fr).find((k) => k !== 'id');
    if (this.#configWait) {
      this.stepItems++;
      this.emit('progress', this.stepItems);
    }
    switch (kind) {
      case 'packet': this.#onPacket(fr.packet, bytes, info); break;
      case 'my_info': this.#onMyInfo(fr.my_info); break;
      case 'node_info': this.#onNodeInfo(fr.node_info); break;
      case 'config': this.#onConfig(fr.config); break;
      case 'moduleConfig': this.#onModuleConfig(fr.moduleConfig); break;
      case 'channel': this.#onChannel(fr.channel); break;
      case 'queueStatus': this.#onQueueStatus(fr.queueStatus); break;
      case 'metadata': this.#onMetadata(fr.metadata); break;
      case 'config_complete_id': this.#onConfigComplete(fr.config_complete_id); break;
      case 'rebooted': this.log.warn('rx', 'The node says it restarted'); break;
      case 'log_record': {
        const lr = fr.log_record;
        this.log.debug('rx', `Node log (${pb.enumName('LogRecord.Level', lr.level)}): ${(lr.message || '').slice(0, 300)}`);
        break;
      }
      case 'clientNotification': {
        const cn = fr.clientNotification;
        this.log.warn('rx', `Node notice: ${cn.message || '(no text)'}`, cn);
        this.emit('notice', cn.message || '');
        break;
      }
      case 'fileInfo': this.log.debug('rx', `File on node: ${fr.fileInfo.file_name || '?'} (${fr.fileInfo.size_bytes ?? 0} B)`); break;
      case undefined:
        this.log.add('info', 'rx', `Frame with a field this build doesn't know (newer firmware?)`, fr, bytes, true);
        break;
      default:
        this.log.debug('rx', `${kind} (not used yet)`, fr[kind]);
    }
  }

  #onConfigComplete(id) {
    if (this.#configWait && id === this.nonce) {
      this.log.info('rx', `config_complete_id ${id}: step finished`);
      this.#configWait.resolve();
    } else {
      this.log.debug('rx', `config_complete_id ${id} (not the current request)`);
    }
  }

  #onMyInfo(m) {
    this.radio.myInfo = m;
    this.radio.myNodeNum = (m.my_node_num ?? 0) >>> 0;
    const build = m.pio_env ? `, build ${m.pio_env}` : '';
    const count = m.nodedb_count ? `, ${m.nodedb_count} nodes in its list` : '';
    this.log.info('rx', `my_info: this node is ${nodeId(this.radio.myNodeNum)}, ${m.reboot_count ?? 0} restarts${build}${count}`, m);
  }

  #onMetadata(md) {
    this.radio.metadata = md;
    const pkc = md.hasPKC ? ', public-key encryption' : '';
    this.log.info('rx', `metadata: firmware ${md.firmware_version || '?'}, hardware ${pb.enumName('HardwareModel', md.hw_model)}, role ${pb.enumName('Config.DeviceConfig.Role', md.role)}${pkc}`, md);
  }

  #onNodeInfo(ni) {
    const num = (ni.num ?? 0) >>> 0;
    const n = this.#node(num);
    // A packet handed over earlier may already have newer details than the stored list.
    const newer = n.last_heard && ni.last_heard && n.last_heard > ni.last_heard;
    if (newer) {
      const { last_heard: _l, snr: _s, hops_away: _h, ...rest } = ni;
      Object.assign(n, rest, { num });
    } else {
      Object.assign(n, ni, { num });
    }
    if (num !== this.radio.myNodeNum && this.#configWait) this.othersInStep++;
    const name = ni.user?.long_name ? ` "${ni.user.long_name}"` : ' (no name yet)';
    const hops = ni.hops_away !== undefined ? `, ${ni.hops_away} hops` : '';
    const heard = ni.last_heard ? `, heard ${ago(ni.last_heard)}` : '';
    this.log.debug('rx', `node_info ${nodeId(num)}${name}${hops}${heard}`, ni);
    if (this.state === 'ready') this.emit('nodes');
  }

  #onConfig(c) {
    const section = Object.keys(c)[0];
    if (!section) return;
    const v = c[section];
    this.radio.config[section] = v;
    let s = `config.${section}`;
    if (section === 'lora') {
      const preset = v.use_preset === false ? 'custom radio settings' : `preset ${presetName(v.modem_preset)}`;
      s += `: region ${pb.enumName('Config.LoRaConfig.RegionCode', v.region)}, ${preset}, hop limit ${v.hop_limit ?? 0}, transmit ${v.tx_enabled ? 'on' : 'off'}`;
    } else if (section === 'device') {
      s += `: role ${pb.enumName('Config.DeviceConfig.Role', v.role)}`;
    } else if (section === 'bluetooth') {
      s += `: ${v.enabled ? 'on' : 'off'}, pairing ${pb.enumName('Config.BluetoothConfig.PairingMode', v.mode)}`;
    } else if (section === 'position') {
      s += `: broadcast every ${v.position_broadcast_secs || 'default'} s, smart ${v.position_broadcast_smart_enabled ? 'on' : 'off'}, GPS ${pb.enumName('Config.PositionConfig.GpsMode', v.gps_mode)}`;
    } else if (section === 'security') {
      s += `: ${v.public_key?.length === 32 ? 'has a public key' : 'no public key'}`;
    }
    this.log.debug('rx', s, c);
  }

  #onModuleConfig(mc) {
    const section = Object.keys(mc)[0];
    if (!section) return;
    this.radio.moduleConfig[section] = mc[section];
    this.log.debug('rx', `module config: ${section}`, mc);
  }

  #onChannel(ch) {
    const i = ch.index ?? 0;
    this.radio.channels[i] = ch;
    if ((ch.role ?? 0) === 0) {
      this.log.debug('rx', `channel ${i}: not in use`, ch);
      return;
    }
    const s = ch.settings || {};
    this.log.debug('rx', `channel ${i}: ${pb.enumName('Channel.Role', ch.role)} "${this.channelName(i)}", ${pskKind(s.psk)}, position ${precisionText(s.module_settings?.position_precision)}`, ch);
  }

  #onQueueStatus(q) {
    const id = (q.mesh_packet_id ?? 0) >>> 0;
    const res = q.res ?? 0;
    const o = this.outbox.get(id);
    const code = res > 0 && res < 32 ? pb.enumName('Routing.Error', res) : `code ${res}`;
    this.log.debug('rx', `Queue status for ${packetId(id)}: ${res === 0 ? 'accepted' : `refused, ${code}`}, ${q.free ?? 0} of ${q.maxlen ?? 0} slots free`, q);
    if (!o) return;
    if (res === 0) this.#delivery(o, 'queued');
    else this.#delivery(o, 'failed', code);
  }

  #onPacket(p, raw, info) {
    const from = (p.from ?? 0) >>> 0;
    const to = (p.to ?? 0) >>> 0;
    const ch = p.channel ?? 0;
    const hops = p.hop_start ? p.hop_start - (p.hop_limit ?? 0) : undefined;
    // When the phone got it: now, or when the radio service saved it while the app was closed.
    const gotAt = info?.t ?? Date.now();
    const now = Math.floor(gotAt / 1000);
    const held = p.rx_time && now - p.rx_time > LATE_SECONDS ? now - p.rx_time : 0;
    // For a packet the node couldn't decrypt, "channel" is a hash of the channel, not an index.
    const parts = [`from ${this.nameOf(from)}`, `to ${to === BROADCAST ? 'everyone' : this.nameOf(to)}`, p.decoded ? `channel ${ch}` : `channel hash ${ch}`];
    if (hops !== undefined) parts.push(`${hops} hop${hops === 1 ? '' : 's'}`);
    if (p.rx_snr) parts.push(`SNR ${p.rx_snr.toFixed(1)} dB`);
    if (p.rx_rssi) parts.push(`RSSI ${p.rx_rssi} dBm`);
    if (p.via_mqtt) parts.push('via MQTT');
    if (held) parts.push(`held on the node for ${duration(held * 1000)}`);
    if (info?.replay) parts.push(`saved by the radio service ${savedAtText(gotAt)}`);
    const meta = parts.join(', ');
    const fresh = from === this.radio.myNodeNum ? true : this.#heard(from, p, hops, held, info);

    if (!p.decoded) {
      this.log.info('rx', `Encrypted packet ${meta} (no key for it here)`, logPacket(p), raw);
      this.emit('nodes');
      return;
    }
    const portNum = p.decoded.portnum ?? 0;
    const payload = p.decoded.payload ?? new Uint8Array(0);
    if (portNum === PORT.TEXT) return this.#onText(p, from, to, ch, hops, payload, meta, raw, held, gotAt, !!info?.replay);
    if (portNum === PORT.ROUTING) return this.#onRouting(p, from, payload, raw);
    if (portNum === PORT.ADMIN && from === this.radio.myNodeNum) return this.#onAdmin(p, payload, raw);
    if (portNum === PORT.TRACEROUTE && this.#traceWaits.has((p.decoded.request_id ?? 0) >>> 0)) return this.#onTrace(p, payload, meta, raw);

    const portName = pb.enumName('PortNum', portNum);
    const type = PAYLOAD_TYPE[portName];
    let body;
    if (type) {
      try {
        body = pb.decode(type, payload);
      } catch (e) {
        this.log.warn('rx', `${portName} ${meta}: payload did not decode (${e.message})`, logPacket(p), raw);
        return;
      }
    }
    // Only the newest information updates a node; older packets are logged and kept out.
    if (fresh) {
      const node = this.#node(from);
      if (portNum === PORT.POSITION && body) {
        node.position = body;
        if (from !== this.radio.myNodeNum) this.emit('position', { num: from, position: body });
      } else if (portNum === PORT.NODEINFO && body) node.user = body;
      else if (portNum === PORT.TELEMETRY && body?.device_metrics) node.device_metrics = body.device_metrics;
    }
    const extra = TEXT_PORTS.has(portName) ? `, ${payload.length} B of text` : '';
    this.log.info('rx', `${portName} ${meta}${extra}`, body ? { packet: logPacket(p), [type]: body } : logPacket(p), raw);
    this.emit('nodes');
  }

  #onText(p, from, to, ch, hops, payload, meta, raw, held, gotAt = Date.now(), replayed = false) {
    const id = (p.id ?? 0) >>> 0;
    if (this.messages.some((m) => m.dir === 'in' && m.id === id && m.from === from)) {
      this.log.debug('rx', `Duplicate text ${packetId(id)} ignored`);
      return;
    }
    const m = {
      id, dir: from === this.radio.myNodeNum ? 'out' : 'in', from, to, channel: ch,
      text: utf8Decode.decode(payload), bytes: payload.length, t: gotAt, rxTime: p.rx_time || 0,
      held, dm: to !== BROADCAST, hops, snr: p.rx_snr, rssi: p.rx_rssi, viaMqtt: !!p.via_mqtt, pkc: !!p.pki_encrypted,
      hopStart: p.hop_start || 0, hopLimit: p.hop_limit ?? 0, relay: p.relay_node || 0,
      transport: p.transport_mechanism === undefined ? '' : pb.enumName('MeshPacket.TransportMechanism', p.transport_mechanism),
      replyId: (p.decoded.reply_id ?? 0) >>> 0, emoji: !!p.decoded.emoji,
    };
    if (replayed) m.replayed = true; // saved by the radio service while the app was closed
    this.#keep(m);
    this.log.info('rx', `Text ${meta}, ${payload.length} B, id ${packetId(id)}`, logPacket(p), raw);
    this.emit('message', m);
    this.emit('nodes');
  }

  #onRouting(p, from, payload, raw) {
    let r;
    try {
      r = pb.decode('Routing', payload);
    } catch (e) {
      this.log.warn('rx', `Routing payload did not decode: ${e.message}`, logPacket(p), raw);
      return;
    }
    const reqId = (p.decoded.request_id ?? 0) >>> 0;
    const err = r.error_reason ?? 0;
    const errName = pb.enumName('Routing.Error', err);
    const tw = this.#traceWaits.get(reqId);
    if (tw && err) {
      clearTimeout(tw.timer);
      this.#traceWaits.delete(reqId);
      this.log.info('rx', `Trace route to ${this.nameOf(tw.num)} failed: ${errName}`, { packet: logPacket(p), Routing: r }, raw);
      this.#finishTrace(tw.num, { at: Date.now(), ok: false, reason: errName });
      tw.reject(new Error(errName));
      return;
    }
    const o = this.outbox.get(reqId);
    let what;
    if (err) what = `error ${errName}`;
    else if (from === this.radio.myNodeNum) what = 'another node repeated it (implicit ack)';
    else what = `acknowledged by ${this.nameOf(from)}`;
    this.log.info('rx', `Routing for ${packetId(reqId)}: ${what}${o ? '' : ' (not sent in this session)'}`, { packet: logPacket(p), Routing: r }, raw);
    if (!o) {
      // A receipt for a message sent before the app was reloaded: the node held it.
      this.emit('receipt', {
        id: reqId, from, error: err ? errName : '', implicit: from === this.radio.myNodeNum,
        ack: err || from === this.radio.myNodeNum ? null : { hops: p.hop_start ? p.hop_start - (p.hop_limit ?? 0) : undefined, relay: p.relay_node || 0, snr: p.rx_snr, rssi: p.rx_rssi, viaMqtt: !!p.via_mqtt, rxTime: p.rx_time || 0 },
      });
      return;
    }
    if (err) this.#delivery(o, 'failed', errName);
    else if (from === this.radio.myNodeNum) this.#delivery(o, 'relayed');
    else {
      // The receipt is a packet of its own, so it tells how the way back looked.
      o.ack = {
        hops: p.hop_start ? p.hop_start - (p.hop_limit ?? 0) : undefined, relay: p.relay_node || 0,
        snr: p.rx_snr, rssi: p.rx_rssi, viaMqtt: !!p.via_mqtt, rxTime: p.rx_time || 0,
      };
      this.#delivery(o, 'delivered');
    }
  }

  #onAdmin(p, payload, raw) {
    let a;
    try {
      a = pb.decode('AdminMessage', payload);
    } catch (e) {
      this.log.warn('rx', `Admin reply did not decode: ${e.message}`, logPacket(p), raw);
      return;
    }
    const cfg = a.get_config_response;
    const section = cfg && Object.keys(cfg)[0];
    if (section) this.radio.config[section] = cfg[section];
    const ch = a.get_channel_response;
    if (ch) this.radio.channels[ch.index ?? 0] = ch;
    const what = Object.keys(a).filter((k) => k !== 'session_passkey').join(', ') || 'empty';
    this.log.info('rx', `Admin reply from this node: ${what}${section ? ` (${section})` : ''}`, { packet: logPacket(p), AdminMessage: a }, raw);
    for (const w of [...this.#adminWaits]) {
      if (!w.match(a)) continue;
      clearTimeout(w.timer);
      this.#adminWaits = this.#adminWaits.filter((x) => x !== w);
      w.resolve(a);
    }
    this.emit('device', this.summary());
  }

  #onTrace(p, payload, meta, raw) {
    const reqId = (p.decoded.request_id ?? 0) >>> 0;
    const w = this.#traceWaits.get(reqId);
    let rd;
    try {
      rd = pb.decode('RouteDiscovery', payload);
    } catch (e) {
      this.log.warn('rx', `Trace route reply did not decode: ${e.message}`, logPacket(p), raw);
      return;
    }
    clearTimeout(w.timer);
    this.#traceWaits.delete(reqId);
    this.log.info('rx', `Trace route reply ${meta}`, { packet: logPacket(p), RouteDiscovery: rd }, raw);
    const me = this.radio.myNodeNum;
    const snr = (v) => (v === undefined || v === null || v === SNR_UNKNOWN ? null : v / 4);
    const links = (list, snrs) => list.slice(1).map((num, i) => ({ from: list[i], to: num, snr: snr(snrs[i]) }));
    const towards = links([me, ...(rd.route || []).map((x) => x >>> 0), w.num], rd.snr_towards || []);
    const back = (rd.snr_back || []).length || (rd.route_back || []).length
      ? links([w.num, ...(rd.route_back || []).map((x) => x >>> 0), me], rd.snr_back || [])
      : [];
    const result = { at: Date.now(), ok: true, ms: Date.now() - w.started, towards, back };
    this.#finishTrace(w.num, result);
    w.resolve(result);
  }

  #finishTrace(num, result) {
    this.traces.set(num, result);
    this.emit('trace', num);
  }

  #delivery(o, state, reason = '') {
    if (o.state === 'delivered') return;
    if (state === 'noreply' && o.state !== 'sending') return;
    if (RANK[state] !== undefined && RANK[o.state] !== undefined && RANK[state] <= RANK[o.state]) return;
    if (state === 'failed' && o.state === 'failed' && o.reason && !reason) return;
    o.state = state;
    o.reason = reason;
    o.updated = Date.now();
    const stamp = STAMP[state];
    if (stamp && !o[stamp]) o[stamp] = o.updated;
    if (state !== 'sending') clearTimeout(o.timer);
    this.emit('delivery', o);
  }

  #keep(m) {
    this.messages.push(m);
    if (this.messages.length <= MAX_MESSAGES) return;
    for (const old of this.messages.splice(0, this.messages.length - MAX_MESSAGES)) {
      if (old.dir === 'out') {
        clearTimeout(old.timer);
        this.outbox.delete(old.id);
      }
    }
  }

  /**
   * Record that a node was heard. The node hands over up to 32 packets it held while no
   * app was connected, each with its original receive time, so an older packet must not
   * move "last heard", signal or hop count backwards. Returns false for such a packet.
   */
  #heard(num, p, hops, held, info) {
    const n = this.#node(num);
    const t = p.rx_time || Math.floor((info?.t ?? Date.now()) / 1000);
    if (n.last_heard && t < n.last_heard) return false;
    n.last_heard = t;
    if (p.rx_snr) n.snr = p.rx_snr;
    if (hops !== undefined && hops >= 0) n.hops_away = hops;
    n.via_mqtt = !!p.via_mqtt;
    // Heard over the air just now: the app may note where the phone is. Not for a packet saved
    // while the app was closed: the phone may have moved since.
    if (!held && !p.via_mqtt && !info?.replay) this.emit('heard', { num, hops, snr: p.rx_snr, rssi: p.rx_rssi });
    return true;
  }

  #node(num) {
    let n = this.radio.nodes.get(num);
    if (!n) this.radio.nodes.set(num, (n = { num }));
    return n;
  }

  // ---- sending -----------------------------------------------------------------------------

  #usesPkc(to) {
    if ((to >>> 0) === BROADCAST) return false;
    const me = this.radio.nodes.get(this.radio.myNodeNum);
    if (me?.user?.is_licensed) return false;
    const mine = this.radio.config.security?.public_key?.length === 32 || me?.user?.public_key?.length === 32;
    const theirs = this.radio.nodes.get(to >>> 0)?.user?.public_key?.length === 32;
    return !!(mine && theirs);
  }

  /**
   * Bytes of text that fit in one packet to this destination (see the radio budget above).
   * A reply carries the id of the message it answers: 5 bytes more.
   */
  textLimit({ to = BROADCAST, reply = false } = {}) {
    const pkc = this.#usesPkc(to);
    return Math.min(CONSTANTS.DATA_PAYLOAD_LEN, LORA_MAX - HEADER - TEXT_OVERHEAD - (pkc ? PKC_OVERHEAD : 0) - (reply ? REPLY_ID : 0));
  }

  /** True when a direct message to this node will use public-key encryption. */
  encryptsDirect(to) {
    return this.#usesPkc(to);
  }

  /**
   * Send a text. `replyId` answers an earlier message; with `emoji` the text is a reaction
   * to it (Meshtastic's tapback). `hopLimit` 1 to 7 overrides the radio's setting for this
   * message. `record` is a message the app already shows (written while disconnected); it
   * becomes the sent message, so its screen updates in place.
   */
  async sendText({ text, to = BROADCAST, channel = 0, replyId = 0, emoji = false, hopLimit = 0, record = null }) {
    if (!this.ready) throw new Error('Not connected to a node');
    to >>>= 0;
    const payload = utf8.encode(text);
    const id = packetIdNew();
    const dm = to !== BROADCAST;
    const pkc = dm && this.#usesPkc(to);
    // The firmware picks public-key encryption for a DM on channel 0 when it knows the key.
    const ch = dm ? (pkc ? 0 : this.radio.nodes.get(to)?.channel ?? 0) : channel;
    const decoded = { portnum: PORT.TEXT, payload };
    if (replyId) decoded.reply_id = replyId >>> 0;
    if (emoji) decoded.emoji = 1;
    const packet = { to, channel: ch, id, want_ack: true, decoded };
    const own = Math.round(Number(hopLimit)) || 0;
    const hop = own >= 1 && own <= HOP_MAX ? own : this.radio.config.lora?.hop_limit;
    if (hop) packet.hop_limit = hop;
    // Size on the air: the Data message (the firmware always adds its bitfield) plus the
    // public-key overhead.
    const onAir = pb.encode('Data', { ...decoded, bitfield: 0 }).length + (pkc ? PKC_OVERHEAD : 0);
    const fields = {
      id, dir: 'out', from: this.radio.myNodeNum, to, channel: ch, text, bytes: payload.length,
      t: record?.t ?? Date.now(), sentAt: Date.now(), state: 'sending', reason: '', dm, pkc,
      limit: this.textLimit({ to, reply: !!replyId }), replyId: replyId >>> 0, emoji: !!emoji,
      hopLimit: hop || 3, airMs: Math.round(airtimeMs(onAir, this.radio.config.lora)),
    };
    const o = record ? Object.assign(record, fields) : fields;
    this.outbox.set(id, o);
    this.#keep(o);
    this.emit('message', o);
    // While the node list is loading, the node holds receipts back until it finishes,
    // so keep waiting instead of calling the message unanswered, and give it the usual time
    // after the list is done: the held receipt comes right behind the list.
    const armNoReply = () => {
      o.timer = setTimeout(() => {
        const listJustDone = Date.now() - this.nodesDoneAt < this.opts.queueTimeoutMs;
        if (o.state === 'sending' && (this.nodesLoading || listJustDone)) armNoReply();
        else this.#delivery(o, 'noreply');
      }, this.opts.queueTimeoutMs);
    };
    armNoReply();
    const where = dm ? `${this.nameOf(to)}${pkc ? ' (public-key encrypted)' : ''}` : `everyone on channel ${ch}`;
    const kind = emoji ? 'Reaction' : replyId ? 'Reply' : 'Text';
    const logData = { packet: { ...packet, decoded: { ...decoded, payload: `<${payload.length} bytes>` } } };
    try {
      await this.#send({ packet }, `${kind} to ${where}, ${payload.length} B, ${hop || 'default'} hops, id ${packetId(id)}`, logData);
    } catch (e) {
      this.#delivery(o, 'failed', `Bluetooth write failed: ${e.message}`);
    }
    return o;
  }

  // ---- changing the node's settings ------------------------------------------------------
  // Admin messages from the phone to its own node need no session key (AdminModule.cpp).

  async #admin(msg, summary, { wantResponse = false } = {}) {
    if (!this.ready) throw new Error('Not connected to a node');
    const id = packetIdNew();
    const decoded = { portnum: PORT.ADMIN, payload: pb.encode('AdminMessage', msg) };
    if (wantResponse) decoded.want_response = true;
    const packet = { to: this.radio.myNodeNum, channel: 0, id, decoded };
    await this.#send({ packet }, summary, { packet: { ...packet, decoded: { portnum: PORT.ADMIN, want_response: wantResponse }, AdminMessage: msg } });
    return id;
  }

  #waitAdmin(match, what) {
    let w;
    const done = new Promise((resolve, reject) => {
      w = { match, resolve, reject };
      w.timer = setTimeout(() => {
        this.#adminWaits = this.#adminWaits.filter((x) => x !== w);
        const e = new Error(`${what}: the radio didn't confirm the change`);
        e.name = 'TimeoutError';
        reject(e);
      }, this.opts.adminTimeoutMs);
    });
    done.catch(() => {});
    this.#adminWaits.push(w);
    return done;
  }

  #failAdminWaits(reason) {
    for (const w of this.#adminWaits) {
      clearTimeout(w.timer);
      w.reject(new Error(reason));
    }
    this.#adminWaits = [];
  }

  /** Max hops (1 to 7) for everything this node sends. No restart needed; read back to confirm. */
  async setHopLimit(n) {
    n = Math.round(Number(n));
    if (!(n >= 1 && n <= HOP_MAX)) throw new RangeError(`Max hops must be 1 to ${HOP_MAX}`);
    const lora = { ...(this.radio.config.lora || {}), hop_limit: n };
    const check = this.#waitAdmin((a) => a.get_config_response?.lora, 'Max hops');
    await this.#admin({ set_config: { lora } }, `Set max hops to ${n}`);
    this.radio.config.lora = lora;
    this.emit('device', this.summary());
    await this.#admin({ get_config_request: LORA_CONFIG }, 'Read the radio settings back', { wantResponse: true });
    const got = (await check).get_config_response.lora.hop_limit ?? 0;
    if (got !== n) throw new Error(`The radio kept max hops at ${got || 'its default'}`);
    this.log.info('event', `Max hops is now ${got}`);
    return got;
  }

  /** Mute or unmute a channel on the node: the node's own buzzer and other apps follow it. */
  async setChannelMuted(index, muted) {
    const ch = this.radio.channels[index];
    if (!ch || (ch.role ?? 0) === 0) throw new Error(`Channel ${index} is not in use`);
    const settings = { ...(ch.settings || {}), module_settings: { ...(ch.settings?.module_settings || {}), is_muted: !!muted } };
    const next = { ...ch, index, settings };
    const check = this.#waitAdmin((a) => a.get_channel_response && (a.get_channel_response.index ?? 0) === index, 'Mute');
    await this.#admin({ set_channel: next }, `${muted ? 'Mute' : 'Unmute'} channel ${index}`);
    this.radio.channels[index] = next;
    this.emit('device', this.summary());
    // get_channel_request counts from 1, so that channel 0 isn't sent as "not set".
    await this.#admin({ get_channel_request: index + 1 }, `Read channel ${index} back`, { wantResponse: true });
    const got = !!(await check).get_channel_response.settings?.module_settings?.is_muted;
    if (got !== !!muted) throw new Error("The radio didn't keep the change");
    return got;
  }

  /** Firmware 2.7 added mutes on the radio: ChannelSettings.module_settings.is_muted and toggle_muted_node. */
  get canMuteOnRadio() {
    const v = parseVersion(this.radio.metadata?.firmware_version);
    return !!v && (v[0] > 2 || (v[0] === 2 && v[1] >= 7));
  }

  get canMuteNodes() {
    return this.canMuteOnRadio;
  }

  async setNodeMuted(num, muted) {
    num >>>= 0;
    const n = this.radio.nodes.get(num);
    if (!n) throw new Error('This contact is not in the node list');
    if (!this.canMuteNodes) throw new Error('This firmware cannot mute contacts');
    if (!!n.is_muted === !!muted) return !!muted;
    await this.#admin({ toggle_muted_node: num }, `${muted ? 'Mute' : 'Unmute'} ${this.nameOf(num)}`);
    n.is_muted = !!muted;
    this.emit('nodes');
    return !!muted;
  }

  /** Favourites (firmware 2.3 and later) stay in the node list when it is full (NodeDB.cpp). */
  get canFavorite() {
    const v = parseVersion(this.radio.metadata?.firmware_version);
    return !!v && (v[0] > 2 || (v[0] === 2 && v[1] >= 3));
  }

  /**
   * Mark a node as a favourite on the radio, or take the mark off. The radio then keeps the
   * node, and its key for encrypted messages, when its node list fills up.
   */
  async setFavorite(num, fav) {
    num >>>= 0;
    if (!this.ready) throw new Error('Not connected to a node');
    if (!this.canFavorite) throw new Error('This firmware has no favourites');
    const n = this.radio.nodes.get(num);
    if (n && !!n.is_favorite === !!fav) return !!fav;
    if (fav) await this.#admin({ set_favorite_node: num }, `Favourite ${this.nameOf(num)}`);
    else await this.#admin({ remove_favorite_node: num }, `Remove ${this.nameOf(num)} from favourites`);
    if (n) n.is_favorite = !!fav;
    this.emit('nodes');
    return !!fav;
  }

  /**
   * Ask a node for the route to it and back. It sends one packet each way across the mesh,
   * so the screens only do it when asked. Resolves with { towards, back } links and SNRs.
   */
  async traceRoute(num) {
    if (!this.ready) throw new Error('Not connected to a node');
    num >>>= 0;
    const id = packetIdNew();
    const decoded = { portnum: PORT.TRACEROUTE, payload: pb.encode('RouteDiscovery', {}), want_response: true };
    const packet = { to: num, channel: this.radio.nodes.get(num)?.channel ?? 0, id, decoded };
    const hop = this.radio.config.lora?.hop_limit;
    if (hop) packet.hop_limit = hop;
    const started = Date.now();
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#traceWaits.delete(id);
        const e = new Error('No answer to the trace route');
        e.name = 'TimeoutError';
        this.#finishTrace(num, { at: Date.now(), ok: false, reason: 'no answer' });
        reject(e);
      }, this.opts.traceTimeoutMs);
      this.#traceWaits.set(id, { num, started, resolve, reject, timer });
    });
    result.catch(() => {});
    this.traces.set(num, { ...(this.traces.get(num) || {}), pending: true, startedAt: started });
    this.emit('trace', num);
    try {
      await this.#send({ packet }, `Trace route to ${this.nameOf(num)}, id ${packetId(id)}`, { packet: { ...packet, decoded: { portnum: PORT.TRACEROUTE, want_response: true } } });
    } catch (e) {
      clearTimeout(this.#traceWaits.get(id)?.timer);
      this.#traceWaits.delete(id);
      this.#finishTrace(num, { at: Date.now(), ok: false, reason: e.message });
      throw e;
    }
    return result;
  }

  /**
   * Who the last relay probably was. Packets carry only the last byte of its node number,
   * so this is a best guess: a single match, preferring nodes heard directly.
   */
  relayGuess(byte) {
    if (!byte) return null;
    const cands = [...this.radio.nodes.values()].filter((n) => (n.num & 0xff) === byte && n.num !== this.radio.myNodeNum);
    const direct = cands.filter((n) => n.hops_away === 0);
    const pick = direct.length === 1 ? direct[0] : cands.length === 1 ? cands[0] : null;
    return { byte: byte.toString(16).padStart(2, '0'), name: pick ? this.nameOf(pick.num) : '', num: pick?.num ?? null, matches: cands.length };
  }

  /** Airtime of one transmission of a text message, from its size and the radio settings. */
  airtimeFor(m) {
    const decoded = { portnum: PORT.TEXT, payload: new Uint8Array(m.bytes || 0), bitfield: 0 };
    if (m.replyId) decoded.reply_id = m.replyId;
    if (m.emoji) decoded.emoji = 1;
    return airtimeMs(pb.encode('Data', decoded).length + (m.pkc ? PKC_OVERHEAD : 0), this.radio.config.lora);
  }

  // ---- views for the screens -----------------------------------------------------------

  nameOf(num) {
    num >>>= 0;
    if (num === BROADCAST) return 'everyone';
    const u = this.radio.nodes.get(num)?.user;
    return u?.long_name || u?.short_name || nodeId(num);
  }

  /** As the firmware names it (Channels::getName): a channel without a name takes the preset's. */
  channelName(i) {
    const ch = this.radio.channels[i];
    if (ch?.settings?.name) return ch.settings.name;
    const lora = this.radio.config.lora;
    if (lora && lora.use_preset === false) return 'Custom';
    return presetName(lora?.modem_preset);
  }

  summary() {
    const r = this.radio;
    if (r.myNodeNum == null) return null;
    const me = r.nodes.get(r.myNodeNum) || {};
    const lora = r.config.lora || {};
    const bt = r.config.bluetooth || {};
    const dm = me.device_metrics || {};
    const now = Date.now() / 1000;
    const others = [...r.nodes.values()].filter((n) => n.num !== r.myNodeNum);
    const recent = others.filter((n) => n.last_heard && now - n.last_heard < ONLINE_SECONDS);
    const fw = parseVersion(r.metadata?.firmware_version);
    return {
      network: 'meshtastic',
      id: nodeId(r.myNodeNum),
      longName: me.user?.long_name || '',
      shortName: me.user?.short_name || '',
      hardware: pb.enumName('HardwareModel', me.user?.hw_model ?? r.metadata?.hw_model),
      firmware: r.metadata?.firmware_version || '',
      firmwareTested: !!fw && TESTED_FIRMWARE.includes(fw.join('.')),
      role: label('Config.DeviceConfig.Role', r.config.device?.role ?? r.metadata?.role),
      region: pb.enumName('Config.LoRaConfig.RegionCode', lora.region),
      regionCode: lora.region ?? 0,
      regionUnset: !(lora.region > 0),
      preset: lora.use_preset === false ? 'Custom settings' : presetName(lora.modem_preset),
      hopLimit: lora.hop_limit || 3,
      hopLimitSet: lora.hop_limit || 0,
      transmit: !!lora.tx_enabled,
      okToMqtt: !!lora.config_ok_to_mqtt,
      battery: dm.battery_level,
      voltage: dm.voltage,
      channelUtil: dm.channel_utilization,
      airUtilTx: dm.air_util_tx,
      uptime: dm.uptime_seconds,
      bluetoothOn: bt.enabled !== false,
      pairing: pb.enumName('Config.BluetoothConfig.PairingMode', bt.mode),
      defaultPin: (bt.mode ?? 0) === 1 && bt.fixed_pin === 123456,
      hasKeys: r.config.security?.public_key?.length === 32 || me.user?.public_key?.length === 32,
      channels: r.channels
        .filter((c) => c && (c.role ?? 0) !== 0)
        .map((c) => {
          const bits = c.settings?.module_settings?.position_precision ?? 0;
          const key = pskKind(c.settings?.psk);
          return {
            index: c.index ?? 0, name: this.channelName(c.index ?? 0), named: !!c.settings?.name,
            role: label('Channel.Role', c.role), key, publicKey: key === 'default public key' || key === 'no encryption' || key.startsWith('well-known'),
            precisionBits: bits, precision: precisionText(bits), exact: bits >= 32,
            muted: !!c.settings?.module_settings?.is_muted, uplink: !!c.settings?.uplink_enabled,
          };
        }),
      myNum: r.myNodeNum,
      canMuteNodes: this.canMuteNodes,
      canFavorite: this.canFavorite,
      nodeCount: others.length,
      nodesExpected: r.myInfo?.nodedb_count ? Math.max(0, r.myInfo.nodedb_count - 1) : null,
      nodesLoading: this.nodesLoading,
      online: recent.length,
      direct: recent.filter((n) => n.hops_away === 0).length,
    };
  }

  /** Plain details of one node, as the screens use them. */
  nodeInfo(num) {
    const n = this.radio.nodes.get(num >>> 0);
    return n ? this.#describeNode(n) : null;
  }

  nodeList() {
    return [...this.radio.nodes.values()]
      .map((n) => this.#describeNode(n))
      .sort((a, b) => b.me - a.me || b.lastHeard - a.lastHeard);
  }

  #describeNode(n) {
    const r = this.radio;
    const hw = n.user?.hw_model != null ? pb.enumName('HardwareModel', n.user.hw_model) : '';
    const dm = n.device_metrics || {};
    return {
      num: n.num, id: nodeId(n.num), me: n.num === r.myNodeNum,
      longName: n.user?.long_name || '', shortName: n.user?.short_name || '',
      hardware: hw, hardwareName: hw ? hardwareName(hw) : '',
      role: label('Config.DeviceConfig.Role', n.user?.role),
      roleName: n.user ? pb.enumName('Config.DeviceConfig.Role', n.user.role ?? 0) : '',
      unmessagable: !!n.user?.is_unmessagable, licensed: !!n.user?.is_licensed,
      lastHeard: n.last_heard || 0, hops: n.hops_away, snr: n.snr,
      battery: dm.battery_level, voltage: dm.voltage, uptime: dm.uptime_seconds,
      channelUtil: dm.channel_utilization, airUtilTx: dm.air_util_tx,
      position: n.position || null,
      hasKey: n.user?.public_key?.length === 32,
      viaMqtt: !!n.via_mqtt, favorite: !!n.is_favorite, channel: n.channel ?? 0, muted: !!n.is_muted,
      pkc: n.num !== r.myNodeNum && this.#usesPkc(n.num),
    };
  }
}

function packetIdNew() {
  const a = new Uint32Array(1);
  do crypto.getRandomValues(a);
  while (a[0] === 0 || a[0] === NONCE_SETTINGS || a[0] === NONCE_NODES);
  return a[0];
}

function logPacket(p) {
  const { decoded, encrypted, ...rest } = p;
  const out = { ...rest };
  if (decoded) out.decoded = { ...decoded, payload: decoded.payload ? `<${decoded.payload.length} bytes>` : undefined };
  if (encrypted) out.encrypted = `<${encrypted.length} bytes>`;
  return out;
}

/** The promise's value, or fallback if it takes longer than ms. */
function within(promise, ms, fallback) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** "at 2:59:56 PM", with the day when it isn't today ("on Wed 12/9 at 2:59:56 PM"), so a log read later is clear. */
export function savedAtText(ms, now = Date.now()) {
  const d = new Date(ms);
  const time = d.toLocaleTimeString();
  if (d.toDateString() === new Date(now).toDateString()) return `at ${time}`;
  const day = d.toLocaleDateString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' });
  return `on ${day} at ${time}`;
}

/** Turn a browser error into something a person can act on. */
export function explain(e) {
  if (e.name === 'ServiceError') return e.message; // already written for people
  const text = `${e.name}: ${e.message}`;
  if (e.name === 'SecurityError') return 'Chrome blocked Bluetooth. Open the page over https and tap Connect.';
  if (e.name === 'TimeoutError') return 'The node stopped answering. Move closer or restart the node, then try again.';
  if (/auth|pair|bond|encrypt|insufficient/i.test(text)) {
    return 'Pairing failed. Check the PIN (123456 on nodes without a screen unless it was changed). If it keeps failing, remove the node in Android Bluetooth settings and try again.';
  }
  if (e.name === 'NetworkError' || /gatt|disconnect|connection/i.test(text)) {
    return 'Could not reach the node. Disconnect the Meshtastic app from it first, check the node is on and close by, then try again.';
  }
  return e.message || String(e);
}

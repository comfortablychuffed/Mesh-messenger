// SPDX-License-Identifier: GPL-3.0-only
//
// The contract every network adapter implements. The screens and app core talk only to
// this, never to Meshtastic or MeshCore directly. Meshtastic is the only adapter in
// version 1; a MeshCore adapter will implement the same methods and events later.
//
// Unified, network-neutral model
//   Node id    text, unique within one network ("!a1b2c3d4" on Meshtastic)
//   Message    { id, dir: 'in'|'out', from, to, channel, text, bytes, t, state, dm, hops, snr, rssi }
//   Delivery   'sending' → 'queued' → 'relayed' → 'delivered', or 'failed' / 'noreply'
//
// Events
//   state      { state, detail }   idle | picking | connecting | configuring | ready |
//                                  waiting | reconnecting | disconnected | error
//   progress   number of configuration items received so far
//   device     summary() changed
//   nodes      the node list changed
//   message    a message was added (in or out)
//   delivery   an outgoing message changed state
//   notice     the radio wants the user to see something

import { Emitter } from '../lib/emitter.js';

/**
 * @typedef {Object} Capabilities
 * @property {string} network          'meshtastic' or 'meshcore'
 * @property {number} maxChannels      group channels the radio holds
 * @property {number} textBytes        protocol ceiling for one text payload
 * @property {boolean} traceroute
 * @property {boolean} positionPrecision
 * @property {boolean} ackForDirect     direct messages get a delivery receipt
 */

export class NetworkAdapter extends Emitter {
  /** @type {Capabilities} */
  capabilities = { network: 'none', maxChannels: 0, textBytes: 0, traceroute: false, positionPrecision: false, ackForDirect: false };
  state = 'idle';
  stateDetail = '';

  setState(state, detail = '') {
    this.state = state;
    this.stateDetail = detail;
    this.emit('state', { state, detail });
  }

  get ready() {
    return this.state === 'ready';
  }

  /* eslint-disable no-unused-vars */
  async connect(options) { throw new Error('connect() is not implemented'); }
  async reconnect() { throw new Error('reconnect() is not implemented'); }
  async disconnect() {}
  async sendText({ text, to, channel }) { throw new Error('sendText() is not implemented'); }
  /** Bytes of text that fit in one message to this destination. */
  textLimit({ to } = {}) { return this.capabilities.textBytes; }
  summary() { return null; }
  nodeList() { return []; }
}

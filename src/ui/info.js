// SPDX-License-Identifier: GPL-3.0-only
// Group info (who can read it, mute, hops for this chat, your location) and Message info
// (delivery steps and times, hops, last relay, signal, route, size, airtime). A direct
// chat's info is the contact's profile (profile.js), which shares the chat settings here.
// Each screen says plainly what Meshtastic can't report: groups have no receipts, and a
// received packet records only its last relay.

import { BROADCAST, nodeId } from '../meshtastic/proto.js';
import { isReaction } from '../core/chats.js';
import { ago } from '../lib/util.js';
import {
  esc, icon, pill, colorIndex, kindTag, timeOf, exactTime, hopsWord, awayText, gap, snrQuality, snrText, toast,
} from './common.js';
import { effectiveHops } from './thread.js';

const bar = (title, backLabel = 'Back') => `<div class="bar"><button type="button" class="icon-btn" data-act="back" aria-label="${backLabel}">${icon('back', 's24')}</button><h1>${esc(title)}</h1></div>`;
const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><span>${v}</span></div>`;
const section = (title, body, cls = 'card') => `<section class="section"><h2>${esc(title)}</h2><div class="${cls}">${body}</div></section>`;

function keyWords(key) {
  if (key === 'default public key') return 'the default key that every radio ships with';
  if (key === 'no encryption') return 'no encryption at all';
  if (key?.startsWith('well-known')) return 'a widely known key';
  return 'its own key';
}

// ---- trace route, shared by Chat info and Message info --------------------------------

export function traceHtml(app, num) {
  const t = app.mesh.traces.get(num >>> 0);
  const name = (n) => (n === app.mesh.radio.myNodeNum ? 'You' : app.nameOf(n));
  const button = `<button type="button" class="btn outline small" data-act="trace"${app.mesh.ready && !t?.pending ? '' : ' disabled'}>${icon('route', 's16')}${t?.pending ? 'Tracing…' : t ? 'Trace again' : 'Trace route'}</button>`;
  let body;
  if (!t || (t.pending && !t.at)) {
    body = `<p class="muted small">${t?.pending ? 'Waiting for the answer. It can take up to a minute.' : 'No trace yet. A trace sends one small packet there and back, so it adds a little traffic.'}</p>`;
  } else if (!t.ok) {
    body = `<p class="small warn">The last trace got no answer (${esc(t.reason || 'unknown')}), ${esc(timeOf(t.at))}.</p>`;
  } else {
    const rows = (links) => links.map((l) => {
      const q = snrQuality(l.snr);
      return `<div class="link-row"><span>${esc(name(l.from))} → ${esc(name(l.to))}</span><span><span class="q ${q}"></span>${esc(l.snr === null ? 'SNR not measured' : `${snrText(l.snr)} ${q}`)}</span></div>`;
    }).join('');
    const hops = (links) => Math.max(0, links.length - 1);
    body = `<p class="small muted">Last trace ${esc(timeOf(t.at))}${t.pending ? ' · tracing again' : ''}</p>
      <div class="label-caps">OUT · ${hopsWord(hops(t.towards)).toUpperCase()}</div>${rows(t.towards)}
      ${t.back.length ? `<div class="label-caps">BACK · ${hopsWord(hops(t.back)).toUpperCase()}</div>${rows(t.back)}` : '<p class="small muted">The way back wasn\'t reported.</p>'}`;
  }
  return `<div class="row-gap">${button}</div>${body}`;
}

export async function runTrace(app, num) {
  try {
    await app.mesh.traceRoute(num);
  } catch (e) {
    toast(`Trace route: ${e.message}`);
  }
}

// ---- chat settings, shared by Group info and a contact's profile -------------------------

export function muteCardHtml(app, d) {
  const live = app.mesh.ready;
  let muteNote;
  let muteOk = live;
  if (d.kind === 'channel' && !live) muteNote = 'Connect your radio to change this. Mute is saved on the radio.';
  else if (d.kind === 'channel' && !app.mesh.canMuteOnRadio) muteNote = "Saved in this app only. Your radio's firmware is older than 2.7, so the radio itself can't be muted.";
  else if (d.kind === 'channel') muteNote = 'Saved on your radio, so it stays quiet for this group too.';
  else if (live && app.mesh.canMuteOnRadio && d.node) muteNote = 'Saved on your radio, so it stays quiet for this chat too.';
  else {
    muteNote = 'Saved in this app only.';
    muteOk = true;
  }
  return `<div class="switch-row">${icon('bell-off')}<span id="mute-label">Mute this ${d.kind === 'channel' ? 'group' : 'chat'}</span>
      <button type="button" class="switch" role="switch" aria-checked="${d.muted}" aria-labelledby="mute-label" data-act="mute"${muteOk ? '' : ' disabled'}><span class="track"><span class="knob"></span></span></button></div>
      <p class="small muted">${esc(muteNote)}</p>`;
}

export function hopsCardHtml(app, d) {
  const s = app.summary();
  const radioHops = s?.hopLimit || 3;
  const custom = !!d.chat.hops;
  const n = d.chat.hops || radioHops;
  let hopsStatus = custom ? `Up to ${n} relay${n === 1 ? '' : 's'} for messages you send here.` : `Same as your radio: up to ${radioHops} relays.`;
  if (d.kind === 'dm' && d.hopsAway !== undefined) {
    hopsStatus += d.hopsAway > effectiveHops(app, d)
      ? ` ${d.title} is ${awayText(d.hopsAway)}, so messages may not reach them.`
      : ` ${d.title} is ${awayText(d.hopsAway)}.`;
  }
  return `<div class="seg">
        <button type="button" data-act="hops-radio" aria-pressed="${!custom}">Radio setting (${radioHops})</button>
        <button type="button" data-act="hops-custom" aria-pressed="${custom}">Custom</button></div>
      ${custom ? `<div class="stepper"><button type="button" class="round" data-act="hops-less" aria-label="Fewer hops"${n <= 1 ? ' disabled' : ''}>${icon('minus')}</button><span class="num" aria-live="polite">${n}</span><button type="button" class="round" data-act="hops-more" aria-label="More hops"${n >= 7 ? ' disabled' : ''}>${icon('plus')}</button></div>` : ''}
      <div class="status-line">${icon('hops')}<span>${esc(hopsStatus)} Fewer hops keep local chatter local and save airtime.</span></div>`;
}

/** Mute and hops buttons; true when handled. */
export function chatSettingsAct(app, key, name) {
  const d = app.describe(key);
  const hops = d.chat.hops || app.summary()?.hopLimit || 3;
  switch (name) {
    case 'mute': app.setMuted(key, !d.muted); return true;
    case 'hops-radio': app.store.setMeta(key, { hops: 0 }); return true;
    case 'hops-custom': if (!d.chat.hops) app.store.setMeta(key, { hops: Math.min(hops, 7) }); return true;
    case 'hops-less': app.store.setMeta(key, { hops: Math.max(1, hops - 1) }); return true;
    case 'hops-more': app.store.setMeta(key, { hops: Math.min(7, hops + 1) }); return true;
    default: return false;
  }
}

// ---- Group info ------------------------------------------------------------------------

export function ChatInfoScreen(app, { key }) {
  const el = document.createElement('div');
  el.className = 'screen';
  el.innerHTML = `${bar('Group info')}<div class="scroll"><div class="pad"></div></div>`;
  const body = el.querySelector('.pad');

  function render() {
    const d = app.describe(key);
    const s = app.summary();
    const live = app.mesh.ready;
    const ch = d.channel;
    const heard = live && s?.online !== undefined ? ` · ${s.online} radios heard in 2 h` : '';
    const hero = `<div class="hero">${d.avatar('lg')}<h1>${esc(d.title)}</h1><div class="meta">${pill(d.isPublic, true)}<span>Group · channel ${d.index}${heard}</span></div></div>`;
    const lines = [];
    if (!ch) lines.push(`<div class="line-icon">${icon('alert', 'public')}<span>This group isn't on your radio now.</span></div>`);
    else if (d.isPublic) lines.push(`<div class="line-icon">${icon('globe', 'public')}<span>Anyone with a Meshtastic radio on ${esc(d.title)}. It uses ${keyWords(ch.key)}.</span></div>`);
    else lines.push(`<div class="line-icon">${icon('lock', 'private')}<span>Only radios with this group's key. Share the key only with people you trust.</span></div>`);
    if (s) lines.push(`<div class="line-icon">${icon('cloud', s.okToMqtt ? 'public' : '')}<span>${s.okToMqtt ? 'Internet upload is on. Gateways may post your messages from this group online.' : 'Internet upload is off for your messages.'}${ch?.uplink ? ' Your radio also uploads this group to the internet.' : ''}</span></div>`);
    const where = ch
      ? section('Your location in this group', `${kv('Shared', esc(ch.precision))}${ch.exact ? `<p class="note-box warn">Exact: ${ch.publicKey ? 'anyone in range' : 'anyone with the key'} sees exactly where you are.</p>` : ''}<p class="small muted">Change it in the Meshtastic app.</p>`, 'card')
      : '';
    body.innerHTML = `${hero}${section('Who can read this', lines.join(''))}${section('Notifications', muteCardHtml(app, d))}${section('Hops for messages you send here', hopsCardHtml(app, d))}${where}`;
  }

  return {
    el,
    update(dirty) {
      if (dirty.has('all') || dirty.has('device') || dirty.has('nodes') || dirty.has('chats') || dirty.has('status')) render();
    },
    act(name) {
      return chatSettingsAct(app, key, name);
    },
  };
}

// ---- Message info ----------------------------------------------------------------------

function step({ label, sub = '', time = 0, state = 'done', iconName = 'check' }) {
  const mark = state === 'todo' ? '<span class="mark todo"></span>' : `<span class="mark${state === 'final' ? ' done' : state === 'bad' ? ' bad' : ''}">${icon(iconName)}</span>`;
  return `<div class="step"><div class="rail">${mark}<span class="line"></span></div><div class="body"><span class="what"><span>${esc(label)}</span>${sub ? `<span>${esc(sub)}</span>` : ''}</span>${time ? `<time>${esc(exactTime(time))}</time>` : ''}</div></div>`;
}

function deliverySteps(app, d, m) {
  const out = [];
  const sent = m.sentAt || (m.state !== 'waiting' ? m.t : 0);
  if (m.state === 'waiting') {
    out.push(step({ label: 'Waiting for your radio', sub: 'It sends when your radio connects.', time: m.t, iconName: 'clock' }));
    return out;
  }
  if (sent && sent - m.t > 3000) out.push(step({ label: 'Written while the radio was away', time: m.t, iconName: 'clock' }));
  out.push(step({ label: 'Sent to your radio', time: sent }));
  out.push(m.queuedAt ? step({ label: 'Your radio took it', time: m.queuedAt }) : step({ label: 'Your radio took it', state: 'todo' }));
  if (m.relayedAt) {
    const after = m.queuedAt ? `${gap(m.relayedAt - m.queuedAt)} after your radio took it` : '';
    out.push(step({ label: 'A relay repeated it', sub: after, time: m.relayedAt, iconName: 'check2' }));
  } else if (!m.deliveredAt) {
    out.push(step({ label: 'A relay repeated it', state: 'todo' }));
  }
  if (d.kind === 'dm') {
    if (m.deliveredAt) out.push(step({ label: `${d.title}'s radio confirmed it`, sub: `${gap(m.deliveredAt - sent)} round trip`, time: m.deliveredAt, state: 'final', iconName: 'check2' }));
    else if (m.state !== 'failed' && m.state !== 'noreply') out.push(step({ label: `${d.title}'s radio confirmed it`, state: 'todo' }));
  }
  if (m.state === 'failed' || m.state === 'noreply') {
    const why = m.state === 'noreply' ? 'Your radio never answered. It may have dropped the message as too long.' : reasonText(m.reason);
    out.push(step({ label: 'Not delivered', sub: why, time: m.failedAt || m.noreplyAt, state: 'bad', iconName: 'alert' }));
  } else if (m.state === 'unknown') {
    out.push(step({ label: 'Status unknown', sub: 'The app closed before the radio answered.', state: 'todo' }));
  }
  if (d.kind === 'channel') {
    out.push(`<div class="step"><div class="rail"><span class="mark todo"></span></div><div class="body"><span class="what"><span>Who got it</span><span>Groups have no read or delivery receipts. Replies and reactions are the only proof someone got it.</span></span></div></div>`);
  }
  return out;
}

const REASONS = {
  MAX_RETRANSMIT: 'No radio confirmed it after several tries.',
  TOO_LARGE: 'Too large for one radio packet.',
  NO_CHANNEL: 'Your radio has no matching channel.',
  DUTY_CYCLE_LIMIT: 'Your radio reached its airtime limit. Wait and try again.',
  NO_ROUTE: 'No route to that radio.',
  NO_RESPONSE: 'No answer.',
  PKI_UNKNOWN_PUBKEY: "Your radio doesn't have that contact's key yet.",
};
function reasonText(r) {
  if (!r) return '';
  return REASONS[r] ? `${REASONS[r]} (${r})` : r;
}

function staticBubble(app, d, m) {
  const mine = m.dir === 'out';
  const who = d.kind === 'channel' && !mine ? `<span class="who n${colorIndex(m.from)}">${esc(app.people.nick(m.from) || m.fromName || app.nameOf(m.from))}</span>` : '';
  const avatar = d.kind === 'channel' && !mine ? app.avatarOf(m.from, 'sm') : '';
  return `<div class="msg ${mine ? 'out' : 'in'}">${avatar}<div class="col"><div class="bubble">${who}<span class="text">${esc(m.text)}</span><span class="meta">${esc(timeOf(m.held && m.rxTime ? m.rxTime * 1000 : m.t))}</span></div></div></div>`;
}

export function MessageInfoScreen(app, { key, ref }) {
  const el = document.createElement('div');
  el.className = 'screen';
  el.innerHTML = `${bar('Message info')}<div class="scroll"><div class="preview"></div><div class="pad"></div></div>`;
  const preview = el.querySelector('.preview');
  const body = el.querySelector('.pad');

  function render() {
    const d = app.describe(key);
    const m = app.store.find(d.chat, ref);
    if (!m) {
      preview.innerHTML = '';
      body.innerHTML = '<p class="empty">This message is no longer on this phone.</p>';
      return;
    }
    preview.innerHTML = `${staticBubble(app, d, m)}<div class="where">${esc(`In ${d.kind === 'channel' ? d.title : `your chat with ${d.title}`} · ${d.isPublic ? 'Public' : 'Private'}`)}</div>`;
    const mine = m.dir === 'out';
    const parts = [];
    const responses = app.responsesTo(d.chat, m.id);
    const lora = app.mesh.radio.config.lora;
    const airMs = m.airMs || (m.bytes ? Math.round(app.mesh.airtimeFor(m)) : 0);
    const airText = airMs ? `about ${(airMs / 1000).toFixed(1)} s on air${lora ? '' : ' (LongFast)'}` : '';

    if (mine) {
      parts.push(section('Delivery', `<div class="steps">${deliverySteps(app, d, m).join('')}</div>`));
      if (d.kind === 'channel') {
        const signs = [...responses.reactions, ...responses.replies].sort((a, b) => a.t - b.t).map((r) => {
          const name = r.dir === 'out' ? 'You' : r.fromName || app.nameOf(r.from);
          const what = isReaction(r) ? `${name} reacted ${r.text}` : `${name} replied`;
          const where = r.dir === 'out' ? '' : r.viaMqtt ? ' · via internet' : r.hops !== undefined ? ` · ${hopsWord(r.hops)} from you` : '';
          return `<div class="nav-row">${r.dir === 'out' ? '' : app.avatarOf(r.from, 'sm')}<span class="lines"><span>${esc(what)}</span><span>${esc(`${timeOf(r.t)}${where}${isReaction(r) ? '' : ` · “${r.text}”`}`)}</span></span></div>`;
        });
        parts.push(section('Signs it got through', signs.join('') || '<p class="small muted">No replies or reactions yet.</p>', signs.length ? 'card rows' : 'card'));
      } else {
        const a = m.ack;
        let conf = '<p class="small muted">No confirmation yet.</p>';
        if (a) {
          const relay = a.relay ? app.mesh.relayGuess(a.relay) : null;
          const relayText = a.hops === 0 ? 'heard directly' : relay?.name ? `last relay likely ${relay.name}` : relay ? `last relay ID ends in ${relay.byte}` : '';
          conf = [
            kv('Came back over', esc(a.viaMqtt ? 'the internet (MQTT)' : `${a.hops === undefined ? 'unknown' : hopsWord(a.hops)}${relayText ? `, ${relayText}` : ''}`)),
            a.viaMqtt ? '' : kv('Signal, last hop', esc(`SNR ${snrText(a.snr)} · RSSI ${a.rssi ?? '—'} dBm`)),
          ].join('');
        }
        parts.push(section('Confirmation', conf, a ? 'card rows' : 'card'));
        parts.push(section('Route', traceHtml(app, d.peer)));
      }
      parts.push(section('Details', [
        d.kind === 'channel' ? kv('Group', esc(`${d.title} · ${d.isPublic ? 'Public' : 'Private'}`)) : kv('To', esc(d.title)),
        kv('Hop limit', esc(m.hopLimit ? `${m.hopLimit}` : '—')),
        kv('Size', esc(m.limit ? `${m.bytes} of ${m.limit} bytes` : `${m.bytes} bytes`)),
        airMs ? kv('Airtime', esc(`About ${(airMs / 1000).toFixed(1)} s each time it's sent or repeated`)) : '',
        d.kind === 'dm' ? kv('Encryption', esc(m.pkc ? 'End to end, your radio and theirs' : 'Channel key')) : kv('Route', 'Not recorded for group messages'),
        kv('Message ID', m.id ? `<span class="mono">${(m.id >>> 0).toString(16).padStart(8, '0')}</span>` : 'Not sent yet'),
      ].join(''), 'card rows'));
    } else {
      const who = app.contact(m.from);
      const name = who.nick || m.fromName || who.name;
      const away = who.hops;
      const dmButton = d.kind === 'channel' && who.messagable ? `<button type="button" class="btn outline small" data-act="dm-sender">Message</button>` : '';
      parts.push(section('From', `<div class="from-card"><button type="button" class="from-who" data-act="open-profile" data-num="${m.from >>> 0}" aria-label="Profile of ${esc(name)}">${app.avatarOf(m.from, 'md')}<span class="lines"><b>${esc(name)}${kindTag(who.kind)}</b><span class="small muted">${esc([nodeId(m.from), awayText(away)].filter(Boolean).join(' · '))}</span></span></button>${dmButton}</div>`));

      let how;
      if (m.viaMqtt) {
        how = '<p>Came over the internet (MQTT), so hops and signal don\'t apply.</p>';
      } else if (m.hops === undefined) {
        how = '<p>The sender\'s radio didn\'t report hops (older firmware).</p>';
      } else if (m.hops === 0) {
        how = `<p>Heard directly from ${esc(name)}, no relays.</p>`;
      } else {
        const allowed = m.hopStart ? (m.hopLimit === 0 ? ', all that the sender allowed' : ` of ${m.hopStart} the sender allowed`) : '';
        const relay = m.relay ? app.mesh.relayGuess(m.relay) : null;
        const unknown = relay ? m.hops - 1 : m.hops;
        const nodes = [`<div class="step path-node"><div class="rail"><span class="mark"></span><span class="line"></span></div><div class="body"><span class="what"><span>${esc(name)}</span><span>Sent it</span></span></div></div>`];
        for (let i = 1; i <= unknown; i++) nodes.push(`<div class="step path-node"><div class="rail"><span class="mark unknown"></span><span class="line"></span></div><div class="body"><span class="what"><span>Relay ${i}</span><span>Not recorded</span></span></div></div>`);
        if (relay) nodes.push(`<div class="step path-node"><div class="rail"><span class="mark"></span><span class="line"></span></div><div class="body"><span class="what"><span>${esc(relay.name ? `${relay.name} (likely)` : `ID ending in ${relay.byte}`)}</span><span>Last relay · heard at SNR ${esc(snrText(m.snr))}</span></span></div></div>`);
        nodes.push(`<div class="step path-node"><div class="rail"><span class="mark"></span></div><div class="body"><span class="what"><span>You</span><span>Received ${esc(exactTime((m.rxTime || 0) * 1000 || m.t))}</span></span></div></div>`);
        how = `<p><b>${esc(hopsWord(m.hops))}${esc(allowed)}</b></p><div class="steps">${nodes.join('')}</div>${relay ? `<p class="small muted">Only the last relay is recorded, by the end of its ID (${esc(relay.byte)}), so this name is a best guess.</p>` : ''}`;
      }
      parts.push(section('How it got here', how));

      const rx = m.rxTime ? m.rxTime * 1000 : m.t;
      parts.push(section('Arrival', [
        kv('Your radio got it', esc(exactTime(rx))),
        m.held ? kv('Shown on your phone', esc(`${exactTime(m.t)}, it waited ${gap(m.held * 1000)} on your radio`)) : '',
        kv('Came over', esc(m.viaMqtt ? 'The internet (MQTT)' : m.transport && m.transport !== 'TRANSPORT_LORA' ? m.transport.replace('TRANSPORT_', '').toLowerCase() : 'Radio')),
        m.viaMqtt ? '' : kv('Signal, last hop', esc(`SNR ${snrText(m.snr)} · RSSI ${m.rssi ?? '—'} dBm${m.snr !== undefined ? ` · ${snrQuality(m.snr)}` : ''}`)),
        kv('Size', esc(`${m.bytes} bytes${airText ? ` · ${airText}` : ''}`)),
        kv('Encryption', esc(d.kind === 'dm' ? (m.pkc ? 'End to end' : 'Channel key') : d.isPublic ? 'Public group key' : 'Private group key')),
        kv('Message ID', `<span class="mono">${(m.id >>> 0).toString(16).padStart(8, '0')}</span>`),
      ].join(''), 'card rows'));
    }
    body.innerHTML = parts.join('');
  }

  return {
    el,
    update(dirty) {
      if (dirty.has('all') || dirty.has('chats') || dirty.has('trace') || dirty.has('nodes') || dirty.has('device')) render();
    },
    act(name) {
      const d = app.describe(key);
      if (name === 'trace' && d.kind === 'dm') {
        runTrace(app, d.peer);
        return true;
      }
      if (name === 'dm-sender') {
        const m = app.store.find(d.chat, ref);
        if (m && m.from !== BROADCAST) app.go('thread', { key: `dm:${m.from >>> 0}` });
        return true;
      }
      return false;
    },
  };
}

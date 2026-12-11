// SPDX-License-Identifier: GPL-3.0-only
// Diagnostics: everything the connection test of version 0.1 showed, moved out of the way
// of the chats. Radio details, session numbers, the size test and the log, which is also
// kept on the phone so it survives a reload or Chrome closing the page. The Android app shares
// the log through Android's share sheet (a WebView can't download files); the web page downloads it.

import { BROADCAST } from '../meshtastic/proto.js';
import { errorText } from '../meshtastic/text.js';
import { logText } from '../core/log.js';
import { esc, duration, clock, fillToBytes } from '../lib/util.js';
import { icon, toast } from './common.js';

const LOG_KEY = 'mm.log.current';
const PREV_LOG_KEY = 'mm.log.previous';
const LOG_STORE_CHARS = 800000;
let savedSeq = -1;
let prevLog = null;

function logMeta(app) {
  return { app: app.version, built: app.built, protobufs: app.protobufs, userAgent: navigator.userAgent, summary: app.mesh.summary(), stats: app.mesh.stats };
}

export function saveLog(app) {
  if (savedSeq === app.log.seq) return;
  try {
    localStorage.setItem(LOG_KEY, app.log.toJSON(logMeta(app), { maxChars: LOG_STORE_CHARS, indent: 0 }));
    savedSeq = app.log.seq;
  } catch {
    /* storage full or unavailable; the in-memory log still works */
  }
}

/** At start: keep the last session's log as "previous" and start a new one. */
export function setupLogStorage() {
  try {
    const cur = localStorage.getItem(LOG_KEY);
    if (cur && cur.length > 4000) localStorage.setItem(PREV_LOG_KEY, cur);
    localStorage.removeItem(LOG_KEY);
    const s = localStorage.getItem(PREV_LOG_KEY);
    if (s) {
      const head = JSON.parse(s);
      prevLog = { when: head.exportedAt, count: head.entries?.length || 0 };
    }
  } catch {
    prevLog = null;
  }
}

function statsLine(mesh) {
  const st = mesh.stats;
  const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
  const parts = [];
  if (mesh.ready && st.connectedAt) parts.push(`connected for ${duration(Date.now() - st.connectedAt)}`);
  parts.push(`${st.framesIn} frames in (${kb(st.bytesIn)})`, `${st.framesOut} out (${kb(st.bytesOut)})`, `link drops ${st.drops}`, `reconnects ${st.reconnects}`);
  if (st.configMs != null) parts.push(`settings loaded in ${(st.configMs / 1000).toFixed(1)} s (${st.configItems} items)`);
  if (st.nodesMs != null) parts.push(`node list in ${(st.nodesMs / 1000).toFixed(1)} s (${st.nodesItems} items)`);
  return parts.join(' · ');
}

function headerLines(app) {
  const s = app.mesh.summary();
  return [
    `Mesh Messenger ${app.version} (built ${app.built || 'dev'}), Meshtastic protobufs ${app.protobufs}`,
    `Log taken ${new Date().toLocaleString()}`,
    `Browser: ${navigator.userAgent}`,
    s ? `Node: ${s.hardware}, firmware ${s.firmware}, region ${s.region}, preset ${s.preset}, role ${s.role}, pairing ${s.pairing}` : 'Node: not connected',
    `Session: ${statsLine(app.mesh)}`,
  ];
}

function downloadText(text, name, type = 'application/json') {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

/** The previous session's log (kept as JSON on the phone) as the same plain text as Copy log. */
export function previousLogText(json) {
  const p = JSON.parse(json);
  const s = p.summary;
  const head = [
    `Mesh Messenger ${p.app || '?'} (built ${p.built || 'dev'}), Meshtastic protobufs ${p.protobufs || '?'} · previous session`,
    `Log saved ${p.exportedAt ? new Date(p.exportedAt).toLocaleString() : '?'}`,
    `Browser: ${p.userAgent || '?'}`,
    s ? `Node: ${s.hardware}, firmware ${s.firmware}, region ${s.region}, preset ${s.preset}, role ${s.role}, pairing ${s.pairing}` : 'Node: not connected',
  ];
  return logText(p.entries || [], head);
}

/** Android: the share sheet; a web page: a download. */
async function giveFile(app, text, name, type) {
  if (app.platform.shareText) {
    try {
      await app.platform.shareText(name, text);
    } catch (e) {
      toast(`Couldn't share the log: ${e.message}`);
    }
    return;
  }
  downloadText(text, name, type);
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

const rows = (pairs) => `<dl>${pairs.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;

const STATE_TEXT = { sending: 'sending', waiting: 'waiting', queued: 'your radio took it', relayed: 'a relay repeated it', delivered: 'delivered', failed: 'failed', noreply: 'no answer from your radio', unknown: 'unknown' };

export function DiagnosticsScreen(app) {
  const { mesh, log } = app;
  const share = !!app.platform.shareText;
  const el = document.createElement('div');
  el.className = 'screen';
  el.innerHTML = `<div class="bar"><button type="button" class="icon-btn" data-act="back" aria-label="Back">${icon('back', 's24')}</button><h1>Diagnostics</h1></div>
    <div class="scroll"><div class="pad">
      <div class="dev"></div>
      <section class="section"><h2>Size test</h2><div class="card">
        <p class="small muted">Sends a message of an exact size, to see which sizes your radio sends and which it refuses. Use a private group or a direct chat, not the public channel.</p>
        <label class="sr" for="size-dest">Send to</label><select id="size-dest" class="sp-top"></select>
        <div class="row-gap sp-top size-buttons"></div>
        <label class="toggle"><input type="checkbox" id="size-over"> Allow sending over the limit (for this test only)</label>
        <ul class="results"></ul>
      </div></section>
      <section class="section"><h2>Log</h2><div class="card">
        <p class="small muted stats"></p>
        <div class="row-gap sp-top"><button type="button" class="btn small" data-act="copy-log">Copy log</button><button type="button" class="btn small" data-act="download-log">${share ? 'Share log' : 'Download log'}</button><button type="button" class="btn small" data-act="clear-log">Clear</button></div>
        <label class="sr" for="log-filter">Show</label>
        <select id="log-filter" class="sp-top"><option value="all">Everything</option><option value="event">Connection events</option><option value="rx">Received from the radio</option><option value="tx">Sent to the radio</option><option value="app">App events</option><option value="problem">Warnings and errors</option></select>
        <label class="toggle"><input type="checkbox" id="opt-raw"> Keep raw frames in the log</label>
        <p class="small muted">The log hides keys, PINs and passwords, rounds positions to about 11 km and leaves out message text. Raw frames contain all of it, so leave them off unless asked. The log is also kept on this phone.</p>
        <div class="prev-log note-box sp-top" hidden><span></span><div class="row-gap sp-top"><button type="button" class="btn small" data-act="download-prev-log">${share ? 'Share previous log' : 'Download previous log'}</button></div></div>
      </div></section>
      <ol class="log sp-top"></ol>
    </div></div>`;
  const openLog = new Set();
  let lastLog = 0;
  let logTimer = 0;
  const sent = [];
  const destSel = el.querySelector('#size-dest');
  const over = el.querySelector('#size-over');
  const raw = el.querySelector('#opt-raw');
  raw.checked = log.keepRaw;
  raw.addEventListener('change', () => {
    log.keepRaw = raw.checked;
    app.prefs.keepRaw = raw.checked;
    app.savePrefs();
    log.info('app', `Raw frames in the log: ${raw.checked ? 'on' : 'off'}`);
  });
  el.querySelector('#log-filter').addEventListener('change', () => renderLog());
  destSel.addEventListener('change', () => renderSize());
  if (prevLog) {
    const box = el.querySelector('.prev-log');
    box.hidden = false;
    box.querySelector('span').textContent = `Saved log from the previous session: ${prevLog.count} entries${prevLog.when ? `, last saved ${new Date(prevLog.when).toLocaleString()}` : ''}.`;
  }
  el.querySelector('.log').addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (d.tagName !== 'DETAILS') return;
    const id = Number(d.dataset.id);
    if (!d.open) {
      openLog.delete(id);
      return;
    }
    openLog.add(id);
    const e = log.entries.find((x) => x.id === id);
    if (e) d.querySelector('pre').textContent = detailText(e);
  }, true);

  function renderDevice() {
    const s = mesh.summary();
    const box = el.querySelector('.dev');
    if (!s) {
      box.innerHTML = '<p class="empty">Connect your radio to see its details.</p>';
      return;
    }
    const st = mesh.stats;
    let battery = '—';
    if (s.battery !== undefined) battery = s.battery > 100 ? 'Powered (no battery reading)' : `${s.battery}%${s.voltage ? ` · ${s.voltage.toFixed(2)} V` : ''}`;
    box.innerHTML = `
      <section class="section"><h2>This radio</h2><div class="card">${rows([
        ['Name', esc(`${s.longName || '—'}${s.shortName ? ` (${s.shortName})` : ''}`)], ['Node ID', esc(s.id)], ['Hardware', esc(s.hardware)],
        ['Firmware', `${esc(s.firmware || '—')} ${s.firmwareTested ? '<span class="tag">tested</span>' : '<span class="tag">not tested yet</span>'}`],
        ['Role', esc(s.role)], ['Battery', esc(battery)], s.uptime ? ['Running for', esc(duration(s.uptime * 1000))] : null,
        s.channelUtil !== undefined ? ['Channel busy', esc(`${s.channelUtil.toFixed(1)}% (this radio ${(s.airUtilTx ?? 0).toFixed(1)}%)`)] : null,
        ['Region', esc(s.region)], ['Preset', esc(s.preset)], ['Max hops', esc(s.hopLimit)], ['Transmit', s.transmit ? 'On' : '<span class="bad">Off: this radio will not send</span>'],
        ['Internet upload', s.okToMqtt ? 'Allowed (OK to MQTT)' : 'Not allowed'], ['Pairing', esc(s.pairing)],
      ])}</div></section>
      <section class="section"><h2>Channels</h2><div class="card"><ul class="chans">${s.channels.map((c) => `<li><b>${esc(c.name)}</b> <span class="muted">channel ${c.index}, ${esc(c.role.toLowerCase())}${c.muted ? ', muted' : ''}</span><div>${esc(c.key)}</div><div>Your position: ${esc(c.precision)}</div></li>`).join('') || '<li class="muted">No channels reported.</li>'}</ul></div></section>
      <section class="section"><h2>This session</h2><div class="card">${rows([
        ['Other radios known', esc(s.nodeCount)], ['Heard in the last 2 h', esc(s.online)], ['Direct, last 2 h', esc(s.direct)],
        ['Settings loaded', esc(st.configMs != null ? `${(st.configMs / 1000).toFixed(1)} s, ${st.configItems} items` : '—')],
        ['Node list loaded', esc(st.nodesMs != null ? `${(st.nodesMs / 1000).toFixed(1)} s, ${st.nodesItems} items` : s.nodesLoading ? 'loading…' : 'with the settings')],
        ['Connected for', esc(mesh.ready && st.connectedAt ? duration(Date.now() - st.connectedAt) : '—')], ['Link drops', esc(`${st.drops} (reconnects ${st.reconnects})`)],
      ])}</div></section>`;
  }

  function dest() {
    const [kind, v] = (destSel.value || 'ch:0').split(':');
    return kind === 'dm' ? { to: Number(v) >>> 0, channel: 0 } : { to: BROADCAST, channel: Number(v) || 0 };
  }

  function renderSize() {
    const s = mesh.summary();
    const keep = destSel.value;
    const chans = (s?.channels || []).map((c) => `<option value="ch:${c.index}">${esc(c.name)} · channel ${c.index}${c.publicKey ? ' (public)' : ''}</option>`).join('');
    const dms = mesh.nodeList().filter((n) => !n.me && n.lastHeard).slice(0, 60).map((n) => `<option value="dm:${n.num}">${esc(n.longName || n.id)}</option>`).join('');
    const html = `<optgroup label="Groups">${chans || '<option value="ch:0">Primary channel</option>'}</optgroup>${dms ? `<optgroup label="Direct">${dms}</optgroup>` : ''}`;
    if (destSel.dataset.html !== html) {
      destSel.innerHTML = html;
      destSel.dataset.html = html;
      if ([...destSel.options].some((o) => o.value === keep)) destSel.value = keep;
    }
    const limit = mesh.textLimit({ to: dest().to });
    const sizes = [...new Set([200, limit, limit + 1, 234])].sort((a, b) => a - b);
    el.querySelector('.size-buttons').innerHTML = sizes.map((n) => {
      let t = `${n}`;
      if (n === limit) t += ' (max)';
      else if (n === limit + 1) t += ' (1 over)';
      else if (n > 233) t += ' (over 233)';
      const tooBig = n > limit && !over.checked;
      return `<button type="button" class="btn small" data-act="size-send" data-n="${n}"${mesh.ready && !tooBig ? '' : ' disabled'}>${t}</button>`;
    }).join('');
    el.querySelector('.results').innerHTML = sent.slice(-8).reverse().map((o) => {
      const reason = o.state === 'failed' && o.reason ? `: ${errorText(o.reason)}` : '';
      return `<li>${esc(`${o.bytes} bytes → ${STATE_TEXT[o.state] || o.state}${reason}`)}</li>`;
    }).join('');
  }

  function detailText(e) {
    const data = e.data === undefined ? '' : JSON.stringify(e.data, null, 1);
    return `${data}${e.raw ? `${data ? '\n' : ''}raw: ${e.raw}` : ''}`;
  }

  function renderLog() {
    lastLog = Date.now();
    el.querySelector('.stats').textContent = statsLine(mesh);
    const filter = el.querySelector('#log-filter').value;
    const keep = (e) => filter === 'all' || (filter === 'problem' ? e.level === 'warn' || e.level === 'error' : e.kind === filter);
    const items = [];
    for (let i = log.entries.length - 1; i >= 0 && items.length < 300; i--) if (keep(log.entries[i])) items.push(log.entries[i]);
    el.querySelector('.log').innerHTML = items.map((e) => {
      const head = `<time>${clock(e.t)}</time> <span class="k">${e.kind}</span> ${esc(e.text)}`;
      if (e.data === undefined && !e.raw) return `<li class="lv-${e.level}">${head}</li>`;
      const open = openLog.has(e.id);
      return `<li class="lv-${e.level}"><details data-id="${e.id}"${open ? ' open' : ''}><summary>${head}</summary><pre>${open ? esc(detailText(e)) : ''}</pre></details></li>`;
    }).join('') || '<li class="empty">Nothing logged yet.</li>';
  }

  function renderLogSoon() {
    const wait = 700 - (Date.now() - lastLog);
    if (wait <= 0) return renderLog();
    if (!logTimer) logTimer = setTimeout(() => { logTimer = 0; renderLog(); }, wait);
  }

  over.addEventListener('change', renderSize);

  return {
    el,
    update(dirty) {
      if (dirty.has('all') || dirty.has('device') || dirty.has('status') || dirty.has('nodes')) {
        renderDevice();
        renderSize();
      }
      if (dirty.has('chats')) renderSize();
      if (dirty.has('all')) renderLog();
      else if (dirty.has('log')) renderLogSoon();
    },
    act(name, target) {
      switch (name) {
        case 'size-send': {
          const n = Number(target.dataset.n);
          const d = dest();
          mesh.sendText({ text: fillToBytes(n), ...d }).then((o) => {
            sent.push(o);
            renderSize();
          }).catch((e) => toast(e.message));
          return true;
        }
        case 'copy-log':
          navigator.clipboard.writeText(log.toText(headerLines(app))).then(() => toast('Log copied'), () => toast(`Couldn't copy. Use ${share ? 'Share' : 'Download'} log instead.`));
          return true;
        case 'download-log':
          saveLog(app);
          // Android: the same text as Copy log, as a file to send or save. Web: the full JSON.
          if (share) giveFile(app, log.toText(headerLines(app)), `mesh-messenger-log-${stamp()}.txt`, 'text/plain');
          else giveFile(app, log.toJSON(logMeta(app)), `mesh-messenger-log-${stamp()}.json`);
          return true;
        case 'download-prev-log': {
          let text = null;
          try {
            text = localStorage.getItem(PREV_LOG_KEY);
          } catch {
            /* storage unavailable */
          }
          const when = stamp(prevLog?.when ? new Date(prevLog.when) : new Date());
          if (!text) toast('The saved log is no longer there.');
          else if (share) {
            let plain;
            try {
              plain = previousLogText(text);
            } catch {
              plain = text; // not readable as a log: share it as it is
            }
            giveFile(app, plain, `mesh-messenger-log-previous-${when}.txt`, 'text/plain');
          } else {
            giveFile(app, text, `mesh-messenger-log-previous-${when}.json`);
          }
          return true;
        }
        case 'clear-log':
          log.clear();
          renderLog();
          return true;
        default:
          return false;
      }
    },
    destroy() {
      clearTimeout(logTimer);
    },
  };
}

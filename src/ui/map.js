// SPDX-License-Identifier: GPL-3.0-only
//
// A small map: OpenStreetMap tiles (kept on the phone as they are viewed), markers for
// radios, circles for how exact a shared position is, and your phone's position. Drag to
// move, pinch or use the buttons to zoom, tap a marker to open it. Without tiles (offline,
// somewhere never viewed) the markers still show on a plain grid, so distances still read.

import { project, unproject, metresPerPixel, fitZoom, TILE, MIN_ZOOM, MAX_ZOOM } from '../lib/geo.js';
import { tileSrc, ATTRIBUTION_URL } from '../lib/tiles.js';
import { esc, icon } from './common.js';

const TAP_SLOP = 8;

/**
 * @param {HTMLElement} el  an element with class "map" and a height
 * @param {{ onPick?: (id: string) => void }} opts
 */
export function createMap(el, { onPick } = {}) {
  el.classList.add('map');
  el.innerHTML = `<div class="map-tiles"></div><div class="map-layer"></div>
    <div class="map-ctl"><button type="button" class="round" data-map="in" aria-label="Zoom in">${icon('plus')}</button><button type="button" class="round" data-map="out" aria-label="Zoom out">${icon('minus')}</button><button type="button" class="round" data-map="fit" aria-label="Show everything">${icon('target')}</button></div>
    <a class="map-attr" href="${ATTRIBUTION_URL}" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>`;
  const tilesEl = el.querySelector('.map-tiles');
  const layer = el.querySelector('.map-layer');
  const tiles = new Map(); // "z/x/y" → { img, url }
  let items = [];
  let me = null;
  let view = { lat: 44.08, lon: -103.23, z: 4 };
  let fitted = false;
  let raf = 0;
  let alive = true;

  const size = () => ({ w: el.clientWidth || 320, h: el.clientHeight || 240 });

  function schedule() {
    if (!raf && alive) raf = requestAnimationFrame(() => { raf = 0; render(); });
  }

  function render() {
    const { w, h } = size();
    const Z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(view.z)));
    const scale = 2 ** (view.z - Z);
    const c = project(view.lat, view.lon, Z);
    const left = c.x - w / 2 / scale;
    const top = c.y - h / 2 / scale;
    const n = 2 ** Z;
    const want = new Set();
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + h / scale) / TILE); ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + w / scale) / TILE); tx++) {
        const wx = ((tx % n) + n) % n;
        const key = `${Z}/${wx}/${ty}/${tx}`;
        want.add(key);
        let t = tiles.get(key);
        if (!t) {
          const img = document.createElement('img');
          img.className = 'map-tile';
          img.alt = '';
          img.draggable = false;
          t = { img, url: null };
          tiles.set(key, t);
          tilesEl.append(img);
          tileSrc(Z, wx, ty).then((url) => {
            if (!url) return;
            if (!tiles.has(key) || !alive) {
              if (url.startsWith('blob:')) URL.revokeObjectURL(url);
              return;
            }
            t.url = url;
            img.addEventListener('load', () => img.classList.add('in'), { once: true });
            img.src = url;
          });
        }
        t.img.style.width = `${TILE * scale + 0.5}px`;
        t.img.style.height = `${TILE * scale + 0.5}px`;
        t.img.style.transform = `translate(${(tx * TILE - left) * scale}px, ${(ty * TILE - top) * scale}px)`;
      }
    }
    for (const [key, t] of tiles) {
      if (want.has(key)) continue;
      t.img.remove();
      if (t.url?.startsWith('blob:')) URL.revokeObjectURL(t.url);
      tiles.delete(key);
    }
    // Markers and circles, in screen pixels.
    const at = (lat, lon) => {
      const p = project(lat, lon, view.z);
      const cz = project(view.lat, view.lon, view.z);
      return { x: p.x - cz.x + w / 2, y: p.y - cz.y + h / 2 };
    };
    const mpp = metresPerPixel(view.lat, view.z);
    for (const node of layer.children) {
      const lat = Number(node.dataset.lat);
      const lon = Number(node.dataset.lon);
      const p = at(lat, lon);
      if (node.classList.contains('map-circle')) {
        const r = Math.max(6, Number(node.dataset.r) / mpp);
        node.style.width = node.style.height = `${r * 2}px`;
        node.style.transform = `translate(${p.x - r}px, ${p.y - r}px)`;
      } else {
        node.style.transform = `translate(${p.x}px, ${p.y}px)`;
      }
    }
  }

  function drawLayer() {
    const parts = [];
    for (const it of items) {
      if (it.radius > 0) parts.push(`<div class="map-circle ${esc(it.cls || '')}" data-lat="${it.lat}" data-lon="${it.lon}" data-r="${it.radius}"></div>`);
    }
    for (const it of items) {
      parts.push(`<button type="button" class="map-mark ${esc(it.cls || '')}" data-mid="${esc(it.id)}" data-lat="${it.lat}" data-lon="${it.lon}" aria-label="${esc(it.title || it.label || '')}">${it.glyph || ''}${it.label ? `<span class="map-label">${esc(it.label)}</span>` : ''}</button>`);
    }
    if (me) parts.push(`<div class="map-me" data-lat="${me.lat}" data-lon="${me.lon}" aria-label="You"></div>`);
    layer.innerHTML = parts.join('');
  }

  // ---- moving the map ----------------------------------------------------------------
  const pointers = new Map();
  let gesture = null;

  function zoomAround(newZ, sx, sy) {
    const { w, h } = size();
    newZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, newZ));
    const c = project(view.lat, view.lon, view.z);
    const anchor = unproject(c.x + sx - w / 2, c.y + sy - h / 2, view.z);
    const a2 = project(anchor.lat, anchor.lon, newZ);
    const center = unproject(a2.x - (sx - w / 2), a2.y - (sy - h / 2), newZ);
    view = { lat: center.lat, lon: center.lon, z: newZ };
    schedule();
  }

  function panBy(dx, dy) {
    const c = project(view.lat, view.lon, view.z);
    const center = unproject(c.x - dx, c.y - dy, view.z);
    view = { ...view, lat: Math.max(-85, Math.min(85, center.lat)), lon: ((center.lon + 540) % 360) - 180 };
    schedule();
  }

  const local = (ev) => {
    const r = el.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

  el.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('.map-ctl, .map-attr')) return;
    el.setPointerCapture?.(ev.pointerId);
    pointers.set(ev.pointerId, local(ev));
    if (pointers.size === 1) gesture = { kind: 'pan', start: local(ev), last: local(ev), moved: false, target: ev.target.closest('[data-mid]') };
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = { kind: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y), z: view.z, moved: true };
    }
  });
  el.addEventListener('pointermove', (ev) => {
    if (!pointers.has(ev.pointerId) || !gesture) return;
    const p = local(ev);
    pointers.set(ev.pointerId, p);
    if (gesture.kind === 'pan' && pointers.size === 1) {
      if (!gesture.moved && Math.hypot(p.x - gesture.start.x, p.y - gesture.start.y) < TAP_SLOP) return;
      gesture.moved = true;
      panBy(p.x - gesture.last.x, p.y - gesture.last.y);
      gesture.last = p;
    } else if (gesture.kind === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (gesture.dist > 0) zoomAround(gesture.z + Math.log2(d / gesture.dist), (a.x + b.x) / 2, (a.y + b.y) / 2);
    }
  });
  const end = (ev) => {
    if (!pointers.has(ev.pointerId)) return;
    pointers.delete(ev.pointerId);
    if (gesture?.kind === 'pan' && !gesture.moved && gesture.target && onPick) onPick(gesture.target.dataset.mid);
    if (pointers.size === 0) {
      if (gesture?.kind === 'pinch') zoomAround(Math.round(view.z), size().w / 2, size().h / 2);
      gesture = null;
    } else if (pointers.size === 1) {
      const p = [...pointers.values()][0];
      gesture = { kind: 'pan', start: p, last: p, moved: true, target: null };
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const p = local(ev);
    zoomAround(Math.round(view.z) + (ev.deltaY < 0 ? 1 : -1), p.x, p.y);
  }, { passive: false });
  el.addEventListener('dblclick', (ev) => {
    const p = local(ev);
    zoomAround(Math.round(view.z) + 1, p.x, p.y);
  });
  el.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-map]');
    if (!b) return;
    ev.stopPropagation();
    const { w, h } = size();
    if (b.dataset.map === 'in') zoomAround(Math.round(view.z) + 1, w / 2, h / 2);
    else if (b.dataset.map === 'out') zoomAround(Math.round(view.z) - 1, w / 2, h / 2);
    else fit();
  });
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null;
  ro?.observe(el);

  function fit() {
    const pts = items.map((i) => ({ lat: i.lat, lon: i.lon }));
    if (me) pts.push(me);
    if (!pts.length) return;
    const { w, h } = size();
    const f = fitZoom(pts, w, h);
    view = { lat: f.center.lat, lon: f.center.lon, z: pts.length === 1 ? 13 : f.zoom };
    schedule();
  }

  return {
    /** items: [{ id, lat, lon, label, title, cls, glyph, radius (m) }]; me: { lat, lon } or null */
    setData(next, { me: myPos = null, refit = false } = {}) {
      items = next;
      me = myPos;
      drawLayer();
      if (!fitted || refit) {
        fitted = items.length > 0 || !!me;
        fit();
      }
      schedule();
    },
    fit,
    get view() { return { ...view }; },
    destroy() {
      alive = false;
      ro?.disconnect();
      cancelAnimationFrame(raf);
      for (const t of tiles.values()) if (t.url?.startsWith('blob:')) URL.revokeObjectURL(t.url);
      tiles.clear();
    },
  };
}

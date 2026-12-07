// SPDX-License-Identifier: GPL-3.0-only
//
// Map tiles from OpenStreetMap, kept on the phone as they are viewed, so a map you have
// looked at works again without internet. Tiles are fetched only for the map on screen,
// never in bulk (OpenStreetMap's tile usage policy), and are attributed on every map.

const CACHE = 'mm-tiles-1';
const MAX_TILES = 4000; // roughly 40 to 80 MB
const STALE_MS = 30 * 86400000; // look for a newer copy after a month, when online
const SAVED_HEADER = 'x-mm-saved';

export const tileUrl = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
export const ATTRIBUTION_URL = 'https://www.openstreetmap.org/copyright';

let cachePromise = null;
function openCache() {
  if (typeof caches === 'undefined') return Promise.resolve(null);
  if (!cachePromise) cachePromise = caches.open(CACHE).catch(() => null);
  return cachePromise;
}

const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

/**
 * A URL an <img> can show for one tile: a blob URL from the phone's copy, a fresh download
 * (kept for next time), or null when there is neither. Revoke blob URLs when done.
 */
export async function tileSrc(z, x, y) {
  const url = tileUrl(z, x, y);
  const cache = await openCache();
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const saved = Number(hit.headers.get(SAVED_HEADER) || 0);
        if (online() && Date.now() - saved > STALE_MS) download(cache, url).catch(() => {});
        return URL.createObjectURL(await hit.blob());
      }
    } catch {
      /* fall through to the network */
    }
  }
  if (!online()) return null;
  try {
    return URL.createObjectURL(await download(cache, url));
  } catch (e) {
    // A network that refuses cross-origin reads still lets an <img> load the tile directly.
    return e?.name === 'TypeError' ? url : null;
  }
}

let inFlight = 0;
const waiting = [];
const MAX_PARALLEL = 4;

async function download(cache, url) {
  if (inFlight >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
  inFlight++;
  try {
    const res = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'strict-origin-when-cross-origin' });
    if (!res.ok) throw new Error(`Tile ${res.status}`);
    const blob = await res.blob();
    if (cache) {
      const headers = new Headers({ 'content-type': blob.type || 'image/png', [SAVED_HEADER]: String(Date.now()) });
      await cache.put(url, new Response(blob, { headers })).catch(() => {});
      trimSoon(cache);
    }
    return blob;
  } finally {
    inFlight--;
    waiting.shift()?.();
  }
}

let trimTimer = 0;
function trimSoon(cache) {
  if (trimTimer) return;
  trimTimer = setTimeout(async () => {
    trimTimer = 0;
    try {
      const keys = await cache.keys(); // oldest first
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TILES))) await cache.delete(k);
    } catch {
      /* try again next time */
    }
  }, 5000);
}

/** How many tiles are kept on the phone. */
export async function tileCount() {
  const cache = await openCache();
  if (!cache) return 0;
  try {
    return (await cache.keys()).length;
  } catch {
    return 0;
  }
}

export async function clearTiles() {
  cachePromise = null;
  if (typeof caches !== 'undefined') await caches.delete(CACHE).catch(() => {});
}

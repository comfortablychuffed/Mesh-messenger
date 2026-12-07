// SPDX-License-Identifier: GPL-3.0-only
// Map maths: Web Mercator tiles (256 px, like OpenStreetMap), distance and direction.

export const TILE = 256;
export const MAX_ZOOM = 18;
export const MIN_ZOOM = 2;
const MAX_LAT = 85.05112878;
const EARTH_R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** World pixel at zoom z for a latitude and longitude. */
export function project(lat, lon, z) {
  const scale = TILE * 2 ** z;
  const la = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  const s = Math.sin(rad(la));
  return {
    x: ((lon + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale,
  };
}

export function unproject(x, y, z) {
  const scale = TILE * 2 ** z;
  const lon = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  return { lat: deg(Math.atan(Math.sinh(n))), lon };
}

/** Metres covered by one pixel at this latitude and zoom. */
export const metresPerPixel = (lat, z) => (Math.cos(rad(lat)) * 2 * Math.PI * 6378137) / (TILE * 2 ** z);

/** Great-circle distance in metres. */
export function distance(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Compass direction from a to b, as "N", "NE" and so on. */
export function direction(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  const bearing = (deg(Math.atan2(y, x)) + 360) % 360;
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(bearing / 45) % 8];
}

/**
 * How far a shared position may be from the true spot. Meshtastic keeps the top `bits` bits
 * of latitude and longitude (1e-7 degree units) and moves the point to the middle of that
 * square; 0 means exact (or not said). Same rule as the channel precision text.
 */
export function precisionMetres(bits) {
  if (!bits || bits >= 32) return 0;
  return 2 ** (31 - bits) * 1e-7 * 111320;
}

/** A position from Meshtastic's Position message, or null when it holds no usable point. */
export function fromPosition(p) {
  if (!p) return null;
  const lat = (p.latitude_i ?? 0) * 1e-7;
  const lon = (p.longitude_i ?? 0) * 1e-7;
  if (!lat && !lon) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return {
    lat, lon,
    alt: p.altitude ?? p.altitude_hae ?? undefined,
    t: p.time || p.timestamp || 0,
    bits: p.precision_bits || 0,
  };
}

/** The smallest zoom (most detail) at which every point fits in w × h pixels. */
export function fitZoom(points, w, h, pad = 40) {
  if (!points.length) return { center: null, zoom: MIN_ZOOM };
  let minLat = 90; let maxLat = -90; let minLon = 180; let maxLon = -180;
  for (const p of points) {
    minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
    minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon);
  }
  const center = { lat: (minLat + maxLat) / 2, lon: (minLon + maxLon) / 2 };
  for (let z = 15; z > MIN_ZOOM; z--) {
    const a = project(maxLat, minLon, z);
    const b = project(minLat, maxLon, z);
    if (b.x - a.x <= w - pad * 2 && b.y - a.y <= h - pad * 2) return { center, zoom: z };
  }
  return { center, zoom: MIN_ZOOM };
}

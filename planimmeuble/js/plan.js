// Plan data: shapes, loading, and 2D geometry in plan metres.
//
// Plan frame: x runs along the street, y runs into the lot, origin at the street-left
// lot corner. three.js frame: X = x - 12.25, Z = -(y - 12.4), Y up.
//
// @typedef {[number, number]} Pt
// @typedef {{pts: Pt[], faces: ('ext'|number|null)[]}} Ring      faces[i] tags edge i -> i+1
// @typedef {Ring[]} WallPoly                                      ring 0 outer, others holes
// @typedef {{hinge: Pt, closed: Pt, open: Pt, width: number, sides: string[]}} Door
// @typedef {{a: Pt, b: Pt, width: number, depth: number, kind: 'window'|'french'|'shop'|'vent', sides: string[]}} Win
// @typedef {{id: number, label: string|null, type: string|null, poly: Pt[], holes: Pt[][], area: number}} Room
// @typedef {{outer: Pt[], holes: Pt[][]}} Outline
// @typedef {{id: string, name: string, level: number, height: number, walls: WallPoly[], doors: Door[],
//            windows: Win[], rooms: Room[], stair_lines: Pt[][], markings: Pt[][], footprint: Outline[],
//            rails: [Pt, Pt][], roof?: Outline[]}} Floor

export const FLOOR_IDS = ['sous-sol', 'rdc', 'etage1', 'etage2', 'etage3', 'etage4', 'terrasse'];
export const SLAB = 0.2;

export const wx = (x) => x - 12.25;
export const wz = (y) => -(y - 12.4);
export const planX = (X) => X + 12.25;
export const planY = (Z) => 12.4 - Z;

export async function loadJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

/** Loads floors.json and every floor file (about 200 KB in all). */
export async function loadFloors(base) {
  const list = await loadJSON(`${base}floors.json`);
  const floors = await Promise.all(list.map((f) => loadJSON(`${base}${f.id}.json`)));
  return floors.map((f, i) => ({ ...f, level: list[i].level, height: list[i].height }));
}

// ---------------------------------------------------------------- 2D helpers

export function signedArea(pts) {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function perimeter(pts) {
  let s = 0;
  for (let i = 0, n = pts.length; i < n; i++) s += dist(pts[i], pts[(i + 1) % n]);
  return s;
}

export const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

export function pointInRing(p, pts) {
  let inside = false;
  const [x, y] = p;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInRoom(p, room) {
  if (!pointInRing(p, room.poly)) return false;
  for (const h of room.holes || []) if (pointInRing(p, h)) return false;
  return true;
}

export function pointInWall(p, poly) {
  if (!pointInRing(p, poly[0].pts)) return false;
  for (let i = 1; i < poly.length; i++) if (pointInRing(p, poly[i].pts)) return false;
  return true;
}

export function distToSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export function bbox(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x; if (y < y0) y0 = y;
    if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

/** Douglas-Peucker on an open polyline. */
export function simplifyLine(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let best = -1, bd = tol;
    for (let k = i + 1; k < j; k++) {
      const d = distToSeg(pts[k], pts[i], pts[j]);
      if (d > bd) { bd = d; best = k; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([i, best], [best, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/**
 * Simplifies a tagged ring without merging edges of different tags: each run of equal
 * tags is simplified on its own, so every kept edge still faces one thing.
 */
export function simplifyRing(ring, tol) {
  const { pts, faces } = ring;
  const n = pts.length;
  if (n < 8) return ring;
  // start at a tag change so runs do not wrap around
  let start = 0;
  for (let i = 0; i < n; i++) if (faces[i] !== faces[(i + n - 1) % n]) { start = i; break; }
  const outPts = [], outFaces = [];
  let i = 0;
  while (i < n) {
    const tag = faces[(start + i) % n];
    let j = i;
    while (j < n && faces[(start + j) % n] === tag) j++;
    const run = [];
    for (let k = i; k <= j; k++) run.push(pts[(start + k) % n]);
    const s = simplifyLine(run, tol);
    for (let k = 0; k < s.length - 1; k++) { outPts.push(s[k]); outFaces.push(tag); }
    i = j;
  }
  return outPts.length >= 3 ? { pts: outPts, faces: outFaces } : ring;
}

/** Mean thickness of a wall polygon: 2 * area / perimeter. */
export function meanThickness(poly) {
  const a = Math.abs(signedArea(poly[0].pts)) - poly.slice(1).reduce((s, r) => s + Math.abs(signedArea(r.pts)), 0);
  const p = poly.reduce((s, r) => s + perimeter(r.pts), 0);
  return (2 * a) / p;
}

/** Dominant edge direction (radians, modulo 90 degrees) of a polygon, length weighted. */
export function dominantAngle(pts) {
  const bins = new Float64Array(90);
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    const l = dist(p, q);
    if (l < 0.05) continue;
    let deg = (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI;
    deg = ((deg % 90) + 90) % 90;
    bins[Math.round(deg) % 90] += l;
  }
  let best = 0;
  for (let d = 1; d < 90; d++) if (bins[d] > bins[best]) best = d;
  const deg = best > 45 ? best - 90 : best;
  return (deg * Math.PI) / 180;
}

/** A point inside a polygon: the middle of the widest horizontal chord through its centre line. */
export function interiorPoint(pts) {
  const b = bbox(pts);
  let best = null, bw = -1;
  for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    const y = b.y0 + (b.y1 - b.y0) * f;
    const xs = [];
    for (let i = 0, n = pts.length; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      if ((p[1] > y) !== (q[1] > y)) xs.push(p[0] + ((y - p[1]) * (q[0] - p[0])) / (q[1] - p[1]));
    }
    xs.sort((u, v) => u - v);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > bw) { bw = xs[i + 1] - xs[i]; best = [(xs[i] + xs[i + 1]) / 2, y]; }
    }
  }
  return best || [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
}

/** Stable small integer hash for deterministic choices. */
export function hash(n) {
  let h = (n | 0) * 2654435761;
  h ^= h >>> 15;
  return Math.abs(h);
}

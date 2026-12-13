// Turns one floor's plan data into static geometry and collision segments.
//
// Vertical layout of floor f: its slab spans [level - 0.2, level], its walls rise from the
// slab bottom to the clear ceiling (level + height - 0.2), where the next floor's slab
// starts. So floors stack without gaps and the façade reads as one surface.
import * as THREE from 'three';
import { Buckets } from './mesh.js';
import {
  SLAB, wx, wz, signedArea, pointInRoom, pointInWall, bbox, dist, distToSeg, simplifyRing,
  simplifyLine, meanThickness, dominantAngle, interiorPoint,
} from './plan.js';
import { ROOM_KINDS, EXT, WINDOW_KINDS, DOOR_HEAD, EXTERIOR, roomKind } from './rooms.js';

const HOUSING_CLEAR = 2.6;     // stair housing on the roof
const PARAPET = 1.0;
const RAIL_H = 1.0;
const SLIVER = 0.06;           // wall polygons thinner than this are drawing noise (the street arc on the RDC sheet)

const W = (p, y) => [wx(p[0]), y, wz(p[1])];
const wn = (nx, ny) => [nx, 0, -ny];                 // plan normal -> world normal
const yawOf = (ux, uy) => Math.atan2(uy, ux);        // box local +X along plan (ux, uy)

/**
 * @returns {{
 *   floor, index, kinds: Map<number,string>, y0: number, clear: number,
 *   structure: THREE.Group, ceiling: THREE.Group, capMesh: THREE.Mesh|null, floorMeshes: THREE.Mesh[],
 *   colliders: number[][], roomAt: (p:number[]) => object|null, walls: object[]
 * }}
 */
export function buildFloor(floors, index, materials) {
  const floor = floors[index];
  const isRoof = floor.id === 'terrasse';
  const level = floor.level;
  const y0 = level - SLAB;
  const clear = isRoof ? HOUSING_CLEAR : floor.height - SLAB;
  const top = level + clear;
  const ext = EXTERIOR(floor.id);
  const kinds = new Map(floor.rooms.map((r) => [r.id, roomKind(floor.id, r.type)]));
  const roomsById = new Map(floor.rooms.map((r) => [r.id, r]));
  const roomBoxes = floor.rooms.map((r) => ({ r, b: bbox(r.poly) }));
  const roomAt = (p) => {
    for (const { r, b } of roomBoxes) {
      if (p[0] < b.x0 || p[0] > b.x1 || p[1] < b.y0 || p[1] > b.y1) continue;
      if (pointInRoom(p, r)) return r;
    }
    return null;
  };
  const wallMatOfKind = (kind) => {
    const w = ROOM_KINDS[kind].wall;
    return w === EXT ? ext : w;
  };
  // exterior faces on the lot line are party walls: plain render on every floor
  const lotEdges = floor.lot.map((p, i) => [p, floor.lot[(i + 1) % floor.lot.length]]);
  const onLot = (p, q) => {
    const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    return lotEdges.some(([a, b]) => distToSeg(m, a, b) < 0.35);
  };
  const faceMat = (tag, p, q) => {
    let m = 'plaster';
    if (tag === 'ext') m = ext;
    else if (typeof tag === 'number' && roomsById.has(tag)) m = wallMatOfKind(kinds.get(tag));
    return m === ext && p && onLot(p, q) ? 'render' : m;
  };
  const sideMat = (p) => {
    const r = roomAt(p);
    return r ? wallMatOfKind(kinds.get(r.id)) : ext;
  };

  const B = new Buckets();
  const C = new Buckets();      // walk-mode ceiling pieces (the roof housing's lid)
  const colliders = [];
  const seg = (a, b) => colliders.push([a[0], a[1], b[0], b[1]]);
  const ring = (pts, closed = true) => {
    for (let i = 0; i < pts.length - (closed ? 0 : 1); i++) seg(pts[i], pts[(i + 1) % pts.length]);
  };
  const rect = (c, ux, uy, len, thick) => {
    const hx = len / 2, hy = thick / 2, nx = -uy, ny = ux;
    const P = (s, t) => [c[0] + ux * s + nx * t, c[1] + uy * s + ny * t];
    ring([P(-hx, -hy), P(hx, -hy), P(hx, hy), P(-hx, hy)]);
  };

  // ------------------------------------------------------------------ walls
  const walls = floor.walls
    .filter((poly) => meanThickness(poly) >= SLIVER)
    .map((poly) => poly.map((r) => simplifyRing(r, 0.012)));
  const wallBoxes = walls.map((poly) => ({ poly, b: bbox(poly[0].pts) }));
  const inWall = (p) => wallBoxes.some(({ poly, b }) =>
    p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.y0 && p[1] <= b.y1 && pointInWall(p, poly));

  for (const poly of walls) {
    extrudeSides(B, poly, y0, top, (ri, ei) => {
      const pts = poly[ri].pts;
      return faceMat(poly[ri].faces[ei], pts[ei], pts[(ei + 1) % pts.length]);
    });
    cap(B, 'cap', poly.map((r) => r.pts), top, +1);
    for (const r of poly) ring(r.pts);
  }

  // ------------------------------------------------------------------ slabs and floors
  const floorKeys = new Set();
  const outlines = isRoof ? floor.roof : floor.footprint;
  for (const o of outlines) {
    const rings = [o.outer, ...o.holes];
    extrudeSides(B, rings.map((pts) => ({ pts })), y0, level - 0.01, () => ext);
    cap(B, isRoof ? 'pavement' : 'sill', rings, level - 0.01, +1);
    cap(B, 'ceiling', rings, y0, -1);
  }
  if (floor.id === 'rdc') {
    // the basement rises 1.25 m above the street; its roof is the podium the RDC stands on
    const podium = podiumRing(floors[0]);
    cap(B, 'sill', [podium], level - 0.01, +1);
    cap(B, 'ceiling', [podium], y0, -1);
    ring(simplifyLine(podium, 0.03));
  }
  for (const r of floor.rooms) {
    const kind = kinds.get(r.id);
    const def = ROOM_KINDS[kind];
    if (!def.floor) continue;
    const rings = [r.poly, ...(r.holes || [])];
    const key = def.floor;
    floorKeys.add(key);
    cap(B, key, rings, level, +1);
    if (!pointInsideOutlines(r, outlines)) {
      // outdoor rooms carry their own slab
      extrudeSides(B, rings.map((pts) => ({ pts })), y0, level, () => ext);
      cap(B, 'ceiling', rings, y0, -1);
    }
  }
  for (const r of floor.rooms) {
    if (!ROOM_KINDS[kinds.get(r.id)].walk) ring(simplifyLine(r.poly, 0.02));
  }

  // ------------------------------------------------------------------ windows
  for (const w of floor.windows) buildWindow(B, w, level, y0, top, sideMat, rect);

  // ------------------------------------------------------------------ doors
  for (const d of floor.doors) buildDoor(B, d, level, top, inWall, sideMat, rect);

  // ------------------------------------------------------------------ glass rails
  for (const line of chainRails(floor.rails)) {
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i], b = line[i + 1];
      const len = dist(a, b);
      if (len < 0.05) continue;
      const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
      const c = W([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 0);
      const yaw = yawOf(ux, uy);
      B.box('glass', c[0], level + 0.06 + (RAIL_H - 0.1) / 2, c[2], len, RAIL_H - 0.1, 0.014, yaw);
      B.box('alu', c[0], level + RAIL_H - 0.02, c[2], len + 0.03, 0.04, 0.05, yaw);
      B.box('alu', c[0], level + 0.03, c[2], len + 0.03, 0.06, 0.06, yaw);
      seg(a, b);
    }
  }

  // ------------------------------------------------------------------ stairs
  const next = floors[index + 1];
  if (next && next.rooms.some((r) => r.type === 'escalier')) {
    for (const r of floor.rooms) {
      if (r.type === 'escalier') buildStair(B, r, floor, level, clear, next.level - level, rect);
    }
  }

  // ------------------------------------------------------------------ basement bay lines
  for (const m of floor.markings) {
    let len = 0;
    for (let i = 0; i < m.length - 1; i++) len += dist(m[i], m[i + 1]);
    if (len < 0.6) continue;
    const pts = simplifyLine(m, 0.02);
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], l = dist(a, b);
      if (l < 0.02) continue;
      const c = W([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], level + 0.004);
      B.box({ top: 'paint_line' }, c[0], c[1], c[2], l + 0.1, 0.008, 0.1, yawOf((b[0] - a[0]) / l, (b[1] - a[1]) / l));
    }
  }

  // ------------------------------------------------------------------ roof: parapet and housing lid
  if (isRoof) {
    for (const o of floor.roof) buildParapet(B, o.outer, level, ext, seg);
    for (const o of floor.footprint) {
      const rings = [o.outer, ...o.holes];
      extrudeSides(C, rings.map((pts) => ({ pts })), top, top + SLAB, () => ext);
      cap(C, 'cap', rings, top + SLAB, +1);
      cap(C, 'ceiling', rings, top, -1);
    }
  }

  const structure = B.build(materials);
  const ceiling = C.build(materials);
  const capMesh = structure.children.find((m) => m.name === 'cap') || null;
  if (capMesh) capMesh.userData.cap = true;
  const floorMeshes = structure.children.filter((m) => floorKeys.has(m.name));
  return { floor, index, kinds, y0, clear, structure, ceiling, capMesh, floorMeshes, colliders, roomAt, walls };
}

// ---------------------------------------------------------------------- pieces

/** Side faces of a polygon (outer ring + holes), each edge with its own material. */
function extrudeSides(B, rings, ya, yb, matOf) {
  rings.forEach((r, ri) => {
    const pts = r.pts;
    const ccw = signedArea(pts) > 0;
    // outward from the solid: right of each edge for a CCW outer ring, left for a CCW hole
    const outRight = ri === 0 ? ccw : !ccw;
    for (let i = 0, n = pts.length; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      const dx = q[0] - p[0], dy = q[1] - p[1];
      const l = Math.hypot(dx, dy);
      if (l < 1e-4) continue;
      const nrm = outRight ? wn(dy / l, -dx / l) : wn(-dy / l, dx / l);
      const key = matOf(ri, i);
      if (!key) continue;
      B.quad(key, W(p, ya), W(q, ya), W(q, yb), W(p, yb), nrm);
    }
  });
}

/** Horizontal face over rings (outer first, then holes) at height y, facing up (+1) or down (-1). */
function cap(B, key, rings, y, dir) {
  const contour = rings[0].map((p) => new THREE.Vector2(p[0], p[1]));
  const holes = rings.slice(1).map((h) => h.map((p) => new THREE.Vector2(p[0], p[1])));
  const tris = THREE.ShapeUtils.triangulateShape(contour, holes);
  const all = contour.concat(...holes);
  const want = [0, dir, 0];
  for (const [a, b, c] of tris) {
    B.tri(key, W([all[a].x, all[a].y], y), W([all[b].x, all[b].y], y), W([all[c].x, all[c].y], y), want);
  }
}

function pointInsideOutlines(room, outlines) {
  // a room belongs to the indoor slab when a point well inside it is inside the footprint
  const p = interiorPoint(room.poly);
  return outlines.some((o) => pointInWall(p, [{ pts: o.outer }, ...o.holes.map((h) => ({ pts: h }))]));
}

function podiumRing(basement) {
  let best = null, ba = 0;
  for (const poly of basement.walls) {
    const a = Math.abs(signedArea(poly[0].pts));
    if (a > ba) { ba = a; best = poly[0].pts; }
  }
  return simplifyLine(best, 0.01);
}

function buildWindow(B, w, level, y0, top, sideMat, rect) {
  const k = WINDOW_KINDS[w.kind] || WINDOW_KINDS.window;
  const len = dist(w.a, w.b);
  if (len < 0.1) return;
  const ux = (w.b[0] - w.a[0]) / len, uy = (w.b[1] - w.a[1]) / len;
  const nx = uy, ny = -ux;                          // box local +Z (front)
  const mid = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
  const depth = Math.max(0.12, w.depth);
  const c = W(mid, 0);
  const yaw = yawOf(ux, uy);
  const front = sideMat([mid[0] + nx * (depth / 2 + 0.12), mid[1] + ny * (depth / 2 + 0.12)]);
  const back = sideMat([mid[0] - nx * (depth / 2 + 0.12), mid[1] - ny * (depth / 2 + 0.12)]);
  const sill = level + k.sill, head = level + k.head;
  const L = len + 0.04;
  if (sill > y0 + 0.01) B.box({ top: 'sill', front, back, side: null }, c[0], (y0 + sill) / 2, c[2], L, sill - y0, depth);
  if (head < top - 0.01) B.box({ top: 'cap', bottom: 'plaster', front, back, side: null }, c[0], (head + top) / 2, c[2], L, top - head, depth);
  // aluminium frame in the middle of the wall, glass inside it
  const f = 0.05, fd = 0.07, h = head - sill;
  const cy = (sill + head) / 2;
  const at = (s) => [c[0] + ux * s, c[2] - uy * s];
  for (const s of [-(len / 2 - f / 2), len / 2 - f / 2]) {
    const [x, z] = at(s);
    B.box('alu', x, cy, z, f, h, fd, yaw);
  }
  B.box('alu', c[0], head - f / 2, c[2], len, f, fd, yaw);
  B.box('alu', c[0], sill + f / 2, c[2], len, f, fd, yaw);
  const panes = Math.max(1, Math.round(len / k.mullionEvery));
  for (let i = 1; i < panes; i++) {
    const [x, z] = at(-len / 2 + (len * i) / panes);
    B.box('alu', x, cy, z, f * 0.8, h, fd * 0.8, yaw);
  }
  B.box('glass', c[0], cy, c[2], len - f, h - f, 0.012, yaw);
  rect(mid, ux, uy, len, depth);
}

function buildDoor(B, d, level, top, inWall, sideMat, rect) {
  const w = dist(d.hinge, d.closed);
  if (w < 0.3) return;
  const ux = (d.closed[0] - d.hinge[0]) / w, uy = (d.closed[1] - d.hinge[1]) / w;
  const lo = dist(d.hinge, d.open) || 1;
  const vx = (d.open[0] - d.hinge[0]) / lo, vy = (d.open[1] - d.hinge[1]) / lo;
  // probe the wall body on the side away from the leaf, just past each jamb
  let s0 = Infinity, s1 = -Infinity;
  for (const [p, sgn] of [[d.hinge, -1], [d.closed, 1]]) {
    const q = [p[0] + ux * sgn * 0.05, p[1] + uy * sgn * 0.05];
    for (let s = -0.06; s <= 0.6; s += 0.01) {
      if (inWall([q[0] - vx * s, q[1] - vy * s])) { s0 = Math.min(s0, s); s1 = Math.max(s1, s); }
    }
  }
  const entry = (d.sides || []).some((s) => s === 'palier' || s === 'escalier');
  const mat = entry ? 'walnut' : 'white_lacquer';
  const mid = [(d.hinge[0] + d.closed[0]) / 2, (d.hinge[1] + d.closed[1]) / 2];
  const yawU = yawOf(ux, uy);
  const headY = level + DOOR_HEAD;
  if (s1 > s0) {
    const t = s1 - s0 + 0.01, off = (s0 + s1) / 2;
    const cx = mid[0] - vx * off, cy = mid[1] - vy * off;
    const c = W([cx, cy], 0);
    const front = sideMat([cx + uy * (t / 2 + 0.12), cy - ux * (t / 2 + 0.12)]);
    const back = sideMat([cx - uy * (t / 2 + 0.12), cy + ux * (t / 2 + 0.12)]);
    if (headY < top - 0.01) B.box({ top: 'cap', bottom: mat, front, back, side: null }, c[0], (headY + top) / 2, c[2], w + 0.06, top - headY, t, yawU);
    // linings on both jambs and under the head
    for (const s of [-w / 2 + 0.015, w / 2 - 0.015]) {
      const p = W([cx + ux * s, cy + uy * s], 0);
      B.box(mat, p[0], level + DOOR_HEAD / 2, p[2], 0.03, DOOR_HEAD, t + 0.02, yawU);
    }
    B.box(mat, c[0], headY - 0.015, c[2], w, 0.03, t + 0.02, yawU);
    // architraves on both faces
    for (const face of [s0 - 0.012, s1 + 0.012]) {
      const fx = mid[0] - vx * face, fy = mid[1] - vy * face;
      for (const s of [-w / 2 - 0.035, w / 2 + 0.035]) {
        const p = W([fx + ux * s, fy + uy * s], 0);
        B.box(mat, p[0], level + (DOOR_HEAD + 0.07) / 2, p[2], 0.07, DOOR_HEAD + 0.07, 0.015, yawU);
      }
      const p = W([fx, fy], 0);
      B.box(mat, p[0], headY + 0.035, p[2], w + 0.14, 0.07, 0.015, yawU);
    }
  }
  // the leaf, open as drawn
  const leafW = w - 0.02;
  const lc = [d.hinge[0] + vx * (leafW / 2) + ux * 0.025, d.hinge[1] + vy * (leafW / 2) + uy * 0.025];
  const p = W(lc, 0);
  const yawV = yawOf(vx, vy);
  B.box(mat, p[0], level + 0.01 + 1.05, p[2], leafW, 2.1, 0.04, yawV);
  const hp = W([d.hinge[0] + vx * (leafW - 0.07) + ux * 0.025, d.hinge[1] + vy * (leafW - 0.07) + uy * 0.025], 0);
  B.box('chrome', hp[0], level + 1.0, hp[2], 0.14, 0.02, 0.11, yawV);
  rect(lc, vx, vy, leafW, 0.06);
}

function buildStair(B, room, floor, level, clear, rise, rect) {
  const ang = dominantAngle(room.poly);
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const toL = (p) => [p[0] * ca + p[1] * sa, -p[0] * sa + p[1] * ca];
  const toP = (u, v) => [u * ca - v * sa, u * sa + v * ca];
  const loc = room.poly.map(toL);
  const b = bbox(loc);
  // long axis v, short axis u
  let u0 = b.x0, u1 = b.x1, v0 = b.y0, v1 = b.y1;
  let swap = false;
  if (u1 - u0 > v1 - v0) { swap = true; [u0, u1, v0, v1] = [v0, v1, u0, u1]; }
  const P = (u, v) => (swap ? toP(v, u) : toP(u, v));
  const width = u1 - u0, length = v1 - v0;
  // the arrival end is the one nearest the stair's door
  const rb = bbox(room.poly);
  const off = (d) => {
    const m = [(d.hinge[0] + d.closed[0]) / 2, (d.hinge[1] + d.closed[1]) / 2];
    return Math.hypot(Math.max(rb.x0 - m[0], 0, m[0] - rb.x1), Math.max(rb.y0 - m[1], 0, m[1] - rb.y1));
  };
  const door = floor.doors.filter((d) => off(d) < 0.5).sort((a, b) => off(a) - off(b))[0];
  let startAtV0 = true;
  if (door) {
    const dm = toL([(door.hinge[0] + door.closed[0]) / 2, (door.hinge[1] + door.closed[1]) / 2]);
    const dv = swap ? dm[0] : dm[1];
    startAtV0 = Math.abs(dv - v0) <= Math.abs(dv - v1);
  }
  const V = (t) => (startAtV0 ? v0 + t : v1 - t);    // distance from the arrival end
  const arrive = Math.min(1.0, length * 0.3), landing = Math.min(1.0, length * 0.28);
  const run = length - arrive - landing;
  const risers = 9, treads = risers - 1, tread = run / treads, rh = rise / (2 * risers);
  const core = 0.1, half = (width - core) / 2;
  const o = P(0, 0), e = P(0, 1);
  const vdx = e[0] - o[0], vdy = e[1] - o[1];
  const yaw = yawOf(vdx, vdy);                        // box local x along v, local z along u
  const block = (ua, ub, ta, tb, h) => {
    const w = W(P((ua + ub) / 2, (V(ta) + V(tb)) / 2), 0);
    B.box({ top: 'travertine', side: 'plaster', bottom: null }, w[0], level + h / 2, w[2], Math.abs(tb - ta), h, ub - ua, yaw);
  };
  // flight A on the far half rises from the arrival zone to the landing
  for (let i = 1; i <= treads; i++) block(u1 - half, u1, arrive + (i - 1) * tread, arrive + i * tread, i * rh);
  block(u0, u1, arrive + run, length, risers * rh);
  // flight B on the near half climbs back towards the arrival end
  for (let i = 1; i <= treads; i++) {
    const h = (risers + i) * rh;
    if (h > clear + 0.01) break;
    block(u0, u0 + half, arrive + run - i * tread, arrive + run - (i - 1) * tread, h);
  }
  const cc = W(P((u0 + u1) / 2, (V(arrive) + V(arrive + run)) / 2), 0);
  B.box('plaster', cc[0], level + clear / 2, cc[2], run, clear, core, yaw);
  // block the flights and landing, keep the arrival zone walkable
  rect(P((u0 + u1) / 2, (V(arrive) + V(length)) / 2), vdx, vdy, length - arrive, width);
}

function buildParapet(B, outer, level, ext, seg) {
  const pts = simplifyLine([...outer, outer[0]], 0.03).slice(0, -1);
  const ccw = signedArea(pts) > 0;
  const t = 0.15;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const l = dist(a, b);
    if (l < 0.02) continue;
    const ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
    const inx = ccw ? -uy : uy, iny = ccw ? ux : -ux;    // inward normal
    const c = W([(a[0] + b[0]) / 2 + inx * t / 2, (a[1] + b[1]) / 2 + iny * t / 2], 0);
    B.box({ top: 'cap', side: ext }, c[0], level + PARAPET / 2, c[2], l + t, PARAPET, t, yawOf(ux, uy));
    seg([a[0] + inx * t, a[1] + iny * t], [b[0] + inx * t, b[1] + iny * t]);
  }
}

/** Joins the dashed balustrade strokes of the drawing into continuous polylines. */
export function chainRails(segs, gap = 0.6) {
  const used = new Uint8Array(segs.length);
  const lines = [];
  const extend = (chain) => {
    for (;;) {
      const end = chain[chain.length - 1], prev = chain[chain.length - 2];
      const dx = end[0] - prev[0], dy = end[1] - prev[1], dl = Math.hypot(dx, dy) || 1;
      let best = -1, bd = gap, flip = false;
      segs.forEach((s, j) => {
        if (used[j]) return;
        for (const f of [false, true]) {
          const near = f ? s[1] : s[0], far = f ? s[0] : s[1];
          const d = dist(end, near);
          if (d >= bd) continue;
          const ex = far[0] - end[0], ey = far[1] - end[1], el = Math.hypot(ex, ey) || 1;
          if ((ex * dx + ey * dy) / (el * dl) < Math.cos((50 * Math.PI) / 180)) continue;
          bd = d; best = j; flip = f;
        }
      });
      if (best < 0) return;
      used[best] = 1;
      const s = segs[best];
      chain.push(flip ? s[1] : s[0], flip ? s[0] : s[1]);
    }
  };
  segs.forEach((s, i) => {
    if (used[i]) return;
    used[i] = 1;
    const chain = [s[0], s[1]];
    extend(chain);
    chain.reverse();
    extend(chain);
    const line = simplifyLine(chain, 0.06);
    let len = 0;
    for (let k = 0; k < line.length - 1; k++) len += dist(line[k], line[k + 1]);
    if (len >= 0.3) lines.push(line);
  });
  return lines;
}

// ---------------------------------------------------------------------- site

/** Ground with the building's podium cut out, the street and the pavement. */
export function buildSite(floors, materials) {
  const B = new Buckets();
  const podium = podiumRing(floors[0]);
  const R = 140;
  const outer = [[-R, -R], [R, -R], [R, R], [-R, R]].map(([x, y]) => [x + 12.25, y + 12.4]);
  // ground stops at the street edge of the pavement
  cap(B, 'ground', [outer.map(([x, y]) => [x, Math.max(y, 0.6)]), podium], 0, +1);
  const street = [[-R + 12.25, -14.2], [R + 12.25, -14.2], [R + 12.25, -2.2], [-R + 12.25, -2.2]];
  cap(B, 'asphalt', [street], 0, +1);
  const walk = [[-R + 12.25, -2.2], [R + 12.25, -2.2], [R + 12.25, 0.72], [-R + 12.25, 0.72]];
  cap(B, 'pavement', [walk], 0.12, +1);
  extrudeSides(B, [{ pts: walk }], 0, 0.12, (ri, ei) => (ei === 0 ? 'kerb' : null));
  const far = [[-R + 12.25, -R + 12.4], [R + 12.25, -R + 12.4], [R + 12.25, -14.2], [-R + 12.25, -14.2]];
  cap(B, 'ground', [far], 0, +1);
  const group = B.build(materials);
  group.traverse((m) => { if (m.isMesh) m.castShadow = false; });
  return group;
}

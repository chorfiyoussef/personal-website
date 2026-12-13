// Furniture layout: fits pieces to each room polygon, deterministically.
//
// Each room is rasterised at 5 cm in its own frame (aligned with its dominant wall
// direction). Cells carry flags: outside the room, a door's swing and approach, the zone in
// front of a window, furniture already placed, and clearance kept for it. A piece is placed
// by scoring every wall-backed position of its footprint (summed-area tables keep each
// test O(1)) and skipped when nothing fits.
//
// Output, per room: Piece records in plan metres, consumed by furniture.js.
// @typedef {{kind: string, at: number[], front: number[], w: number, d: number, solid?: boolean,
//            y?: number, opts?: object}} Piece
// @typedef {{at: number[], y: number, kind: 'pendant'|'spot'|'tube'}} Light
import { dominantAngle, pointInRoom, bbox, dist, hash, interiorPoint } from './plan.js';

const CELL = 0.05;
const OUT = 1, DOOR = 2, WIN = 4, FRENCH = 8, USED = 16, CLEAR = 32;
const SOLID = OUT | DOOR | FRENCH | USED | CLEAR;   // a new piece may not stand on any of these
const GROUP = OUT | DOOR | FRENCH | USED;           // pieces placed inside their own group's clearance
const OPEN = OUT | USED;                            // what blocks a clearance zone

/** A spot is a footprint against a wall, in its own frame: `a` along the wall (unit `ua`, 0 at
 *  its left end looking out from the wall) and `d` away from the wall (unit `ud`, 0 at the wall).
 *  W is its length along the wall and D its depth. */
class Grid {
  constructor(room, floor) {
    this.room = room;
    const ang = dominantAngle(room.poly);
    this.c = Math.cos(ang); this.s = Math.sin(ang);
    const loc = room.poly.map((p) => this.toL(p));
    const b = bbox(loc);
    this.u0 = b.x0 - 2 * CELL; this.v0 = b.y0 - 2 * CELL;
    this.nu = Math.ceil((b.x1 - b.x0) / CELL) + 4;
    this.nv = Math.ceil((b.y1 - b.y0) / CELL) + 4;
    this.f = new Uint8Array(this.nu * this.nv).fill(OUT);
    let su = 0, sv = 0, n = 0;
    for (let j = 0; j < this.nv; j++) for (let i = 0; i < this.nu; i++) {
      const u = this.u0 + (i + 0.5) * CELL, v = this.v0 + (j + 0.5) * CELL;
      if (pointInRoom(this.toP(u, v), room)) { this.f[j * this.nu + i] = 0; su += u; sv += v; n++; }
    }
    this.cells = n;
    this.sums = new Map();
    this.version = 0;
    this.markOpenings(floor);
    // the in-room cell nearest the centroid of the room's cells
    const cu = su / Math.max(n, 1), cv = sv / Math.max(n, 1);
    let best = null, bd = Infinity;
    for (let j = 0; j < this.nv; j++) for (let i = 0; i < this.nu; i++) {
      if (this.f[j * this.nu + i] & OUT) continue;
      const u = this.u0 + (i + 0.5) * CELL, v = this.v0 + (j + 0.5) * CELL;
      const d = (u - cu) ** 2 + (v - cv) ** 2;
      if (d < bd) { bd = d; best = [u, v]; }
    }
    this.center = best ? this.toP(...best) : interiorPoint(room.poly);
  }

  toL(p) { return [p[0] * this.c + p[1] * this.s, -p[0] * this.s + p[1] * this.c]; }
  toP(u, v) { return [u * this.c - v * this.s, u * this.s + v * this.c]; }
  dirP(du, dv) { return [du * this.c - dv * this.s, du * this.s + dv * this.c]; }

  forCells(fn) {
    for (let j = 0; j < this.nv; j++) for (let i = 0; i < this.nu; i++) {
      const k = j * this.nu + i;
      if (this.f[k] & OUT) continue;
      fn(k, this.toP(this.u0 + (i + 0.5) * CELL, this.v0 + (j + 0.5) * CELL));
    }
  }

  markOpenings(floor) {
    const rb = bbox(this.room.poly);
    const near = (p, m) => p[0] > rb.x0 - m && p[0] < rb.x1 + m && p[1] > rb.y0 - m && p[1] < rb.y1 + m;
    for (const d of floor.doors) {
      const w = dist(d.hinge, d.closed);
      const m = [(d.hinge[0] + d.closed[0]) / 2, (d.hinge[1] + d.closed[1]) / 2];
      if (!near(m, 1.5)) continue;
      const lo = dist(d.hinge, d.open) || 1;
      const vx = (d.open[0] - d.hinge[0]) / lo, vy = (d.open[1] - d.hinge[1]) / lo;
      const ux = (d.closed[0] - d.hinge[0]) / w, uy = (d.closed[1] - d.hinge[1]) / w;
      // the leaf's swing, and a 0.7 m passage straight through the opening on both sides
      this.forCells((k, p) => {
        const hx = p[0] - d.hinge[0], hy = p[1] - d.hinge[1];
        const swing = Math.hypot(hx, hy) < w + 0.08 && hx * vx + hy * vy > -0.05;
        const mx = p[0] - m[0], my = p[1] - m[1];
        const passage = Math.abs(mx * ux + my * uy) <= w / 2 + 0.05 && Math.abs(mx * vx + my * vy) <= 0.7;
        if (swing || passage) this.f[k] |= DOOR;
      });
    }
    for (const win of floor.windows) {
      const len = dist(win.a, win.b);
      const m = [(win.a[0] + win.b[0]) / 2, (win.a[1] + win.b[1]) / 2];
      if (!near(m, 1.5) || len < 0.1) continue;
      const ux = (win.b[0] - win.a[0]) / len, uy = (win.b[1] - win.a[1]) / len;
      const full = win.kind === 'french' || win.kind === 'shop';
      const zone = full ? 0.9 : 0.6, bit = full ? FRENCH : WIN;
      this.forCells((k, p) => {
        const dx = p[0] - m[0], dy = p[1] - m[1];
        const along = Math.abs(dx * ux + dy * uy), perp = Math.abs(-dx * uy + dy * ux);
        if (along <= len / 2 + 0.05 && perp <= win.depth / 2 + zone) this.f[k] |= bit;
      });
    }
  }

  sum(mask) {
    let e = this.sums.get(mask);
    if (e && e.version === this.version) return e.S;
    const { nu, nv, f } = this;
    const S = new Int32Array((nu + 1) * (nv + 1));
    for (let j = 0; j < nv; j++) {
      let row = 0;
      for (let i = 0; i < nu; i++) {
        row += f[j * nu + i] & mask ? 1 : 0;
        S[(j + 1) * (nu + 1) + i + 1] = S[j * (nu + 1) + i + 1] + row;
      }
    }
    this.sums.set(mask, { S, version: this.version });
    return S;
  }

  /** Flagged cells (any bit of mask) in a cell rect; cells off the grid count as OUT. */
  count(mask, r) {
    const { nu, nv } = this;
    const i0 = Math.max(0, r.i0), j0 = Math.max(0, r.j0), i1 = Math.min(nu, r.i1), j1 = Math.min(nv, r.j1);
    const area = Math.max(0, r.i1 - r.i0) * Math.max(0, r.j1 - r.j0);
    const inside = Math.max(0, i1 - i0) * Math.max(0, j1 - j0);
    let n = mask & OUT ? area - inside : 0;
    if (inside > 0) {
      const S = this.sum(mask), W = nu + 1;
      n += S[j1 * W + i1] - S[j0 * W + i1] - S[j1 * W + i0] + S[j0 * W + i0];
    }
    return n;
  }

  mark(r, bit) {
    for (let j = Math.max(0, r.j0); j < Math.min(this.nv, r.j1); j++)
      for (let i = Math.max(0, r.i0); i < Math.min(this.nu, r.i1); i++) this.f[j * this.nu + i] |= bit;
    this.version++;
  }

  // ---------------------------------------------------------------- spots

  /** Every position where a w x d footprint stands in the room with its back against a wall. */
  wallSpots(w, d, minWall = 0.8) {
    const wi = Math.max(1, Math.round(w / CELL)), di = Math.max(1, Math.round(d / CELL));
    const out = [];
    for (let side = 0; side < 4; side++) {
      const su = side % 2 === 0 ? wi : di, sv = side % 2 === 0 ? di : wi;
      for (let j = 0; j + sv <= this.nv; j++) for (let i = 0; i + su <= this.nu; i++) {
        const sp = this.spot(side, i, j, wi, di);
        const back = this.rel(sp, 0, sp.W, -0.1, 0);
        if (this.count(OUT, back) < minWall * (back.i1 - back.i0) * (back.j1 - back.j0)) continue;
        if (this.count(OUT, this.rel(sp, 0, sp.W, 0, sp.D))) continue;
        out.push(sp);
      }
    }
    return out;
  }

  /** Spot frame for the cell rect starting at (i, j), wi cells along the wall, di deep. */
  spot(side, i, j, wi, di) {
    const su = side % 2 === 0 ? wi : di, sv = side % 2 === 0 ? di : wi;
    const u0 = this.u0 + i * CELL, v0 = this.v0 + j * CELL, u1 = u0 + su * CELL, v1 = v0 + sv * CELL;
    // origin at the wall end on the left, A to the right, D into the room
    const frames = [
      { o: [u0, v0], ua: [1, 0], ud: [0, 1] },
      { o: [u1, v0], ua: [0, 1], ud: [-1, 0] },
      { o: [u1, v1], ua: [-1, 0], ud: [0, -1] },
      { o: [u0, v1], ua: [0, -1], ud: [1, 0] },
    ];
    return { side, ...frames[side], W: wi * CELL, D: di * CELL };
  }

  /** Cell rect of the spot-frame box a in [a0, a1], d in [d0, d1] (metres). */
  rel(sp, a0, a1, d0, d1) {
    const P = (a, d) => [sp.o[0] + sp.ua[0] * a + sp.ud[0] * d, sp.o[1] + sp.ua[1] * a + sp.ud[1] * d];
    const p = P(a0, d0), q = P(a1, d1);
    const r = (x) => Math.round(x);
    return {
      i0: r((Math.min(p[0], q[0]) - this.u0) / CELL), i1: r((Math.max(p[0], q[0]) - this.u0) / CELL),
      j0: r((Math.min(p[1], q[1]) - this.v0) / CELL), j1: r((Math.max(p[1], q[1]) - this.v0) / CELL),
    };
  }

  /** Plan point of spot-frame coordinates. */
  at(sp, a, d) {
    return this.toP(sp.o[0] + sp.ua[0] * a + sp.ud[0] * d, sp.o[1] + sp.ua[1] * a + sp.ud[1] * d);
  }

  /** Plan direction of a spot-frame direction (along A, along D). */
  dir(sp, a, d) {
    return this.dirP(sp.ua[0] * a + sp.ud[0] * d, sp.ua[1] * a + sp.ud[1] * d);
  }

  free(r, mask = SOLID) { return this.count(mask, r) === 0; }

  /** Open distance in front of a spot (metres, up to max). */
  depth(sp, max = 5, mask = OPEN) {
    let d = sp.D;
    while (d < sp.D + max && this.free(this.rel(sp, 0, sp.W, d, d + CELL), mask)) d += CELL;
    return d - sp.D;
  }

  /** Extent of the wall run the spot stands on, as [a0, a1] in its frame. */
  run(sp, mask = SOLID) {
    const ok = (a) => {
      const back = this.rel(sp, a, a + CELL, -0.1, 0);
      return this.count(OUT, back) >= (back.i1 - back.i0) * (back.j1 - back.j0) * 0.8 && this.free(this.rel(sp, a, a + CELL, 0, sp.D), mask);
    };
    let a0 = 0, a1 = sp.W;
    while (a0 > -12 && ok(a0 - CELL)) a0 -= CELL;
    while (a1 < 12 && ok(a1)) a1 += CELL;
    return [a0, a1];
  }

  offCenter(sp, mask) {
    const [a0, a1] = this.run(sp, mask);
    return Math.abs((a0 + a1) / 2 - sp.W / 2);
  }

  /** Largest free axis-aligned rectangle (cells free of mask), in cell coordinates. */
  largestRect(mask = SOLID) {
    const { nu, nv, f } = this;
    const h = new Int32Array(nu);
    let best = null, ba = 0;
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) h[i] = f[j * nu + i] & mask ? 0 : h[i] + 1;
      const st = [];
      for (let i = 0; i <= nu; i++) {
        const hi = i < nu ? h[i] : 0;
        let start = i;
        while (st.length && st[st.length - 1][1] >= hi) {
          const [s, sh] = st.pop();
          const area = sh * (i - s);
          if (area > ba) { ba = area; best = { i0: s, i1: i, j0: j - sh + 1, j1: j + 1 }; }
          start = s;
        }
        st.push([start, hi]);
      }
    }
    return best;
  }

  /** Spot for a free cell rect: frame with A along u (side 0). */
  rectSpot(r) {
    return this.spot(0, r.i0, r.j0, r.i1 - r.i0, r.j1 - r.j0);
  }
}

// ---------------------------------------------------------------------- helpers

/** A piece whose footprint is the spot-frame box [a0, a1] x [d0, d1], facing `face`. */
function piece(g, sp, kind, a0, a1, d0, d1, face = 'front', extra = {}) {
  const across = face === 'left' || face === 'right';
  const dirs = { front: [0, 1], back: [0, -1], left: [-1, 0], right: [1, 0] };
  const [fa, fd] = dirs[face];
  return {
    kind,
    at: g.at(sp, (a0 + a1) / 2, (d0 + d1) / 2),
    front: g.dir(sp, fa, fd),
    w: across ? d1 - d0 : a1 - a0,
    d: across ? a1 - a0 : d1 - d0,
    solid: true,
    ...extra,
  };
}

function best(cands, score) {
  let b = null, bs = Infinity;
  for (const c of cands) {
    const s = score(c);
    if (s === null || s === undefined || !(s < bs)) continue;
    bs = s; b = c;
  }
  return b;
}

const winBehind = (g, sp, a0 = 0, a1 = sp.W) => g.count(WIN | FRENCH, g.rel(sp, a0, a1, 0, 0.25)) > 0;
const sideWall = (g, sp, left) => {
  const r = left ? g.rel(sp, -0.1, 0, 0, sp.D) : g.rel(sp, sp.W, sp.W + 0.1, 0, sp.D);
  return g.count(OUT, r) >= 0.8 * (r.i1 - r.i0) * (r.j1 - r.j0);
};

// ---------------------------------------------------------------------- room plans

const PLANS = {
  salon(g, out, M) {
    const [sw, , sd] = M.sofa;
    const [tw, , td] = M.tv_unit;
    // a TV against the facing wall, centred on the sofa, 1.95 to 4.2 m away
    const tvFor = (sp, depth) => {
      if (depth < 1.95 || depth > 4.2) return null;
      const mid = sp.W / 2, far = sp.D + depth;
      for (const [kind, w, d] of [['tv_unit', tw, td], ['tv_bench', 1.8, 0.45], ['tv_bench', 1.4, 0.45]]) {
        const r = g.rel(sp, mid - w / 2, mid + w / 2, far - d, far);
        const back = g.rel(sp, mid - w / 2, mid + w / 2, far, far + 0.1);
        if (g.free(r) && g.count(OUT, back) >= 0.8 * (back.i1 - back.i0) * (back.j1 - back.j0)) return { kind, w, d, r, far };
      }
      return null;
    };
    const sofa = best(g.wallSpots(sw + 0.05, sd + 0.02), (sp) => {
      if (!g.free(g.rel(sp, 0, sp.W, 0, sp.D))) return null;
      const depth = g.depth(sp, 4.5, OPEN | FRENCH);
      if (depth < 1.6) return null;
      return (tvFor(sp, depth) ? -4 : 0) - Math.min(depth, 3.2) + (winBehind(g, sp) ? 0.8 : 0) + 0.15 * g.offCenter(sp);
    });
    if (!sofa) return;
    const depth = g.depth(sofa, 4.5, OPEN | FRENCH);
    const mid = sofa.W / 2, D0 = sofa.D;
    const tv = tvFor(sofa, depth);
    out.pieces.push(piece(g, sofa, 'sofa', 0, sofa.W, 0, sofa.D));
    g.mark(g.rel(sofa, 0, sofa.W, 0, sofa.D), USED);
    if (tv) {
      out.pieces.push(piece(g, sofa, tv.kind, mid - tv.w / 2, mid + tv.w / 2, tv.far - tv.d, tv.far, 'back'));
      g.mark(tv.r, USED);
    }
    // coffee table and rug in front of the sofa
    const [cw, , cd] = M.coffee_table;
    const ct = g.rel(sofa, mid - cw / 2, mid + cw / 2, D0 + 0.42, D0 + 0.42 + cd);
    const ctMid = D0 + 0.42 + cd / 2;
    if (depth >= 1.6 && g.free(ct, GROUP)) {
      out.pieces.push(piece(g, sofa, 'coffee_table', mid - cw / 2, mid + cw / 2, D0 + 0.42, D0 + 0.42 + cd));
      g.mark(ct, USED);
      out.lights.push({ at: g.at(sofa, mid, ctMid), kind: 'pendant' });
    }
    for (const [rw, rd] of [[2.6, 1.9], [2.3, 1.7], [2.0, 1.5], [1.6, 1.2]]) {
      const r = g.rel(sofa, mid - rw / 2, mid + rw / 2, D0 - 0.3, D0 - 0.3 + rd);
      if (rd - 0.3 > depth || g.count(OUT | DOOR, r)) continue;
      out.pieces.push({ ...piece(g, sofa, 'rug', mid - rw / 2, mid + rw / 2, D0 - 0.3, D0 - 0.3 + rd), solid: false });
      break;
    }
    // armchair at one end of the coffee table, turned towards it
    const [aw, , ad] = M.armchair;
    for (const side of [1, -1]) {
      const ac = mid + side * (cw / 2 + 0.35 + ad / 2);
      const r = g.rel(sofa, ac - ad / 2, ac + ad / 2, ctMid - aw / 2, ctMid + aw / 2);
      if (!g.free(r, GROUP)) continue;
      out.pieces.push(piece(g, sofa, 'armchair', ac - ad / 2, ac + ad / 2, ctMid - aw / 2, ctMid + aw / 2, side > 0 ? 'left' : 'right'));
      g.mark(r, USED);
      break;
    }
    g.mark(g.rel(sofa, -0.4, sofa.W + 0.4, D0, D0 + Math.min(depth, 3.2)), CLEAR);
    // a floor plant in a free corner near the sofa
    const sc = g.at(sofa, mid, D0 / 2);
    const plant = best(g.wallSpots(0.6, 0.6), (sp) => {
      if (!g.free(g.rel(sp, 0, sp.W, 0, sp.D)) || !(sideWall(g, sp, true) || sideWall(g, sp, false))) return null;
      const d = dist(g.at(sp, 0.3, 0.3), sc);
      return d < 0.8 ? null : d;
    });
    if (plant) {
      out.pieces.push(piece(g, plant, 'plant_floor', 0, 0.6, 0, 0.6));
      g.mark(g.rel(plant, 0, 0.6, 0, 0.6), USED);
    }
    // a dining table where the room has space left
    if (out.room.area >= 20) dining(g, out, M);
  },

  chambre(g, out, M) {
    let bed = null, size = null;
    for (const [bw, bl] of [[1.6, 2.08], [1.4, 1.98], [0.9, 1.98]]) {
      bed = best(g.wallSpots(bw, bl), (sp) => {
        if (!g.free(g.rel(sp, 0, sp.W, 0, sp.D))) return null;
        if (!g.free(g.rel(sp, 0, sp.W, sp.D, sp.D + 0.55), OPEN)) return null;
        const left = g.free(g.rel(sp, -0.5, 0, 0.3, sp.D), OPEN), right = g.free(g.rel(sp, sp.W, sp.W + 0.5, 0.3, sp.D), OPEN);
        if (!left && !right) return null;
        return (winBehind(g, sp) ? 1.5 : 0) + 0.3 * g.offCenter(sp) + (left && right ? 0 : 0.6) - 0.05 * Math.min(g.depth(sp, 3), 3);
      });
      if (bed) { size = [bw, bl]; break; }
    }
    if (bed) {
      out.pieces.push(piece(g, bed, 'bed', 0, bed.W, 0, bed.D));
      g.mark(g.rel(bed, 0, bed.W, 0, bed.D), USED);
      const [nw, , nd] = M.nightstand;
      for (const [a0, a1] of [[-nw - 0.04, -0.04], [bed.W + 0.04, bed.W + 0.04 + nw]]) {
        const r = g.rel(bed, a0, a1, 0, nd);
        if (!g.free(r)) continue;
        out.pieces.push(piece(g, bed, 'nightstand', a0, a1, 0, nd, 'front', { opts: { plant: a0 > 0 } }));
        g.mark(r, USED);
      }
      for (const [rw, rd] of [[size[0] + 1.0, 1.7], [size[0] + 0.6, 1.4]]) {
        const a0 = bed.W / 2 - rw / 2, d0 = bed.D * 0.4;
        const r = g.rel(bed, a0, a0 + rw, d0, d0 + rd);
        if (g.count(OUT | DOOR, r)) continue;
        out.pieces.push({ ...piece(g, bed, 'rug', a0, a0 + rw, d0, d0 + rd), solid: false });
        break;
      }
      g.mark(g.rel(bed, -0.6, bed.W + 0.6, 0, bed.D + 0.7), CLEAR);
    }
    wardrobe(g, out);
    out.lights.push({ at: g.center, kind: 'pendant' });
  },

  dr(g, out) {
    for (let k = 0; k < 3; k++) if (!wardrobe(g, out)) break;
  },

  loge(g, out, M) {
    if (out.room.area >= 15) PLANS.salon(g, out, M);
  },

  cuisine(g, out, M) {
    const main = kitchenRun(g, out, null, true);
    if (!main) return;
    // the L run may start at the corner, so passage in front is kept only once both are down
    const side = kitchenRun(g, out, (s) => s === (main.sp.side + 1) % 4 || s === (main.sp.side + 3) % 4, false, 1.0);
    for (const run of [main, side]) if (run) g.mark(g.rel(run.sp, run.a0, run.a1, 0.6, 1.5), CLEAR);
    const opp = kitchenRun(g, out, (s) => s === (main.sp.side + 2) % 4, false, 1.2);
    if (opp) g.mark(g.rel(opp.sp, opp.a0, opp.a1, 0.6, 1.5), CLEAR);
    // an island where a 1.6 x 0.8 block keeps 0.9 m of passage all round
    const r = g.largestRect(SOLID);
    if (r && (r.i1 - r.i0) * CELL >= 3.4 && (r.j1 - r.j0) * CELL >= 2.6) {
      const sp = g.rectSpot(r);
      const a = sp.W / 2, d = sp.D / 2;
      out.pieces.push(piece(g, sp, 'island', a - 0.8, a + 0.8, d - 0.4, d + 0.4));
      for (const s of [-0.4, 0.4]) {
        out.pieces.push(piece(g, sp, 'bar_stool', a + s - 0.24, a + s + 0.24, d + 0.45, d + 0.93, 'back'));
      }
    }
    out.lights.push({ at: g.center, kind: 'spot' });
  },

  sdb(g, out, M) {
    const doors = out.doors;
    const doorDist = (p) => Math.min(9, ...doors.map((d) => dist(p, [(d.hinge[0] + d.closed[0]) / 2, (d.hinge[1] + d.closed[1]) / 2])));
    const [tw, , td] = M.toilet;
    // Try each shower size (none last) and keep the first arrangement that also fits a toilet and a vanity;
    // otherwise the one with the most pieces. The grid is restored between tries.
    const saved = g.f.slice();
    let bestTry = null;
    for (const size of [[1.2, 0.9], [1.0, 0.9], [0.9, 0.9], [0.8, 0.8], null]) {
      g.f.set(saved); g.version++;
      const got = [];
      if (size) {
        const sh = best(g.wallSpots(size[0], size[1]), (sp) => {
          if (!g.free(g.rel(sp, 0, sp.W, 0, sp.D))) return null;
          const l = sideWall(g, sp, true), r = sideWall(g, sp, false);
          if (!l && !r) return null;
          return -doorDist(g.at(sp, sp.W / 2, sp.D / 2));
        });
        if (!sh) continue;
        const opts = { wallLeft: sideWall(g, sh, true), wallRight: sideWall(g, sh, false) };
        got.push(piece(g, sh, 'shower', 0, sh.W, 0, sh.D, 'front', { opts }));
        g.mark(g.rel(sh, 0, sh.W, 0, sh.D), USED);
        g.mark(g.rel(sh, 0, sh.W, sh.D, sh.D + 0.5), CLEAR);
      }
      const t = best(g.wallSpots(0.7, td), (sp) => {
        if (!g.free(g.rel(sp, 0, sp.W, 0, sp.D)) || !g.free(g.rel(sp, 0.1, sp.W - 0.1, sp.D, sp.D + 0.45), OPEN)) return null;
        return 0.1 * g.offCenter(sp) + (winBehind(g, sp) ? 0.3 : 0);
      });
      if (t) {
        got.push(piece(g, t, 'toilet', 0.35 - tw / 2, 0.35 + tw / 2, 0, td));
        g.mark(g.rel(t, 0, t.W, 0, t.D), USED);
      }
      for (const vw of [1.0, 0.8, 0.6, 0.5]) {
        const v = best(g.wallSpots(vw, 0.5), (sp) => {
          if (!g.free(g.rel(sp, 0, sp.W, 0, sp.D)) || !g.free(g.rel(sp, 0, sp.W, sp.D, sp.D + 0.5), OPEN)) return null;
          return (winBehind(g, sp) ? 2 : 0) + 0.2 * g.offCenter(sp);
        });
        if (!v) continue;
        got.push(piece(g, v, 'vanity', 0, v.W, 0, v.D));
        g.mark(g.rel(v, 0, v.W, 0, v.D), USED);
        g.mark(g.rel(v, 0, v.W, v.D, v.D + 0.55), CLEAR);
        break;
      }
      if (!bestTry || got.length > bestTry.got.length) bestTry = { got, f: g.f.slice() };
      if (got.length === 3) break;
    }
    if (bestTry) { out.pieces.push(...bestTry.got); g.f.set(bestTry.f); g.version++; }
    out.lights.push({ at: g.center, kind: 'spot' });
  },

  porch(g, out) {
    plants(g, out, 2);
  },

  outdoor(g, out, M) {
    const r = g.largestRect(SOLID);
    if (r) {
      const sp = g.rectSpot(r);
      const long = Math.max(sp.W, sp.D), short = Math.min(sp.W, sp.D);
      if (short >= 1.7 && long >= 1.9) {
        const alongA = sp.W >= sp.D;
        const a = sp.W / 2, d = sp.D / 2;
        const [tw] = M.outdoor_table, [cw, , cd] = M.outdoor_chair;
        out.pieces.push(piece(g, sp, 'outdoor_table', a - tw / 2, a + tw / 2, d - tw / 2, d + tw / 2));
        const seats = [];
        const off = tw / 2 + cd / 2 - 0.08;
        if (alongA) seats.push([a - off, d, 'right'], [a + off, d, 'left']);
        else seats.push([a, d - off, 'front'], [a, d + off, 'back']);
        if (short >= 2.5) {
          if (alongA) seats.push([a, d - off, 'front'], [a, d + off, 'back']);
          else seats.push([a - off, d, 'right'], [a + off, d, 'left']);
        }
        for (const [ca, cdd, face] of seats) {
          const across = face === 'left' || face === 'right';
          const ha = (across ? cd : cw) / 2, hd = (across ? cw : cd) / 2;
          out.pieces.push(piece(g, sp, 'outdoor_chair', ca - ha, ca + ha, cdd - hd, cdd + hd, face));
        }
        g.mark(g.rel(sp, a - off - cd, a + off + cd, d - off - cd, d + off + cd), USED);
      }
    }
    plants(g, out, Math.max(1, Math.min(3, Math.round(out.room.area / 10))));
  },

  bay(g, out, M) {
    const h = hash(out.room.id * 7 + 3) % 3;
    if (h === 0) return;
    const model = h === 1 ? 'car_a' : 'car_b';
    const r = g.largestRect(OUT);
    if (!r) return;
    const sp = g.rectSpot(r);
    const [cw, , cl] = M[model];
    const alongA = sp.W >= sp.D;
    if (Math.min(sp.W, sp.D) < cw + 0.1 || Math.max(sp.W, sp.D) < cl * 0.85) return;
    // nose towards the aisle: the short end whose outside lies in the parking area
    const a = sp.W / 2, d = sp.D / 2;
    const ends = alongA ? [[-0.8, d, 'left'], [sp.W + 0.8, d, 'right']] : [[a, -0.8, 'back'], [a, sp.D + 0.8, 'front']];
    const face = (ends.find(([ea, ed]) => out.inAisle(g.at(sp, ea, ed))) || ends[1])[2];
    const hw = (alongA ? cl : cw) / 2, hd = (alongA ? cw : cl) / 2;
    out.pieces.push(piece(g, sp, model, a - hw, a + hw, d - hd, d + hd, face));
  },
};

function dining(g, out, M) {
  const r = g.largestRect(SOLID);
  if (!r) return;
  const sp = g.rectSpot(r);
  const long = Math.max(sp.W, sp.D), short = Math.min(sp.W, sp.D);
  if (short < 1.9 || long < 2.3) return;
  const [tl, tw, n] = long >= 2.7 ? [1.6, 0.9, 2] : [1.2, 0.8, 1];
  const alongA = sp.W >= sp.D;
  const a = sp.W / 2, d = sp.D / 2;
  const ta = alongA ? tl : tw, td = alongA ? tw : tl;
  out.pieces.push(piece(g, sp, 'dining_table', a - ta / 2, a + ta / 2, d - td / 2, d + td / 2, 'front', { opts: { long: tl, wide: tw } }));
  const [cw, , cd] = M.dining_chair;
  const off = tw / 2 + cd / 2 - 0.12;
  for (let k = 0; k < n; k++) {
    const s = n === 1 ? 0 : (k - (n - 1) / 2) * (tl / n);
    if (alongA) {
      out.pieces.push(piece(g, sp, 'dining_chair', a + s - cw / 2, a + s + cw / 2, d - off - cd / 2, d - off + cd / 2, 'front'));
      out.pieces.push(piece(g, sp, 'dining_chair', a + s - cw / 2, a + s + cw / 2, d + off - cd / 2, d + off + cd / 2, 'back'));
    } else {
      out.pieces.push(piece(g, sp, 'dining_chair', a - off - cd / 2, a - off + cd / 2, d + s - cw / 2, d + s + cw / 2, 'right'));
      out.pieces.push(piece(g, sp, 'dining_chair', a + off - cd / 2, a + off + cd / 2, d + s - cw / 2, d + s + cw / 2, 'left'));
    }
  }
  g.mark(g.rel(sp, a - ta / 2 - 0.6, a + ta / 2 + 0.6, d - td / 2 - 0.6, d + td / 2 + 0.6), USED);
  out.lights.push({ at: g.at(sp, a, d), kind: 'pendant' });
}

function wardrobe(g, out) {
  let pick = null, len = 0;
  for (const L of [2.4, 2.0, 1.8, 1.6, 1.2, 1.0]) {
    const sp = best(g.wallSpots(L, 0.6), (s) => {
      if (!g.free(g.rel(s, 0, s.W, 0, s.D), SOLID | WIN)) return null;
      if (!g.free(g.rel(s, 0, s.W, s.D, s.D + 0.7), OPEN | CLEAR)) return null;
      return 0.2 * g.offCenter(s, SOLID | WIN);
    });
    if (sp) { pick = sp; len = L; break; }
  }
  if (!pick) return false;
  out.pieces.push(piece(g, pick, 'wardrobe', 0, len, 0, 0.6));
  g.mark(g.rel(pick, 0, len, 0, 0.6), USED);
  g.mark(g.rel(pick, 0, len, 0.6, 1.3), CLEAR);
  return true;
}

/** Lays one run of kitchen units along the longest free wall run on the allowed sides. */
function kitchenRun(g, out, sideOk, main, minLen = 1.2) {
  const cands = g.wallSpots(0.6, 0.6).filter((sp) => (!sideOk || sideOk(sp.side)) && g.free(g.rel(sp, 0, sp.W, 0, sp.D)));
  let pick = null, range = null, bl = 0;
  for (const sp of cands) {
    const [a0, a1] = g.run(sp);
    if (a1 - a0 > bl + 1e-6) { bl = a1 - a0; pick = sp; range = [a0, a1]; }
  }
  if (!pick || bl < minLen) return null;
  const len = Math.min(bl, 4.8);
  const a0 = range[0] + (bl - len) / 2;
  const n = Math.max(1, Math.round(len / 0.6));
  const mw = len / n;
  const mods = [];
  for (let k = 0; k < n; k++) mods.push({ a0: a0 + k * mw, a1: a0 + (k + 1) * mw });
  // tall fridge column at the end of a long main run, away from windows
  let tall = null;
  if (main && n >= 4) {
    const last = mods[n - 1];
    if (g.free(g.rel(pick, last.a0, last.a1, 0, 0.6), SOLID | WIN)) tall = mods.pop();
  }
  const sinkAt = (() => {
    let s = mods.findIndex((m) => winBehind(g, pick, m.a0, m.a1));
    if (s < 0) s = Math.floor(mods.length / 2);
    return main ? s : -1;
  })();
  const hobAt = main ? (sinkAt >= 2 ? 0 : Math.min(mods.length - 1, sinkAt + 2)) : -1;
  const counterEnd = mods.length ? mods[mods.length - 1].a1 : a0;
  if (mods.length) {
    out.pieces.push({ ...piece(g, pick, 'counter', a0, counterEnd, 0, 0.6), solid: false });
    mods.forEach((m, k) => {
      const win = winBehind(g, pick, m.a0, m.a1);
      out.pieces.push(piece(g, pick, 'base_unit', m.a0, m.a1, 0, 0.6, 'front', { opts: { sink: k === sinkAt, hob: k === hobAt && k !== sinkAt } }));
      if (!win) {
        out.pieces.push({ ...piece(g, pick, 'backsplash', m.a0, m.a1, 0, 0.02), solid: false });
        out.pieces.push({ ...piece(g, pick, 'wall_unit', m.a0, m.a1, 0, 0.35), solid: false });
      }
    });
  }
  if (tall) out.pieces.push(piece(g, pick, 'tall_unit', tall.a0, tall.a1, 0, 0.6));
  g.mark(g.rel(pick, a0, a0 + len, 0, 0.6), USED);
  return { sp: pick, a0, a1: a0 + len };
}

function plants(g, out, n) {
  const placed = [];
  for (let k = 0; k < n; k++) {
    const sp = best(g.wallSpots(0.45, 0.45), (s) => {
      if (!g.free(g.rel(s, 0, s.W, 0, s.D)) || !(sideWall(g, s, true) || sideWall(g, s, false))) return null;
      const p = g.at(s, 0.225, 0.225);
      const near = placed.length ? Math.min(...placed.map((q) => dist(p, q))) : 9;
      return near < 1.2 ? null : -near;
    });
    if (!sp) break;
    out.pieces.push(piece(g, sp, 'planter', 0, 0.45, 0, 0.45));
    g.mark(g.rel(sp, -0.2, 0.65, 0, 0.65), USED);
    placed.push(g.at(sp, 0.225, 0.225));
  }
}

// ---------------------------------------------------------------------- floor

/**
 * Lays out every room of a floor.
 * @param kinds  Map room id -> kind
 * @param defs   ROOM_KINDS
 * @param sizes  model sizes [w, h, d] by model key
 */
export function layoutFloor(floor, kinds, defs, sizes) {
  const pieces = [], lights = [];
  const aisles = floor.rooms.filter((r) => kinds.get(r.id) === 'parking');
  const inAisle = (p) => aisles.some((r) => pointInRoom(p, r));
  for (const room of floor.rooms) {
    const kind = kinds.get(room.id);
    const def = defs[kind];
    if (!def.floor) continue;
    const plan = def.layout && PLANS[def.layout];
    const needsGrid = plan || def.light;
    if (!needsGrid) continue;
    const g = new Grid(room, floor);
    if (g.cells < 4) continue;
    const doors = floor.doors.filter((d) => {
      const m = [(d.hinge[0] + d.closed[0]) / 2, (d.hinge[1] + d.closed[1]) / 2];
      const b = bbox(room.poly);
      return m[0] > b.x0 - 0.4 && m[0] < b.x1 + 0.4 && m[1] > b.y0 - 0.4 && m[1] < b.y1 + 0.4;
    });
    const out = { room, kind, pieces: [], lights: [], doors, inAisle };
    if (plan) plan(g, out, sizes);
    if (!out.lights.length && def.light) {
      if (def.light === 'tube') {
        // fluorescent tubes on a 5 m grid over the parking areas
        const b = bbox(room.poly);
        for (let x = b.x0 + 2.5; x < b.x1; x += 5) for (let y = b.y0 + 2.5; y < b.y1; y += 5) {
          if (pointInRoom([x, y], room)) out.lights.push({ at: [x, y], kind: 'tube' });
        }
        if (!out.lights.length) out.lights.push({ at: g.center, kind: 'tube' });
      } else if (room.area >= 1.5) {
        out.lights.push({ at: g.center, kind: def.light === 'pendant' ? 'pendant' : 'spot' });
      }
    }
    pieces.push(...out.pieces);
    lights.push(...out.lights);
  }
  return { pieces, lights };
}

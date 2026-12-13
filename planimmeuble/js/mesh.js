// Geometry buckets: static geometry is written straight into one vertex list per material,
// so each floor ends up as one mesh per material. UVs are world metres: horizontal faces
// use (X, -Z), vertical faces use (distance along the face, Y). Materials scale them with
// texture.repeat = 1 / tile_m.
import * as THREE from 'three';

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _m3 = new THREE.Matrix3();

function uvFor(x, y, z, nx, ny, nz) {
  if (Math.abs(ny) > 0.7) return [x, -z];
  const l = Math.hypot(nx, nz) || 1;
  return [(x * nz - z * nx) / l, y];
}

export class Buckets {
  constructor() {
    this.map = new Map();
  }

  bucket(key) {
    let g = this.map.get(key);
    if (!g) { g = { p: [], n: [], uv: [] }; this.map.set(key, g); }
    return g;
  }

  /** Triangle from world points [x,y,z]. With `want`, the winding is flipped to face it. */
  tri(key, a, b, c, want) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-12) return;
    nx /= l; ny /= l; nz /= l;
    if (want && nx * want[0] + ny * want[1] + nz * want[2] < 0) {
      [b, c] = [c, b];
      nx = -nx; ny = -ny; nz = -nz;
    }
    const g = this.bucket(key);
    for (const p of [a, b, c]) {
      g.p.push(p[0], p[1], p[2]);
      g.n.push(nx, ny, nz);
      const uv = uvFor(p[0], p[1], p[2], nx, ny, nz);
      g.uv.push(uv[0], uv[1]);
    }
  }

  quad(key, a, b, c, d, want) {
    this.tri(key, a, b, c, want);
    this.tri(key, a, c, d, want);
  }

  /**
   * Box centred at (cx, cy, cz) in world metres, size (sx, sy, sz) in its own frame, turned
   * `yaw` radians about Y. `keys` is one material or {top, bottom, side, front, back, left, right}
   * where front is local +Z.
   */
  box(keys, cx, cy, cz, sx, sy, sz, yaw = 0) {
    // a face named in `keys` takes that material (null skips it); others take `side`
    const k = typeof keys === 'string' ? { top: keys, side: keys } : keys;
    const side = 'side' in k ? k.side : k.top;
    const pick = {};
    for (const f of ['top', 'bottom', 'front', 'back', 'left', 'right']) pick[f] = f in k ? k[f] : side;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const P = (x, y, z) => [cx + x * c + z * s, cy + y, cz - x * s + z * c];
    const N = (x, y, z) => [x * c + z * s, y, -x * s + z * c];
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const faces = [
      ['top', [0, 1, 0], [[-hx, hy, -hz], [hx, hy, -hz], [hx, hy, hz], [-hx, hy, hz]]],
      ['bottom', [0, -1, 0], [[-hx, -hy, -hz], [-hx, -hy, hz], [hx, -hy, hz], [hx, -hy, -hz]]],
      ['front', [0, 0, 1], [[-hx, -hy, hz], [-hx, hy, hz], [hx, hy, hz], [hx, -hy, hz]]],
      ['back', [0, 0, -1], [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz]]],
      ['right', [1, 0, 0], [[hx, -hy, -hz], [hx, -hy, hz], [hx, hy, hz], [hx, hy, -hz]]],
      ['left', [-1, 0, 0], [[-hx, -hy, -hz], [-hx, hy, -hz], [-hx, hy, hz], [-hx, -hy, hz]]],
    ];
    for (const [name, n, q] of faces) {
      const key = pick[name];
      if (!key) continue;
      this.quad(key, P(...q[0]), P(...q[1]), P(...q[2]), P(...q[3]), N(...n));
    }
  }

  /** Copies any BufferGeometry in, transformed by `matrix`. */
  geometry(key, geom, matrix) {
    const g = this.bucket(key);
    const src = geom.index ? geom.toNonIndexed() : geom;
    const pos = src.attributes.position, nor = src.attributes.normal;
    _m3.getNormalMatrix(matrix);
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      _n.fromBufferAttribute(nor, i).applyMatrix3(_m3).normalize();
      g.p.push(_v.x, _v.y, _v.z);
      g.n.push(_n.x, _n.y, _n.z);
      const uv = uvFor(_v.x, _v.y, _v.z, _n.x, _n.y, _n.z);
      g.uv.push(uv[0], uv[1]);
    }
    if (src !== geom) src.dispose();
  }

  /** One mesh per material. */
  build(materials, { shadows = true } = {}) {
    const group = new THREE.Group();
    for (const [key, g] of this.map) {
      if (!g.p.length) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(g.p, 3));
      geom.setAttribute('normal', new THREE.Float32BufferAttribute(g.n, 3));
      geom.setAttribute('uv', new THREE.Float32BufferAttribute(g.uv, 2));
      geom.computeBoundingSphere();
      geom.computeBoundingBox();
      const mat = materials.get(key);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = key;
      mesh.castShadow = shadows && !mat.transparent;
      mesh.receiveShadow = shadows;
      if (mat.userData.noAO) mesh.userData.noAO = true;
      if (mat.transparent) mesh.renderOrder = 2;
      group.add(mesh);
    }
    return group;
  }
}

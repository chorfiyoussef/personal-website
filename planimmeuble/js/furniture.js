// Furniture: turns layout pieces into meshes. Procedural pieces (beds, wardrobes, kitchens,
// vanities, showers, tables, rugs) go into per-material buckets; models are loaded on demand
// and drawn as one InstancedMesh per model part per floor.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Buckets } from './mesh.js';
import { wx, wz } from './plan.js';
import { layoutFloor } from './layout.js';
import { ROOM_KINDS } from './rooms.js';

/** Piece frame -> world: X across the piece, Z towards its front, Y up from the floor. */
function frame(p, level) {
  const yaw = Math.atan2(p.front[0], -p.front[1]);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const X = wx(p.at[0]), Z = wz(p.at[1]);
  return {
    yaw,
    P: (x, y, z) => [X + x * c + z * s, level + y, Z - x * s + z * c],
    matrix: (scale = 1, y = 0) => new THREE.Matrix4().compose(
      new THREE.Vector3(X, level + y, Z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw),
      new THREE.Vector3(scale, scale, scale)),
  };
}

const rounded = new Map();
function roundedBox(w, h, d, r) {
  const key = `${w.toFixed(3)}|${h.toFixed(3)}|${d.toFixed(3)}|${r}`;
  if (!rounded.has(key)) rounded.set(key, new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2, h / 2, d / 2)));
  return rounded.get(key);
}

let basinGeom = null;
function basin() {
  if (!basinGeom) {
    const prof = [[0.0, 0.0], [0.15, 0.0], [0.2, 0.125], [0.19, 0.13], [0.14, 0.018], [0.0, 0.018]].map(([r, y]) => new THREE.Vector2(r, y));
    basinGeom = new THREE.LatheGeometry(prof, 40);
  }
  return basinGeom;
}

// Procedural pieces. Each draws into buckets B with box(keys, x, y, z, sx, sy, sz) in the piece frame.
const BUILD = {
  bed(p, box, rbox) {
    const w = p.w, l = p.d, hz = -l / 2;
    rbox('headboard', 0, 0.55, hz + 0.045, w + 0.12, 1.1, 0.09, 0.03);
    box('oak_wood', 0, 0.2, 0.045, w, 0.28, l - 0.09);
    box('plinth', 0, 0.03, 0.045, w - 0.16, 0.06, l - 0.25);
    rbox('linen', 0, 0.45, 0.05, w - 0.04, 0.22, l - 0.14, 0.05);
    const dl = (l - 0.1) * 0.7, dz = l / 2 - dl / 2;
    rbox('duvet', 0, 0.585, dz, w + 0.03, 0.07, dl, 0.03);
    box('duvet', -(w / 2 + 0.01), 0.45, dz, 0.025, 0.24, dl);
    box('duvet', w / 2 + 0.01, 0.45, dz, 0.025, 0.24, dl);
    rbox('throw', 0, 0.635, l / 2 - 0.36, w + 0.07, 0.035, 0.46, 0.015);
    const n = w >= 1.3 ? 2 : 1;
    for (let k = 0; k < n; k++) {
      const x = n === 1 ? 0 : (k - 0.5) * (w / 2);
      rbox('linen', x, 0.66, hz + 0.33, Math.min(0.66, w / n - 0.08), 0.17, 0.42, 0.06);
    }
  },
  wardrobe(p, box) {
    const w = p.w, d = p.d, h = 2.35;
    box('matte_white', 0, h / 2 + 0.04, -0.02, w, h - 0.08, d - 0.04);
    box('plinth', 0, 0.04, -0.04, w - 0.04, 0.08, d - 0.1);
    const n = Math.max(1, Math.round(w / 0.5));
    for (let k = 0; k < n; k++) {
      const x = -w / 2 + (k + 0.5) * (w / n);
      box('walnut', x, h / 2 + 0.04, d / 2 - 0.01, w / n - 0.006, h - 0.08, 0.02);
      const hx = x + (k % 2 ? -1 : 1) * (w / n / 2 - 0.05);
      box('brass', hx, 1.1, d / 2 + 0.008, 0.014, 0.32, 0.014);
    }
  },
  tv_bench(p, box) {
    box('walnut', 0, 0.3, 0, p.w, 0.42, p.d);
    box('plinth', 0, 0.045, -0.02, p.w - 0.12, 0.09, p.d - 0.1);
    for (const s of [-1, 1]) box('plinth', s * p.w / 4, 0.3, p.d / 2 + 0.001, 0.004, 0.36, 0.002);
    screen(p, box);
  },
  tv_unit(p, box) { screen(p, box); },
  counter(p, box) {
    box('marble', 0, 0.9, 0.01, p.w, 0.04, p.d + 0.02);
  },
  base_unit(p, box, rbox, B, F) {
    const w = p.w, d = p.d;
    box('matte_white', 0, 0.48, -0.03, w - 0.004, 0.76, d - 0.08);
    box('plinth', 0, 0.05, -0.05, w - 0.004, 0.1, d - 0.12);
    box('walnut', 0, 0.48, d / 2 - 0.02, w - 0.006, 0.76, 0.02);
    box('brass', 0, 0.82, d / 2 + 0.002, Math.min(0.3, w - 0.2), 0.014, 0.014);
    if (p.opts?.sink) {
      box('steel', 0, 0.9215, 0.02, Math.min(0.55, w - 0.1), 0.003, 0.42);
      box('plinth', 0, 0.9235, 0.02, Math.min(0.48, w - 0.17), 0.002, 0.34);
      box('chrome', 0, 1.06, -d / 2 + 0.08, 0.03, 0.28, 0.03);
      box('chrome', 0, 1.19, -d / 2 + 0.17, 0.025, 0.025, 0.2);
    }
    if (p.opts?.hob) {
      box('black_glass', 0, 0.9225, 0.02, Math.min(0.58, w - 0.04), 0.005, 0.5);
    }
  },
  backsplash(p, box) {
    box('marble', 0, 1.21, 0, p.w, 0.58, 0.012);
  },
  wall_unit(p, box) {
    const w = p.w, d = p.d;
    box('matte_white', 0, 1.875, 0, w - 0.004, 0.75, d);
    box('matte_white', 0, 1.51, 0, w, 0.02, d);
  },
  tall_unit(p, box) {
    const w = p.w, d = p.d;
    box('matte_white', 0, 1.12, -0.02, w - 0.004, 2.16, d - 0.04);
    box('walnut', 0, 0.5, d / 2 - 0.01, w - 0.006, 0.88, 0.02);
    box('walnut', 0, 1.5, d / 2 - 0.01, w - 0.006, 1.2, 0.02);
    box('brass', w / 2 - 0.05, 1.0, d / 2 + 0.008, 0.014, 0.35, 0.014);
  },
  island(p, box) {
    box('walnut', 0, 0.45, 0, p.w - 0.1, 0.82, p.d - 0.1);
    box('marble', 0, 0.9, 0, p.w, 0.04, p.d);
  },
  vanity(p, box, rbox, B, F) {
    const w = p.w, d = p.d;
    box('walnut', 0, 0.62, -0.02, w, 0.44, d - 0.04);
    box('plinth', 0, 0.62, d / 2 - 0.0395, w - 0.02, 0.006, 0.002);
    box('marble', 0, 0.865, 0, w + 0.01, 0.03, d);
    B.geometry('ceramic', basin(), F.matrix(1, 0.88).multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.03)));
    box('chrome', 0, 1.0, -d / 2 + 0.06, 0.03, 0.24, 0.03);
    box('chrome', 0, 1.11, -d / 2 + 0.13, 0.022, 0.022, 0.15);
    box('mirror', 0, 1.5, -d / 2 + 0.012, Math.min(w - 0.1, 0.9), 0.8, 0.02);
    box('lamp_warm', 0, 1.93, -d / 2 + 0.03, Math.min(w - 0.1, 0.9) * 0.8, 0.025, 0.04);
  },
  shower(p, box) {
    const w = p.w, d = p.d;
    box('marble', 0, 0.02, 0, w, 0.04, d);
    const gh = 2.0, open = 0.55;
    // fixed glass on the open long side, leaving a walk-in gap at one end
    const gw = Math.max(0.3, w - open);
    const gx = p.opts?.wallLeft ? -w / 2 + gw / 2 : w / 2 - gw / 2;
    box('shower_glass', gx, 0.04 + gh / 2, d / 2 - 0.01, gw, gh, 0.01);
    box('chrome', gx, 0.04 + gh, d / 2 - 0.01, gw, 0.02, 0.02);
    for (const [isLeft, wall] of [[true, p.opts?.wallLeft], [false, p.opts?.wallRight]]) {
      if (wall) continue;
      const x = isLeft ? -w / 2 + 0.01 : w / 2 - 0.01;
      box('shower_glass', x, 0.04 + gh / 2, 0, 0.01, gh, d - 0.02);
      box('chrome', x, 0.04 + gh, 0, 0.02, 0.02, d - 0.02);
    }
    box('chrome', 0, 2.08, -d / 2 + 0.17, 0.02, 0.02, 0.3);
    box('chrome', 0, 2.06, -d / 2 + 0.3, 0.26, 0.012, 0.26);
    box('chrome', 0, 1.1, -d / 2 + 0.02, 0.14, 0.14, 0.03);
  },
  dining_table(p, box) {
    const L = p.opts?.long ?? 1.6, Wd = p.opts?.wide ?? 0.9;
    const alongX = p.w >= p.d;
    const sx = alongX ? L : Wd, sz = alongX ? Wd : L;
    box('oak_wood', 0, 0.74, 0, sx, 0.04, sz);
    for (const ix of [-1, 1]) for (const iz of [-1, 1]) {
      box('walnut', ix * (sx / 2 - 0.09), 0.36, iz * (sz / 2 - 0.09), 0.05, 0.72, 0.05);
    }
  },
  rug(p, box) {
    box('rug', 0, 0.006, 0, p.w, 0.012, p.d);
  },
};

function screen(p, box) {
  box('black_glass', 0, 1.42, -p.d / 2 + 0.03, 1.23, 0.71, 0.03);
}

// Model pieces: model key, uniform scale, height offset.
const MODELS = {
  sofa: { model: 'sofa' },
  armchair: { model: 'armchair' },
  coffee_table: { model: 'coffee_table' },
  tv_unit: { model: 'tv_unit' },
  plant_floor: { model: 'plant_floor' },
  planter: { model: 'plant_small', scale: 2.4 },
  nightstand: { model: 'nightstand' },
  dining_chair: { model: 'dining_chair' },
  bar_stool: { model: 'bar_stool' },
  toilet: { model: 'toilet' },
  outdoor_chair: { model: 'outdoor_chair' },
  outdoor_table: { model: 'outdoor_table' },
  car_a: { model: 'car_a' },
  car_b: { model: 'car_b' },
};

export class Furnisher {
  constructor(manifest, base, materials) {
    this.manifest = manifest;
    this.base = base;
    this.materials = materials;
    this.loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    this.models = new Map();
    this.sizes = {};
    for (const [k, m] of Object.entries(manifest.models)) this.sizes[k] = m.size_m;
  }

  /** Loads a model once; resolves to its mesh parts with their transforms. */
  model(key) {
    if (!this.models.has(key)) {
      this.models.set(key, this.loader.loadAsync(this.base + this.manifest.models[key].file).then((gltf) => {
        gltf.scene.updateMatrixWorld(true);
        const parts = [];
        gltf.scene.traverse((o) => {
          if (!o.isMesh) return;
          let mat = o.material;
          if (key === 'toilet') mat = this.materials.get('ceramic');
          if (key === 'pendant_lamp' && /glass/i.test(mat.name)) {
            mat = mat.clone();
            mat.emissive = new THREE.Color(0xffd9a8);
            mat.emissiveMap = mat.map;
            mat.emissiveIntensity = 2.2;
          }
          if (mat.alphaTest > 0 || mat.transparent) mat.userData.noAO = true;
          parts.push({ geometry: o.geometry, material: mat, matrix: o.matrixWorld.clone() });
        });
        return parts;
      }));
    }
    return this.models.get(key);
  }

  /**
   * Furnishes one built floor. Returns {group, walkOnly, lights, colliders}.
   * group: furniture; walkOnly: ceiling fixtures shown in walk mode only.
   */
  async furnish(built) {
    const { floor, kinds, clear } = built;
    const level = floor.level;
    const { pieces, lights } = layoutFloor(floor, kinds, ROOM_KINDS, this.sizes);
    const B = new Buckets(), BW = new Buckets();
    const byModel = new Map();
    const colliders = [];
    for (const p of pieces) {
      const F = frame(p, level);
      const box = (keys, x, y, z, sx, sy, sz) => { const c = F.P(x, y, z); B.box(keys, c[0], c[1], c[2], sx, sy, sz, F.yaw); };
      const rbox = (key, x, y, z, sx, sy, sz, r) => {
        const c = F.P(x, y, z);
        const m = new THREE.Matrix4().compose(new THREE.Vector3(...c), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), F.yaw), new THREE.Vector3(1, 1, 1));
        B.geometry(key, roundedBox(sx, sy, sz, r), m);
      };
      if (BUILD[p.kind]) BUILD[p.kind](p, box, rbox, B, F);
      const m = MODELS[p.kind];
      if (m) {
        if (!byModel.has(m.model)) byModel.set(m.model, []);
        byModel.get(m.model).push(F.matrix(m.scale ?? 1, m.y ?? 0));
      }
      if (p.kind === 'nightstand' && p.opts?.plant) {
        if (!byModel.has('plant_small')) byModel.set('plant_small', []);
        byModel.get('plant_small').push(F.matrix(1, this.sizes.nightstand[1]));
      }
      if (p.solid) {
        const hw = p.w / 2, hd = p.d / 2, [fx, fy] = p.front, rx = fy, ry = -fx;
        const C = (a, b) => [p.at[0] + rx * a + fx * b, p.at[1] + ry * a + fy * b];
        const q = [C(-hw, -hd), C(hw, -hd), C(hw, hd), C(-hw, hd)];
        for (let i = 0; i < 4; i++) colliders.push([...q[i], ...q[(i + 1) % 4]]);
      }
    }
    // ceiling fixtures and their lights
    const anchors = [];
    const pendants = [];
    for (const l of lights) {
      const X = wx(l.at[0]), Z = wz(l.at[1]);
      if (l.kind === 'pendant') {
        const h = this.sizes.pendant_lamp[1];
        pendants.push(new THREE.Matrix4().makeTranslation(X, level + clear - h, Z));
        anchors.push({ pos: new THREE.Vector3(X, level + clear - h + 0.2, Z), power: 1.0 });
      } else if (l.kind === 'spot') {
        BW.geometry('lamp_warm', new THREE.CylinderGeometry(0.06, 0.06, 0.012, 20), new THREE.Matrix4().makeTranslation(X, level + clear - 0.006, Z));
        anchors.push({ pos: new THREE.Vector3(X, level + clear - 0.35, Z), power: 0.8 });
      } else {
        BW.box('lamp_warm', X, level + clear - 0.04, Z, 1.2, 0.04, 0.08);
        anchors.push({ pos: new THREE.Vector3(X, level + clear - 0.3, Z), power: 1.2 });
      }
    }
    const group = B.build(this.materials);
    const walkOnly = BW.build(this.materials, { shadows: false });
    walkOnly.traverse((o) => { if (o.isMesh) o.userData.noAO = true; });
    if (pendants.length) byModel.set('pendant_lamp', pendants);
    await Promise.all([...byModel].map(async ([key, mats]) => {
      const parts = await this.model(key);
      for (const part of parts) {
        const im = new THREE.InstancedMesh(part.geometry, part.material, mats.length);
        mats.forEach((m, i) => im.setMatrixAt(i, m.clone().multiply(part.matrix)));
        im.instanceMatrix.needsUpdate = true;
        im.computeBoundingSphere();
        im.castShadow = key !== 'pendant_lamp';
        im.receiveShadow = true;
        if (part.material.userData.noAO) im.userData.noAO = true;
        (key === 'pendant_lamp' ? walkOnly : group).add(im);
      }
    }));
    return { group, walkOnly, lights: anchors, colliders, pieces };
  }
}

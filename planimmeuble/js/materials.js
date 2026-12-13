// Material library. Every material is named once here and created on first use.
// Textured materials take their maps from assets/manifest.json; geometry carries UVs in
// metres (see mesh.js), so each map repeats every `tile_m` metres of the real surface.
import * as THREE from 'three';

// key -> definition. `tex` names a manifest texture; `color` tints it (or is the colour).
const DEFS = {
  // floors
  oak:          { tex: 'oak_floor', color: 0xf2e6d6, rough: 1.0, env: 0.9 },
  kitchen_tile: { tex: 'kitchen_floor', color: 0xffffff, rough: 0.9, env: 0.9 },
  stone_tile:   { tex: 'bath_tile', color: 0xfaf3ea, rough: 0.9, env: 0.9 },
  travertine:   { tex: 'travertine', color: 0xf7efe3, rough: 0.9, env: 0.9 },
  concrete:     { tex: 'concrete_floor', color: 0xd8d6d2, rough: 0.9, env: 0.9 },
  steel:        { color: 0x8c9095, rough: 0.35, metal: 0.9 },
  // walls
  plaster:      { tex: 'plaster_wall', color: [1.16, 1.14, 1.1], rough: 1.0, env: 0.9 },
  marble_wall:  { tex: 'marble_white', color: 0xffffff, rough: 0.55, env: 1.0 },
  concrete_wall:{ tex: 'concrete_floor', color: 0xe4e2de, rough: 0.95, env: 0.9 },
  render:       { tex: 'exterior_render', color: 0xf8f6f1, rough: 1.0 },
  cladding:     { tex: 'wood_cladding', color: [1.6, 1.38, 1.15], rough: 0.85 },
  cut:          { color: 0x34302c, rough: 0.9 },
  cap:          { tex: 'exterior_render', color: 0xefece6, rough: 1.0 },
  slab:         { color: 0xe9e6e0, rough: 0.95 },
  ceiling:      { tex: 'plaster_wall', color: [1.16, 1.15, 1.12], rough: 1.0, env: 0.9 },
  sill:         { tex: 'travertine', color: 0xf3ece0, rough: 0.6 },
  // openings
  alu:          { color: 0x2b2d30, rough: 0.45, metal: 0.7 },
  glass:        { color: 0xdfe8ec, rough: 0.04, metal: 0.0, opacity: 0.18, glass: true },
  shower_glass: { color: 0xf2f6f7, rough: 0.03, metal: 0.0, opacity: 0.12, glass: true },
  white_lacquer:{ color: 0xf4f2ee, rough: 0.4 },
  // furniture
  walnut:       { tex: 'walnut', color: 0xffffff, rough: 0.7 },
  oak_wood:     { tex: 'oak_floor', color: 0xffefdc, rough: 0.75 },
  matte_white:  { color: 0xf3f1ec, rough: 0.55 },
  marble:       { tex: 'marble_white', color: 0xffffff, rough: 0.2, clearcoat: 0.6 },
  linen:        { tex: 'fabric', color: 0xfbf9f5, rough: 1.0, sheen: 0.6 },
  duvet:        { tex: 'fabric', color: 0xe7ddd0, rough: 1.0, sheen: 0.6 },
  throw:        { tex: 'fabric', color: 0xb97a56, rough: 1.0, sheen: 0.5 },
  headboard:    { tex: 'fabric', color: 0xc9bba8, rough: 1.0, sheen: 0.5 },
  rug:          { tex: 'rug', color: 0xf1ebe2, rough: 1.0 },
  ceramic:      { color: 0xfbfbfa, rough: 0.12, clearcoat: 1.0 },
  chrome:       { color: 0xe8e8e8, rough: 0.12, metal: 1.0 },
  brass:        { color: 0xc9a46a, rough: 0.3, metal: 1.0 },
  mirror:       { color: 0xffffff, rough: 0.02, metal: 1.0, env: 2.0 },
  black_glass:  { color: 0x0b0c0e, rough: 0.12, clearcoat: 1.0 },
  plinth:       { color: 0x2d2a27, rough: 0.8 },
  paint_line:   { color: 0xf1efe9, rough: 0.7 },
  lamp_warm:    { color: 0xfff3dc, rough: 0.5, emissive: 0xffd9a8, emissiveIntensity: 3.0 },
  // site
  asphalt:      { tex: 'concrete_floor', color: 0x6b6d70, rough: 0.95 },
  pavement:     { tex: 'kitchen_floor', color: 0xd9d5cd, rough: 0.95 },
  ground:       { color: 0xb9b6a8, rough: 1.0 },
  kerb:         { color: 0xc9c5bd, rough: 0.9 },
};

export class Materials {
  constructor(manifest, base, { lite = false, anisotropy = 4 } = {}) {
    this.manifest = manifest;
    this.base = base;
    this.lite = lite;
    this.anisotropy = anisotropy;
    this.loader = new THREE.TextureLoader();
    this.cache = new Map();
    this.textures = new Map();
    this.pending = new Set();
    this.onLoad = () => {};
  }

  /** Resolves when every texture requested so far has loaded. */
  async settled() {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  texture(path, srgb, repeat) {
    const key = `${path}|${repeat}`;
    if (this.textures.has(key)) return this.textures.get(key);
    let done;
    const p = new Promise((resolve) => { done = resolve; });
    const t = this.loader.load(this.base + path, () => { done(); this.onLoad(); }, undefined, () => done());
    this.pending.add(p);
    p.then(() => this.pending.delete(p));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = this.anisotropy;
    this.textures.set(key, t);
    return t;
  }

  get(key) {
    if (this.cache.has(key)) return this.cache.get(key);
    const d = DEFS[key];
    if (!d) throw new Error(`unknown material ${key}`);
    const physical = d.glass || d.clearcoat || d.sheen;
    const params = {
      color: Array.isArray(d.color) ? new THREE.Color().setRGB(...d.color) : (d.color ?? 0xffffff),
      roughness: d.rough ?? 0.8,
      metalness: d.metal ?? 0,
      envMapIntensity: d.env ?? 1,
    };
    if (d.emissive !== undefined) {
      params.emissive = new THREE.Color(d.emissive);
      params.emissiveIntensity = d.emissiveIntensity ?? 1;
    }
    if (d.glass) Object.assign(params, { transparent: true, opacity: d.opacity, depthWrite: false, side: THREE.DoubleSide });
    if (d.clearcoat) Object.assign(params, { clearcoat: d.clearcoat, clearcoatRoughness: 0.08 });
    if (d.sheen) Object.assign(params, { sheen: d.sheen, sheenRoughness: 0.8, sheenColor: new THREE.Color(0xffffff) });
    const m = physical ? new THREE.MeshPhysicalMaterial(params) : new THREE.MeshStandardMaterial(params);
    if (d.tex) {
      const t = this.manifest.textures[d.tex];
      const rep = 1 / t.tile_m;
      m.map = this.texture(t.maps.map, true, rep);
      if (!this.lite) {
        if (t.maps.normalMap) { m.normalMap = this.texture(t.maps.normalMap, false, rep); m.normalScale.set(0.8, 0.8); }
        if (t.maps.aoMap) { m.aoMap = this.texture(t.maps.aoMap, false, rep); m.aoMapIntensity = 0.7; }
      }
      if (t.maps.roughnessMap) m.roughnessMap = this.texture(t.maps.roughnessMap, false, rep);
    }
    m.name = key;
    if (d.glass) m.userData.noAO = true;
    this.cache.set(key, m);
    return m;
  }
}

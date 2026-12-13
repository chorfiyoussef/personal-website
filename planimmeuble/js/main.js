// Plan immeuble: a 3D view of every floor, as a dollhouse model and as a walk-through.
//
// View state is {floor: id | 'all', mode: 'dollhouse' | 'walk'}. applyView() derives every
// visibility, material and control from it, so nothing else toggles scene state.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FLOOR_IDS, loadFloors, loadJSON, wx, wz, planX, planY } from './plan.js';
import { Materials } from './materials.js';
import { buildFloor, buildSite } from './building.js';
import { Furnisher } from './furniture.js';
import { Walker, Colliders, headingOf, EYE } from './walk.js';
import { FLOOR_LABELS, ROOM_KINDS } from './rooms.js';

const DATA = 'data/';
const ASSETS = 'assets/';
const FILL = 0.6;                 // indoor bounce-light strength
const LIGHTS = 8;                 // point lights kept in the scene, moved to the nearest fixtures
const phone = matchMedia('(pointer: coarse)').matches && Math.min(innerWidth, innerHeight) < 820;
const touch = matchMedia('(pointer: coarse)').matches;
if (touch) document.body.classList.add('touch');

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.info.autoReset = false; // count every pass of a frame, reset before each composer.render
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false; // the sun is fixed: redraw shadows only when the scene changes

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 600);
camera.position.set(-22, 34, 42);

const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: phone ? 0 : 4 });
const composer = new EffectComposer(renderer, target);
composer.addPass(new RenderPass(scene, camera));
let gtao = null;
if (!phone) {
  gtao = new GTAOPass(scene, camera, innerWidth, innerHeight);
  gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1.5, scale: 1.0, samples: 12 });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
  gtao.blendIntensity = 0.85;
  // glass, plant cut-outs and lamp discs do not occlude
  const hide = gtao.overrideVisibility.bind(gtao);
  gtao.overrideVisibility = () => { hide(); scene.traverse((o) => { if (o.userData.noAO) o.visible = false; }); };
  composer.addPass(gtao);
}
composer.addPass(new OutputPass());
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(innerWidth, innerHeight);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 6;
controls.maxDistance = 120;
controls.target.set(0, 6, 0);

const stick = document.getElementById('stick');
let dirty = true;
let sceneDirty = true;          // the scene changed: shadows must be redrawn
const invalidate = () => { dirty = true; sceneDirty = true; };
const redraw = () => { dirty = true; }; // camera-only change
controls.addEventListener('change', redraw);
const walker = new Walker(camera, canvas, stick, redraw);
// the spot a click on the floor walks to
const ring = new THREE.Mesh(
  new THREE.RingGeometry(0.17, 0.23, 48),
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, depthTest: false }), // drawn over rugs
);
ring.rotation.x = -Math.PI / 2;
ring.renderOrder = 10;
ring.visible = false;
scene.add(ring);

const view = { floor: 'all', mode: 'dollhouse' };
const built = [];
let furnisher, materials, manifest, floors, sun;
const pool = [];
// light bounced off white walls and oak floors, which the renderer does not trace: indoors only
const fill = new THREE.HemisphereLight(0xfff3e4, 0xd8c3a8, 0);
scene.add(fill);

// ------------------------------------------------------------------ boot

async function boot() {
  manifest = await loadJSON(`${ASSETS}manifest.json`);
  floors = await loadFloors(DATA);
  materials = new Materials(manifest, ASSETS, { lite: phone, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()) });
  materials.onLoad = invalidate;
  // the mirror reflects a bright neutral room, not the outdoor sky
  const roomPmrem = new THREE.PMREMGenerator(renderer);
  materials.get('mirror').envMap = roomPmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  roomPmrem.dispose();
  furnisher = new Furnisher(manifest, ASSETS, materials);

  await setupSky();
  scene.add(buildSite(floors, materials));
  floors.forEach((f, i) => {
    const b = buildFloor(floors, i, materials);
    b.group = new THREE.Group();
    b.group.name = f.id;
    b.group.add(b.structure, b.ceiling);
    b.furniture = null;
    scene.add(b.group);
    built.push(b);
  });
  for (let i = 0; i < LIGHTS; i++) {
    const l = new THREE.PointLight(0xffe0bd, 0, 7, 2);
    scene.add(l);
    pool.push(l);
  }
  buildUI();
  applyView();
  frameView(false);
  await materials.settled();
  await renderFrames(2);
  document.getElementById('loading').classList.add('done');
  api.ready = true;
}

async function setupSky() {
  const loader = new RGBELoader().setDataType(THREE.FloatType);
  const hdr = await loader.loadAsync(ASSETS + manifest.hdri.file);
  const { width, height, data } = hdr.image;
  // Find the sun, give its light to a shadow-casting directional light, and keep the
  // rest of the sky as soft image-based light.
  let bi = 0, bl = 0;
  for (let i = 0; i < width * height; i++) {
    const l = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
    if (l > bl) { bl = l; bi = i; }
  }
  // The background keeps the sky's colour; the light it gives is mostly desaturated and
  // slightly warmed, so white rooms do not turn blue in the shade.
  const CLAMP = 24, SAT = 0.35, WARM = [1.02, 1.0, 0.95];
  const half = new Uint16Array(width * height * 4), soft = new Uint16Array(width * height * 4);
  const H = THREE.DataUtils.toHalfFloat;
  for (let i = 0; i < width * height; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const k = l > CLAMP ? CLAMP / l : 1;
    const rgb = [r * k, g * k, b * k], lk = l * k;
    for (let c = 0; c < 3; c++) {
      half[i * 4 + c] = H(rgb[c]);
      soft[i * 4 + c] = H((lk + (rgb[c] - lk) * SAT) * WARM[c]);
    }
    half[i * 4 + 3] = soft[i * 4 + 3] = H(1);
  }
  hdr.dispose();
  const tex = (arr) => {
    const t = new THREE.DataTexture(arr, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
    t.mapping = THREE.EquirectangularReflectionMapping;
    t.colorSpace = THREE.LinearSRGBColorSpace;
    t.flipY = true;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  };
  const sky = tex(half), light = tex(soft);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(light).texture;
  pmrem.dispose();
  light.dispose();
  scene.background = sky;
  scene.backgroundIntensity = 0.9;
  // fog the colour of the horizon so the ground fades into the sky
  const fog = [0, 0, 0];
  const r0 = Math.floor(height * 0.49), r1 = Math.floor(height * 0.5);
  for (let r = r0; r < r1; r++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) fog[c] += THREE.DataUtils.fromHalfFloat(half[(r * width + x) * 4 + c]);
  const n = (r1 - r0) * width;
  scene.fog = new THREE.Fog(new THREE.Color().setRGB(fog[0] / n * 0.9, fog[1] / n * 0.9, fog[2] / n * 0.9), 70, 260);

  const col = bi % width, row = Math.floor(bi / width);
  const u = (col + 0.5) / width, v = 1 - (row + 0.5) / height;
  const el = (v - 0.5) * Math.PI, az = (u - 0.5) * 2 * Math.PI;
  const dir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
  sun = new THREE.DirectionalLight(0xfff0dc, 3.2);
  sun.position.copy(dir.multiplyScalar(60));
  sun.target.position.set(0, 0, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(phone ? 2048 : 4096, phone ? 2048 : 4096);
  const s = sun.shadow.camera;
  s.left = -30; s.right = 30; s.top = 30; s.bottom = -30; s.near = 20; s.far = 120;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.025;
  scene.add(sun, sun.target);
  api.sunDir = dir.clone().normalize().toArray().map((x) => +x.toFixed(3));
}

// ------------------------------------------------------------------ view state

const floorIndex = () => (view.floor === 'all' ? -1 : FLOOR_IDS.indexOf(view.floor));

function applyView() {
  const c = floorIndex();
  const walk = view.mode === 'walk';
  built.forEach((b, i) => {
    const show = walk || c < 0 || i <= c;
    const chosen = i === c;
    b.group.visible = show;
    b.ceiling.visible = walk || c < 0;
    if (b.furniture) {
      b.furniture.group.visible = chosen;
      b.furniture.walkOnly.visible = chosen && walk;
    }
    if (b.capMesh) b.capMesh.material = materials.get(chosen && !walk ? 'cut' : 'cap');
  });
  controls.enabled = !walk;
  walker.active = walk;
  camera.near = walk ? 0.05 : 0.1;
  camera.fov = walk ? 62 : 50;
  camera.updateProjectionMatrix();
  ring.visible = false;
  document.body.classList.toggle('walk', walk);
  updateLights();
  updateUI();
  invalidate();
}

/** Points the orbit camera at the chosen floor, keeping the viewing direction. */
function frameView(keepDirection = true) {
  const c = floorIndex();
  const f = c < 0 ? null : floors[c];
  const ty = f ? f.level + 1.0 : 7;
  // pull back on narrow (portrait) screens so the building still fits across
  const dist = (f ? 34 : 52) * Math.max(1, 1.25 / camera.aspect) ** 0.7;
  const dir = camera.position.clone().sub(controls.target).normalize();
  if (!keepDirection || dir.y < 0.2) dir.set(-0.3, 0.62, 0.74).normalize();
  controls.target.set(0, ty, 0);
  camera.position.copy(controls.target).addScaledVector(dir, dist);
  camera.lookAt(controls.target);
  controls.update();
  invalidate();
}

function ensureFurniture(i) {
  const b = built[i];
  b.pending ||= furnisher.furnish(b).then((f) => {
    b.furniture = f;
    b.group.add(f.group, f.walkOnly);
    b.colliderSet = new Colliders([...b.colliders, ...f.colliders]);
    applyView();
    return b;
  });
  return b.pending;
}

async function setFloor(id) {
  if (id !== 'all' && !FLOOR_IDS.includes(id)) throw new Error(`unknown floor ${id}`);
  view.floor = id;
  const wasWalk = view.mode === 'walk';
  if (id === 'all') view.mode = 'dollhouse';
  updateUI();
  if (id !== 'all') {
    const b = await ensureFurniture(FLOOR_IDS.indexOf(id));
    if (view.floor !== id) return id;
    walker.setColliders(b.colliderSet);
  }
  applyView();
  if (view.mode === 'dollhouse') frameView(!wasWalk);
  await materials.settled();
  await renderFrames(2);
  return id;
}

async function setMode(mode) {
  if (mode !== 'walk' && mode !== 'dollhouse') throw new Error(`unknown mode ${mode}`);
  if (mode === 'walk') {
    if (view.floor === 'all') await setFloor('rdc');
    const b = await ensureFurniture(floorIndex());
    walker.setColliders(b.colliderSet);
    view.mode = 'walk';
    if (!walker.placedOn || walker.placedOn !== view.floor) {
      const s = startPoint(b);
      walker.place(s[0], s[1], s[2], b.floor.level);
      walker.placedOn = view.floor;
    } else {
      walker.sync();
    }
  } else {
    view.mode = 'dollhouse';
  }
  applyView();
  if (mode === 'dollhouse') frameView(false);
  await renderFrames(2);
  return mode;
}

/** A default spot to start walking: the middle of the floor's largest living room. */
function startPoint(b) {
  const order = ['salon', 'terrasse', 'palier', 'parking', 'escalier'];
  for (const k of order) {
    const rooms = b.floor.rooms.filter((r) => b.kinds.get(r.id) === k).sort((p, q) => q.area - p.area);
    if (rooms.length) {
      const r = rooms[0];
      const cx = r.poly.reduce((s, p) => s + p[0], 0) / r.poly.length;
      const cy = r.poly.reduce((s, p) => s + p[1], 0) / r.poly.length;
      return [cx, cy, 0];
    }
  }
  return [12, 10, 0];
}

async function walkTo(x, y, headingDeg = 0) {
  if (view.mode !== 'walk') {
    if (view.floor === 'all') await setFloor('rdc');
    const b = await ensureFurniture(floorIndex());
    walker.setColliders(b.colliderSet);
    view.mode = 'walk';
    walker.placedOn = view.floor;
    applyView();
  }
  const b = built[floorIndex()];
  walker.place(x, y, headingDeg, b.floor.level);
  updateLights();
  await renderFrames(2);
  return walker.pos();
}

// ------------------------------------------------------------------ lights

/** Moves the light pool to the fixtures nearest the camera on the chosen floor. */
function updateLights() {
  const c = floorIndex();
  const b = c >= 0 ? built[c] : null;
  const anchors = b?.furniture?.lights || [];
  const ref = view.mode === 'walk' ? camera.position : controls.target;
  const near = anchors
    .map((a) => ({ a, d: a.pos.distanceToSquared(ref) }))
    .sort((p, q) => p.d - q.d)
    .slice(0, LIGHTS);
  const walk = view.mode === 'walk';
  // indoors the sky only reaches through windows, so the environment is dimmed; outdoors it is full
  let outdoor = !walk;
  if (walk && b) {
    const p = walker.pos();
    const r = b.roomAt([p.x, p.y]);
    outdoor = !r || !!ROOM_KINDS[b.kinds.get(r.id)].outdoor;
  }
  scene.environmentIntensity = outdoor ? 1.0 : 0.55;
  fill.intensity = outdoor ? 0 : FILL;
  renderer.toneMappingExposure = walk && !outdoor ? 1.15 : 1.0;
  pool.forEach((l, i) => {
    const n = near[i];
    if (!n || !walk) { l.intensity = 0; return; }
    l.position.copy(n.a.pos);
    l.intensity = (walk ? 6 : 3) * n.a.power;
    l.distance = walk ? 7 : 5;
  });
}

// ------------------------------------------------------------------ UI

const helpText = () => {
  if (view.mode === 'walk') {
    return touch
      ? 'Toucher le sol pour y aller. Glisser pour regarder, joystick à gauche pour marcher.'
      : 'Cliquer sur le sol pour y aller. Glisser pour regarder. ZQSD, WASD ou flèches pour marcher.';
  }
  return touch
    ? 'Un doigt pour tourner, deux doigts pour zoomer. Toucher deux fois un sol pour y entrer.'
    : 'Glisser pour tourner, clic droit pour déplacer, molette pour zoomer. Double-clic sur un sol pour y entrer.';
};

function buildUI() {
  const nav = document.getElementById('floors');
  const add = (id, label) => {
    const b = document.createElement('button');
    b.dataset.floor = id;
    b.textContent = label;
    b.addEventListener('click', () => setFloor(id));
    nav.appendChild(b);
  };
  add('all', 'Bâtiment');
  const sep = document.createElement('div');
  sep.className = 'sep';
  nav.appendChild(sep);
  for (const id of [...FLOOR_IDS].reverse()) add(id, FLOOR_LABELS[id]);
  document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  const list = document.getElementById('credits-list');
  const item = (name, author, source, license, extra) => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = source; a.target = '_blank'; a.rel = 'noopener'; a.textContent = name;
    li.append(a, document.createTextNode(` — ${author}`));
    const lic = document.createElement('span');
    lic.textContent = ` · ${license}`;
    li.append(lic);
    if (extra) { const e = document.createElement('div'); e.textContent = extra; e.style.color = 'var(--muted)'; li.append(e); }
    list.append(li);
  };
  item('three.js', 'three.js authors', 'https://threejs.org', 'MIT');
  const h = manifest.hdri;
  item(h.name, h.author, h.source, h.license);
  for (const t of Object.values(manifest.textures)) item(t.name, t.author, t.source, t.license);
  const seen = new Set();
  for (const m of Object.values(manifest.models)) {
    const key = `${m.name}|${m.source}`;
    if (seen.has(key)) continue;
    seen.add(key);
    item(m.name, m.author, m.source, m.license, m.attribution);
  }
  const panel = document.getElementById('credits');
  document.getElementById('credits-btn').addEventListener('click', () => panel.classList.toggle('open'));
  panel.querySelector('.close').addEventListener('click', () => panel.classList.remove('open'));

  // double-click (or double-tap) a floor to walk there
  let lastTap = 0;
  const enterAt = (e) => {
    if (view.mode !== 'dollhouse' || view.floor === 'all') return;
    const b = built[floorIndex()];
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(b.floorMeshes, false)[0];
    if (!hit) return;
    const heading = headingOf(camera);
    walkTo(planX(hit.point.x), planY(hit.point.z), heading);
  };
  // walk mode: the floor point under the pointer, or null when a wall or nothing is in the way
  const floorPointAt = (e) => {
    if (view.mode !== 'walk') return null;
    const b = built[floorIndex()];
    if (!b) return null;
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObject(b.structure, true)[0];
    return hit && b.floorMeshes.includes(hit.object) ? hit.point : null;
  };
  const showRing = (p) => {
    ring.visible = !!p;
    if (p) ring.position.set(p.x, p.y + 0.01, p.z);
    redraw();
  };
  walker.onTap = (e) => {
    const p = floorPointAt(e);
    if (!p) return;
    showRing(p);
    walker.goTo(planX(p.x), planY(p.z));
  };
  let hoverQueued = null;
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || view.mode !== 'walk' || e.buttons) return;
    if (!hoverQueued) requestAnimationFrame(() => { showRing(floorPointAt(hoverQueued)); hoverQueued = null; });
    hoverQueued = e;
  });
  canvas.addEventListener('pointerleave', () => { if (ring.visible) showRing(null); });
  let lastPointer = 'mouse';
  canvas.addEventListener('dblclick', (e) => {
    if (lastPointer !== 'touch') enterAt(e);
  });
  // A double-tap is two quick one-finger taps in the same spot. A pinch or a
  // drag is never a tap, so zooming never enters the walk.
  const fingers = new Map();
  let gesture = null;
  let lastTapAt = { x: 0, y: 0 };
  canvas.addEventListener('pointerdown', (e) => {
    lastPointer = e.pointerType;
    if (e.pointerType !== 'touch') return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 1) gesture = { t: performance.now(), x: e.clientX, y: e.clientY, tap: true };
    else {
      if (gesture) gesture.tap = false;
      lastTap = 0;
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch' || !gesture || !fingers.has(e.pointerId)) return;
    if (Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > 10) gesture.tap = false;
  });
  const fingerUp = (e) => {
    if (e.pointerType !== 'touch' || !fingers.delete(e.pointerId)) return;
    if (fingers.size > 0 || !gesture) return;
    const now = performance.now();
    const tap = e.type === 'pointerup' && gesture.tap && now - gesture.t < 250;
    gesture = null;
    if (!tap) {
      lastTap = 0;
      return;
    }
    const near = Math.hypot(e.clientX - lastTapAt.x, e.clientY - lastTapAt.y) < 40;
    if (now - lastTap < 350 && near) {
      lastTap = 0;
      enterAt(e);
      return;
    }
    lastTap = now;
    lastTapAt = { x: e.clientX, y: e.clientY };
  };
  canvas.addEventListener('pointerup', fingerUp);
  canvas.addEventListener('pointercancel', fingerUp);
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight, false);
    composer.setSize(innerWidth, innerHeight);
    invalidate();
  });
}

function updateUI() {
  document.querySelectorAll('#floors button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.floor === view.floor)));
  document.querySelectorAll('#modes button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === view.mode)));
  document.getElementById('help').textContent = helpText();
}

// ------------------------------------------------------------------ loop

let last = performance.now();
let continuous = false;
let forceAO = false;
let movingUntil = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = (now - last) / 1000;
  last = now;
  let moved = continuous;
  if (walker.update(dt)) { updateLights(); moved = true; }
  if (view.mode === 'dollhouse' && controls.update()) moved = true;
  if (moved) movingUntil = now + 200;
  // AO costs most of a frame: skip it while the view moves, add it back once the view rests
  if (gtao) {
    const ao = forceAO || now >= movingUntil;
    if (ao !== gtao.enabled) { gtao.enabled = ao; dirty = dirty || ao; }
  }
  if (!dirty && !moved) return;
  if (sceneDirty) renderer.shadowMap.needsUpdate = true;
  sceneDirty = false;
  dirty = false;
  renderer.info.reset();
  composer.render();
  frames++;
}
let frames = 0;
requestAnimationFrame(frame);

function renderFrames(n) {
  return new Promise((resolve) => {
    const start = frames;
    const tick = () => { dirty = true; if (frames - start >= n) resolve(); else requestAnimationFrame(tick); };
    tick();
  });
}

// ------------------------------------------------------------------ test hook (plan metres)

const api = {
  ready: false,
  setFloor,
  setMode,
  walkTo,
  move(forward, strafe = 0) {
    if (view.mode !== 'walk') throw new Error('move() needs walk mode');
    walker.move(forward, strafe);
    updateLights();
    dirty = true;
    return walker.pos();
  },
  pos() {
    if (view.mode === 'walk') return { ...walker.pos(), floor: view.floor, mode: view.mode };
    return { x: +planX(camera.position.x).toFixed(3), y: +planY(camera.position.z).toFixed(3), floor: view.floor, mode: view.mode };
  },
  /** Renders continuously for `seconds` and returns frames per second. */
  async bench(seconds = 5, withAO = false) {
    forceAO = withAO;
    continuous = true;
    const f0 = frames, t0 = performance.now();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    continuous = false;
    forceAO = false;
    return +((frames - f0) / ((performance.now() - t0) / 1000)).toFixed(1);
  },
  /** Places the orbit camera: azimuth and elevation in degrees, distance in metres. */
  orbit(azDeg, elDeg, distance, x, y) {
    const az = (azDeg * Math.PI) / 180, el = (elDeg * Math.PI) / 180;
    const t = controls.target;
    if (x !== undefined) t.set(wx(x), t.y, wz(y));
    camera.position.set(t.x + Math.sin(az) * Math.cos(el) * distance, t.y + Math.sin(el) * distance, t.z + Math.cos(az) * Math.cos(el) * distance);
    camera.lookAt(t);
    controls.update();
    return renderFrames(2);
  },
  info() {
    const r = renderer.info.render;
    const pieces = {};
    for (const b of built) if (b.furniture) for (const p of b.furniture.pieces) pieces[p.kind] = (pieces[p.kind] || 0) + 1;
    return { calls: r.calls, triangles: r.triangles, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries, pieces };
  },
  look(pitchDeg) {
    walker.pitch = pitchDeg;
    walker.sync();
    return renderFrames(2);
  },
};
window.__plan = api;

boot().catch((e) => {
  console.error(e);
  document.querySelector('#loading div').textContent = 'Erreur de chargement.';
});

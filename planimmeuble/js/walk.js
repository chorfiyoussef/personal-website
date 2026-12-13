// First-person walking: click or tap the floor to go there, drag to look, keys on desktop,
// a joystick on touch, and circle-vs-segment collision in plan metres.
//
// Heading is in degrees, compass style on the plan: 0 faces +y (into the lot), 90 faces +x.
import { wx, wz, planX, planY } from './plan.js';

export const EYE = 1.65;
const SPEED = 1.4;
const GO_SPEED = 2.2; // m/s when walking to a clicked spot
const TAP_PX = 6;
const RADIUS = 0.25;
const CELL = 1;

/** Segments [x0, y0, x1, y1] bucketed on a 1 m grid. */
export class Colliders {
  constructor(segs) {
    this.segs = segs;
    this.grid = new Map();
    segs.forEach((s, i) => {
      const x0 = Math.floor(Math.min(s[0], s[2]) / CELL) - 1, x1 = Math.floor(Math.max(s[0], s[2]) / CELL) + 1;
      const y0 = Math.floor(Math.min(s[1], s[3]) / CELL) - 1, y1 = Math.floor(Math.max(s[1], s[3]) / CELL) + 1;
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = x * 4096 + y;
        let list = this.grid.get(k);
        if (!list) this.grid.set(k, (list = []));
        list.push(i);
      }
    });
  }

  near(x, y) {
    return this.grid.get(Math.floor(x / CELL) * 4096 + Math.floor(y / CELL)) || [];
  }

  /** Pushes a circle at (x, y) out of every segment. */
  resolve(x, y, r = RADIUS) {
    for (let iter = 0; iter < 4; iter++) {
      let moved = false;
      for (const i of this.near(x, y)) {
        const [ax, ay, bx, by] = this.segs[i];
        const dx = bx - ax, dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
        const cx = ax + t * dx, cy = ay + t * dy;
        let ex = x - cx, ey = y - cy;
        const d = Math.hypot(ex, ey);
        if (d >= r) continue;
        if (d < 1e-6) { ex = -dy; ey = dx; } // on the line: push along its normal
        const el = Math.hypot(ex, ey) || 1;
        x = cx + (ex / el) * r;
        y = cy + (ey / el) * r;
        moved = true;
      }
      if (!moved) break;
    }
    return [x, y];
  }

  blocked(x, y, r = RADIUS) {
    for (const i of this.near(x, y)) {
      const [ax, ay, bx, by] = this.segs[i];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
      if (Math.hypot(x - ax - t * dx, y - ay - t * dy) < r - 1e-6) return true;
    }
    return false;
  }
}

export class Walker {
  constructor(camera, canvas, stick, onChange) {
    this.camera = camera;
    this.canvas = canvas;
    this.stick = stick;
    this.onChange = onChange;
    this.active = false;
    this.x = 0; this.y = 0; this.heading = 0; this.pitch = 0;
    this.floorY = 0;
    this.colliders = new Colliders([]);
    this.keys = new Set();
    this.joy = { x: 0, y: 0, id: null };
    this.look = { id: null, x: 0, y: 0 };
    this.goal = null;
    this.onTap = null;
    this.bind();
  }

  setColliders(c) { this.colliders = c; }

  place(x, y, heading, floorY) {
    this.floorY = floorY;
    [this.x, this.y] = this.colliders.resolve(x, y);
    if (heading !== undefined) this.heading = heading;
    this.pitch = 0;
    this.goal = null;
    this.sync();
  }

  /** Moves by metres along the heading and to its right, in small collision-checked steps. */
  move(forward, strafe) {
    const h = (this.heading * Math.PI) / 180;
    const fx = Math.sin(h), fy = Math.cos(h);       // forward in plan
    const rx = Math.cos(h), ry = -Math.sin(h);      // right in plan
    this.step(fx * forward + rx * strafe, fy * forward + ry * strafe);
  }

  /** Moves by (dx, dy) plan metres in small collision-checked steps. */
  step(dx, dy) {
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 0.04));
    dx /= steps; dy /= steps;
    for (let i = 0; i < steps; i++) [this.x, this.y] = this.colliders.resolve(this.x + dx, this.y + dy);
    this.sync();
  }

  /** Walks to a plan point over the next frames, keeping the view's direction. */
  goTo(x, y) {
    this.goal = { x, y, stuck: 0 };
  }

  sync() {
    const c = this.camera;
    c.position.set(wx(this.x), this.floorY + EYE, wz(this.y));
    c.rotation.order = 'YXZ';
    c.rotation.set((this.pitch * Math.PI) / 180, (-this.heading * Math.PI) / 180, 0);
    c.updateMatrixWorld();
    this.onChange();
  }

  pos() {
    return { x: +this.x.toFixed(3), y: +this.y.toFixed(3), heading: +(((this.heading % 360) + 360) % 360).toFixed(1) };
  }

  /** Called every frame; returns true when the view moved. */
  update(dt) {
    if (!this.active) return false;
    const k = this.keys;
    let f = 0, s = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) s += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) s -= 1;
    f += -this.joy.y; s += this.joy.x;
    const m = Math.hypot(f, s);
    if (m >= 0.05) {
      this.goal = null; // keys or the joystick take over from a clicked walk
      const scale = (SPEED * Math.min(dt, 0.1)) / Math.max(1, m);
      this.move(f * scale, s * scale);
      return true;
    }
    const g = this.goal;
    if (!g) return false;
    const dx = g.x - this.x, dy = g.y - this.y, d = Math.hypot(dx, dy);
    if (d < 0.03) { this.goal = null; return false; }
    const want = Math.min(d, Math.min(GO_SPEED, 0.6 + d * 1.5) * Math.min(dt, 0.1));
    const before = [this.x, this.y];
    this.step((dx / d) * want, (dy / d) * want);
    // a wall or a piece of furniture in the way: stop rather than push against it
    if (Math.hypot(this.x - before[0], this.y - before[1]) < want * 0.3) g.stuck++;
    else g.stuck = 0;
    if (g.stuck > 6) this.goal = null;
    return true;
  }

  turn(dxPx, dyPx, gain = 0.15) {
    this.heading += dxPx * gain;
    this.pitch = Math.max(-80, Math.min(80, this.pitch - dyPx * gain));
    this.sync();
  }

  bind() {
    const cv = this.canvas;
    addEventListener('keydown', (e) => {
      if (!this.active) return;
      if (/^(Key[WASD]|Arrow)/.test(e.code)) { this.keys.add(e.code); e.preventDefault(); }
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    // drag to look; a press that barely moves is a click on the floor
    cv.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      if (this.look.id !== null) { this.look.tap = false; return; } // a second finger: not a tap
      this.look = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now(), tap: true };
    });
    cv.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.look.id) return;
      this.turn(-(e.clientX - this.look.x), -(e.clientY - this.look.y), 0.25);
      this.look.x = e.clientX; this.look.y = e.clientY;
      if (Math.hypot(e.clientX - this.look.x0, e.clientY - this.look.y0) > TAP_PX) this.look.tap = false;
    });
    const endLook = (e) => {
      if (e.pointerId !== this.look.id) return;
      const tap = e.type === 'pointerup' && this.look.tap && performance.now() - this.look.t0 < 500;
      this.look = { id: null, x: 0, y: 0 };
      if (tap && this.active && this.onTap) this.onTap(e);
    };
    cv.addEventListener('pointerup', endLook);
    cv.addEventListener('pointercancel', endLook);
    // joystick
    const st = this.stick, knob = st.firstElementChild;
    const setJoy = (e) => {
      const r = st.getBoundingClientRect();
      let x = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
      let y = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
      const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      this.joy.x = x; this.joy.y = y;
      knob.style.transform = `translate(${x * 36}px, ${y * 36}px)`;
    };
    st.addEventListener('pointerdown', (e) => { this.joy.id = e.pointerId; st.setPointerCapture(e.pointerId); setJoy(e); });
    st.addEventListener('pointermove', (e) => { if (e.pointerId === this.joy.id) setJoy(e); });
    const endJoy = (e) => {
      if (e.pointerId !== this.joy.id) return;
      this.joy = { x: 0, y: 0, id: null };
      knob.style.transform = '';
    };
    st.addEventListener('pointerup', endJoy);
    st.addEventListener('pointercancel', endJoy);
  }
}

/** Plan heading (degrees) the camera is looking along. */
export function headingOf(camera) {
  const d = camera.getWorldDirection(camera.position.clone().set(0, 0, 0));
  return (Math.atan2(d.x, -d.z) * 180) / Math.PI;
}

export { planX, planY };

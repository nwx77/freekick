import * as THREE from 'three';

// Real-ball aerodynamics (size 5 ball, sea-level air). Uses the real ball's size and mass
// regardless of how big the ball is drawn, so the flight stays physically plausible.
const GRAVITY = 9.81;
const AIR_DENSITY = 1.2;
const REAL_RADIUS = 0.11;
const MASS = 0.43;
const AREA = Math.PI * REAL_RADIUS ** 2;
const DRAG_K = 0.5 * AIR_DENSITY * AREA / MASS; // × Cd × v²
const MAGNUS_K = 0.5 * AIR_DENSITY * AREA * REAL_RADIUS / MASS; // × (ω × v)
const SPIN_DECAY = 0.2; // per second in the air

// Strike model
const MIN_SPEED = 12; // m/s at zero power
const MAX_SPEED = 34; // m/s at full power (~122 km/h)
const MAX_SPIN = 75;  // rad/s (~12 revolutions per second) at full offset and power
export const OVERHIT = 0.85; // power above this adds error
const CURL_TOPSPIN = 0.3; // topspin on a full side strike, as a share of the sidespin

// Drag coefficient falls sharply above ~20 m/s (the "drag crisis"), so a fast shot keeps
// its pace and then bites late as it slows: the dip and late swerve of real free kicks.
function dragCoefficient(speed) {
  return THREE.MathUtils.lerp(0.42, 0.22, THREE.MathUtils.smoothstep(speed, 14, 24));
}

const scratch = new THREE.Vector3();

/** Air acceleration from gravity, drag, and the Magnus effect. Writes into `out`. */
export function airAcceleration(velocity, spin, tuning, out) {
  const speed = velocity.length();
  out.set(0, -GRAVITY, 0);
  out.addScaledVector(velocity, -DRAG_K * dragCoefficient(speed) * speed * tuning.drag);
  out.addScaledVector(scratch.crossVectors(spin, velocity), MAGNUS_K * tuning.magnus);
  return out;
}

export function decaySpin(spin, dt) {
  spin.multiplyScalar(Math.exp(-SPIN_DECAY * dt));
}

const accel = new THREE.Vector3();

/**
 * Flies a ball through the air (no collisions) until it crosses z = stopZ, lands, or runs
 * out of time. Optionally records points for drawing. Returns where and when it crossed.
 */
export function simulate(origin, velocity, spin, tuning, { stopZ, maxTime = 4, dt = 1 / 120, points = null, radius = REAL_RADIUS }) {
  const p = origin.clone();
  const v = velocity.clone();
  const w = spin.clone();
  let time = 0;
  points?.push(p.clone());
  while (time < maxTime) {
    airAcceleration(v, w, tuning, accel);
    v.addScaledVector(accel, dt);
    const previousZ = p.z;
    p.addScaledVector(v, dt);
    decaySpin(w, dt);
    time += dt;
    if (points && points.length < 400) points.push(p.clone());
    if (p.z <= stopZ) {
      const t = (previousZ - stopZ) / Math.max(previousZ - p.z, 1e-6);
      const crossing = p.clone().addScaledVector(v, -(1 - t) * dt);
      return { crossed: true, x: crossing.x, y: crossing.y, time: time - (1 - t) * dt };
    }
    if (p.y < radius && v.y < 0) return { crossed: false, x: p.x, y: radius, time };
  }
  return { crossed: false, x: p.x, y: p.y, time };
}

/**
 * Turns the player's inputs into a launch.
 *  - aim: y = height the ball crosses the goal line at; x/z = the line it starts on (spin bends it)
 *  - contact: point on the ball (x right, y up, inside the unit circle)
 *  - power: 0..1 from the meter
 */
export function strike({ origin, aim, contact, power, tuning, stopZ, radius, speedScale = 1 }) {
  const offset = Math.min(1, Math.hypot(contact.x, contact.y));
  // Off-centre strikes transfer less energy into pace, more into spin. Longer-range kicks get
  // extra pace so they can still be driven in flat instead of only lobbed.
  const range = Math.hypot(aim.x - origin.x, aim.z - origin.z);
  const rangeBoost = 1 + THREE.MathUtils.clamp((range - 20) / 20, 0, 1) * 0.25;
  const speed = (MIN_SPEED + (MAX_SPEED - MIN_SPEED) * power) * (1 - 0.18 * offset * offset) * speedScale * rangeBoost;

  const forward = new THREE.Vector3(aim.x - origin.x, 0, aim.z - origin.z).normalize();
  const right = new THREE.Vector3(-forward.z, 0, forward.x);
  const up = new THREE.Vector3(0, 1, 0);

  // Spin. Striking the right side (contact.x > 0) spins the ball about +up, which curls it left;
  // striking under it (contact.y < 0) gives backspin, which lifts; over the top gives topspin, which dips.
  // A boot can put far more sidespin on a ball than top or back spin, hence the 0.6. Wrapping the
  // foot round the side of the ball also rolls it over a little, so curlers carry some topspin
  // and dip late, like real (and EA FC) free kicks.
  // Topspin axis points along -right; a ball moving forward with topspin dives (Magnus down).
  // Striking the TOP of the ball (contact.y > 0) rolls it forward = topspin = dips.
  // Striking UNDER it (contact.y < 0) is backspin = floats up. Side strikes carry a little topspin.
  const spinAmount = MAX_SPIN * (0.35 + 0.65 * power);
  const spin = new THREE.Vector3()
    .addScaledVector(up, contact.x * spinAmount)
    .addScaledVector(right, (contact.y * 0.6 - Math.abs(contact.x) * CURL_TOPSPIN) * spinAmount);

  // EA FC-style aiming: the marker's height is where the ball actually crosses the goal line.
  // But top/back spin should read as a dip or a loft, so bias the crossing height by the spin:
  // a dipping shot drops below the marker, a lofted one clears above it, before the planner
  // finds the launch angle that hits that biased height with the real, spinning ball.
  const spinBias = contact.y * 0.9; // + top (dip under), − bottom (loft over)
  const targetY = Math.max(radius, aim.y - spinBias);
  const heightAt = angle => {
    const v = forward.clone().multiplyScalar(speed * Math.cos(angle)).addScaledVector(up, speed * Math.sin(angle));
    const result = simulate(origin, v, spin, tuning, { stopZ, radius, dt: 1 / 60 });
    return result.crossed ? result.y : -1;
  };
  // Find the FLATTEST launch angle that still reaches the aimed height. The ball's height at
  // the goal line rises with launch angle up to a peak, then falls, so there can be a low
  // (driven) and a high (lobbed) solution for the same target; we want the low one, so the
  // shot isn't always ballooned. Scan from flat upward and take the first angle that reaches it.
  const MIN_ANGLE = THREE.MathUtils.degToRad(-3);
  const MAX_ANGLE = THREE.MathUtils.degToRad(58);
  const STEPS = 30;
  let elevation = MAX_ANGLE; // fallback: not enough pace, so loft as high as it goes
  for (let i = 1; i <= STEPS; i++) {
    const angle = MIN_ANGLE + (MAX_ANGLE - MIN_ANGLE) * (i / STEPS);
    if (heightAt(angle) >= targetY) {
      // Refine between this step and the previous one.
      let lo = MIN_ANGLE + (MAX_ANGLE - MIN_ANGLE) * ((i - 1) / STEPS);
      let hi = angle;
      for (let j = 0; j < 12; j++) {
        const mid = (lo + hi) / 2;
        if (heightAt(mid) < targetY) lo = mid; else hi = mid;
      }
      elevation = (lo + hi) / 2;
      break;
    }
  }

  const velocity = forward.clone().multiplyScalar(speed * Math.cos(elevation)).addScaledVector(up, speed * Math.sin(elevation));
  const knuckle = offset < 0.15 && power > 0.6;
  return { velocity, spin, knuckle, overhit: Math.max(0, (power - OVERHIT) / (1 - OVERHIT)), forward, right };
}

/** Name for the HUD, from where the ball is being struck. */
export function shotName(contact, power) {
  const offset = Math.hypot(contact.x, contact.y);
  // EA FC-style names.
  if (offset < 0.15) return power > 0.6 ? 'KNUCKLEBALL' : 'DRIVEN';
  if (contact.y < -0.7) return 'CHIPPED';
  if (Math.abs(contact.x) > 0.35) return contact.x > 0 ? 'INSIDE FOOT CURLED' : 'OUTSIDE FOOT CURLED';
  if (contact.y > 0.45) return 'DIPPING';
  if (contact.y < -0.35) return 'LOFTED';
  return 'DRIVEN';
}

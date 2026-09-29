import * as THREE from 'three';
import { createCharacter, playAnimation, sampleRoot } from './assets.js';

// Goalkeeper behaviour:
//  - During the run-up he shuffles (sidestep clip) to a ready spot, angled toward the ball.
//  - After his reaction delay he picks a save for where the shot will arrive: a catch if it's
//    at him, a short save a step or two away, or a full dive.
//  - His body moves along the save clip's own recorded root motion, stretched to the shot, so
//    the leap and the travel happen together. Playback is timed so full stretch lands as the
//    ball arrives.
//  - Saves come from capsules on his actual bones, so he only stops what he reaches.
const SAVES = { center: ['saveCenter'], short: ['saveShortA', 'saveShortB'], dive: ['diveA', 'diveB'] };
const SIDESTEPS = ['sidestepA', 'sidestepB'];
const SAVE_CLIPS = new Set(Object.values(SAVES).flat());
const SHUFFLE_SPEED = 1.4; // m/s at player scale 1

// [from bone, to bone, radius (m), extend past the end bone (m)]. Hands extend past the
// wrist for fingers and gloves; the torso extends past the head bone to the crown.
const LIMBS = [
  ['mixamorigHips', 'mixamorigHead', 0.2, 0.14],
  ['mixamorigLeftArm', 'mixamorigLeftHand', 0.09, 0.13],
  ['mixamorigRightArm', 'mixamorigRightHand', 0.09, 0.13],
  ['mixamorigLeftUpLeg', 'mixamorigLeftFoot', 0.11, 0],
  ['mixamorigRightUpLeg', 'mixamorigRightFoot', 0.11, 0]
];

const ADJUST_SPEED = 1.3; // m/s he can correct his dive by, mid-flight, as he re-reads the ball
const LIFT_SPEED = 1.2;
const MAX_JUMP = 0.55; // m of extra lift for high shots, at player scale 1

// Where his hands get to at full stretch in each save clip (character space, metres at
// player scale 1, not counting the clip's travel). Measured once by scrubbing the clip, so he
// can aim his hands, not his hips, at the ball.
function measureReach(model, mixer, clip, motion) {
  const hands = ['mixamorigLeftHand', 'mixamorigRightHand'].map(name => model.getObjectByName(name)).filter(Boolean);
  if (!hands.length) return { x: 0, y: 1.2 };
  const action = mixer.clipAction(clip);
  action.reset().play();
  mixer.setTime(motion.stretchTime);
  model.updateMatrixWorld(true);
  const points = hands.map(hand => hand.getWorldPosition(new THREE.Vector3()));
  action.stop();
  // Diving: the hand leading the dive. Standing catches: the higher hand.
  const lead = motion.moves
    ? points.reduce((a, b) => (b.x * Math.sign(motion.lateral) > a.x * Math.sign(motion.lateral) ? b : a))
    : points.reduce((a, b) => (b.y > a.y ? b : a));
  return { x: motion.moves ? lead.x : 0, y: lead.y };
}

export function createKeeper(assets) {
  const root = createCharacter(assets, 0xffb52f);
  const model = root.userData.model;
  const mixer = root.userData.mixer;
  const reach = Object.fromEntries([...SAVE_CLIPS].map(name => [name, measureReach(model, mixer, assets.clips[name], assets.rootMotion[name])]));

  let phase = 'set'; // set | shuffle | ready | watch | dive | down
  // Decided at the kick: 'save' | 'beaten' | 'ignore' (off target). shortfall: how far short
  // he falls when beaten, rolled once so mid-flight adjustments stay consistent.
  let plan = { kind: 'save', shortfall: 0, chance: 1 };
  const ready = new THREE.Vector3(); // his set position, narrowing the angle
  let dive = null;
  let outcome = null;

  const scratch = new THREE.Vector3();
  const capsules = LIMBS.map(([from, to, radius, extend]) => ({
    from: model.getObjectByName(from),
    to: model.getObjectByName(to),
    radius,
    extend,
    a: new THREE.Vector3(),
    b: new THREE.Vector3(),
    size: radius
  })).filter(c => c.from && c.to);

  const bodyScale = () => model.scale.x / assets.baseScale; // playerScale × keeperScale
  // +1 when the character's own +x points along world +x. Clips record motion in character space.
  const facing = () => Math.cos(model.rotation.y + root.rotation.y);
  const lateralWorld = name => assets.rootMotion[name].lateral * model.scale.x * facing();

  function pick(names, direction) {
    return names.find(name => Math.sign(lateralWorld(name)) === direction) ?? names[0];
  }

  // Narrowing the angle: stand on the line that bisects the angle between the posts as seen
  // from the ball, keeperDepth out from the goal line toward the ball. By the angle-bisector
  // theorem that line meets the goal line where it splits the posts in the ratio of the ball's
  // distances to them, so from a wide spot he shifts toward the near post.
  function angleSpot(settings) {
    const left = new THREE.Vector3(settings.goalX - settings.goalWidth / 2, 0, settings.goalLine);
    const right = new THREE.Vector3(settings.goalX + settings.goalWidth / 2, 0, settings.goalLine);
    const ballAt = new THREE.Vector3(settings.kickX, 0, settings.kickZ);
    const toLeft = ballAt.distanceTo(left);
    const toRight = ballAt.distanceTo(right);
    const onLine = left.clone().lerp(right, toLeft / (toLeft + toRight));
    const out = ballAt.clone().sub(onLine).normalize();
    return onLine.addScaledVector(out, settings.keeperDepth);
  }

  function faceBall(settings) {
    root.rotation.set(0, Math.atan2(-(settings.kickX - root.position.x), -(settings.kickZ - root.position.z)), 0);
  }

  /** intro: a new kick spot, so he starts central and shuffles across to narrow the angle. */
  function reset(settings, { intro = false } = {}) {
    dive = null;
    outcome = null;
    plan = { kind: 'save', shortfall: 0, chance: 1 };
    root.position.y = 0;
    ready.copy(angleSpot(settings));
    if (intro) {
      root.position.set(settings.goalX, 0, settings.goalLine + Math.min(1, settings.keeperDepth));
      faceBall(settings);
      startShuffle(settings);
    } else {
      root.position.copy(ready);
      faceBall(settings);
      phase = 'set';
      playAnimation(root, assets, 'keeperIdle', { fade: 0.2 });
    }
  }

  function startShuffle(settings) {
    const move = ready.clone().sub(root.position).setY(0);
    if (move.length() < 0.05) {
      phase = 'set';
      playAnimation(root, assets, 'keeperIdle', { fade: 0.2 });
      return;
    }
    phase = 'shuffle';
    playAnimation(root, assets, pick(SIDESTEPS, Math.sign(move.x) || 1), { fade: 0.15 });
  }

  // Called at the start of the run-up; he's normally set by then, but finish any shuffle quickly.
  function prepare() {}

  /**
   * Decide at the kick whether he saves it, like a real keeper's chances: how far he has to
   * cover versus how much time he has. read: where/when the ball passes him, whether it's on
   * target, knuckleball, and extra hesitation (stutter).
   */
  function planShot(settings, read) {
    if (!read.onTarget) {
      plan = { kind: 'ignore', shortfall: 0, chance: 0 };
      return plan;
    }
    const s = bodyScale();
    const time = Math.max(0.05, read.arrival - settings.keeperReaction - read.delay);
    const sideways = Math.max(0, Math.abs(read.x - root.position.x) - 0.5 * s); // within half a metre: no move needed
    const high = Math.max(0, read.y - 2 * s); // above a standing reach he has to jump for it
    const lowNearPost = sideways > 1 * s ? Math.max(0, 0.35 * s - read.y) : 0; // skidding in low is awkward
    const distance = Math.hypot(sideways, high * 1.5) + lowNearPost;
    const canCover = 4.6 * s * settings.keeperSkill * time;
    let demand = distance / Math.max(canCover, 0.01);
    if (read.knuckle) demand *= 1.3;
    // ~99% when it's comfortably within reach, 50% right at his limit, near 0 well beyond.
    const chance = 1 / (1 + Math.exp((demand - 1) * 7));
    plan = Math.random() < chance
      ? { kind: 'save', shortfall: 0, chance }
      : { kind: 'beaten', shortfall: (0.45 + Math.random() * 0.35) * s, chance };
    return plan;
  }

  // How far to move his root, and how high to lift him, so the save clip's hands meet the ball.
  // A planned save goes all the way; a beaten keeper falls a fingertip short.
  function aimFor(settings, name, kind, fromX, predictedX, predictedY) {
    const scale = bodyScale();
    const left = settings.goalX - settings.goalWidth / 2;
    const right = settings.goalX + settings.goalWidth / 2;
    const target = THREE.MathUtils.clamp(predictedX, left + 0.1, right - 0.1);
    const hand = reach[name];
    const handWorld = hand.x * scale * facing();
    const saving = plan.kind === 'save';
    const maxTravel = (kind === 'center' ? 0.6 * scale : Math.abs(lateralWorld(name))) * (saving ? 2 : 1.2) + (saving ? 0.8 * scale : 0);
    let travel = THREE.MathUtils.clamp(target - fromX - handWorld, -maxTravel, maxTravel);
    let lift = THREE.MathUtils.clamp(predictedY - hand.y * scale, 0, MAX_JUMP * scale * (saving ? 1.6 : 1));
    if (!saving) {
      travel -= Math.sign(travel || 1) * Math.min(Math.abs(travel), plan.shortfall);
      lift = Math.max(0, lift - 0.25 * scale);
    }
    return { travel, lift };
  }

  function startDive(settings, shot) {
    if (plan.kind === 'ignore') {
      phase = 'watch'; // going wide: let it go
      return;
    }
    const scale = bodyScale();
    const offset = shot.predictedX - root.position.x;
    const distance = Math.abs(offset);
    const direction = Math.sign(offset) || 1;

    const kind = distance < 0.55 * scale ? 'center' : distance < 1.5 * scale ? 'short' : 'dive';
    const name = pick(SAVES[kind], direction);
    const motion = assets.rootMotion[name];
    const { travel, lift } = aimFor(settings, name, kind, root.position.x, shot.predictedX, shot.predictedY);

    // Time it so full stretch happens as the ball arrives. Too fast a shot and he's late.
    const timeLeft = shot.arrival - shot.flightTime;
    const speed = THREE.MathUtils.clamp(motion.stretchTime / Math.max(timeLeft, 0.05), 0.7, 2.4);
    playAnimation(root, assets, name, { loop: false, speed, fade: 0.06 });
    dive = { name, kind, motion, travel, lift, startX: root.position.x, startZ: root.position.z };
    phase = 'dive';
  }

  // Keep reading the ball during the dive and correct, within what a body can do mid-air.
  function adjustDive(settings, shot, dt) {
    const time = root.userData.action.time;
    if (time > dive.motion.stretchTime * 0.85) return; // committed now
    const want = aimFor(settings, dive.name, dive.kind, dive.startX, shot.predictedX, shot.predictedY);
    const scale = bodyScale();
    const step = (from, to, rate) => from + THREE.MathUtils.clamp(to - from, -rate * dt, rate * dt);
    dive.travel = step(dive.travel, want.travel, ADJUST_SPEED * scale);
    dive.lift = step(dive.lift, want.lift, LIFT_SPEED * scale);
  }

  function followDive() {
    const { motion, travel, lift, startX, startZ } = dive;
    const time = root.userData.action.time;
    const [cx, cz] = sampleRoot(motion, time);
    const progress = motion.moves
      ? cx / motion.lateral
      : THREE.MathUtils.smoothstep(time, 0, motion.stretchTime);
    root.position.x = startX + travel * progress;
    // Keep a little of the clip's forward lunge, but don't let him wander off his line.
    const forward = cz * model.scale.x * Math.cos(model.rotation.y + root.rotation.y) * 0.6;
    root.position.z = startZ + THREE.MathUtils.clamp(forward, -0.3, 1);
    // Spring up to full height at full stretch, then come down.
    const rise = THREE.MathUtils.smoothstep(time, 0, motion.stretchTime);
    const fall = 1 - THREE.MathUtils.smoothstep(time, motion.stretchTime, motion.stretchTime + 0.45);
    root.position.y = lift * Math.min(rise, fall);
  }

  /** 0 = standing, 1 = at full stretch in a full dive. Fingertip saves are weaker. */
  function stretch() {
    if (phase !== 'dive' || !dive) return 0;
    const reached = THREE.MathUtils.clamp(root.userData.action.time / dive.motion.stretchTime, 0, 1);
    return reached * (dive.kind === 'dive' ? 1 : dive.kind === 'short' ? 0.5 : 0.15);
  }

  /** Where a caught ball sits: between his gloves. */
  const holdPoint = out => out.addVectors(capsules[1].b, capsules[2].b).multiplyScalar(0.5);

  // The save clips already land and get back up by their last frame, so a save just ends in
  // idle. Beaten by a goal, he stays down instead: the dive freezes at its lowest point (see
  // update), then he gets up with 'standUp' (which starts lying down) and shows his defeat.
  mixer.addEventListener('finished', ({ action }) => {
    const name = Object.keys(assets.clips).find(key => assets.clips[key] === action.getClip());
    if (SAVE_CLIPS.has(name) && phase === 'dive') {
      phase = 'down';
      if (outcome === 'goal') playAnimation(root, assets, 'keeperDefeat', { loop: false, fade: 0.25 });
      else playAnimation(root, assets, 'keeperIdle', { fade: 0.3 });
    } else if (name === 'standUp' && phase === 'getup') {
      phase = 'down';
      playAnimation(root, assets, 'keeperDefeat', { loop: false, fade: 0.25 });
    } else if (name === 'keeperDefeat' && phase === 'down') {
      phase = 'done';
      playAnimation(root, assets, 'keeperIdle', { fade: 0.4 });
    }
  });

  let lying = 0;

  // Caught it: let the catch animation play on a moment so he gathers the ball, then freeze
  // that pose and hold it until reset. The ball is kept at holdPoint, and his frozen gloves
  // stop moving, so it sits still.
  let catching = 0;
  function catchHold(settings) {
    // A standing catch (no dive) has no landing to wait for; a diving catch plays down to the
    // ground before freezing. update() handles the wait.
    phase = 'catching';
    catching = settings.keeperCatchTime;
  }

  function onGoal() {
    outcome = 'goal';
    // Mid-dive he carries on down (update freezes him on the ground); otherwise react now.
    if (phase !== 'dive') {
      phase = 'down';
      playAnimation(root, assets, 'keeperDefeat', { loop: false, fade: 0.2 });
    }
  }

  function updateBeaten(dt, settings) {
    const action = root.userData.action;
    if (phase === 'dive' && outcome === 'goal' && dive.motion.lowY < 40 && action.time >= dive.motion.lowTime) {
      action.paused = true; // on the ground, watching it go in
      root.position.y = 0;
      phase = 'lying';
      lying = settings.keeperLieTime;
    } else if (phase === 'lying' && (lying -= dt) <= 0) {
      phase = 'getup';
      playAnimation(root, assets, 'standUp', { loop: false, speed: 1.5, fade: 0.2 });
    }
  }

  /**
   * @param shot  null before the kick, otherwise { flightTime, predictedX, arrival } where
   *              arrival is the time from the kick until the ball reaches the goal line.
   */
  function update(dt, settings, shot) {
    if (phase === 'shuffle') {
      const gap = ready.clone().sub(root.position).setY(0);
      const step = SHUFFLE_SPEED * bodyScale() * dt;
      if (gap.length() <= step) {
        root.position.copy(ready);
        phase = 'ready';
        playAnimation(root, assets, 'keeperIdle', { fade: 0.25 });
      } else {
        root.position.addScaledVector(gap.normalize(), step);
      }
    }
    // Square up to the ball until he commits to a save.
    if (phase === 'set' || phase === 'shuffle' || phase === 'ready' || phase === 'watch') faceBall(settings);

    // shot.delay: extra hesitation, e.g. a stutter run-up he couldn't read.
    const reaction = settings.keeperReaction + (shot?.delay ?? 0);
    if (shot && !outcome && (phase === 'set' || phase === 'shuffle' || phase === 'ready') && shot.flightTime >= reaction) {
      startDive(settings, shot);
    }

    // After a catch, keep animating until he's had his hold time AND a diving catch has landed
    // (past the clip's lowest point), so he never freezes floating in the air.
    if (phase === 'catching') {
      catching -= dt;
      const action = root.userData.action;
      const grounded = !dive || !dive.motion.moves || root.position.y < 0.05 || action.time >= dive.motion.lowTime;
      if (catching <= 0 && grounded) {
        phase = 'holding';
        if (action) action.paused = true;
        root.position.y = 0;
      }
    }
    if (phase !== 'holding') mixer.update(dt); // frozen once he's clutched it
    if (phase === 'dive') {
      if (shot && !outcome) adjustDive(settings, shot, dt);
      followDive();
    } else if (phase === 'catching' && dive) {
      followDive(); // keep the dive playing out (and coming down) while he gathers it
    }
    updateBeaten(dt, settings);

    // Refresh the body capsules from this frame's pose (the ball is held between the gloves).
    root.updateMatrixWorld(true);
    const scale = bodyScale();
    for (const capsule of capsules) {
      capsule.from.getWorldPosition(capsule.a);
      capsule.to.getWorldPosition(capsule.b);
      if (capsule.extend) {
        scratch.subVectors(capsule.b, capsule.a).normalize();
        capsule.b.addScaledVector(scratch, capsule.extend * scale);
      }
      capsule.size = capsule.radius * scale;
    }
    updateOverlay(settings);
  }

  // Dev overlay: the capsules saves actually use, drawn over his body.
  const overlay = new THREE.Group();
  const overlayMaterial = new THREE.MeshBasicMaterial({ color: 0x33e1ff, wireframe: true, depthTest: false, transparent: true, opacity: 0.7 });
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
  const sphere = new THREE.SphereGeometry(1, 10, 6);
  const overlayParts = capsules.map(() => {
    const parts = [new THREE.Mesh(cylinder, overlayMaterial), new THREE.Mesh(sphere, overlayMaterial), new THREE.Mesh(sphere, overlayMaterial)];
    parts.forEach(part => { part.renderOrder = 11; overlay.add(part); });
    return parts;
  });
  const up = new THREE.Vector3(0, 1, 0);
  function updateOverlay(settings) {
    overlay.visible = Boolean(settings.showKeeperBody);
    if (!overlay.visible) return;
    capsules.forEach(({ a, b, size }, i) => {
      const [tube, capA, capB] = overlayParts[i];
      const axis = scratch.subVectors(b, a);
      tube.position.addVectors(a, b).multiplyScalar(0.5);
      tube.scale.set(size, axis.length(), size);
      tube.quaternion.setFromUnitVectors(up, axis.normalize());
      capA.position.copy(a);
      capB.position.copy(b);
      capA.scale.setScalar(size);
      capB.scale.setScalar(size);
    });
  }

  // After a goal: until his defeat animation has played out. The reset waits for this.
  const reacting = () => outcome === 'goal' && phase !== 'done';

  return { root, overlay, capsules, reset, prepare, update, onGoal, catchHold, stretch, holdPoint, planShot, plan: () => plan, reacting };
}

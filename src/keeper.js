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

export function createKeeper(assets) {
  const root = createCharacter(assets, 0xffb52f);
  const model = root.userData.model;
  const mixer = root.userData.mixer;

  let phase = 'set'; // set | shuffle | ready | dive | down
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

  const bodyScale = () => model.scale.x / 0.01; // playerScale × keeperScale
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

  function startDive(settings, predictedX, timeLeft) {
    const left = settings.goalX - settings.goalWidth / 2;
    const right = settings.goalX + settings.goalWidth / 2;
    const scale = bodyScale();
    const target = THREE.MathUtils.clamp(predictedX, left + 0.3, right - 0.3);
    const offset = target - root.position.x;
    const distance = Math.abs(offset);
    const direction = Math.sign(offset) || 1;

    const kind = distance < 0.55 * scale ? 'center' : distance < 1.5 * scale ? 'short' : 'dive';
    const name = pick(SAVES[kind], direction);
    const motion = assets.rootMotion[name];

    // Stretch the clip's travel to the shot, but only so far: beyond his reach he falls short.
    const maxTravel = kind === 'center' ? 0.6 * scale : Math.abs(lateralWorld(name)) * settings.keeperReach;
    const travel = direction * Math.min(distance, maxTravel);

    // Time it so full stretch happens as the ball arrives. Too fast a shot and he's late.
    const speed = THREE.MathUtils.clamp(motion.stretchTime / Math.max(timeLeft, 0.05), 0.7, 2.4);
    playAnimation(root, assets, name, { loop: false, speed, fade: 0.06 });
    dive = { name, kind, motion, travel, startX: root.position.x, startZ: root.position.z };
    phase = 'dive';
  }

  function followDive() {
    const { motion, travel, startX, startZ } = dive;
    const time = root.userData.action.time;
    const [cx, cz] = sampleRoot(motion, time);
    const progress = motion.moves
      ? cx / motion.lateral
      : THREE.MathUtils.smoothstep(time, 0, motion.stretchTime);
    root.position.x = startX + travel * progress;
    // Keep a little of the clip's forward lunge, but don't let him wander off his line.
    const forward = cz * model.scale.x * Math.cos(model.rotation.y + root.rotation.y) * 0.6;
    root.position.z = startZ + THREE.MathUtils.clamp(forward, -0.3, 1);
  }

  mixer.addEventListener('finished', ({ action }) => {
    const name = Object.keys(assets.clips).find(key => assets.clips[key] === action.getClip());
    if (!SAVE_CLIPS.has(name) || phase !== 'dive') return;
    phase = 'down';
    if (outcome === 'goal') playAnimation(root, assets, 'keeperMiss', { loop: false, speed: 1.2, fade: 0.2 });
    else if (dive.kind === 'dive') playAnimation(root, assets, 'standUp', { loop: false, speed: 1.1, fade: 0.2 });
    else playAnimation(root, assets, 'keeperIdle', { fade: 0.3 });
  });

  function onGoal() {
    outcome = 'goal';
    // Mid-dive he finishes the dive first; the finished handler plays the reaction.
    if (phase !== 'dive') playAnimation(root, assets, 'keeperMiss', { loop: false, speed: 1.2, fade: 0.15 });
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
    if (phase === 'set' || phase === 'shuffle' || phase === 'ready') faceBall(settings);

    // shot.delay: extra hesitation, e.g. a stutter run-up he couldn't read.
    const reaction = settings.keeperReaction + (shot?.delay ?? 0);
    if (shot && !outcome && (phase === 'set' || phase === 'shuffle' || phase === 'ready') && shot.flightTime >= reaction) {
      startDive(settings, shot.predictedX, shot.arrival - shot.flightTime);
    }

    mixer.update(dt);
    if (phase === 'dive') followDive();

    // Refresh the body capsules from this frame's pose.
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
  }

  return { root, capsules, reset, prepare, update, onGoal };
}

import * as THREE from 'three';
import { createCharacter, playAnimation } from './assets.js';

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

function sampleRoot(motion, time) {
  const { times, x, z } = motion;
  if (time <= times[0]) return [x[0], z[0]];
  const last = times.length - 1;
  if (time >= times[last]) return [x[last], z[last]];
  let i = 1;
  while (times[i] < time) i++;
  const t = (time - times[i - 1]) / (times[i] - times[i - 1]);
  return [x[i - 1] + (x[i] - x[i - 1]) * t, z[i - 1] + (z[i] - z[i - 1]) * t];
}

export function createKeeper(assets) {
  const root = createCharacter(assets, 0xffb52f);
  const model = root.userData.model;
  const mixer = root.userData.mixer;

  let phase = 'set'; // set | shuffle | ready | dive | down
  let readyX = 0;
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

  function reset(settings) {
    root.position.set(settings.goalX, 0, settings.goalLine + settings.keeperDepth);
    root.rotation.set(0, Math.PI, 0);
    phase = 'set';
    dive = null;
    outcome = null;
    playAnimation(root, assets, 'keeperIdle', { fade: 0.2 });
  }

  // Run-up: step across toward the side the ball is on, like a keeper covering his near post.
  function prepare(settings) {
    readyX = settings.goalX + THREE.MathUtils.clamp((settings.kickX - settings.goalX) * 0.12, -1, 1);
    const direction = Math.sign(readyX - root.position.x);
    if (!direction) return;
    phase = 'shuffle';
    playAnimation(root, assets, pick(SIDESTEPS, direction), { fade: 0.15 });
  }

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
      const gap = readyX - root.position.x;
      const step = SHUFFLE_SPEED * bodyScale() * dt;
      if (Math.abs(gap) <= step) {
        root.position.x = readyX;
        phase = 'ready';
        playAnimation(root, assets, 'keeperIdle', { fade: 0.25 });
      } else {
        root.position.x += Math.sign(gap) * step;
      }
    }

    if (shot && !outcome && (phase === 'set' || phase === 'shuffle' || phase === 'ready') && shot.flightTime >= settings.keeperReaction) {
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

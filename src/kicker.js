import * as THREE from 'three';
import { createCharacter, playAnimation, sampleRoot } from './assets.js';

// The free-taker's routine:
//   placing → walkback → stance (you aim here) → runup → kicking → watching
//   → celebrating (goal: sprint off) / reacting (miss: defeat) → stopped
// Place + walk back only play when the kick spot changes, and can be skipped.
//
// Run-up styles change how he runs in, and nudge the shot:
//   speedScale  multiplies strike pace
//   control     multiplies overhit error (above 1 = harder to control)
//   keeperDelay extra seconds before the keeper reacts
export const STYLES = {
  classic: { label: 'CLASSIC', runSpeed: 3.4, speedScale: 1, control: 1, keeperDelay: 0, kickSpeed: 1 },
  power: { label: 'POWER', runSpeed: 5.2, speedScale: 1.08, control: 1.35, keeperDelay: 0, kickSpeed: 1.12 },
  stutter: { label: 'STUTTER', runSpeed: 3, speedScale: 0.97, control: 1, keeperDelay: 0.12, kickSpeed: 1, stutter: true }
};

// Which strike animation to use, by shot power (0–1): a soft side-foot, a normal strike,
// or a full-blooded running strike.
const STRIKES = [
  { upTo: 0.4, clip: 'pass' },
  { upTo: 0.75, clip: 'kick' },
  { upTo: Infinity, clip: 'strikeJog' }
];
const strikeFor = power => STRIKES.find(s => power <= s.upTo).clip;

const FOLLOW_DISTANCE = 1.8; // m he walks after a missed shot (at player scale 1)
const WALK_BACK_RATE = 1.8; // the real walk-back is slow; play it faster
const PLACE_RATE = 1.4;
const STRIKE_LEAD = 0.45; // seconds of the kick clip before contact to blend in at (plant step + swing)
const STUTTER = { at: 0.55, hold: 0.35, crawl: 0.15 }; // where, how long, how slow

// Foot contact = the moment the kicking foot moves fastest. Measured once at load by
// scrubbing the clip on the real skeleton, so any kick animation lines up with the ball.
function findContact(model, mixer, clip) {
  const feet = ['mixamorigRightToeBase', 'mixamorigLeftToeBase'].map(name => model.getObjectByName(name)).filter(Boolean);
  if (!feet.length) return clip.duration * 0.6;
  const action = mixer.clipAction(clip);
  action.reset().play();
  const step = 1 / 90;
  const last = feet.map(() => new THREE.Vector3());
  const current = new THREE.Vector3();
  let best = 0;
  let contact = clip.duration * 0.6;
  for (let t = 0; t <= clip.duration; t += step) {
    mixer.setTime(t);
    model.updateMatrixWorld(true);
    feet.forEach((foot, i) => {
      foot.getWorldPosition(current);
      if (t > 0) {
        const speed = current.distanceTo(last[i]) / step;
        if (speed > best) { best = speed; contact = t; }
      }
      last[i].copy(current);
    });
  }
  action.stop();
  return contact;
}

// The placing clip is a goalkeeper's goal kick: place, step back, kick. We only want the
// first part, so find when he's stood back up after crouching over the ball (hips back up
// to 85% of the way from the lowest point to standing) and stop there.
function findPlaced(model, mixer, clip) {
  const hips = model.getObjectByName('mixamorigHips');
  if (!hips) return { from: clip.duration * 0.25, to: clip.duration * 0.45 };
  const action = mixer.clipAction(clip);
  action.reset().play();
  const heights = [];
  const step = 1 / 60;
  const position = new THREE.Vector3();
  for (let t = 0; t <= clip.duration; t += step) {
    mixer.setTime(t);
    model.updateMatrixWorld(true);
    heights.push(hips.getWorldPosition(position).y);
  }
  action.stop();
  const lowest = heights.indexOf(Math.min(...heights));
  const standing = heights[0];
  const recovered = standing - 0.15 * (standing - heights[lowest]);
  let to = clip.duration * 0.45;
  for (let i = lowest; i < heights.length; i++) {
    if (heights[i] >= recovered) { to = i * step; break; }
  }
  // from: deepest crouch (ball already down), to: stood back up.
  return { from: lowest * step, to };
}

export function createKicker(assets) {
  const root = createCharacter(assets, 0x745cff);
  const model = root.userData.model;
  const mixer = root.userData.mixer;
  // Contact timing for every strike clip a style uses, measured once.
  const strikes = {};
  for (const { clip: name } of STRIKES) {
    const contactTime = findContact(model, mixer, assets.clips[name]);
    strikes[name] = { contactTime, kickStart: Math.max(0, contactTime - STRIKE_LEAD) };
  }
  let strikeName = 'kick';
  const placing = findPlaced(model, mixer, assets.clips.placeBall);
  const kickZ = time => sampleRoot(assets.rootMotion[strikeName], time)[1];

  let phase = 'stance';
  let style = STYLES.classic;
  let outcome = null;
  let lookAt = null; // where the ball was when the result came in; he turns to it once
  let ballRef = null; // live ball position, passed in each frame
  let walkLeft = 0;
  let run = null;
  let jogDirection = new THREE.Vector3(0, 0, -1);
  const ball = new THREE.Vector3();
  const start = new THREE.Vector3(); // top of the run-up
  const direction = new THREE.Vector3(); // run-up direction
  const kickFrom = new THREE.Vector3();

  // Average speed of a looping clip at 1× (m/s), from its recorded root motion.
  const clipSpeed = name => {
    const { z } = assets.rootMotion[name];
    return Math.abs(z[z.length - 1] - z[0]) * model.scale.x / assets.clips[name].duration;
  };

  function face(x, z) {
    const dx = x - root.position.x;
    const dz = z - root.position.z;
    if (dx * dx + dz * dz > 1e-6) root.rotation.set(0, Math.atan2(-dx, -dz), 0);
  }

  function layout(settings) {
    ball.set(settings.kickX, 0, settings.kickZ);
    const toGoal = new THREE.Vector3(settings.goalX - ball.x, 0, settings.goalLine - ball.z).normalize();
    // Right-footed approach from behind-left, so the camera behind the ball can see it.
    const angle = THREE.MathUtils.degToRad(settings.runupAngle);
    const side = new THREE.Vector3(-toGoal.z, 0, toGoal.x);
    start.copy(ball)
      .addScaledVector(toGoal, -settings.kickDistance * Math.cos(angle))
      .addScaledVector(side, -settings.kickDistance * Math.sin(angle));
  }

  // Face down the run-up line toward the ball. Unlike facing the ball's point, this stays
  // correct even when his position is set past the ball (negative distances in the panel).
  const away = new THREE.Vector3(); // from the ball toward the top of the run-up
  function faceAlongRunup() {
    face(root.position.x - away.x, root.position.z - away.z);
  }

  function toStance() {
    phase = 'stance';
    root.position.copy(start);
    away.copy(start).sub(ball).setY(0).normalize();
    faceAlongRunup();
    playAnimation(root, assets, 'stance', { fade: 0.3 });
  }

  function reset(settings, { intro = false } = {}) {
    layout(settings);
    outcome = null;
    run = null;
    lookAt = null;
    if (!intro) return toStance();
    // Start crouched over the ball he's just set down, stand up, then back away to the top of the run-up.
    phase = 'placing';
    away.copy(start).sub(ball).setY(0).normalize();
    root.position.copy(ball).addScaledVector(away, settings.placeDistance);
    faceAlongRunup();
    playAnimation(root, assets, 'placeBall', { loop: false, speed: PLACE_RATE, fade: 0, startAt: placing.from });
  }

  function startWalkBack() {
    phase = 'walkback';
    playAnimation(root, assets, 'walkBack', { speed: WALK_BACK_RATE, fade: 0.25 });
  }

  function skipIntro() {
    if (phase === 'placing' || phase === 'walkback') toStance();
  }

  function startRunup(settings, styleName, aimDirection, power) {
    style = STYLES[styleName];
    strikeName = strikeFor(power);
    const { contactTime, kickStart } = strikes[strikeName];
    jogDirection.copy(aimDirection);
    // Where his body is at contact: behind the ball along the shot, shifted to his left of it.
    const left = new THREE.Vector3(aimDirection.z, 0, -aimDirection.x);
    const end = ball.clone()
      .addScaledVector(aimDirection, -settings.strikeDistance)
      .addScaledVector(left, settings.strikeSide);
    direction.subVectors(end, start).setY(0);
    const total = direction.length();
    direction.normalize();
    // The strike clip carries its own last steps; the sprint covers the rest.
    const kickTravel = Math.max(0, (kickZ(contactTime) - kickZ(kickStart)) * model.scale.x);
    run = { sprintDistance: Math.max(0, total - kickTravel), travelled: 0, speed: 0, hold: style.stutter ? STUTTER.hold : 0, contactFired: false };
    phase = 'runup';
    playAnimation(root, assets, 'sprint', { speed: 0.2, fade: 0.2 });
  }

  function beginStrike(settings) {
    phase = 'kicking';
    kickFrom.copy(root.position);
    playAnimation(root, assets, strikeName, { loop: false, speed: settings.animationSpeed * style.kickSpeed, fade: 0.12, startAt: strikes[strikeName].kickStart });
  }

  mixer.addEventListener('finished', ({ action }) => {
    const clip = action.getClip();
    if (clip === assets.clips.placeBall && phase === 'placing') {
      startWalkBack(); // fallback, in case the cut point is past the end
    } else if (clip === assets.clips[strikeName] && phase === 'kicking') {
      // Settle and watch the ball; react once the result is in (it may already be).
      if (outcome) react();
      else {
        phase = 'watching';
        playAnimation(root, assets, 'stance', { fade: 0.3 });
      }
    } else if (clip === assets.clips.playerDefeat && phase === 'reacting') {
      phase = 'stopped';
      playAnimation(root, assets, 'stance', { fade: 0.4 });
    }
  });

  // Goal: sprint off to celebrate. Miss or save: defeat, then stand.
  function react() {
    if (outcome === 'goal') {
      // Peel away to a random side, like running to the corner flag, not after the ball.
      const side = Math.random() < 0.5 ? 1 : -1;
      const angle = side * THREE.MathUtils.degToRad(55 + Math.random() * 40);
      jogDirection.applyAxisAngle(new THREE.Vector3(0, 1, 0), angle);
      phase = 'celebrating';
      playAnimation(root, assets, 'sprint', { fade: 0.25 });
    } else {
      // Take a few steps after the shot, turning toward where the ball went, then react.
      lookAt = ballRef ? ballRef.clone() : null;
      const toBall = lookAt ? Math.hypot(lookAt.x - root.position.x, lookAt.z - root.position.z) : 0;
      walkLeft = Math.min(FOLLOW_DISTANCE * model.scale.x / assets.baseScale, Math.max(0, toBall - 2));
      if (walkLeft > 0.2) {
        phase = 'following';
        playAnimation(root, assets, 'walk', { fade: 0.3 });
      } else startDefeat();
    }
  }

  function startDefeat() {
    phase = 'reacting';
    playAnimation(root, assets, 'playerDefeat', { loop: false, fade: 0.3 });
  }

  function onOutcome(result) {
    outcome = result;
    if (phase === 'watching') react();
  }

  /** Advances the routine. Returns 'contact' on the frame the boot meets the ball. */
  function update(dt, settings, ballAt = null) {
    if (ballAt) ballRef = ballAt;
    mixer.update(dt);
    const scale = model.scale.x / assets.baseScale;
    let event = null;

    if (phase === 'placing' && root.userData.action.time >= placing.to) {
      startWalkBack(); // ball is down: skip the clip's goal kick and back away
    } else if (phase === 'walkback') {
      const gap = start.clone().sub(root.position).setY(0);
      const step = clipSpeed('walkBack') * WALK_BACK_RATE * dt;
      if (gap.length() <= step) toStance();
      else {
        root.position.addScaledVector(gap.normalize(), step);
        faceAlongRunup(); // walking backwards: still facing the ball
      }
    } else if (phase === 'runup') {
      let target = style.runSpeed * scale;
      // Stutter: check up just before the strike, then go.
      if (run.hold > 0 && run.travelled >= run.sprintDistance * STUTTER.at) {
        target = STUTTER.crawl * scale;
        run.hold -= dt;
      }
      run.speed = THREE.MathUtils.damp(run.speed, target, 6, dt);
      run.travelled = Math.min(run.sprintDistance, run.travelled + run.speed * dt);
      root.position.copy(start).addScaledVector(direction, run.travelled);
      face(root.position.x + direction.x, root.position.z + direction.z);
      // Feet match the ground speed.
      root.userData.action.setEffectiveTimeScale(Math.max(0.15, run.speed / clipSpeed('sprint')));
      if (run.travelled >= run.sprintDistance) beginStrike(settings);
    } else if (phase === 'kicking') {
      const { contactTime, kickStart } = strikes[strikeName];
      const time = root.userData.action.time;
      const travel = (kickZ(time) - kickZ(kickStart)) * model.scale.x;
      root.position.copy(kickFrom).addScaledVector(direction, Math.max(0, travel));
      if (!run.contactFired && time >= contactTime) {
        run.contactFired = true;
        event = 'contact';
      }
    } else if (phase === 'celebrating') {
      // Sprint off after the goal, at the sprint clip's own pace so his feet match.
      root.rotation.y = THREE.MathUtils.damp(root.rotation.y, Math.atan2(-jogDirection.x, -jogDirection.z), 6, dt);
      root.position.addScaledVector(jogDirection, clipSpeed('sprint') * dt);
    } else if (phase === 'following') {
      // Walking toward where the ball went, turning as he goes, then the defeat reaction.
      turnToward(lookAt.x, lookAt.z, dt);
      const forward = new THREE.Vector3(-Math.sin(root.rotation.y), 0, -Math.cos(root.rotation.y));
      const step = Math.min(walkLeft, (clipSpeed('walk') || 1.3 * scale) * dt);
      root.position.addScaledVector(forward, step);
      walkLeft -= step;
      if (walkLeft <= 0.001) startDefeat();
    } else if (lookAt && (phase === 'reacting' || phase === 'stopped')) {
      turnToward(lookAt.x, lookAt.z, dt); // finish any remaining turn, then hold
    }
    return event;
  }

  // Smoothly turn to face a point, the short way round.
  function turnToward(x, z, dt) {
    const dx = x - root.position.x;
    const dz = z - root.position.z;
    if (dx * dx + dz * dz < 0.25) return; // too close to judge a direction
    const target = Math.atan2(-dx, -dz);
    const delta = Math.atan2(Math.sin(target - root.rotation.y), Math.cos(target - root.rotation.y));
    root.rotation.y += delta * (1 - Math.exp(-5 * dt));
  }

  return {
    root,
    reset,
    skipIntro,
    startRunup,
    onOutcome,
    update,
    ready: () => phase === 'stance',
    // Still striking, watching, or in the defeat reaction: the reset waits for this.
    reacting: () => phase === 'kicking' || phase === 'watching' || phase === 'following' || phase === 'reacting',
    inIntro: () => phase === 'placing' || phase === 'walkback'
  };
}

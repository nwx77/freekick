import * as THREE from 'three';
import { createCharacter, playAnimation, sampleRoot } from './assets.js';

// The free-taker's routine:
//   placing → walkback → stance (you aim here) → runup → kicking → jogging / stopped
// Place + walk back only play when the kick spot changes, and can be skipped.
//
// Run-up styles change how he runs in, and nudge the shot:
//   speedScale  multiplies strike pace
//   control     multiplies overhit error (above 1 = harder to control)
//   keeperDelay extra seconds before the keeper reacts
export const STYLES = {
  classic: { label: 'CLASSIC', kick: 'kick', runSpeed: 3.4, speedScale: 1, control: 1, keeperDelay: 0, kickSpeed: 1 },
  power: { label: 'POWER', kick: 'strikeJog', runSpeed: 5.2, speedScale: 1.08, control: 1.35, keeperDelay: 0, kickSpeed: 1.12 },
  stutter: { label: 'STUTTER', kick: 'kick', runSpeed: 3, speedScale: 0.97, control: 1, keeperDelay: 0.12, kickSpeed: 1, stutter: true }
};

const JOG_SPEED = 2.6; // "jog forward" covers ~2.15 m per 0.83 s loop at player scale 1
const WALK_BACK_RATE = 1.8; // the real walk-back is slow; play it faster
const PLACE_RATE = 1.4;
const STRIKE_LEAD = 0.45; // seconds of the kick clip before contact to blend in at (plant step + swing)
const CONTACT_OFFSET = 0.42; // how far behind the ball his root is at contact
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

export function createKicker(assets) {
  const root = createCharacter(assets, 0x745cff);
  const model = root.userData.model;
  const mixer = root.userData.mixer;
  // Contact timing for every strike clip a style uses, measured once.
  const strikes = {};
  for (const name of new Set(Object.values(STYLES).map(s => s.kick))) {
    const contactTime = findContact(model, mixer, assets.clips[name]);
    strikes[name] = { contactTime, kickStart: Math.max(0, contactTime - STRIKE_LEAD) };
  }
  let strikeName = 'kick';
  const kickZ = time => sampleRoot(assets.rootMotion[strikeName], time)[1];

  let phase = 'stance';
  let style = STYLES.classic;
  let outcome = null;
  let stopTimer = 0;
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

  function toStance() {
    phase = 'stance';
    root.position.copy(start);
    face(ball.x, ball.z);
    playAnimation(root, assets, 'stance', { fade: 0.3 });
  }

  function reset(settings, { intro = false } = {}) {
    layout(settings);
    outcome = null;
    run = null;
    if (!intro) return toStance();
    // Crouch over the ball on the run-up line, place it, then back away to the top of the run-up.
    phase = 'placing';
    const away = start.clone().sub(ball).setY(0).normalize();
    root.position.copy(ball).addScaledVector(away, 0.55);
    face(ball.x, ball.z);
    playAnimation(root, assets, 'placeBall', { loop: false, speed: PLACE_RATE, fade: 0.1 });
  }

  function skipIntro() {
    if (phase === 'placing' || phase === 'walkback') toStance();
  }

  function startRunup(settings, styleName, aimDirection) {
    style = STYLES[styleName];
    strikeName = style.kick;
    const { contactTime, kickStart } = strikes[strikeName];
    jogDirection.copy(aimDirection);
    const end = ball.clone().addScaledVector(aimDirection, -CONTACT_OFFSET);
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
      phase = 'walkback';
      playAnimation(root, assets, 'walkBack', { speed: WALK_BACK_RATE, fade: 0.2 });
    } else if (clip === assets.clips[strikeName] && phase === 'kicking') {
      phase = 'jogging';
      playAnimation(root, assets, 'jog', { fade: 0.25 });
    }
  });

  function onOutcome(result) {
    outcome = result;
    if (result === 'miss') stopTimer = 0.9;
  }

  /** Advances the routine. Returns 'contact' on the frame the boot meets the ball. */
  function update(dt, settings) {
    mixer.update(dt);
    const scale = model.scale.x / 0.01;
    let event = null;

    if (phase === 'walkback') {
      const gap = start.clone().sub(root.position).setY(0);
      const step = clipSpeed('walkBack') * WALK_BACK_RATE * dt;
      if (gap.length() <= step) toStance();
      else {
        root.position.addScaledVector(gap.normalize(), step);
        face(ball.x, ball.z); // walking backwards: eyes stay on the ball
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
    } else if (phase === 'jogging') {
      // Follow the shot up the pitch, then pull up if it didn't go in.
      root.rotation.y = THREE.MathUtils.damp(root.rotation.y, Math.atan2(-jogDirection.x, -jogDirection.z), 6, dt);
      root.position.addScaledVector(jogDirection, JOG_SPEED * scale * dt);
      if (outcome === 'miss' && (stopTimer -= dt) <= 0) {
        phase = 'stopped';
        playAnimation(root, assets, 'stance', { fade: 0.35 });
      }
    }
    return event;
  }

  return {
    root,
    reset,
    skipIntro,
    startRunup,
    onOutcome,
    update,
    ready: () => phase === 'stance',
    inIntro: () => phase === 'placing' || phase === 'walkback'
  };
}

import * as THREE from 'three';
import { createBall } from './assets.js';
import { createKeeper } from './keeper.js';
import { createKicker, STYLES } from './kicker.js';
import { createStadium } from './stadium.js';
import { createAudio } from './audio.js';
import { shadeMaterial } from './roofshade.js';

const SUN_OFFSET = new THREE.Vector3(38, 34, 22); // from the shadow target toward the sun
import { airAcceleration, decaySpin, OVERHIT, shotName, simulate, strike } from './ballflight.js';

const BASE_BALL_RADIUS = 0.11;
const PREVIEW_POWER = 0.6; // power the guide assumes until you start charging
const CONTACT_SPEED = 1.1; // contact cursor travel per second with WASD / arrows
const KNUCKLE_WOBBLE = 3.5; // m/s² of erratic swerve on a spinless, fast strike


// Net surfaces soak up most of the ball's energy instead of bouncing it back out.
const NET_BOUNCE = 0.05;
const NET_FRICTION = 0.45;
const FRAME_BOUNCE = 0.7;

export function createFreeKick({ scene, camera, renderer, sun, canvas, assets, ui, initialSettings }) {
  let settings = { ...initialSettings };
  let ballRadius = BASE_BALL_RADIUS;
  let state = 'idle'; // idle → runup → flight (ball keeps simulating until reset)
  let outcome = null; // null | 'goal' | 'miss'
  let saved = false;
  let hitFrame = false; // struck a post or the crossbar
  let nearMiss = false; // went wide or over, but close
  let charge = 0;
  let charging = false;
  let flightTime = 0;
  let runupStyle = 'classic'; // selected: classic | power | stutter | random
  const RUNUP_ORDER = ['classic', 'power', 'stutter', 'random'];
  let knuckle = null; // { right, phases } while a knuckleball is in the air
  const contact = { x: 0, y: 0 }; // strike point on the ball, kept between shots like EA FC
  const heldKeys = new Set();
  let resetTimer = 0;
  let reactionWait = 0;
  let goals = 0;
  let attempts = 0;
  const updateScore = () => { ui.goals.textContent = `${goals}/${attempts}`; };
  let predictedX = 0;
  let predictedY = 1;
  let held = false; // the keeper has caught it
  let arrival = 0; // seconds from the kick until the ball reaches the goal line
  let messageTimer = 0;
  let pendingShot = null;

  // ---------- Goal replay ----------
  // The ball's flown path is recorded each flight frame; on a goal it's played back from a
  // side-on TV camera. Players are frozen during the replay (their own state machines are too
  // coupled to the live outcome to re-drive), so only the ball + camera move.
  let replayEnabled = initialSettings.replays !== 0; // Settings toggle, on by default
  const RECORD_HZ = 60;                 // frames stored per second of flight
  const REPLAY_MAX = 4;                 // only ever keep the last few seconds of flight
  const REPLAY_SPEED = 0.45;            // slow-motion playback rate
  let recording = [];                   // [{ t, pos:Vector3, rot:Euler }]
  let recordClock = 0;                  // accumulates dt so we sample at ~RECORD_HZ
  let replaying = false;
  let replayTime = 0;                   // playback cursor (seconds into the recording)
  let goalBeat = 0;                     // short live-goal pause before the replay starts

  const velocity = new THREE.Vector3();
  const spin = new THREE.Vector3(); // angular velocity, rad/s
  const acceleration = new THREE.Vector3();
  const previous = new THREE.Vector3();
  const aimTarget = new THREE.Vector3();
  const mouse = new THREE.Vector2();
  const raycaster = new THREE.Raycaster();
  const goalPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

  const audio = createAudio();
  const stadium = createStadium({ anisotropy: renderer.capabilities.getMaxAnisotropy() });
  scene.add(stadium.group);

  const ball = new THREE.Group();
  const ballMesh = createBall();
  ball.add(ballMesh);
  scene.add(ball);

  // Aim target marker. Hidden: the dashed trail already shows where the shot goes, and the
  // ring at its end looked like a stray circle. Kept as an invisible object so aimTarget still
  // has something to drive; remove entirely if never re-enabled.
  const aim = new THREE.Object3D();
  aim.visible = false;
  scene.add(aim);

  // Always-on aim guide: the predicted flight for the current aim, contact, and power.
  const GUIDE_POINTS = 400;
  const guide = new THREE.Line(
    new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(GUIDE_POINTS * 3), 3)),
    new THREE.LineDashedMaterial({ color: 0xffd23f, dashSize: 0.32, gapSize: 0.2, transparent: true, opacity: 0.9, depthTest: false })
  );
  guide.renderOrder = 9;
  guide.frustumCulled = false;
  scene.add(guide);

  // Dev overlay showing exactly where the physics goal, frame, and net are.
  const goalBox = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0xffe14d, depthTest: false, transparent: true, opacity: 0.9 })
  );
  goalBox.renderOrder = 9;
  scene.add(goalBox);

  const taker = createKicker(assets);
  const kicker = taker.root;
  const goalkeeper = createKeeper(assets);
  const keeper = goalkeeper.root;
  scene.add(kicker, keeper, goalkeeper.overlay);
  // Players and ball darken too when they're in the roof's shadow.
  for (const object of [kicker, keeper, ball]) {
    object.traverse(child => {
      if (child.isMesh) [].concat(child.material).forEach(shadeMaterial);
    });
  }

  const goal = () => ({
    left: settings.goalX - settings.goalWidth / 2,
    right: settings.goalX + settings.goalWidth / 2,
    line: settings.goalLine,
    back: settings.goalLine - settings.netDepth,
    height: settings.goalHeight
  });

  function showMessage(text, good = false, seconds = 0.9) {
    ui.message.textContent = text;
    ui.message.className = good ? 'visible good' : 'visible';
    messageTimer = seconds;
  }


  function placeActors(intro = false) {
    ball.position.set(settings.kickX, ballRadius, settings.kickZ);
    ball.rotation.set(0, 0, 0);
    taker.reset(settings, { intro });
    goalkeeper.reset(settings, { intro });
  }

  // Model X / Z line the kicker's animations up with the ball. The keeper must not get them:
  // they shifted his visible body away from where his saves are aimed.
  function configureCharacter(character, scale, offsets = true) {
    const model = character.userData.model;
    model.scale.setScalar(assets.baseScale * settings.playerScale * scale);
    model.position.set(offsets ? settings.playerX : 0, settings.playerY, offsets ? settings.playerZ : 0);
    model.rotation.y = THREE.MathUtils.degToRad(settings.playerYaw);
  }

  function rebuildGoalBox() {
    const { left, right, line, back, height } = goal();
    const corners = [
      // Front frame: posts and crossbar.
      [left, 0, line, left, height, line], [right, 0, line, right, height, line], [left, height, line, right, height, line],
      // Goal line on the grass.
      [left, 0.02, line, right, 0.02, line],
      // Net box: roof, back, sides.
      [left, height, line, left, height, back], [right, height, line, right, height, back],
      [left, height, back, right, height, back], [left, 0, back, right, 0, back],
      [left, 0, back, left, height, back], [right, 0, back, right, height, back],
      [left, 0, line, left, 0, back], [right, 0, line, right, 0, back]
    ].flat();
    goalBox.geometry.dispose();
    goalBox.geometry = new THREE.BufferGeometry();
    goalBox.geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
    goalBox.visible = Boolean(settings.showGoalBox);
  }

  function applyWorldSettings() {
    stadium.setLayout(settings);
    solidInverses = stadium.solids.map(mesh => mesh.matrixWorld.clone().invert());
    // Keep the shadow map centred on the area between the kick spot and the goal.
    sun.target.position.set(settings.goalX, 0, (settings.goalLine + settings.kickZ) / 2);
    // Afternoon sun from the right and a bit behind, ~38° up: the right-hand roof throws a
    // shadow across part of the pitch and its stand sits in shade, like a real match.
    sun.position.copy(sun.target.position).add(SUN_OFFSET);
    sun.target.updateMatrixWorld();
    stadium.setSun(SUN_OFFSET);

    ballRadius = BASE_BALL_RADIUS * settings.ballScale;
    ballMesh.scale.setScalar(ballRadius);
    configureCharacter(kicker, 1);
    configureCharacter(keeper, settings.keeperScale, false);

    goalPlane.constant = -settings.goalLine;
    aimTarget.set(settings.goalX, Math.min(1.2, settings.goalHeight - ballRadius), settings.goalLine + 0.02);
    aim.position.copy(aimTarget);
    rebuildGoalBox();
    placeActors();
    // Snap the camera straight to the set-up view (no glide from wherever it ended up).
    const view = setupView();
    camera.position.copy(view.position);
    camAim.copy(view.look);
    camera.lookAt(camAim);
    camShake.set(0, 0, 0);
  }

  // intro: play the place-the-ball + walk-back routine (on a new kick spot), not on retries.
  function reset(intro = false) {
    resetTimer = 0;
    state = 'idle';
    outcome = null;
    saved = false;
    hitFrame = false;
    nearMiss = false;
    stadium.crowd.calm();
    charge = 0;
    charging = false;
    padCharging = false;
    flightTime = 0;
    goalBeat = 0;
    if (replaying) endReplay();
    knuckle = null;
    held = false;
    pendingShot = null;
    velocity.set(0, 0, 0);
    spin.set(0, 0, 0);
    ui.power.style.width = '0%';
    ui.power.classList.remove('over');
    ui.shoot?.classList.remove('charging');
    placeActors(intro === true);
  }

  function startCharge() {
    if (state !== 'idle' || charging) return;
    // During the place-and-walk-back routine, the first press just skips it.
    if (!taker.ready()) {
      taker.skipIntro();
      return;
    }
    charging = true;
    ui.shoot?.classList.add('charging');
  }

  // ---------- Run-up styles ----------
  function markStyle(picked = null) {
    if (!ui.styles) return; // run-up picker removed from the public build
    for (const button of ui.styles.querySelectorAll('[data-style]')) {
      button.classList.toggle('active', button.dataset.style === runupStyle);
      button.classList.toggle('picked', button.dataset.style === picked);
    }
  }
  function selectStyle(name) {
    runupStyle = name;
    markStyle();
  }
  // Random picks at the moment you release, so you can't plan around it.
  const resolveStyle = () => runupStyle === 'random'
    ? Object.keys(STYLES)[Math.floor(Math.random() * Object.keys(STYLES).length)]
    : runupStyle;
  // The guide can only know a fixed style; Random previews as Classic.
  const previewStyle = () => STYLES[runupStyle] ?? STYLES.classic;

  ui.styles?.addEventListener('click', event => {
    const button = event.target.closest('[data-style]');
    if (!button) return;
    selectStyle(button.dataset.style);
    button.blur();
  });

  function releaseCharge() {
    if (!charging || state !== 'idle') return;
    charging = false;
    ui.shoot?.classList.remove('charging');
    const direction = aimTarget.clone().sub(ball.position);
    direction.y = 0;
    direction.normalize();
    const styleName = resolveStyle();
    pendingShot = {
      power: Math.max(0.12, charge),
      contact: { ...contact },
      direction,
      target: aimTarget.clone(),
      style: STYLES[styleName]
    };
    if (runupStyle === 'random') markStyle(styleName);
    state = 'runup';
    camElapsed = 0;
    audio.fadeOutReactions(1.5); // last shot's cheer or groan dies down as he runs in
    stadium.crowd.anticipate(true);
    goalkeeper.prepare(settings);
    taker.startRunup(settings, styleName, direction, pendingShot.power);
  }

  const tuning = () => ({ magnus: settings.magnus, drag: settings.drag });

  function plan(power, strikeContact, target, style) {
    return strike({
      origin: ball.position, aim: target, contact: strikeContact, power,
      tuning: tuning(), stopZ: settings.goalLine, radius: ballRadius, speedScale: style.speedScale
    });
  }

  function launch() {
    const { power, contact: strikeContact, target, style } = pendingShot;
    const shot = plan(power, strikeContact, target, style);
    velocity.copy(shot.velocity);
    spin.copy(shot.spin);
    audio.play('kick', { volume: 0.5 + 0.5 * power });

    // Overhitting: past the red line the strike loses control, usually rising and drifting.
    // The power run-up makes that worse.
    const overhit = shot.overhit * style.control;
    if (overhit > 0) {
      const speed = velocity.length();
      velocity.y += speed * overhit * (0.03 + Math.random() * 0.06);
      velocity.applyAxisAngle(new THREE.Vector3(0, 1, 0), (Math.random() - 0.5) * overhit * 0.07);
    }

    // A fast, near-spinless strike wobbles unpredictably (the knuckleball).
    knuckle = shot.knuckle
      ? { right: shot.right, phases: [Math.random() * 6.28, Math.random() * 6.28], rates: [2 + Math.random() * 1.5, 3 + Math.random() * 2] }
      : null;

    // Keeper's read: where the ball will pass him (he stands off his line), using the real spin
    // physics but not the knuckle wobble, which fools him.
    const read = simulate(ball.position, velocity, spin, tuning(), { stopZ: keeper.position.z, radius: ballRadius });
    predictedX = read.x;
    predictedY = read.y;
    arrival = read.crossed ? read.time : 1.2;

    // Decide the keeper's fate now, like a real keeper's odds: on target? how far, how fast?
    const atGoal = simulate(ball.position, velocity, spin, tuning(), { stopZ: settings.goalLine, radius: ballRadius, dt: 1 / 60 });
    const { left, right, height } = goal();
    const onTarget = atGoal.crossed && atGoal.x > left - 0.2 && atGoal.x < right + 0.2 && atGoal.y < height + 0.2;
    goalkeeper.planShot(settings, { x: predictedX, y: predictedY, arrival, onTarget, knuckle: Boolean(knuckle), delay: style.keeperDelay });
    state = 'flight';
    flightTime = 0;
    camElapsed = 0;
    shakeCamera(0.12); // the strike
    attempts += 1;
    updateScore();
    recording = []; // fresh recording for this shot
    recordClock = 0;
  }

  // Decide the result once; the ball keeps moving afterwards so it can ripple the net.
  function decide(result) {
    if (outcome) return;
    outcome = result;
    camElapsed = 0; // start the result camera beat
    if (result === 'goal') {
      goals += 1;
      updateScore();
      shakeCamera(0.4); // goal jolt
      goalkeeper.onGoal();
      stadium.crowd.react('goal');
      audio.play('goal', { cooldown: 0, vary: 0, fadeOut: audio.GOAL_FADE_OUT });
      audio.react('goalCrowd');
    } else {
      const close = saved || hitFrame || nearMiss;
      stadium.crowd.react(close ? 'ooh' : 'groan');
      audio.react('missCrowd', close ? 1 : 0.6); // a near thing gets the full reaction
    }
    taker.onOutcome(result);
    // On a goal, hold a short live beat (so you see it hit the net) then play the replay.
    goalBeat = result === 'goal' && replayEnabled && recording.length >= 2 ? 1.0 : 0;
    // Scene length after the result: at least the min time, then wait for any defeat
    // animation to finish, but never past the max. Set max = min for a fixed length.
    const min = result === 'goal' ? settings.goalMinTime : settings.missMinTime;
    const max = result === 'goal' ? settings.goalMaxTime : settings.missMaxTime;
    resetTimer = Math.max(0.05, min);
    reactionWait = Math.max(0, max - min);
  }

  function bounce(normal, restitution, friction = 1) {
    const impact = velocity.dot(normal);
    if (impact >= 0) return false;
    velocity.addScaledVector(normal, -(1 + restitution) * impact);
    if (friction !== 1) {
      const normalPart = normal.clone().multiplyScalar(velocity.dot(normal));
      velocity.sub(normalPart).multiplyScalar(friction).add(normalPart);
    }
    spin.multiplyScalar(0.5);
    knuckle = null;
    return true;
  }

  // Ball against a round solid, given the closest point on the solid's axis.
  // Returns true when the ball was moving into it (a real hit, not just resting contact).
  function collideRound(axisPoint, radius, restitution) {
    const offset = ball.position.clone().sub(axisPoint);
    const minimum = radius + ballRadius;
    const distanceSquared = offset.lengthSq();
    if (distanceSquared >= minimum * minimum) return false;
    const normal = distanceSquared > 1e-8 ? offset.normalize() : new THREE.Vector3(0, 0, 1);
    ball.position.copy(axisPoint).addScaledVector(normal, minimum);
    return bounce(normal, restitution);
  }

  // Ball against any box mesh (ad boards now; the wall and obstacles can reuse this).
  // Works in the box's own space so rotation, tilt, and the pitch scale are all handled.
  const local = new THREE.Vector3();
  const closest = new THREE.Vector3();
  function collideBox(mesh, inverse, restitution) {
    const { width, height, depth } = mesh.geometry.parameters;
    local.copy(ball.position).applyMatrix4(inverse);
    closest.set(
      THREE.MathUtils.clamp(local.x, -width / 2, width / 2),
      THREE.MathUtils.clamp(local.y, -height / 2, height / 2),
      THREE.MathUtils.clamp(local.z, -depth / 2, depth / 2)
    ).applyMatrix4(mesh.matrixWorld);
    const offset = ball.position.clone().sub(closest);
    const distance = offset.length();
    if (distance >= ballRadius) return false;
    // Centre inside the box (only at extreme speed): push out through whichever face it came from.
    const normal = distance > 1e-6
      ? offset.divideScalar(distance)
      : new THREE.Vector3(0, 0, Math.sign(previous.clone().applyMatrix4(inverse).z) || 1).transformDirection(mesh.matrixWorld);
    ball.position.copy(closest).addScaledVector(normal, ballRadius);
    return bounce(normal, restitution);
  }

  let solidInverses = [];
  function collideSolids() {
    stadium.solids.forEach((mesh, i) => collideBox(mesh, solidInverses[i], 0.45));
  }

  // Post or crossbar.
  function collideBar(axisPoint, radius) {
    const speed = velocity.length();
    if (collideRound(axisPoint, radius, FRAME_BOUNCE)) {
      hitFrame = true;
      if (speed > 2) audio.play('crossbar', { volume: Math.min(1, 0.3 + speed / 25), cooldown: 0.25 });
    }
  }

  // Flat net panel. `axis` is the panel's normal axis; the ball is pushed back to
  // whichever side it came from, so the same panel catches shots from inside or outside.
  // `fromInsideOnly` makes the panel one-sided: it only catches a ball coming from the
  // inside of the net box. The roof uses this so a ball landing on TOP isn't pinned there -
  // instead it rolls off the back and drops behind the goal.
  function collideNet(axis, planeValue, inBounds, fromInsideOnly = false) {
    if (!inBounds) return;
    const distance = ball.position[axis] - planeValue;
    if (Math.abs(distance) >= ballRadius) return;
    const side = Math.sign(previous[axis] - planeValue) || Math.sign(distance) || 1;
    // Roof: side > 0 means the ball is above the roof (resting on top). Don't catch it;
    // give it a gentle backward/downward nudge so it rolls off the back edge of the net.
    if (fromInsideOnly && side > 0) {
      if (velocity.lengthSq() < 1) velocity.z -= 1.2; // roll toward the back of the net (−z)
      return;
    }
    ball.position[axis] = planeValue + side * ballRadius;
    const normal = new THREE.Vector3();
    normal[axis] = side;
    bounce(normal, NET_BOUNCE, NET_FRICTION);
  }

  function collideGoal() {
    const { left, right, line, back, height } = goal();
    const r = settings.postRadius;
    const { x, y, z } = ball.position;

    // Posts and crossbar.
    for (const postX of [left, right]) {
      collideBar(new THREE.Vector3(postX, THREE.MathUtils.clamp(y, 0, height), line), r);
    }
    collideBar(new THREE.Vector3(THREE.MathUtils.clamp(x, left, right), height, line), r);

    // Net: back wall, two side walls, and roof. The side walls and roof start behind the posts
    // and crossbar; overlapping them made the post and the net push the ball opposite ways,
    // pinning it in place.
    const withinDepth = z <= line - r - ballRadius && z >= back - ballRadius;
    const withinWidth = x >= left - ballRadius && x <= right + ballRadius;
    collideNet('z', back, withinWidth && y <= height + ballRadius);
    collideNet('x', left, withinDepth && y <= height + ballRadius);
    collideNet('x', right, withinDepth && y <= height + ballRadius);
    collideNet('y', height, withinDepth && withinWidth, true); // roof is one-sided (inside only)
  }

  // The keeper's body is a set of capsules on his bones (torso, arms, legs), refreshed from
  // his animated pose every frame, so he only stops shots his body actually reaches.
  const onSegment = new THREE.Vector3();
  const segment = new THREE.Vector3();
  // First touch decides what happens:
  //  - catch: likely when the shot is slow and hits hands or chest while he isn't stretched
  //  - fingertips: a fast shot at full stretch is only slowed a little, so it can still go in
  //  - parry: hands push it away from goal; body and legs block and it drops loose
  // Capsule order matches LIMBS in keeper.js: 0 torso, 1–2 arms, 3–4 legs.
  function collideKeeper() {
    if (held) return;
    goalkeeper.capsules.forEach(({ a, b, size }, part) => {
      segment.subVectors(b, a);
      const t = THREE.MathUtils.clamp(onSegment.subVectors(ball.position, a).dot(segment) / (segment.lengthSq() || 1), 0, 1);
      onSegment.copy(a).addScaledVector(segment, t);
      const offset = ball.position.clone().sub(onSegment);
      const minimum = size + ballRadius;
      if (held || offset.lengthSq() >= minimum * minimum) return;
      const normal = offset.lengthSq() > 1e-8 ? offset.normalize() : new THREE.Vector3(0, 0, 1);
      ball.position.copy(onSegment).addScaledVector(normal, minimum);
      if (velocity.dot(normal) < 0) keeperContact(normal, part);
    });
    saveBackstop();
  }

  // A planned save must happen: if his gloves are close as the ball reaches him, count it,
  // even if the animation's exact pose is a few centimetres off.
  const gloves = new THREE.Vector3();
  function saveBackstop() {
    if (held || saved || outcome || goalkeeper.plan().kind !== 'save') return;
    const s = settings.playerScale * settings.keeperScale;
    if (Math.abs(ball.position.z - keeper.position.z) > 0.9 * s) return;
    goalkeeper.holdPoint(gloves);
    const offset = ball.position.clone().sub(gloves);
    const reachedPlane = previous.z > keeper.position.z && ball.position.z <= keeper.position.z;
    if (offset.length() < 0.75 * s || (reachedPlane && offset.length() < 1.6 * s)) {
      const normal = offset.lengthSq() > 1e-8 ? offset.normalize() : new THREE.Vector3(0, 0, 1);
      if (normal.z < 0.2) normal.z = 0.2; // always a push back out, never into the net
      keeperContact(normal.normalize(), 1);
    }
  }

  // First touch decides what happens:
  //  - catch: likely when the shot is slow and hits hands or chest while he isn't stretched
  //  - fingertips: a fast shot at full stretch is only slowed, so it can still go in (unless he
  //    was always going to save it, then it's tipped wide)
  //  - parry: hands push it away from goal; body and legs block and it drops loose
  // part matches LIMBS in keeper.js: 0 torso, 1–2 arms, 3–4 legs.
  function keeperContact(normal, part) {
    const impact = velocity.dot(normal);
    // Same thud as the strike, scaled by how hard it hits him.
    audio.play('kick', { volume: Math.min(1, 0.25 + -impact / 25), cooldown: 0.2 });
    if (saved || outcome) { // later touches: just a soft block
      bounce(normal, 0.25);
      return;
    }
    saved = true;
    const kmh = velocity.length() * 3.6;
    const hands = part === 1 || part === 2;
    const legs = part >= 3;
    const stretched = goalkeeper.stretch();
    const planned = goalkeeper.plan().kind === 'save';
    // 0 at ~115 km/h and above, 1 at ~50 km/h and below; knuckleballs are twice as hard to hold.
    const control = THREE.MathUtils.clamp((115 - kmh) / 65, 0, 1) * (knuckle ? 0.5 : 1);
    const catchChance = legs ? 0 : control * (hands ? 1 : 0.8) * (1 - 0.7 * stretched);

    if (Math.random() < catchChance) {
      held = true;
      velocity.set(0, 0, 0);
      spin.set(0, 0, 0);
      goalkeeper.catchHold(settings); // play the catch a moment, then freeze him holding it
      decide('miss'); // keeper caught it: no goal
      return;
    }
    if (hands && stretched > 0.75 && kmh > 85 && !planned) {
      // Fingertips on a rocket he wasn't getting to: takes some pace off, carries on.
      velocity.addScaledVector(normal, -impact * 0.5).multiplyScalar(0.7);
      spin.multiplyScalar(0.5);
      knuckle = null;
      return;
    }
    bounce(normal, hands ? 0.5 : 0.28);
    if (hands) {
      // Parried away from goal and out toward the side he dived, round the post.
      velocity.z += velocity.length() * 0.3 * control + 1.5;
      velocity.x += Math.sign(ball.position.x - settings.goalX || 1) * (2 + 3 * stretched);
    }
  }

  function judge() {
    if (outcome) return;
    const { left, right, line, height } = goal();
    const { x, y, z } = ball.position;
    // Whole ball over the line, as in the real rule.
    if (z + ballRadius < line) {
      const scored = x > left && x < right && y < height;
      // Within ~1.5 m of the frame counts as close enough for an "ooh".
      const gap = Math.hypot(Math.max(left - x, x - right, 0), Math.max(y - height, 0));
      nearMiss = !scored && gap < 1.5;
      decide(scored ? 'goal' : 'miss');
    }
  }

  function stepPhysics(dt) {
    previous.copy(ball.position);
    const grounded = ball.position.y <= ballRadius + 0.002 && Math.abs(velocity.y) < 0.5;

    if (grounded) {
      // Rolling: gravity is held by the ground, the grass slows it, and spin bleeds off fast.
      velocity.y = 0;
      const rolling = Math.exp(-dt * (ball.position.z < settings.goalLine ? 5 : 1.6));
      velocity.x *= rolling;
      velocity.z *= rolling;
      spin.multiplyScalar(Math.exp(-dt * 4));
    } else {
      airAcceleration(velocity, spin, tuning(), acceleration);
      if (knuckle) {
        const pace = THREE.MathUtils.smoothstep(velocity.length(), 14, 22);
        const t = flightTime;
        acceleration.addScaledVector(knuckle.right, KNUCKLE_WOBBLE * pace * Math.sin(knuckle.rates[0] * 6.28 * t + knuckle.phases[0]));
        acceleration.y += KNUCKLE_WOBBLE * 0.6 * pace * Math.sin(knuckle.rates[1] * 6.28 * t + knuckle.phases[1]);
      }
      velocity.addScaledVector(acceleration, dt);
      decaySpin(spin, dt);
    }
    ball.position.addScaledVector(velocity, dt);

    if (ball.position.y < ballRadius) {
      ball.position.y = ballRadius;
      // A real bounce (coming down with some speed), not the ball just rolling along the grass.
      if (velocity.y < -1.5) audio.play('bounce', { volume: Math.min(1, 0.3 + -velocity.y / 10), cooldown: 0.15 });
      // Bounce: grass takes most of the vertical energy.
      velocity.y = velocity.y < -1 ? -velocity.y * 0.35 : 0;
      velocity.x *= 0.85;
      velocity.z *= 0.85;
      spin.multiplyScalar(0.6);
    }

    collideKeeper();
    collideGoal();
    collideSolids();
    judge();
  }

  function updateKicker(dt) {
    // The ball leaves the boot on the exact frame the kick animation's foot meets it.
    if (taker.update(dt, settings, ball.position) === 'contact' && state === 'runup') launch();
  }

  function updateKeeper(dt) {
    // Re-read the ball every frame while it's still coming at him, so he can adjust mid-dive.
    // Uses the real physics but not the knuckle wobble; he only sees that as it happens.
    if (state === 'flight' && !outcome && !held && ball.position.z > keeper.position.z) {
      const read = simulate(ball.position, velocity, spin, tuning(), { stopZ: keeper.position.z, radius: ballRadius, dt: 1 / 60 });
      if (read.crossed) {
        predictedX = read.x;
        predictedY = read.y;
        arrival = flightTime + read.time;
      }
    }
    const shot = state === 'flight' ? { flightTime, predictedX, predictedY, arrival, delay: pendingShot.style.keeperDelay } : null;
    goalkeeper.update(dt, settings, shot);
  }

  // ---------- Camera ----------
  // The set-up view: behind the ball, on the line from the goal through it, framed the same
  // for every kick spot. This is also the fixed camera when cinematic mode is off.
  const camAim = new THREE.Vector3(settings.goalX, settings.cameraLookY, settings.goalLine); // eased look-at
  const camShake = new THREE.Vector3();     // decaying positional shake
  let camElapsed = 0;                       // time since the current shot started
  let camSeeded = false;                    // snap to the set-up view on the first frame
  const shot = { position: new THREE.Vector3(), look: new THREE.Vector3(), ease: 4 };

  // Fills shot.position / shot.look with the behind-the-ball set-up view.
  function setupView() {
    const back = new THREE.Vector3(settings.kickX - settings.goalX, 0, settings.kickZ - settings.goalLine).normalize();
    const right = new THREE.Vector3(back.z, 0, -back.x);
    shot.position.set(settings.kickX, settings.cameraHeight, settings.kickZ)
      .addScaledVector(back, settings.cameraDistance)
      .addScaledVector(right, settings.cameraX);
    shot.look.set(settings.goalX, settings.cameraLookY, settings.goalLine);
    return shot;
  }

  // Where the camera wants to be this frame, by shot phase. Returns { position, look, ease }.
  function targetView() {
    const view = setupView();
    shot.ease = 4;

    // Goal replay: a side-on TV tracking shot. The camera sits off the side of the pitch,
    // level with the ball's progress toward goal, and pans to follow it. Runs even if the
    // player has cinematic mode off, since the replay is itself a cinematic beat.
    if (replaying) {
      const side = settings.kickX <= settings.goalX ? 1 : -1; // film from the open side
      view.position.set(
        settings.goalX + side * 14,
        2.2,
        THREE.MathUtils.lerp(settings.kickZ, settings.goalLine, 0.5) + (ball.position.z - settings.kickZ) * 0.5
      );
      view.look.copy(ball.position);
      shot.ease = 6;
      return shot;
    }

    if (!settings.cinematic) return shot;

    if (state === 'runup') {
      // 1. Slow zoom in along the set-up line as he runs up.
      const t = THREE.MathUtils.clamp(camElapsed / 0.6, 0, 1);
      const toGoal = new THREE.Vector3(settings.goalX - view.position.x, 0, settings.goalLine - view.position.z).setY(0).normalize();
      view.position.addScaledVector(toGoal, t * settings.camZoom * 3);
      shot.ease = settings.camRunupEase;
    } else if (state === 'flight' && outcome !== 'miss') {
      // 2. Follow the ball: sit behind it on the goal-ward line, offset by the calibration
      // values, so the camera always faces the goal.
      const toGoal = new THREE.Vector3(settings.goalX - ball.position.x, 0, settings.goalLine - ball.position.z).setY(0).normalize();
      const side = new THREE.Vector3(-toGoal.z, 0, toGoal.x);
      view.position.copy(ball.position)
        .addScaledVector(toGoal, -settings.camFollow)
        .addScaledVector(side, settings.camFollowSide)
        .setY(ball.position.y + settings.camFollowHeight);
      view.look.copy(ball.position);
      shot.ease = camElapsed < 1.6 ? settings.camFollowEase : settings.camFollowEase + 1.5;
    } else if (outcome === 'goal') {
      // 3. Cut behind the goal, looking back at the net; a small shake is added below.
      view.position.set(settings.goalX + settings.camGoalX, settings.camGoalHeight, settings.goalLine + settings.camGoalZ);
      view.look.set(settings.goalX, settings.camGoalLookY, settings.goalLine);
      shot.ease = settings.camGoalEase;
    } else if (outcome === 'miss') {
      // 4. Wide view of the miss.
      view.position.set(settings.goalX + settings.camMissX, settings.camMissHeight, settings.kickZ + settings.camMissZ);
      view.look.set(settings.goalX, settings.camMissLookY, (settings.goalLine + settings.kickZ) / 2);
      shot.ease = settings.camMissEase;
    }
    return shot;
  }

  function updateCamera(dt = 0.016) {
    camElapsed += dt;
    const view = targetView();
    if (!camSeeded) { // first frame: snap straight to the target, no glide from the origin
      camera.position.copy(view.position);
      camAim.copy(view.look);
      camSeeded = true;
    }
    // Ease position and look toward the target; a higher ease = snappier (used for the goal cut).
    const k = 1 - Math.exp(-view.ease * dt);
    camera.position.lerp(view.position, k);
    camAim.lerp(view.look, k);

    // Decaying shake, kicked on the strike and on a goal.
    camShake.multiplyScalar(Math.exp(-dt * 9));
    if (settings.cinematic) camera.position.add(camShake);
    camera.lookAt(camAim);
  }

  // Small random jolt, scaled by the Camera shake setting.
  function shakeCamera(amount) {
    const a = amount * settings.camShake;
    camShake.set((Math.random() * 2 - 1) * a, (Math.random() * 2 - 1) * a, (Math.random() * 2 - 1) * a);
  }

  function updateAim(event) {
    const rect = canvas.getBoundingClientRect();
    mouse.set(
      (event.clientX - rect.left) / rect.width * 2 - 1,
      -(event.clientY - rect.top) / rect.height * 2 + 1
    );
    raycaster.setFromCamera(mouse, camera);
    if (!raycaster.ray.intersectPlane(goalPlane, aimTarget)) return;
    const { left, right, height } = goal();
    // Lots of room outside the frame: with real spin a curler can bend 3–4 m, so you often
    // have to aim well wide of the post (or high over the bar for a dipping shot).
    aimTarget.x = THREE.MathUtils.clamp(aimTarget.x, left - 80, right + 80);
    // Plenty of headroom above the bar for lofted shots and dippers aimed high.
    aimTarget.y = THREE.MathUtils.clamp(aimTarget.y, ballRadius, height + 9);
    aimTarget.z = settings.goalLine + 0.02;
    aim.position.copy(aimTarget);
  }

  // ---------- Touch slingshot control API ----------
  // The mobile pad drives these instead of mouse-move + hold. aimNormalized maps a −1..1
  // thumb position onto a comfortable aim window around the goal (wider than the frame so you
  // can aim at the posts or lob the bar, but far tighter than the ±80 m mouse range).
  let padCharging = false;
  function aimNormalized(nx, ny) {
    if (state !== 'idle') return;
    const { left, right, height } = goal();
    const halfSpan = (right - left) / 2 + 2.4; // a couple of metres past each post
    aimTarget.x = THREE.MathUtils.clamp(settings.goalX + nx * halfSpan, left - 80, right + 80);
    aimTarget.y = THREE.MathUtils.clamp(ballRadius + (ny * 0.5 + 0.5) * (height + 2.2), ballRadius, height + 9);
    aimTarget.z = settings.goalLine + 0.02;
    aim.position.copy(aimTarget);
  }
  // Slingshot power: set directly from drag distance (0..1), not the time ramp. The flag tells
  // update() to leave `charge` alone while the pad is driving it.
  function setCharge(value) {
    if (!charging) return;
    padCharging = true;
    charge = THREE.MathUtils.clamp(value, 0, 1);
    ui.power.style.width = `${charge * 100}%`;
    ui.power.classList.toggle('over', charge > OVERHIT);
  }
  function padRelease() {
    padCharging = false;
    releaseCharge();
  }

  // EA FC-style contact cursor: a bracket box drawn over the ball itself, with the strike
  // dot inside and the shot name underneath. Shown only while you're lining up the kick.
  const onScreen = new THREE.Vector3();
  function updateBallCursor() {
    // Show whenever we're lining up: during the intro (placing/walk-back) and the stance.
    const show = state === 'idle';
    ui.contact.parentElement.classList.toggle('hidden', !show);
    if (!show) return;
    onScreen.copy(ball.position).project(camera);
    const rect = canvas.getBoundingClientRect();
    const x = rect.left + (onScreen.x + 1) / 2 * rect.width;
    const y = rect.top + (1 - onScreen.y) / 2 * rect.height;
    // Ball's on-screen radius in pixels, from its distance and the camera's field of view.
    const distance = camera.position.distanceTo(ball.position);
    const pixels = ballRadius / (distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) * rect.height / 2;
    const size = Math.max(48, pixels * 2.8); // never too small to see or drag
    const style = ui.contact.parentElement.style;
    style.transform = `translate(${x}px, ${y}px)`;
    style.setProperty('--size', `${size}px`);
  }

  // Contact cursor, moved with WASD / arrows (or by dragging the box on the ball).
  function setContact(x, y) {
    const length = Math.hypot(x, y);
    const limit = 0.95;
    contact.x = length > limit ? (x / length) * limit : x;
    contact.y = length > limit ? (y / length) * limit : y;
    // The cursor box scales with the ball on screen, so place the dot in percentages.
    ui.contactDot.style.left = `${50 + contact.x * 40}%`;
    ui.contactDot.style.top = `${50 - contact.y * 40}%`;
    const name = shotName(contact, charging ? charge : PREVIEW_POWER);
    ui.shotType.textContent = name;
    ui.contact.setAttribute('aria-valuetext', `${name}, ${Math.round(contact.x * 100)} right, ${Math.round(contact.y * 100)} up`);
  }

  function updateContact(dt) {
    const dx = (heldKeys.has('KeyD') || heldKeys.has('ArrowRight') ? 1 : 0) - (heldKeys.has('KeyA') || heldKeys.has('ArrowLeft') ? 1 : 0);
    const dy = (heldKeys.has('KeyW') || heldKeys.has('ArrowUp') ? 1 : 0) - (heldKeys.has('KeyS') || heldKeys.has('ArrowDown') ? 1 : 0);
    if (dx || dy) setContact(contact.x + dx * CONTACT_SPEED * dt, contact.y + dy * CONTACT_SPEED * dt);
  }

  function updateGuide() {
    guide.visible = state === 'idle' && settings.guideLength > 0;
    if (!guide.visible) return;
    const power = charging ? Math.min(charge, OVERHIT) : PREVIEW_POWER;
    const shot = plan(Math.max(0.12, power), contact, aimTarget, previewStyle());
    const points = [];
    const result = simulate(ball.position, shot.velocity, shot.spin, tuning(), { stopZ: settings.goalLine, radius: ballRadius, points });
    const count = Math.max(2, Math.min(GUIDE_POINTS, Math.round(points.length * settings.guideLength)));
    const positions = guide.geometry.attributes.position;
    for (let i = 0; i < count; i++) positions.setXYZ(i, points[i].x, points[i].y, points[i].z);
    positions.needsUpdate = true;
    guide.geometry.setDrawRange(0, count);
    guide.geometry.computeBoundingSphere();
    guide.computeLineDistances();
    guide.material.opacity = result.crossed ? 0.85 : 0.45; // fainter when it won't reach the goal
  }

  // Append the ball's current transform to the recording, sampled at ~RECORD_HZ. Drops the
  // oldest frames so the buffer only ever holds the last REPLAY_MAX seconds.
  function recordFrame(dt) {
    recordClock += dt;
    if (recordClock < 1 / RECORD_HZ) return;
    recordClock = 0;
    const t = recording.length ? recording[recording.length - 1].t + 1 / RECORD_HZ : 0;
    recording.push({ t, pos: ball.position.clone(), rot: ball.rotation.clone() });
    while (recording.length > REPLAY_MAX * RECORD_HZ) recording.shift();
  }

  // Set the ball to its recorded transform at playback time `t` (linear interpolation).
  function applyReplayFrame(t) {
    if (!recording.length) return;
    const end = recording[recording.length - 1].t;
    const clamped = Math.min(t, end);
    let i = 1;
    while (i < recording.length && recording[i].t < clamped) i++;
    const a = recording[i - 1];
    const b = recording[Math.min(i, recording.length - 1)];
    const span = Math.max(1e-4, b.t - a.t);
    const f = THREE.MathUtils.clamp((clamped - a.t) / span, 0, 1);
    ball.position.lerpVectors(a.pos, b.pos, f);
    ball.rotation.set(
      a.rot.x + (b.rot.x - a.rot.x) * f,
      a.rot.y + (b.rot.y - a.rot.y) * f,
      a.rot.z + (b.rot.z - a.rot.z) * f
    );
  }

  function startReplay() {
    if (!replayEnabled || recording.length < 2) return false;
    replaying = true;
    replayTime = 0;
    camElapsed = 0;
    camSeeded = false; // snap straight to the side-on replay view
    if (ui.replayBar) ui.replayBar.style.width = '0%';
    ui.replayTag?.classList.add('visible');
    return true;
  }

  function endReplay() {
    replaying = false;
    ui.replayTag?.classList.remove('visible');
    if (ui.replayBar) ui.replayBar.style.width = '0%';
    camSeeded = false; // snap back to the normal result/setup view
  }

  // Tap / click / space / enter skips the replay.
  function skipReplay() {
    if (replaying) endReplay();
  }

  function update(dt) {
    // ----- Goal replay playback: ball + camera only, players frozen, in slow motion -----
    if (replaying) {
      replayTime += dt * REPLAY_SPEED;
      applyReplayFrame(replayTime);
      stadium.crowd.update(dt);
      updateCamera(dt);
      const end = recording[recording.length - 1].t;
      // Progress bar: 0..1 across the flight, filling as the slow-mo playback advances.
      if (ui.replayBar) ui.replayBar.style.width = `${Math.min(100, (replayTime / Math.max(end, 1e-3)) * 100)}%`;
      // Hold the final frame a brief beat, then end and let the normal reset countdown run.
      if (replayTime > end + 0.4) endReplay();
      if (messageTimer > 0 && (messageTimer -= dt) <= 0) ui.message.className = '';
      return;
    }

    if (charging && !padCharging) { // the touch pad sets power directly from drag distance
      charge = Math.min(1, charge + dt * 0.72);
      ui.power.style.width = `${charge * 100}%`;
      ui.power.classList.toggle('over', charge > OVERHIT);
    }
    if (state === 'idle') updateContact(dt);
    updateGuide();
    updateBallCursor();

    // Pose the keeper first, so this frame's physics collides with where his body is now.
    updateKeeper(dt);

    if (state === 'flight' && held) {
      goalkeeper.holdPoint(ball.position); // in his gloves
      flightTime += dt;
      recordFrame(dt);
    } else if (state === 'flight') {
      flightTime += dt;
      const steps = Math.ceil(dt / (1 / 240));
      for (let index = 0; index < steps; index += 1) stepPhysics(dt / steps);
      ball.rotation.x -= velocity.z * dt / Math.max(ballRadius, 0.01);
      ball.rotation.z += velocity.x * dt / Math.max(ballRadius, 0.01);
      recordFrame(dt);
      // A goal (or a wide/over miss) is decided by judge() the moment the ball crosses the
      // line. Here we only catch shots that never reach the goal: once the ball has nearly
      // stopped, or after a safety timeout, it's a miss. No prediction, so a shot still
      // curving in is never wrongly called.
      // Settled = essentially stopped. Checked regardless of height so a ball that comes to
      // rest anywhere (e.g. snagged on the net) resolves promptly instead of hanging until
      // the 6 s safety timeout. The > 1 s guard keeps a slow-but-still-moving shot alive.
      const settled = velocity.lengthSq() < 0.3;
      if (!outcome && flightTime > 1 && (settled || flightTime > 6)) decide('miss');
    }

    updateKicker(dt);
    stadium.crowd.update(dt);

    // After a goal, hold a short live beat so you see it hit the net, then roll the replay.
    if (goalBeat > 0) {
      goalBeat -= dt;
      if (goalBeat <= 0 && startReplay()) return;
    }

    if (resetTimer > 0 && !replaying) {
      resetTimer -= dt;
      if (resetTimer <= 0) {
        // Let a defeat reaction finish before resetting, with a safety cap.
        const reacting = taker.reacting() || goalkeeper.reacting();
        if (reacting && (reactionWait -= dt) > 0) resetTimer = 1e-6;
        else reset();
      }
    }
    updateCamera(dt);
    if (messageTimer > 0 && (messageTimer -= dt) <= 0) ui.message.className = '';
  }

  // ---------- Kick spots ----------
  // Real metres from the goal: lateral (− is the camera's left) and distance out from the line.
  // They're scaled with the pitch, so they stay in the same place on the markings.
  const SPOTS = {
    central: { lateral: 0, distance: 20 },
    left: { lateral: -7, distance: 21 },
    right: { lateral: 7, distance: 21 },
    leftEdge: { lateral: -15, distance: 18 },
    wideRight: { lateral: 22, distance: 13 },
    long: { lateral: 0, distance: 30 }
  };
  const HOTKEYS = { Digit1: 'central', Digit2: 'left', Digit3: 'right', Digit4: 'leftEdge', Digit5: 'wideRight', Digit6: 'long' };
  let spot = null; // chosen spot; null means use the calibration panel's Ball X / Ball Z
  let calibrationSpot = { x: settings.kickX, z: settings.kickZ };
  const pitchScale = () => settings.goalWidth / 7.32;

  // Place the map marker for a lateral/distance in real metres (map viewBox: 68 wide, 40 deep).
  function markSpot(lateral = null, distance = null) {
    if (lateral == null) return;
    ui.mapMarker.setAttribute('cx', 34 + lateral);
    ui.mapMarker.setAttribute('cy', THREE.MathUtils.clamp(distance, 0, 40));
  }

  function setSpot(x, z, lateral, distance) {
    spot = { x, z };
    settings.kickX = x;
    settings.kickZ = z;
    applyWorldSettings();
    reset(true); // new spot: he places the ball and walks back
    markSpot(lateral, distance);
  }

  function choosePreset(name) {
    if (state !== 'idle') return;
    const { lateral, distance } = SPOTS[name];
    const s = pitchScale();
    setSpot(settings.goalX + lateral * s, settings.goalLine + distance * s, lateral, distance);
  }

  // A direct free kick has to be outside the penalty area (inside it's a penalty) and on the pitch.
  function pickFromMap(event) {
    if (state !== 'idle') return;
    const rect = ui.map.getBoundingClientRect();
    const lateral = ((event.clientX - rect.left) / rect.width) * 68 - 34; // −34..34 m
    const distance = ((event.clientY - rect.top) / rect.height) * 40;     // 0..40 m out
    if (distance < 16.5 && Math.abs(lateral) < 20.16) {
      showMessage('', false, 1.4);
      return;
    }
    if (distance < 1) return; // on the goal line
    const s = pitchScale();
    setSpot(settings.goalX + lateral * s, settings.goalLine + distance * s, lateral, distance);
  }

  ui.map.addEventListener('pointerdown', event => { event.preventDefault(); pickFromMap(event); });

  function applySettings(nextSettings) {
    // Keep the chosen spot unless the panel's own Ball X / Ball Z were changed.
    const panelMoved = nextSettings.kickX !== calibrationSpot.x || nextSettings.kickZ !== calibrationSpot.z;
    calibrationSpot = { x: nextSettings.kickX, z: nextSettings.kickZ };
    settings = { ...nextSettings };
    if (panelMoved) {
      spot = null;
    } else if (spot) {
      settings.kickX = spot.x;
      settings.kickZ = spot.z;
    }
    applyWorldSettings();
    reset();
  }

  canvas.addEventListener('pointermove', updateAim);
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    if (replaying) { skipReplay(); return; } // tap the pitch to skip the replay
    updateAim(event);
    startCharge();
  });
  // Tapping the replay tag itself also skips.
  ui.replayTag?.addEventListener('pointerdown', skipReplay);
  addEventListener('pointerup', releaseCharge);
  addEventListener('keydown', event => {
    if (event.target.matches?.('input[type="number"], input[type="text"], textarea')) return;
    if (replaying && (event.code === 'Space' || event.code === 'Enter' || event.code === 'Escape')) {
      event.preventDefault();
      skipReplay();
      return;
    }
    if (event.code === 'Space') {
      event.preventDefault();
      if (!event.repeat) startCharge();
    }
    if (event.code === 'KeyR') reset();
    if (event.code === 'KeyM') showMessage(audio.toggleMute() ? 'SOUND OFF' : 'SOUND ON', false, 0.8);
    if (HOTKEYS[event.code]) choosePreset(HOTKEYS[event.code]);
    if (event.code === 'KeyQ') selectStyle(RUNUP_ORDER[(RUNUP_ORDER.indexOf(runupStyle) + 1) % RUNUP_ORDER.length]);
    if (/^(Key[WASD]|Arrow(Up|Down|Left|Right))$/.test(event.code)) {
      event.preventDefault(); // arrows would otherwise scroll the page
      heldKeys.add(event.code);
    }
  });
  addEventListener('keyup', event => {
    heldKeys.delete(event.code);
    if (event.code === 'Space') releaseCharge();
  });
  addEventListener('blur', () => heldKeys.clear());

  // Drag on the ball widget to place the contact point directly.
  const contactFromPointer = event => {
    const rect = ui.contact.getBoundingClientRect();
    setContact(
      (event.clientX - rect.left - rect.width / 2) / (rect.width / 2),
      -(event.clientY - rect.top - rect.height / 2) / (rect.height / 2)
    );
  };
  ui.contact.addEventListener('pointerdown', event => {
    event.stopPropagation();
    ui.contact.setPointerCapture(event.pointerId);
    contactFromPointer(event);
  });
  ui.contact.addEventListener('pointermove', event => {
    if (ui.contact.hasPointerCapture(event.pointerId)) contactFromPointer(event);
  });
  ui.reset?.addEventListener('click', reset);

  applyWorldSettings();
  reset(true);
  setContact(0, 0);
  markStyle();
  updateScore();
  // Show the starting spot on the map (default kick position, in real metres from the goal).
  markSpot((settings.kickX - settings.goalX) / pitchScale(), (settings.kickZ - settings.goalLine) / pitchScale());
  return {
    update, applySettings, reset,
    setMute: on => audio.setMute(on),
    setReplays: on => { replayEnabled = on; if (!on && replaying) endReplay(); },
    // Touch slingshot control (see main.js pad wiring):
    aimNormalized, startCharge, setCharge, padRelease,
    canShoot: () => state === 'idle' && taker.ready()
  };
}

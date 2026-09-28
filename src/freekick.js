import * as THREE from 'three';
import { createBall, createCharacter, playAnimation } from './assets.js';
import { createStadium } from './stadium.js';

const BASE_BALL_RADIUS = 0.11;
const GRAVITY = 9.81;
const JOG_SPEED = 2.6; // "jog forward" travels ~2.15 m per 0.83 s loop at player scale 1.
const RESET_DELAY = 2.8; // seconds of game time after the result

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
  let kickerPhase = 'idle'; // idle | kicking | jogging | stopped
  let kickerStopTimer = 0;
  let charge = 0;
  let charging = false;
  let runupTime = 0;
  let flightTime = 0;
  let curveForce = 0;
  let resetTimer = 0;
  let attempts = 0;
  let goals = 0;
  let keeperActed = false;
  let messageTimer = 0;
  let pendingShot = null;

  const velocity = new THREE.Vector3();
  const previous = new THREE.Vector3();
  const shotSide = new THREE.Vector3(1, 0, 0);
  const aimTarget = new THREE.Vector3();
  const mouse = new THREE.Vector2();
  const raycaster = new THREE.Raycaster();
  const goalPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

  const stadium = createStadium({ anisotropy: renderer.capabilities.getMaxAnisotropy() });
  scene.add(stadium.group);

  const ball = new THREE.Group();
  const ballMesh = createBall();
  ball.add(ballMesh);
  scene.add(ball);

  const aim = new THREE.Mesh(
    new THREE.TorusGeometry(0.2, 0.025, 8, 28),
    new THREE.MeshBasicMaterial({ color: 0x84ff80, depthTest: false })
  );
  aim.renderOrder = 10;
  scene.add(aim);

  // Dev overlay showing exactly where the physics goal, frame, and net are.
  const goalBox = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0xffe14d, depthTest: false, transparent: true, opacity: 0.9 })
  );
  goalBox.renderOrder = 9;
  scene.add(goalBox);

  const kicker = createCharacter(assets, 0x745cff);
  const keeper = createCharacter(assets, 0xffb52f);
  scene.add(kicker, keeper);
  playAnimation(kicker, assets, 'idle', { fade: 0 });
  playAnimation(keeper, assets, 'keeperIdle', { fade: 0 });

  kicker.userData.mixer.addEventListener('finished', ({ action }) => {
    if (action.getClip() !== assets.clips.kick || kickerPhase !== 'kicking') return;
    kickerPhase = 'jogging';
    playAnimation(kicker, assets, 'jog', { speed: 1, fade: 0.2 });
  });
  keeper.userData.mixer.addEventListener('finished', ({ action }) => {
    const clip = action.getClip();
    const dived = clip === assets.clips.diveLeft || clip === assets.clips.diveRight;
    if (dived && outcome !== 'goal') playAnimation(keeper, assets, 'standUp', { loop: false, speed: 1.1, fade: 0.15 });
  });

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

  function kickDirection() {
    return new THREE.Vector3(settings.goalX - settings.kickX, 0, settings.goalLine - settings.kickZ).normalize();
  }

  function faceBall() {
    const dx = ball.position.x - kicker.position.x;
    const dz = ball.position.z - kicker.position.z;
    if (dx * dx + dz * dz > 0.0001) kicker.rotation.set(0, Math.atan2(-dx, -dz), 0);
  }

  function placeActors() {
    const direction = kickDirection();
    ball.position.set(settings.kickX, ballRadius, settings.kickZ);
    ball.rotation.set(0, 0, 0);

    // Right-footed approach from behind-left, so the camera behind the ball can see it.
    const angle = THREE.MathUtils.degToRad(settings.runupAngle);
    const side = new THREE.Vector3(-direction.z, 0, direction.x);
    kicker.position.set(settings.kickX, 0, settings.kickZ)
      .addScaledVector(direction, -settings.kickDistance * Math.cos(angle))
      .addScaledVector(side, -settings.kickDistance * Math.sin(angle));
    faceBall();
    keeper.position.set(settings.goalX, 0, settings.goalLine + settings.keeperDepth);
    keeper.rotation.set(0, Math.PI, 0);
  }

  function configureCharacter(character, scale) {
    const model = character.userData.model;
    model.scale.setScalar(0.01 * settings.playerScale * scale);
    model.position.set(settings.playerX, settings.playerY, settings.playerZ);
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
    // Keep the shadow map centred on the area between the kick spot and the goal.
    sun.target.position.set(settings.goalX, 0, (settings.goalLine + settings.kickZ) / 2);
    sun.position.set(settings.goalX - 22, 42, settings.goalLine + 45);
    sun.target.updateMatrixWorld();

    ballRadius = BASE_BALL_RADIUS * settings.ballScale;
    ballMesh.scale.setScalar(ballRadius);
    configureCharacter(kicker, 1);
    configureCharacter(keeper, settings.keeperScale);

    goalPlane.constant = -settings.goalLine;
    aimTarget.set(settings.goalX, Math.min(1.2, settings.goalHeight - ballRadius), settings.goalLine + 0.02);
    aim.position.copy(aimTarget);
    rebuildGoalBox();
    placeActors();
    updateCamera();
  }

  function reset() {
    resetTimer = 0;
    state = 'idle';
    outcome = null;
    saved = false;
    hitFrame = false;
    nearMiss = false;
    stadium.crowd.calm();
    kickerPhase = 'idle';
    charge = 0;
    charging = false;
    runupTime = 0;
    flightTime = 0;
    curveForce = 0;
    pendingShot = null;
    velocity.set(0, 0, 0);
    keeperActed = false;
    ui.power.style.width = '0%';
    ui.shoot.classList.remove('charging');
    playAnimation(kicker, assets, 'idle');
    playAnimation(keeper, assets, 'keeperIdle');
    placeActors();
  }

  function startCharge() {
    if (state !== 'idle' || charging) return;
    charging = true;
    ui.shoot.classList.add('charging');
  }

  function releaseCharge() {
    if (!charging || state !== 'idle') return;
    charging = false;
    ui.shoot.classList.remove('charging');
    const direction = aimTarget.clone().sub(ball.position);
    direction.y = 0;
    direction.normalize();
    pendingShot = {
      power: Math.max(0.12, charge),
      curve: Number(ui.curve.value),
      direction,
      target: aimTarget.clone(),
      start: kicker.position.clone(),
      end: ball.position.clone().addScaledVector(direction, -0.42).setY(0)
    };
    state = 'runup';
    kickerPhase = 'kicking';
    stadium.crowd.anticipate(true);
    runupTime = 0;
    playAnimation(kicker, assets, 'kick', { loop: false, speed: settings.animationSpeed, fade: 0.07 });
  }

  function launch() {
    const { power, curve, direction, target } = pendingShot;
    const distance = Math.hypot(target.x - ball.position.x, target.z - ball.position.z);
    const horizontalSpeed = 18 + power * 12;
    const duration = Math.max(0.4, distance / horizontalSpeed);
    const verticalSpeed = THREE.MathUtils.clamp(
      (target.y - ballRadius + 0.5 * GRAVITY * duration * duration) / duration,
      1.5,
      14
    );
    velocity.set(direction.x * horizontalSpeed, verticalSpeed, direction.z * horizontalSpeed);
    shotSide.set(-direction.z, 0, direction.x);
    curveForce = curve * (4 + power * 6);
    state = 'flight';
    flightTime = 0;
    attempts += 1;
    ui.attempts.textContent = attempts;
  }

  // Decide the result once; the ball keeps moving afterwards so it can ripple the net.
  function decide(result) {
    if (outcome) return;
    outcome = result;
    if (result === 'goal') {
      goals += 1;
      ui.goals.textContent = goals;
      playAnimation(keeper, assets, 'keeperMiss', { loop: false, speed: 1.25, fade: 0.1 });
      showMessage('GOAL!', true, 1.6);
      stadium.crowd.react('goal');
    } else {
      showMessage(saved ? 'SAVED' : hitFrame ? 'OFF THE WOODWORK' : 'MISS', false, 1.1);
      stadium.crowd.react(saved || hitFrame || nearMiss ? 'ooh' : 'groan');
      kickerStopTimer = 0.9;
    }
    resetTimer = RESET_DELAY;
  }

  function bounce(normal, restitution, friction = 1) {
    const impact = velocity.dot(normal);
    if (impact >= 0) return false;
    velocity.addScaledVector(normal, -(1 + restitution) * impact);
    if (friction !== 1) {
      const normalPart = normal.clone().multiplyScalar(velocity.dot(normal));
      velocity.sub(normalPart).multiplyScalar(friction).add(normalPart);
    }
    curveForce *= 0.3;
    return true;
  }

  // Solid round bar (post or crossbar), given as the closest point on the bar's axis.
  function collideBar(axisPoint, radius) {
    const offset = ball.position.clone().sub(axisPoint);
    const minimum = radius + ballRadius;
    const distanceSquared = offset.lengthSq();
    if (distanceSquared >= minimum * minimum) return;
    const normal = distanceSquared > 1e-8 ? offset.normalize() : new THREE.Vector3(0, 0, 1);
    ball.position.copy(axisPoint).addScaledVector(normal, minimum);
    if (bounce(normal, FRAME_BOUNCE)) hitFrame = true;
  }

  // Flat net panel. `axis` is the panel's normal axis; the ball is pushed back to
  // whichever side it came from, so the same panel catches shots from inside or outside.
  function collideNet(axis, planeValue, inBounds) {
    if (!inBounds) return;
    const distance = ball.position[axis] - planeValue;
    if (Math.abs(distance) >= ballRadius) return;
    const side = Math.sign(previous[axis] - planeValue) || Math.sign(distance) || 1;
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

    // Net: back wall, two side walls, and roof, all behind the goal line.
    const withinDepth = z <= line && z >= back - ballRadius;
    const withinWidth = x >= left - ballRadius && x <= right + ballRadius;
    collideNet('z', back, withinWidth && y <= height + ballRadius);
    collideNet('x', left, withinDepth && y <= height + ballRadius);
    collideNet('x', right, withinDepth && y <= height + ballRadius);
    collideNet('y', height, withinDepth && withinWidth);
  }

  function collideKeeper() {
    const dx = ball.position.x - keeper.position.x;
    const dz = ball.position.z - keeper.position.z;
    const radius = 0.45 * settings.playerScale * settings.keeperScale + ballRadius;
    const height = 1.9 * settings.playerScale * settings.keeperScale;
    if (ball.position.y > height || dx * dx + dz * dz >= radius * radius) return;
    const length = Math.hypot(dx, dz) || 1;
    const normal = new THREE.Vector3(dx / length, 0, dz / length);
    ball.position.x = keeper.position.x + normal.x * radius;
    ball.position.z = keeper.position.z + normal.z * radius;
    if (bounce(normal, 0.55)) {
      velocity.y = Math.max(velocity.y, 1.6);
      if (!outcome) {
        saved = true;
        showMessage('SAVED', false, 0.6);
      }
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
    velocity.y -= GRAVITY * dt;
    velocity.addScaledVector(shotSide, curveForce * dt);
    curveForce *= Math.exp(-dt * 0.55);
    ball.position.addScaledVector(velocity, dt);

    if (ball.position.y < ballRadius) {
      ball.position.y = ballRadius;
      velocity.y = velocity.y < -1 ? -velocity.y * 0.35 : 0;
      // Rolling resistance on grass; much heavier inside the goal, where the net sags onto the ball.
      const drag = Math.exp(-dt * (ball.position.z < settings.goalLine ? 5 : 1.6));
      velocity.x *= drag;
      velocity.z *= drag;
      curveForce *= Math.exp(-dt * 4);
    }

    collideKeeper();
    collideGoal();
    judge();
  }

  function updateKicker(dt) {
    if (state === 'runup') {
      runupTime += dt;
      const progress = Math.min(1, runupTime / settings.contactTime);
      const smooth = progress * progress * (3 - 2 * progress);
      kicker.position.lerpVectors(pendingShot.start, pendingShot.end, smooth);
      if (progress < 0.9) faceBall();
      if (progress >= 1) launch();
    } else if (kickerPhase === 'jogging') {
      // Follow the shot up the pitch, then pull up if it didn't go in.
      const { direction } = pendingShot;
      kicker.rotation.y = THREE.MathUtils.damp(kicker.rotation.y, Math.atan2(-direction.x, -direction.z), 6, dt);
      kicker.position.addScaledVector(direction, JOG_SPEED * settings.playerScale * dt);
      if (outcome === 'miss' && (kickerStopTimer -= dt) <= 0) {
        kickerPhase = 'stopped';
        playAnimation(kicker, assets, 'idle', { fade: 0.35 });
      }
    }
    kicker.userData.mixer.update(dt);
  }

  function updateKeeper(dt) {
    const { left, right } = goal();
    let targetX = settings.goalX;
    if (state === 'flight' && flightTime > 0.12 && !outcome) {
      targetX = THREE.MathUtils.clamp(ball.position.x, left + 0.5, right - 0.5);
      if (!keeperActed) {
        playAnimation(keeper, assets, targetX < keeper.position.x ? 'diveLeft' : 'diveRight', { loop: false, speed: 1.45, fade: 0.07 });
        keeperActed = true;
      }
    }
    if (!outcome) keeper.position.x = THREE.MathUtils.damp(keeper.position.x, targetX, 4.2, dt);
    keeper.userData.mixer.update(dt);
  }

  function updateCamera() {
    camera.position.set(
      settings.kickX + settings.cameraX,
      settings.cameraHeight,
      settings.kickZ + settings.cameraDistance
    );
    camera.lookAt(settings.goalX, settings.cameraLookY, settings.goalLine);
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
    // A little room outside the frame so players can hit the posts or go wide.
    aimTarget.x = THREE.MathUtils.clamp(aimTarget.x, left - 1, right + 1);
    aimTarget.y = THREE.MathUtils.clamp(aimTarget.y, ballRadius, height + 0.8);
    aimTarget.z = settings.goalLine + 0.02;
    aim.position.copy(aimTarget);
  }

  function update(dt) {
    if (charging) {
      charge = Math.min(1, charge + dt * 0.72);
      ui.power.style.width = `${charge * 100}%`;
    }

    if (state === 'flight') {
      flightTime += dt;
      const steps = Math.ceil(dt / (1 / 240));
      for (let index = 0; index < steps; index += 1) stepPhysics(dt / steps);
      ball.rotation.x -= velocity.z * dt / Math.max(ballRadius, 0.01);
      ball.rotation.z += velocity.x * dt / Math.max(ballRadius, 0.01);
      const resting = ball.position.y <= ballRadius + 0.001 && velocity.lengthSq() < 0.16;
      if (!outcome && (flightTime > 6 || (flightTime > 1 && resting))) decide('miss');
    }

    updateKicker(dt);
    updateKeeper(dt);
    stadium.crowd.update(dt);
    if (resetTimer > 0 && (resetTimer -= dt) <= 0) reset();
    updateCamera();
    if (messageTimer > 0 && (messageTimer -= dt) <= 0) ui.message.className = '';
  }

  function applySettings(nextSettings) {
    settings = { ...nextSettings };
    applyWorldSettings();
    reset();
  }

  canvas.addEventListener('pointermove', updateAim);
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    updateAim(event);
    startCharge();
  });
  addEventListener('pointerup', releaseCharge);
  addEventListener('keydown', event => {
    if (event.target.matches?.('input[type="number"], input[type="text"], textarea')) return;
    if (event.code === 'Space') {
      event.preventDefault();
      if (!event.repeat) startCharge();
    }
    if (event.code === 'KeyR') reset();
    if (event.code === 'KeyA') ui.curve.value = String(Math.max(-1, Number(ui.curve.value) - 0.1));
    if (event.code === 'KeyD') ui.curve.value = String(Math.min(1, Number(ui.curve.value) + 0.1));
  });
  addEventListener('keyup', event => { if (event.code === 'Space') releaseCharge(); });
  ui.shoot.addEventListener('pointerdown', event => { event.stopPropagation(); startCharge(); });
  ui.shoot.addEventListener('pointerup', event => { event.stopPropagation(); releaseCharge(); });
  ui.reset.addEventListener('click', reset);

  applyWorldSettings();
  reset();
  return { update, applySettings, reset };
}

import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import './style.css';

const FIELD_WIDTH = 38;
const FIELD_LENGTH = 58;
const GOAL_WIDTH = 7.32;
const GOAL_HEIGHT = 2.44;
const GOAL_FRAME_RADIUS = 0.06;
const GOAL_LINE = -FIELD_LENGTH / 2;
const BASE_BALL_RADIUS = 0.11;
let ballRadius = BASE_BALL_RADIUS;
const MAX_OBJECTS = 24;
const GRAVITY = 18;
const OBJECT_TYPES = new Set(['wall', 'crate', 'cone', 'target']);

const gameEl = document.querySelector('#game');
const scoreEl = document.querySelector('#score');
const bestEl = document.querySelector('#best');
const attemptsEl = document.querySelector('#attempts');
const countEl = document.querySelector('#object-count');
const powerFill = document.querySelector('#power-fill');
const curveInput = document.querySelector('#curve');
const shootButton = document.querySelector('#shoot');
const messageEl = document.querySelector('#message');
const toastEl = document.querySelector('#toast');
const selectionEl = document.querySelector('#selection');
const selectedNameEl = document.querySelector('#selected-name');
const keeperToggle = document.querySelector('#keeper-toggle');
const challengeEl = document.querySelector('#challenge');
const challengeScoreEl = document.querySelector('#challenge-score');
const shareStatusEl = document.querySelector('#share-status');

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x07140f);
scene.fog = new THREE.Fog(0x07140f, 48, 96);

const camera = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, 0.1, 150);
camera.position.set(0, 32, 9);
camera.lookAt(0, 0, -10);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
gameEl.prepend(renderer.domElement);

scene.add(new THREE.HemisphereLight(0xc9e9ff, 0x17391f, 2.1));
const sun = new THREE.DirectionalLight(0xffffff, 3.1);
sun.position.set(-14, 28, 18);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -32;
sun.shadow.camera.right = 32;
sun.shadow.camera.top = 40;
sun.shadow.camera.bottom = -40;
scene.add(sun);

const pitch = new THREE.Mesh(
  new THREE.PlaneGeometry(FIELD_WIDTH, FIELD_LENGTH),
  new THREE.MeshStandardMaterial({ color: 0x287a40, roughness: 0.9 })
);
pitch.rotation.x = -Math.PI / 2;
pitch.receiveShadow = true;
scene.add(pitch);

for (let z = -FIELD_LENGTH / 2; z < FIELD_LENGTH / 2; z += 8) {
  const stripe = new THREE.Mesh(
    new THREE.PlaneGeometry(FIELD_WIDTH, 4),
    new THREE.MeshBasicMaterial({ color: 0x33884a, transparent: true, opacity: 0.5 })
  );
  stripe.rotation.x = -Math.PI / 2;
  stripe.position.set(0, 0.006, z + 2);
  scene.add(stripe);
}

const lineMaterial = new THREE.LineBasicMaterial({ color: 0xd9f3d8 });
function fieldLine(points) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points.map(([x, z]) => new THREE.Vector3(x, 0.025, z)));
  scene.add(new THREE.Line(geometry, lineMaterial));
}
fieldLine([
  [-FIELD_WIDTH / 2, -FIELD_LENGTH / 2], [FIELD_WIDTH / 2, -FIELD_LENGTH / 2],
  [FIELD_WIDTH / 2, FIELD_LENGTH / 2], [-FIELD_WIDTH / 2, FIELD_LENGTH / 2],
  [-FIELD_WIDTH / 2, -FIELD_LENGTH / 2]
]);
fieldLine([[-FIELD_WIDTH / 2, 0], [FIELD_WIDTH / 2, 0]]);
fieldLine([[-10, GOAL_LINE], [-10, -20], [10, -20], [10, GOAL_LINE]]);

const centerCircle = new THREE.Mesh(
  new THREE.RingGeometry(4.4, 4.46, 64),
  new THREE.MeshBasicMaterial({ color: 0xd9f3d8, side: THREE.DoubleSide })
);
centerCircle.rotation.x = -Math.PI / 2;
centerCircle.position.y = 0.026;
scene.add(centerCircle);

const standMaterial = new THREE.MeshStandardMaterial({ color: 0x122b20, roughness: 0.95 });
for (const x of [-25, 25]) {
  const stand = new THREE.Mesh(new THREE.BoxGeometry(9, 7, 72), standMaterial);
  stand.position.set(x, 2.4, 0);
  stand.rotation.z = x < 0 ? -0.08 : 0.08;
  stand.receiveShadow = true;
  scene.add(stand);
}

function addGoal() {
  const white = new THREE.MeshStandardMaterial({ color: 0xf4fff7, roughness: 0.4 });
  const postGeometry = new THREE.CylinderGeometry(GOAL_FRAME_RADIUS, GOAL_FRAME_RADIUS, GOAL_HEIGHT, 12);
  for (const x of [-GOAL_WIDTH / 2, GOAL_WIDTH / 2]) {
    const post = new THREE.Mesh(postGeometry, white);
    post.position.set(x, GOAL_HEIGHT / 2, GOAL_LINE);
    post.castShadow = true;
    scene.add(post);
  }
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(GOAL_FRAME_RADIUS, GOAL_FRAME_RADIUS, GOAL_WIDTH, 12), white);
  bar.rotation.z = Math.PI / 2;
  bar.position.set(0, GOAL_HEIGHT, GOAL_LINE);
  scene.add(bar);

  const netMaterial = new THREE.LineBasicMaterial({ color: 0xbde5c8, transparent: true, opacity: 0.3 });
  for (let x = -GOAL_WIDTH / 2; x <= GOAL_WIDTH / 2; x += 0.7) {
    const geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(x, 0, GOAL_LINE), new THREE.Vector3(x, GOAL_HEIGHT, GOAL_LINE),
      new THREE.Vector3(x, GOAL_HEIGHT * 0.78, GOAL_LINE - 2), new THREE.Vector3(x, 0, GOAL_LINE - 2)
    ]);
    scene.add(new THREE.Line(geometry, netMaterial));
  }
  for (let y = 0; y <= GOAL_HEIGHT; y += 0.55) {
    const geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-GOAL_WIDTH / 2, y, GOAL_LINE),
      new THREE.Vector3(GOAL_WIDTH / 2, y, GOAL_LINE)
    ]);
    scene.add(new THREE.Line(geometry, netMaterial));
  }
}
addGoal();

const CHARACTER_SCALE = 0.01;
const CHARACTER_FILES = {
  idle: 'offensive idle.fbx',
  penalty: 'soccer penalty kick.fbx',
  header: 'header soccerball.fbx',
  keeperIdle: 'goalkeeper idle.fbx',
  diveLeft: 'goalkeeper diving save (2).fbx',
  diveRight: 'goalkeeper diving save.fbx',
  keeperMiss: 'goalkeeper miss.fbx'
};
const DEFAULT_CALIBRATION = Object.freeze({
  characterScale: 1,
  modelX: 0,
  modelY: 0,
  modelZ: 0,
  modelYaw: 180,
  ballScale: 1,
  kickerDistance: 3.2,
  contactTime: 0.62,
  animationSpeed: 1.9,
  keeperDepth: 1.25,
  cameraHeight: 6.3,
  cameraDistance: 10.2
});
let calibration = { ...DEFAULT_CALIBRATION };

function removeHorizontalRootMotion(clip) {
  const result = clip.clone();
  for (const track of result.tracks) {
    if (!/Hips\.position$/.test(track.name)) continue;
    const startX = track.values[0];
    const startZ = track.values[2];
    for (let index = 0; index < track.values.length; index += 3) {
      track.values[index] = startX;
      track.values[index + 2] = startZ;
    }
  }
  return result;
}

async function loadCharacterAssets() {
  const loader = new FBXLoader();
  const baseUrl = '/animations/';
  const [model, ...animationSources] = await Promise.all([
    loader.loadAsync(`${baseUrl}X%20Bot.fbx`),
    ...Object.values(CHARACTER_FILES).map(file => loader.loadAsync(`${baseUrl}${encodeURIComponent(file)}`))
  ]);

  model.animations.length = 0;
  // Mixamo FBX files are authored in centimeters; 0.01 converts them directly to game meters.
  model.scale.setScalar(CHARACTER_SCALE);
  model.traverse(child => {
    if (child.isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });

  return {
    model,
    clips: Object.fromEntries(Object.keys(CHARACTER_FILES).map((name, index) => [
      name,
      removeHorizontalRootMotion(animationSources[index].animations[0])
    ]))
  };
}

messageEl.textContent = 'LOADING PLAYERS';
messageEl.className = 'visible';
let characterAssets;
try {
  characterAssets = await loadCharacterAssets();
  messageEl.className = '';
} catch (error) {
  messageEl.textContent = 'PLAYER ASSET FAILED';
  console.error('Could not load FBX character assets:', error);
  throw error;
}

function createCharacter(color, role = 'wall') {
  const root = new THREE.Group();
  const model = cloneSkeleton(characterAssets.model);
  const tint = new THREE.Color(color);
  model.traverse(child => {
    if (!child.isMesh) return;
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    const tinted = materials.map(material => {
      const copy = material.clone();
      if (copy.color) copy.color.lerp(tint, 0.45);
      return copy;
    });
    child.material = Array.isArray(child.material) ? tinted : tinted[0];
  });
  root.add(model);
  root.userData.model = model;
  root.userData.mixer = new THREE.AnimationMixer(model);
  root.userData.currentAction = null;
  root.userData.currentClip = '';
  root.userData.role = role;
  root.userData.acted = false;
  applyCharacterCalibration(root);
  playCharacter(root, role === 'keeper' ? 'keeperIdle' : 'idle', { fade: 0 });
  return root;
}

function applyCharacterCalibration(character) {
  const model = character.userData.model;
  model.scale.setScalar(CHARACTER_SCALE * calibration.characterScale);
  model.position.set(calibration.modelX, calibration.modelY, calibration.modelZ);
  model.rotation.y = THREE.MathUtils.degToRad(calibration.modelYaw);
}

function playCharacter(character, clipName, { loop = true, speed = 1, fade = 0.12 } = {}) {
  if (character.userData.currentClip === clipName && loop) return;
  const action = character.userData.mixer.clipAction(characterAssets.clips[clipName]);
  const previous = character.userData.currentAction;
  if (previous && previous !== action) previous.fadeOut(fade);
  action.reset();
  action.enabled = true;
  action.setEffectiveTimeScale(speed);
  action.setEffectiveWeight(1);
  action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
  action.clampWhenFinished = !loop;
  action.fadeIn(fade).play();
  character.userData.currentAction = action;
  character.userData.currentClip = clipName;
}

function updateCharacter(character, dt) {
  character.userData.mixer.update(dt);
}

const kicker = createCharacter(0x715cff, 'kicker');
scene.add(kicker);
const keeper = createCharacter(0xffb21c, 'keeper');
keeper.position.set(0, 0, GOAL_LINE + calibration.keeperDepth);
scene.add(keeper);

const ball = new THREE.Mesh(
  new THREE.SphereGeometry(ballRadius, 24, 16),
  new THREE.MeshStandardMaterial({ color: 0xf5f5ea, roughness: 0.48 })
);
ball.castShadow = true;
scene.add(ball);

const ballShadow = new THREE.Mesh(
  new THREE.RingGeometry(0.13, 0.18, 28),
  new THREE.MeshBasicMaterial({ color: 0x142017, transparent: true, opacity: 0.35, side: THREE.DoubleSide })
);
ballShadow.rotation.x = -Math.PI / 2;
ballShadow.position.y = 0.03;
scene.add(ballShadow);

const ballSpot = new THREE.Mesh(
  new THREE.RingGeometry(0.24, 0.31, 32),
  new THREE.MeshBasicMaterial({ color: 0x7cff75, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
);
ballSpot.rotation.x = -Math.PI / 2;
ballSpot.position.y = 0.035;
scene.add(ballSpot);

const aimMarker = new THREE.Mesh(
  new THREE.RingGeometry(0.28, 0.4, 28),
  new THREE.MeshBasicMaterial({ color: 0x7cff75, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
);
aimMarker.position.set(0, 2.2, GOAL_LINE + 0.08);
scene.add(aimMarker);

const selectionRing = new THREE.Mesh(
  new THREE.RingGeometry(0.75, 0.9, 32),
  new THREE.MeshBasicMaterial({ color: 0xffee6b, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
);
selectionRing.rotation.x = -Math.PI / 2;
selectionRing.position.y = 0.04;
selectionRing.visible = false;
scene.add(selectionRing);

const mouse = new THREE.Vector2();
const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const goalPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -GOAL_LINE);
const clock = new THREE.Clock();
const ballVelocity = new THREE.Vector3();
const shotSide = new THREE.Vector3(1, 0, 0);
const objects = [];
const keys = new Set();
const ballStart = new THREE.Vector3(0, ballRadius, -4);
const aimTarget = new THREE.Vector3(0, 2.2, GOAL_LINE);

let nextObjectId = 1;
let mode = 'edit';
let tool = 'select';
let selectedId = null;
let dragging = false;
let keeperEnabled = true;
let charging = false;
let shotCharge = 0;
let pendingShot = null;
let shotState = 'idle';
let shotElapsed = 0;
let runupElapsed = 0;
let curveForce = 0;
let attempts = 0;
let goals = 0;
let currentScore = 0;
let bestScore = 0;
let shotBonus = 0;
let roundLocked = false;
let challengeTarget = 0;
let messageTimer = 0;
let toastTimer = 0;
let resetTimer = null;

function showMessage(text, goal = false, seconds = 0.75) {
  messageEl.textContent = text;
  messageEl.className = `visible${goal ? ' goal' : ''}`;
  messageTimer = seconds;
}

function showToast(text, seconds = 1.8) {
  toastEl.textContent = text;
  toastEl.className = 'visible';
  toastTimer = seconds;
}

function updateStats() {
  scoreEl.textContent = currentScore;
  bestEl.textContent = bestScore;
  attemptsEl.textContent = attempts;
}

function updateObjectCount() {
  countEl.textContent = `${objects.length} / ${MAX_OBJECTS}`;
}

function createObstacle(type, x, z, id = nextObjectId++) {
  if (!OBJECT_TYPES.has(type) || objects.length >= MAX_OBJECTS) return null;
  const root = new THREE.Group();

  if (type === 'wall') {
    root.add(createCharacter(0xffd34f, 'wall'));
  } else if (type === 'crate') {
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(1.6, 1.6, 1.6),
      new THREE.MeshStandardMaterial({ color: 0x9a5f2c, roughness: 0.82 })
    );
    box.position.y = 0.8;
    box.castShadow = true;
    box.receiveShadow = true;
    root.add(box);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(box.geometry),
      new THREE.LineBasicMaterial({ color: 0x442613 })
    );
    edges.position.copy(box.position);
    root.add(edges);
  } else if (type === 'cone') {
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(0.46, 0.95, 16),
      new THREE.MeshStandardMaterial({ color: 0xff6a2b, roughness: 0.65 })
    );
    cone.position.y = 0.475;
    cone.castShadow = true;
    root.add(cone);
  } else if (type === 'target') {
    const ringMaterial = new THREE.MeshStandardMaterial({ color: 0x62e9ff, emissive: 0x0a7684, roughness: 0.35 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.055, 10, 30), ringMaterial);
    ring.position.y = 1.65;
    ring.castShadow = true;
    root.add(ring);
    const center = new THREE.Mesh(
      new THREE.CircleGeometry(0.38, 30),
      new THREE.MeshBasicMaterial({ color: 0x62e9ff, transparent: true, opacity: 0.09, side: THREE.DoubleSide })
    );
    center.position.set(0, 1.65, 0.01);
    root.add(center);
    root.userData.targetMaterial = ringMaterial;
  }

  root.position.set(
    THREE.MathUtils.clamp(x, -FIELD_WIDTH / 2 + 1, FIELD_WIDTH / 2 - 1),
    0,
    THREE.MathUtils.clamp(z, GOAL_LINE + 2, FIELD_LENGTH / 2 - 2)
  );
  root.userData.objectId = id;
  root.traverse(child => { child.userData.objectId = id; });
  scene.add(root);

  const object = { id, type, mesh: root, hit: false };
  objects.push(object);
  nextObjectId = Math.max(nextObjectId, id + 1);
  updateObjectCount();
  return object;
}

function removeObject(id, save = true) {
  const index = objects.findIndex(object => object.id === id);
  if (index < 0) return;
  scene.remove(objects[index].mesh);
  objects.splice(index, 1);
  if (selectedId === id) selectObject(null);
  updateObjectCount();
  if (save) saveLocalSetup();
}

function clearObjects(save = true) {
  for (const object of objects) scene.remove(object.mesh);
  objects.length = 0;
  selectObject(null);
  updateObjectCount();
  if (save) saveLocalSetup();
}

function selectObject(id) {
  selectedId = objects.some(object => object.id === id) ? id : null;
  const selected = objects.find(object => object.id === selectedId);
  selectionRing.visible = Boolean(selected) && mode === 'edit';
  selectionEl.hidden = !selected;
  if (selected) {
    selectionRing.position.x = selected.mesh.position.x;
    selectionRing.position.z = selected.mesh.position.z;
    selectedNameEl.textContent = selected.type.toUpperCase();
  }
}

function setTool(nextTool) {
  tool = nextTool;
  selectObject(null);
  document.querySelectorAll('[data-tool]').forEach(button => button.classList.toggle('active', button.dataset.tool === tool));
  renderer.domElement.style.cursor = tool === 'select' ? 'default' : 'crosshair';
}

function loadSample(save = true) {
  clearObjects(false);
  [-1.8, -0.6, 0.6, 1.8].forEach(x => createObstacle('wall', x, -16));
  createObstacle('crate', -4.4, -22);
  createObstacle('cone', 4.4, -14);
  createObstacle('target', 2.65, -27.6);
  ballStart.set(0, ballRadius, -5);
  keeperEnabled = true;
  keeperToggle.checked = true;
  resetShot();
  if (save) saveLocalSetup();
}

function snapshot(includeBest = true) {
  return {
    v: 1,
    b: [Number(ballStart.x.toFixed(2)), Number(ballStart.z.toFixed(2))],
    k: keeperEnabled ? 1 : 0,
    o: objects.map(object => [object.type, Number(object.mesh.position.x.toFixed(2)), Number(object.mesh.position.z.toFixed(2))]),
    p: includeBest ? bestScore : 0
  };
}

function encodeSetup(data) {
  return btoa(JSON.stringify(data)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodeSetup(encoded) {
  const normalized = encoded.replaceAll('-', '+').replaceAll('_', '/');
  const data = JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')));
  if (!data || data.v !== 1 || !Array.isArray(data.b) || data.b.length !== 2 || !Array.isArray(data.o) || data.o.length > MAX_OBJECTS) {
    throw new Error('Unsupported challenge data');
  }
  if (![...data.b, data.p].every(value => Number.isFinite(Number(value)))) throw new Error('Invalid challenge numbers');
  for (const item of data.o) {
    if (!Array.isArray(item) || item.length !== 3 || !OBJECT_TYPES.has(item[0]) || !Number.isFinite(Number(item[1])) || !Number.isFinite(Number(item[2]))) {
      throw new Error('Invalid challenge object');
    }
  }
  return {
    ballX: THREE.MathUtils.clamp(Number(data.b[0]), -FIELD_WIDTH / 2 + 1, FIELD_WIDTH / 2 - 1),
    ballZ: THREE.MathUtils.clamp(Number(data.b[1]), GOAL_LINE + 5, FIELD_LENGTH / 2 - 3),
    keeper: Boolean(data.k),
    objects: data.o.map(([type, x, z]) => ({
      type,
      x: THREE.MathUtils.clamp(Number(x), -FIELD_WIDTH / 2 + 1, FIELD_WIDTH / 2 - 1),
      z: THREE.MathUtils.clamp(Number(z), GOAL_LINE + 2, FIELD_LENGTH / 2 - 2)
    })),
    best: THREE.MathUtils.clamp(Math.round(Number(data.p)), 0, 100000)
  };
}

function applySetup(data) {
  clearObjects(false);
  data.objects.forEach(object => createObstacle(object.type, object.x, object.z));
  ballStart.set(data.ballX, ballRadius, data.ballZ);
  keeperEnabled = data.keeper;
  keeperToggle.checked = keeperEnabled;
  resetShot();
}

function saveLocalSetup() {
  if (challengeTarget) return;
  try { localStorage.setItem('freekick-lab-setup', JSON.stringify(snapshot())); } catch { /* Storage can be unavailable in private contexts. */ }
}

function loadInitialSetup() {
  const match = location.hash.match(/^#challenge=([A-Za-z0-9_-]+)$/);
  if (match) {
    try {
      const challenge = decodeSetup(match[1]);
      applySetup(challenge);
      challengeTarget = challenge.best;
      challengeScoreEl.textContent = challengeTarget;
      challengeEl.hidden = false;
      bestScore = 0;
      updateStats();
      setMode('play');
      showToast(challengeTarget ? `Challenge loaded - beat ${challengeTarget}` : 'Shared setup loaded');
      return;
    } catch {
      history.replaceState(null, '', location.pathname + location.search);
      showToast('That challenge link is invalid');
    }
  }

  try {
    const saved = localStorage.getItem('freekick-lab-setup');
    if (saved) {
      const setup = decodeSetup(encodeSetup(JSON.parse(saved)));
      applySetup(setup);
      bestScore = setup.best;
      updateStats();
      return;
    }
  } catch { /* Fall through to the sample setup. */ }
  loadSample(false);
}

function resetTargets() {
  for (const object of objects) {
    object.hit = false;
    if (object.type === 'wall') {
      object.mesh.position.y = 0;
      const character = object.mesh.children[0];
      character.userData.acted = false;
      playCharacter(character, 'idle');
    }
    if (object.type === 'target') {
      object.mesh.userData.targetMaterial.color.setHex(0x62e9ff);
      object.mesh.userData.targetMaterial.emissive.setHex(0x0a7684);
    }
  }
}

function resetShot() {
  if (resetTimer) clearTimeout(resetTimer);
  resetTimer = null;
  charging = false;
  shootButton.classList.remove('charging');
  shotCharge = 0;
  powerFill.style.width = '0%';
  shotState = 'idle';
  shotElapsed = 0;
  runupElapsed = 0;
  curveForce = 0;
  shotBonus = 0;
  currentScore = 0;
  scoreEl.textContent = currentScore;
  roundLocked = false;
  pendingShot = null;
  ballVelocity.set(0, 0, 0);
  ball.position.copy(ballStart);
  ball.rotation.set(0, 0, 0);
  ballSpot.position.set(ballStart.x, 0.035, ballStart.z);
  ballShadow.position.set(ballStart.x, 0.03, ballStart.z);
  kicker.position.set(ballStart.x, 0, ballStart.z + calibration.kickerDistance);
  kicker.rotation.set(0, 0, 0);
  kicker.userData.acted = false;
  playCharacter(kicker, 'idle');
  keeper.position.set(0, 0, GOAL_LINE + calibration.keeperDepth);
  keeper.rotation.set(0, 0, 0);
  keeper.userData.acted = false;
  playCharacter(keeper, 'keeperIdle');
  resetTargets();
}

function startCharge() {
  if (mode !== 'play' || shotState !== 'idle' || charging) return;
  charging = true;
  shootButton.classList.add('charging');
}

function releaseCharge() {
  if (!charging || mode !== 'play' || shotState !== 'idle') return;
  charging = false;
  shootButton.classList.remove('charging');
  const horizontal = aimTarget.clone().sub(ballStart);
  horizontal.y = 0;
  if (horizontal.lengthSq() < 0.01) horizontal.set(0, 0, -1);
  horizontal.normalize();
  pendingShot = {
    power: Math.max(0.12, shotCharge),
    curve: Number(curveInput.value),
    target: aimTarget.clone(),
    direction: horizontal,
    start: kicker.position.clone(),
    end: ballStart.clone().addScaledVector(horizontal, -0.72).setY(0)
  };
  shotState = 'runup';
  runupElapsed = 0;
  playCharacter(kicker, 'penalty', { loop: false, speed: calibration.animationSpeed, fade: 0.08 });
}

function launchBall() {
  const { power, curve, target, direction } = pendingShot;
  const distance = Math.hypot(target.x - ballStart.x, target.z - ballStart.z);
  const horizontalSpeed = 18 + power * 15;
  const flightTime = Math.max(0.35, distance / horizontalSpeed);
  const verticalSpeed = THREE.MathUtils.clamp(
    (target.y - ballRadius + 0.5 * GRAVITY * flightTime * flightTime) / flightTime,
    2,
    16
  );
  ballVelocity.set(direction.x * horizontalSpeed, verticalSpeed, direction.z * horizontalSpeed);
  shotSide.set(-direction.z, 0, direction.x);
  curveForce = curve * (6 + power * 5);
  shotState = 'flight';
  shotElapsed = 0;
  attempts += 1;
  attemptsEl.textContent = attempts;
}

function updateKicker(dt) {
  if (shotState === 'runup') {
    runupElapsed += dt;
    const progress = Math.min(1, runupElapsed / calibration.contactTime);
    const eased = progress * progress * (3 - 2 * progress);
    kicker.position.lerpVectors(pendingShot.start, pendingShot.end, eased);
    kicker.rotation.y = Math.atan2(-pendingShot.direction.x, -pendingShot.direction.z);
    if (progress >= 1) launchBall();
  }
  updateCharacter(kicker, dt);
}

function reflectVelocity(normal, bounce = 0.7) {
  const impact = ballVelocity.dot(normal);
  if (impact < 0) ballVelocity.addScaledVector(normal, -(1 + bounce) * impact);
}

function collideCylinder(x, z, baseY, height, radius, bounce = 0.68) {
  if (ball.position.y + ballRadius < baseY || ball.position.y - ballRadius > baseY + height) return false;
  let dx = ball.position.x - x;
  let dz = ball.position.z - z;
  const minimum = radius + ballRadius;
  const distanceSquared = dx * dx + dz * dz;
  if (distanceSquared >= minimum * minimum) return false;
  if (distanceSquared < 0.0001) { dx = 0; dz = 1; }
  const distance = Math.hypot(dx, dz);
  const normal = new THREE.Vector3(dx / distance, 0, dz / distance);
  ball.position.x = x + normal.x * minimum;
  ball.position.z = z + normal.z * minimum;
  reflectVelocity(normal, bounce);
  return true;
}

function collideBox(x, y, z, half = 0.8) {
  const closest = new THREE.Vector3(
    THREE.MathUtils.clamp(ball.position.x, x - half, x + half),
    THREE.MathUtils.clamp(ball.position.y, y - half, y + half),
    THREE.MathUtils.clamp(ball.position.z, z - half, z + half)
  );
  const delta = ball.position.clone().sub(closest);
  if (delta.lengthSq() >= ballRadius * ballRadius) return false;

  let normal;
  let penetration;
  if (delta.lengthSq() > 0.000001) {
    const distance = delta.length();
    normal = delta.divideScalar(distance);
    penetration = ballRadius - distance;
  } else {
    const offsets = [
      { d: half - Math.abs(ball.position.x - x), n: new THREE.Vector3(Math.sign(ball.position.x - x) || 1, 0, 0) },
      { d: half - Math.abs(ball.position.y - y), n: new THREE.Vector3(0, Math.sign(ball.position.y - y) || 1, 0) },
      { d: half - Math.abs(ball.position.z - z), n: new THREE.Vector3(0, 0, Math.sign(ball.position.z - z) || 1) }
    ].sort((a, b) => a.d - b.d);
    normal = offsets[0].n;
    penetration = offsets[0].d + ballRadius;
  }
  ball.position.addScaledVector(normal, penetration);
  reflectVelocity(normal, 0.58);
  return true;
}

function collideGoalFrame() {
  for (const x of [-GOAL_WIDTH / 2, GOAL_WIDTH / 2]) collideCylinder(x, GOAL_LINE, 0, GOAL_HEIGHT, GOAL_FRAME_RADIUS, 0.78);
  if (Math.abs(ball.position.x) <= GOAL_WIDTH / 2 + ballRadius) {
    const dy = ball.position.y - GOAL_HEIGHT;
    const dz = ball.position.z - GOAL_LINE;
    const minimum = ballRadius + GOAL_FRAME_RADIUS;
    if (dy * dy + dz * dz < minimum * minimum) {
      const distance = Math.hypot(dy, dz) || 1;
      const normal = new THREE.Vector3(0, dy / distance, dz / distance);
      ball.position.y = GOAL_HEIGHT + normal.y * minimum;
      ball.position.z = GOAL_LINE + normal.z * minimum;
      reflectVelocity(normal, 0.78);
    }
  }
}

function collideObstacles(previousPosition) {
  for (const object of objects) {
    const { x, y, z } = object.mesh.position;
    if (object.type === 'wall') {
      collideCylinder(x, z, y, 1.85 * calibration.characterScale, 0.36 * calibration.characterScale);
    } else if (object.type === 'cone') {
      collideCylinder(x, z, y, 0.95, 0.42, 0.5);
    } else if (object.type === 'crate') {
      collideBox(x, y + 0.8, z);
    } else if (object.type === 'target' && !object.hit && ballVelocity.z < 0) {
      const crossed = previousPosition.z >= z && ball.position.z < z;
      if (!crossed) continue;
      const ratio = (previousPosition.z - z) / Math.max(0.0001, previousPosition.z - ball.position.z);
      const hitX = THREE.MathUtils.lerp(previousPosition.x, ball.position.x, ratio);
      const hitY = THREE.MathUtils.lerp(previousPosition.y, ball.position.y, ratio);
      if (Math.hypot(hitX - x, hitY - (y + 1.65)) < 0.38) {
        object.hit = true;
        shotBonus += 250;
        currentScore = shotBonus;
        scoreEl.textContent = currentScore;
        object.mesh.userData.targetMaterial.color.setHex(0xfff06a);
        object.mesh.userData.targetMaterial.emissive.setHex(0x9d6f00);
        showToast('TARGET +250', 0.8);
      }
    }
  }
}

function updateKeeper(dt) {
  keeper.visible = keeperEnabled;
  if (!keeperEnabled) return;
  let targetX = 0;
  if (shotState === 'flight' && shotElapsed > 0.17) {
    targetX = THREE.MathUtils.clamp(ball.position.x, -GOAL_WIDTH / 2 + 0.65, GOAL_WIDTH / 2 - 0.65);
    if (!keeper.userData.acted) {
      playCharacter(keeper, targetX < keeper.position.x ? 'diveLeft' : 'diveRight', { loop: false, speed: 1.45, fade: 0.08 });
      keeper.userData.acted = true;
    }
  }
  keeper.position.x = THREE.MathUtils.damp(keeper.position.x, targetX, 4.2, dt);
  keeper.rotation.z = THREE.MathUtils.damp(keeper.rotation.z, -(targetX - keeper.position.x) * 0.025, 7, dt);
  updateCharacter(keeper, dt);

  if (shotState === 'flight' && !roundLocked) {
    const saved = collideCylinder(keeper.position.x, keeper.position.z, 0, 1.9 * calibration.characterScale, 0.45 * calibration.characterScale, 0.82);
    if (saved && ballVelocity.z > 0) showMessage('SAVED!', false, 0.5);
  }
}

function finishAttempt(goal) {
  if (roundLocked) return;
  roundLocked = true;
  shotState = 'done';
  if (goal && keeperEnabled) playCharacter(keeper, 'keeperMiss', { loop: false, speed: 1.25, fade: 0.08 });
  currentScore = (goal ? 1000 : 0) + shotBonus;
  if (goal) goals += 1;
  const previousBest = bestScore;
  bestScore = Math.max(bestScore, currentScore);
  updateStats();
  if (!challengeTarget) saveLocalSetup();

  if (goal && challengeTarget && currentScore > challengeTarget) showMessage('CHALLENGE BEATEN!', true, 1.3);
  else if (goal) showMessage(currentScore > previousBest ? 'NEW BEST!' : 'GOAL!', true, 1.1);
  else if (shotBonus) showMessage(`${shotBonus} POINTS`, false, 0.9);
  else showMessage('MISS', false, 0.8);
  resetTimer = setTimeout(resetShot, 1450);
}

function physicsStep(dt) {
  const previousPosition = ball.position.clone();
  ballVelocity.y -= GRAVITY * dt;
  ballVelocity.addScaledVector(shotSide, curveForce * dt);
  curveForce *= Math.exp(-dt * 0.45);
  ball.position.addScaledVector(ballVelocity, dt);

  if (ball.position.y < ballRadius) {
    ball.position.y = ballRadius;
    if (ballVelocity.y < -1.4) ballVelocity.y *= -0.34;
    else ballVelocity.y = 0;
    const drag = Math.exp(-dt * 1.45);
    ballVelocity.x *= drag;
    ballVelocity.z *= drag;
  }

  const side = FIELD_WIDTH / 2 - ballRadius;
  if (Math.abs(ball.position.x) > side) {
    ball.position.x = Math.sign(ball.position.x) * side;
    ballVelocity.x *= -0.65;
  }
  if (ball.position.z > FIELD_LENGTH / 2 - ballRadius) {
    ball.position.z = FIELD_LENGTH / 2 - ballRadius;
    ballVelocity.z *= -0.65;
  }

  collideObstacles(previousPosition);
  collideGoalFrame();

  const insideGoal = Math.abs(ball.position.x) < GOAL_WIDTH / 2 - ballRadius;
  if (!insideGoal && ball.position.z < GOAL_LINE + ballRadius) {
    ball.position.z = GOAL_LINE + ballRadius;
    ballVelocity.z = Math.abs(ballVelocity.z) * 0.68;
  }
  if (!roundLocked && insideGoal && previousPosition.z >= GOAL_LINE && ball.position.z < GOAL_LINE && ball.position.y < GOAL_HEIGHT) {
    finishAttempt(true);
  }
  if (ball.position.z < GOAL_LINE - 2.7) {
    ball.position.z = GOAL_LINE - 2.7;
    ballVelocity.z = Math.abs(ballVelocity.z) * 0.18;
  }
}

function updateBall(dt) {
  if (shotState !== 'flight') return;
  shotElapsed += dt;
  // Fixed substeps keep fast shots from tunneling through thin props; use a physics engine if dynamic stacks are added.
  const steps = Math.ceil(dt / (1 / 120));
  for (let index = 0; index < steps && !roundLocked; index += 1) physicsStep(dt / steps);

  ball.rotation.x -= ballVelocity.z * dt / ballRadius;
  ball.rotation.z += ballVelocity.x * dt / ballRadius;
  if (!roundLocked && (shotElapsed > 6 || (shotElapsed > 1.4 && ball.position.y === ballRadius && Math.hypot(ballVelocity.x, ballVelocity.z) < 0.45))) {
    finishAttempt(false);
  }
}

function updateWallAnimation(dt) {
  for (const object of objects) {
    if (object.type !== 'wall') continue;
    const character = object.mesh.children[0];
    if (shotState === 'flight' && !character.userData.acted) {
      playCharacter(character, 'header', { loop: false, speed: 1.7, fade: 0.06 });
      character.userData.acted = true;
    }
    updateCharacter(character, dt);
  }
}

function updateAim() {
  raycaster.setFromCamera(mouse, camera);
  if (!raycaster.ray.intersectPlane(goalPlane, aimTarget)) return;
  aimTarget.x = THREE.MathUtils.clamp(aimTarget.x, -GOAL_WIDTH / 2 - 2.2, GOAL_WIDTH / 2 + 2.2);
  aimTarget.y = THREE.MathUtils.clamp(aimTarget.y, 0.35, GOAL_HEIGHT + 2.1);
  aimTarget.z = GOAL_LINE + 0.08;
  aimMarker.position.copy(aimTarget);
}

function updateCamera(dt) {
  const desired = mode === 'edit'
    ? new THREE.Vector3(0, 32, 9)
    : new THREE.Vector3(ballStart.x * 0.55, 6.3, ballStart.z + 10.2);
  camera.position.lerp(desired, 1 - Math.exp(-dt * 4.5));
  if (mode === 'edit') camera.lookAt(0, 0, -10);
  else camera.lookAt(ballStart.x * 0.35, 1.55, ballStart.z - 9);
}

function setMode(nextMode) {
  if (nextMode !== 'edit' && nextMode !== 'play') return;
  if (nextMode === 'edit' && challengeTarget) {
    challengeTarget = 0;
    challengeEl.hidden = true;
    history.replaceState(null, '', location.pathname + location.search);
    showToast('Challenge remixed - your copy is now editable');
  }
  mode = nextMode;
  gameEl.dataset.mode = mode;
  document.querySelectorAll('[data-mode-button]').forEach(button => button.classList.toggle('active', button.dataset.modeButton === mode));
  selectObject(null);
  setTool('select');
  aimMarker.visible = mode === 'play';
  ballSpot.visible = mode === 'edit';
  resetShot();
  renderer.domElement.style.cursor = mode === 'edit' ? 'default' : 'crosshair';
  if (mode === 'play') showMessage('READY', true, 0.55);
}

function setMouseFromEvent(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  mouse.x = (event.clientX - rect.left) / rect.width * 2 - 1;
  mouse.y = -(event.clientY - rect.top) / rect.height * 2 + 1;
}

function groundPointFromEvent(event) {
  setMouseFromEvent(event);
  raycaster.setFromCamera(mouse, camera);
  return raycaster.ray.intersectPlane(groundPlane, new THREE.Vector3());
}

function pickObject(event) {
  setMouseFromEvent(event);
  raycaster.setFromCamera(mouse, camera);
  const hits = raycaster.intersectObjects(objects.map(object => object.mesh), true);
  if (!hits.length) return null;
  let node = hits[0].object;
  while (node && node.userData.objectId == null) node = node.parent;
  return objects.find(object => object.id === node?.userData.objectId) ?? null;
}

renderer.domElement.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  if (mode === 'play') {
    setMouseFromEvent(event);
    updateAim();
    startCharge();
    renderer.domElement.setPointerCapture(event.pointerId);
    return;
  }

  const point = groundPointFromEvent(event);
  if (!point) return;
  if (tool === 'select') {
    const object = pickObject(event);
    selectObject(object?.id ?? null);
    dragging = Boolean(object);
    if (dragging) renderer.domElement.setPointerCapture(event.pointerId);
  } else if (tool === 'ball') {
    ballStart.set(
      THREE.MathUtils.clamp(point.x, -FIELD_WIDTH / 2 + 1, FIELD_WIDTH / 2 - 1),
      ballRadius,
      THREE.MathUtils.clamp(point.z, GOAL_LINE + 5, FIELD_LENGTH / 2 - 3)
    );
    resetShot();
    saveLocalSetup();
  } else if (objects.length < MAX_OBJECTS) {
    createObstacle(tool, point.x, point.z);
    saveLocalSetup();
  } else {
    showToast(`Maximum ${MAX_OBJECTS} objects`);
  }
});

renderer.domElement.addEventListener('pointermove', event => {
  setMouseFromEvent(event);
  if (mode === 'play') {
    updateAim();
    return;
  }
  if (!dragging || selectedId == null) return;
  const point = groundPointFromEvent(event);
  const selected = objects.find(object => object.id === selectedId);
  if (!point || !selected) return;
  selected.mesh.position.x = THREE.MathUtils.clamp(point.x, -FIELD_WIDTH / 2 + 1, FIELD_WIDTH / 2 - 1);
  selected.mesh.position.z = THREE.MathUtils.clamp(point.z, GOAL_LINE + 2, FIELD_LENGTH / 2 - 2);
  selectionRing.position.x = selected.mesh.position.x;
  selectionRing.position.z = selected.mesh.position.z;
});

renderer.domElement.addEventListener('pointerup', event => {
  if (mode === 'play') releaseCharge();
  if (dragging) saveLocalSetup();
  dragging = false;
  if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId);
});
renderer.domElement.addEventListener('pointercancel', () => { dragging = false; releaseCharge(); });

addEventListener('keydown', event => {
  keys.add(event.code);
  if (event.code === 'Space') {
    event.preventDefault();
    if (!event.repeat) startCharge();
  }
  if (event.code === 'KeyR' && mode === 'play') resetShot();
  if ((event.code === 'Delete' || event.code === 'Backspace') && mode === 'edit' && selectedId != null) {
    event.preventDefault();
    removeObject(selectedId);
  }
});
addEventListener('keyup', event => {
  keys.delete(event.code);
  if (event.code === 'Space') releaseCharge();
});
addEventListener('blur', () => { keys.clear(); releaseCharge(); });

shootButton.addEventListener('pointerdown', event => {
  event.preventDefault();
  startCharge();
  shootButton.setPointerCapture(event.pointerId);
});
shootButton.addEventListener('pointerup', event => {
  releaseCharge();
  if (shootButton.hasPointerCapture(event.pointerId)) shootButton.releasePointerCapture(event.pointerId);
});
shootButton.addEventListener('pointercancel', releaseCharge);

document.querySelectorAll('[data-mode-button]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.modeButton)));
document.querySelectorAll('[data-tool]').forEach(button => button.addEventListener('click', () => setTool(button.dataset.tool)));
document.querySelector('#delete-selected').addEventListener('click', () => removeObject(selectedId));
document.querySelector('#clear-setup').addEventListener('click', () => { clearObjects(); showToast('Pitch cleared'); });
document.querySelector('#sample-setup').addEventListener('click', () => { loadSample(); showToast('Sample setup loaded'); });
keeperToggle.addEventListener('change', () => {
  keeperEnabled = keeperToggle.checked;
  keeper.visible = keeperEnabled;
  saveLocalSetup();
});

document.querySelector('#share').addEventListener('click', async () => {
  // ponytail: URL sharing is capped at 24 simple objects; move setups to backend IDs if richer scenes outgrow browser URL limits.
  const encoded = encodeSetup(snapshot());
  const url = new URL(location.href);
  url.hash = `challenge=${encoded}`;
  if (url.href.length > 7000) {
    showToast('This setup is too large to share');
    return;
  }
  try {
    await navigator.clipboard.writeText(url.href);
    shareStatusEl.textContent = bestScore ? `Challenge copied · Beat ${bestScore}` : 'Setup copied · Set a score anytime';
    showToast('Challenge link copied!');
  } catch {
    prompt('Copy your challenge link:', url.href);
  }
});

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.033);

  if (mode === 'play') {
    if (keys.has('KeyA')) curveInput.value = String(Math.max(-1, Number(curveInput.value) - dt * 0.9));
    if (keys.has('KeyD')) curveInput.value = String(Math.min(1, Number(curveInput.value) + dt * 0.9));
    if (charging) shotCharge = Math.min(1, shotCharge + dt * 0.72);
    powerFill.style.width = `${shotCharge * 100}%`;
    updateAim();
    updateKicker(dt);
    updateWallAnimation(dt);
    updateKeeper(dt);
    updateBall(dt);
  } else {
    updateCharacter(kicker, dt);
    updateWallAnimation(dt);
    updateCharacter(keeper, dt);
  }

  ballShadow.position.x = ball.position.x;
  ballShadow.position.z = ball.position.z;
  ballShadow.material.opacity = THREE.MathUtils.clamp(0.35 - (ball.position.y - ballRadius) * 0.055, 0.07, 0.35);
  updateCamera(dt);

  if (messageTimer > 0 && (messageTimer -= dt) <= 0) messageEl.className = '';
  if (toastTimer > 0 && (toastTimer -= dt) <= 0) toastEl.className = '';
  renderer.render(scene, camera);
}

loadInitialSetup();
updateObjectCount();
updateStats();
aimMarker.visible = mode === 'play';
ballSpot.visible = mode === 'edit';
animate();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
});

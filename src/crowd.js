import * as THREE from 'three';
import { ROOF_GLSL, roofUniforms } from './roofshade.js';

// Billboard crowd: one camera-facing card per fan, all in a single instanced draw call.
// Poses live in a small atlas drawn in code; each fan's colours, height, timing, and
// reactions are resolved in the vertex/fragment shaders, so there is no per-fan CPU work.
const FILL = 0.98; // packed: gaps showing grey concrete read as fake
const CARD_W = 0.64; // metres
const CARD_H = 1.28;
const POSES = 4; // 0 seated, 1 clapping, 2 arms up, 3 hands on head
const REACTION = { none: 0, goal: 1, ooh: 2, groan: 3 };

// Masks: red = shirt, green = skin, blue = hair. The shader swaps in each fan's colours.
function poseAtlas() {
  const cell = 128;
  const canvas = document.createElement('canvas');
  canvas.width = cell * POSES;
  canvas.height = cell * 2;
  const ctx = canvas.getContext('2d');
  const px = 200; // pixels per metre (card is 0.64 × 1.28 m)
  const SHIRT = '#ff0000', SKIN = '#00ff00', HAIR = '#0000ff';

  for (let pose = 0; pose < POSES; pose++) {
    // Card-space metres: x from the centre, y up from the card's bottom edge.
    const X = x => pose * cell + cell / 2 + x * px;
    const Y = y => cell * 2 - y * px;
    const limb = (color, width, points) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width * px;
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
      ctx.stroke();
    };
    const dot = (color, x, y, r) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(X(x), Y(y), r * px, 0, Math.PI * 2);
      ctx.fill();
    };

    // Arms go first so the torso overlaps the shoulders.
    const arms = [
      [[[-0.19, 0.55], [-0.24, 0.3], [-0.2, 0.12]], [[0.19, 0.55], [0.24, 0.3], [0.2, 0.12]]],     // seated
      [[[-0.19, 0.55], [-0.2, 0.36], [-0.03, 0.42]], [[0.19, 0.55], [0.2, 0.36], [0.03, 0.42]]],   // clapping
      [[[-0.18, 0.57], [-0.27, 0.86], [-0.28, 1.12]], [[0.18, 0.57], [0.27, 0.86], [0.28, 1.12]]], // arms up
      [[[-0.18, 0.57], [-0.26, 0.8], [-0.1, 0.9]], [[0.18, 0.57], [0.26, 0.8], [0.1, 0.9]]]         // hands on head
    ][pose];
    for (const arm of arms) {
      limb(SHIRT, 0.1, arm.slice(0, 2));
      limb(SKIN, 0.075, arm.slice(1));
      dot(SKIN, ...arm[2], 0.05);
    }

    // Torso with rounded shoulders.
    ctx.fillStyle = SHIRT;
    ctx.beginPath();
    ctx.roundRect(X(-0.2), Y(0.62), 0.4 * px, 0.62 * px, [0.09 * px, 0.09 * px, 0, 0]);
    ctx.fill();

    limb(SKIN, 0.09, [[0, 0.6], [0, 0.68]]); // neck
    dot(SKIN, 0, 0.78, 0.105);              // head
    ctx.fillStyle = HAIR;                  // hair cap
    ctx.beginPath();
    ctx.arc(X(0), Y(0.795), 0.108 * px, Math.PI, 0);
    ctx.fill();

    // Hands resting on the head are drawn over the hair.
    if (pose === 3) {
      dot(SKIN, -0.1, 0.9, 0.05);
      dot(SKIN, 0.1, 0.9, 0.05);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace; // mask data, not colour
  texture.anisotropy = 4;
  return texture;
}

const vertexShader = /* glsl */ `
  attribute vec3 aOffset;
  attribute vec3 aShirt;
  attribute vec3 aSkin;
  attribute vec3 aHair;
  attribute vec4 aRand;   // x phase, y height/tempo, z reaction delay, w excitability
  attribute float aDist;  // distance from the goal, so reactions ripple outward

  uniform float uTime;
  uniform float uEventTime;
  uniform float uEventType;
  uniform float uAnticipation;

  varying vec2 vUv;
  varying vec3 vShirt;
  varying vec3 vSkin;
  varying vec3 vHair;
  varying float vShade;
  varying vec3 vRoofTint;
  varying vec2 vLocal;   // 0–1 across/up this fan's card
  varying float vSunSide; // which side of the card faces the sun (-1..1)
  varying float vHaze;
  varying float vFold;
  ${ROOF_GLSL}

  void main() {
    float phase = aRand.x * 6.2831853;
    float pose = 0.0;
    float lift = 0.0; // standing up
    float jump = 0.0;
    float bob = sin(uTime * (1.2 + aRand.y) + phase) * 0.012;

    // A few fans clap now and then even when nothing is happening.
    if (sin(uTime * 0.23 + phase * 3.0) > 0.88) {
      pose = 1.0;
      jump = abs(sin(uTime * 9.0 + phase)) * 0.02;
    }

    // Run-up: the eager ones get off their seats.
    lift = uAnticipation * step(0.45, aRand.w) * 0.42;

    float t = uEventTime - (aDist * 0.012 + aRand.z * 0.35);
    if (uEventType > 0.5 && t > 0.0) {
      if (uEventType < 1.5) {
        // Goal: everyone up, arms raised and jumping, then clapping as it settles.
        float env = 1.0 - smoothstep(4.5, 6.5, t);
        if (aRand.w > 0.06 && env > 0.001) {
          lift = max(lift, 0.45 * env);
          pose = t < 3.2 ? 2.0 : 1.0;
          jump = abs(sin(t * 6.5 + phase)) * (t < 3.2 ? 0.22 : 0.05) * env;
        }
      } else if (uEventType < 2.5) {
        // Save, post, or near miss: hands on heads.
        float env = 1.0 - smoothstep(1.8, 2.6, t);
        if (aRand.w > 0.25 && env > 0.001) {
          pose = 3.0;
          lift = max(lift, 0.4 * env);
        }
      } else {
        // Clear miss: a smaller groan.
        float env = 1.0 - smoothstep(1.2, 2.0, t);
        if (aRand.w > 0.6 && env > 0.001) pose = 3.0;
      }
    }

    // Bigger, varied figures that overlap their neighbours, nudged off the perfect seat grid.
    float size = 0.95 + aRand.y * 0.25;
    vec3 jitter = vec3((fract(aRand.x * 17.3) - 0.5) * 0.16, 0.0, (fract(aRand.z * 11.7) - 0.5) * 0.12);
    vec4 center = modelMatrix * vec4(aOffset + jitter + vec3(0.0, lift + jump + bob, 0.0), 1.0);
    float scale = length(modelMatrix[0].xyz);

    // Cylindrical billboard: turn to face the camera around the vertical axis only.
    vec3 toCamera = cameraPosition - center.xyz;
    toCamera.y = 0.0;
    vec3 right = normalize(vec3(toCamera.z, 0.0, -toCamera.x));
    vec3 world = center.xyz
      + right * position.x * ${CARD_W.toFixed(2)} * scale * size
      + vec3(0.0, position.y * ${CARD_H.toFixed(2)} * scale * size, 0.0);

    vUv = vec2((pose + uv.x) / ${POSES.toFixed(1)}, uv.y);
    vShirt = aShirt;
    vSkin = aSkin;
    vHair = aHair;
    vShade = 0.8 + aRand.w * 0.3;
    vRoofTint = roofShade(center.xyz + vec3(0.0, 0.9, 0.0)); // sampled at head height
    vLocal = uv;
    vSunSide = dot(right, normalize(vec3(uSunDir.x, 0.0, uSunDir.z)));
    // Far stands fade into the stadium haze.
    vHaze = smoothstep(40.0, 140.0, distance(center.xyz, cameraPosition)) * 0.22;
    vFold = aRand.x * 6.2831853;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform float uBrightness;
  varying vec2 vUv;
  varying vec3 vShirt;
  varying vec3 vSkin;
  varying vec3 vHair;
  varying float vShade;
  varying vec3 vRoofTint;
  varying vec2 vLocal;
  varying float vSunSide;
  varying float vHaze;
  varying float vFold;

  void main() {
    vec4 mask = texture2D(uAtlas, vUv);
    if (mask.a < 0.08) discard;
    float total = max(mask.r + mask.g + mask.b, 0.001);
    vec3 color = (vShirt * mask.r + vSkin * mask.g + vHair * mask.b) / total;

    // Lit from above: the lower body sits in the shadow of the row in front.
    float light = mix(0.62, 1.0, smoothstep(0.12, 0.6, vLocal.y));
    light *= 0.9 + 0.12 * smoothstep(0.55, 0.85, vLocal.y); // shoulders and heads catch the sky
    // The side facing the sun is a little brighter than the other.
    light *= 1.0 + 0.18 * vSunSide * (vLocal.x - 0.5) * 2.0;
    // Creases in clothing, so a shirt isn't one flat colour.
    light *= 0.9 + 0.1 * sin(vLocal.y * 55.0 + vLocal.x * 17.0 + vFold);

    color *= light * vShade * uBrightness * vRoofTint;
    color = mix(vec3(dot(color, vec3(0.299, 0.587, 0.114))), color, 0.88); // slightly muted, like a real crowd
    // Haze toward the bright sky colour (as the stadium fog does), not a murky grey.
    color = mix(color, vec3(0.45, 0.52, 0.6) * vRoofTint, vHaze);
    // Soft outlines: with multisampling, alpha becomes partial coverage at the edges.
    gl_FragColor = vec4(color, smoothstep(0.08, 0.6, mask.a));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const pick = list => list[Math.floor(Math.random() * list.length)];
const SKIN = [0x8d5524, 0xc68642, 0xe0ac69, 0xf1c27d, 0xffdbac, 0x5c3a21, 0xa36b43, 0x3b2417].map(c => new THREE.Color(c));
const HAIR = [0x111111, 0x1c1410, 0x3b2a1e, 0x5a3b22, 0x8a6a3c, 0xb99a62, 0x6e6e6e, 0xc0c0c0].map(c => new THREE.Color(c));
// Muted, real-world clothing colours: shirt reds are deep and dusty, "white" is off-white,
// and most casual wear is dark (jackets, hoodies, jeans).
const CAPS = [0x8a1c26, 0xb9b5ab, 0x1a2233, 0x1a1a1a].map(c => new THREE.Color(c));
const CASUAL = [0x1b2230, 0x1c1c1e, 0x2a2d33, 0x3d4148, 0x5c6068, 0xa7a39a, 0x2c3f66, 0x33503b, 0x8f7a3a, 0x5a2328, 0x3a3550, 0x6b5a48].map(c => new THREE.Color(c));
const HOME = [0x8e1b26, 0x8e1b26, 0x7a1822, 0x9c2530, 0xb6b2a8].map(c => new THREE.Color(c));

/**
 * @param seats  seat list from the stadium: { x, y, z, lower } in bowl-local metres
 * @param goal   goal-line centre in the same space, for the reaction ripple and the home end
 */
export function createCrowd(seats, goal) {
  const fans = seats.filter(() => Math.random() < FILL);
  const count = fans.length;
  const offset = new Float32Array(count * 3);
  const shirt = new Float32Array(count * 3);
  const skin = new Float32Array(count * 3);
  const hair = new Float32Array(count * 3);
  const rand = new Float32Array(count * 4);
  const dist = new Float32Array(count);

  fans.forEach((seat, i) => {
    // Card sits on the seat pan; the torso starts just below it so rows in front hide the cut.
    offset.set([seat.x, seat.y + 0.3, seat.z], i * 3);
    const homeEnd = seat.z < goal.z + 8; // end stand (and its corners) behind the goal being attacked
    const color = homeEnd
      ? pick(Math.random() < 0.85 ? HOME : CASUAL)
      : pick(Math.random() < 0.3 ? HOME : CASUAL);
    // Upper tier sits deeper under the roof; every shirt is a slightly different shade/fade.
    const shade = (seat.lower ? 1 : 0.9) * (0.88 + Math.random() * 0.24);
    shirt.set([color.r * shade, color.g * shade, color.b * shade], i * 3);
    const s = pick(SKIN);
    skin.set([s.r * shade, s.g * shade, s.b * shade], i * 3);
    const h = Math.random() < 0.12 ? pick(CAPS) : pick(HAIR);
    hair.set([h.r * shade, h.g * shade, h.b * shade], i * 3);
    rand.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4);
    dist[i] = Math.hypot(seat.x - goal.x, seat.z - goal.z);
  });

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offset, 3));
  geometry.setAttribute('aShirt', new THREE.InstancedBufferAttribute(shirt, 3));
  geometry.setAttribute('aSkin', new THREE.InstancedBufferAttribute(skin, 3));
  geometry.setAttribute('aHair', new THREE.InstancedBufferAttribute(hair, 3));
  geometry.setAttribute('aRand', new THREE.InstancedBufferAttribute(rand, 4));
  geometry.setAttribute('aDist', new THREE.InstancedBufferAttribute(dist, 1));
  geometry.instanceCount = count;

  const uniforms = {
    uAtlas: { value: poseAtlas() },
    uTime: { value: 0 },
    uEventTime: { value: 0 },
    uEventType: { value: REACTION.none },
    uAnticipation: { value: 0 },
    uBrightness: { value: 1.1 }, // sunlit fans read bright; the roof tint supplies the shade contrast
    ...roofUniforms
  };
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader });
  material.alphaToCoverage = true; // soft cut-out edges without sorting 30k transparent cards
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // the base quad's bounds don't describe the whole crowd

  let anticipationTarget = 0;

  return {
    mesh,
    count,
    update(dt) {
      uniforms.uTime.value += dt;
      uniforms.uEventTime.value += dt;
      uniforms.uAnticipation.value = THREE.MathUtils.damp(uniforms.uAnticipation.value, anticipationTarget, 3, dt);
    },
    anticipate(on) {
      anticipationTarget = on ? 1 : 0;
    },
    react(type) {
      uniforms.uEventType.value = REACTION[type] ?? REACTION.none;
      uniforms.uEventTime.value = 0;
      anticipationTarget = 0;
    },
    calm() {
      anticipationTarget = 0;
    }
  };
}

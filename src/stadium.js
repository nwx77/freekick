import * as THREE from 'three';
import { createCrowd } from './crowd.js';
import { roofUniforms, shadeMaterial } from './roofshade.js';

// Roof shadow on every lit surface except LED screens, which make their own light.
function shadeTree(object) {
  object.traverse(child => {
    if (!child.isMesh) return;
    for (const material of [].concat(child.material)) {
      if (material.isMeshStandardMaterial && !material.emissiveMap) shadeMaterial(material);
    }
  });
}

// Everything here is in real metres (FIFA/IFAB sizes). The pitch group is scaled so its
// markings stay proportional to the calibrated goal width; the goal itself is built from
// the exact calibration numbers, so what you see is what the physics collides with.
const REAL_GOAL_WIDTH = 7.32;
const HALF_WIDTH = 34;   // 68 m wide
const LENGTH = 105;
const LINE_WIDTH = 0.16;

// Seating bowl: a rounded rectangle around the pitch, offset outward per row.
const BOWL = { halfX: 43, halfZ: 63.5, radius: 14 };
const LOWER = { start: 0, base: 1.3, rows: 20, depth: 0.8, riser: 0.4 };
const UPPER = { start: 17.2, base: 13, rows: 22, depth: 0.85, riser: 0.55 };
const SHELL = 37;
const ROOF = { outer: SHELL, outerY: 31, inner: 11, innerY: 28.5 };

function canvasTexture(width, height, draw, { repeat = false, srgb = true } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d'), width, height);
  const texture = new THREE.CanvasTexture(canvas);
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

// ---------- Pitch ----------

const GRASS_TILE = 3; // metres covered by one repeat of the grass photo

// Real grass photo, tiled across the pitch, with mowing stripes and wear laid over it as a
// brightness mask. A second, rotated, larger-scale sample of the same photo is blended in to
// break up visible tiling.
function grassMaterial(anisotropy) {
  const zMin = LENGTH / 2 - BOWL.halfZ;
  const span = BOWL.halfZ * 2;
  const width = BOWL.halfX * 2;

  const photo = new THREE.TextureLoader().load('/grass-texture.jpg');
  photo.colorSpace = THREE.SRGBColorSpace;
  photo.wrapS = photo.wrapT = THREE.RepeatWrapping;
  photo.repeat.set(width / GRASS_TILE, span / GRASS_TILE);
  photo.anisotropy = anisotropy;

  // Brightness mask (not colour): light and dark mowing bands, plus soft wear patches.
  const stripes = canvasTexture(256, 2048, (ctx, w, h) => {
    // Canvas row 0 is the goal end (z = zMin) once the plane is laid flat.
    for (let row = 0; row < h; row++) {
      const z = zMin + (row / h) * span;
      const band = Math.floor(z / (LENGTH / 20));
      // Strong light/dark mowing bands (a brightness mask), like a striped televised pitch.
      ctx.fillStyle = band % 2 ? 'rgb(150,150,150)' : 'rgb(255,255,255)';
      ctx.fillRect(0, row, w, 1);
    }
    for (let i = 0; i < 1400; i++) {
      ctx.fillStyle = `rgba(${Math.random() < 0.5 ? '120,120,120' : '255,255,255'},${Math.random() * 0.06})`;
      ctx.beginPath();
      ctx.arc(Math.random() * w, Math.random() * h, 4 + Math.random() * 26, 0, Math.PI * 2);
      ctx.fill();
    }
  }, { srgb: false });
  stripes.anisotropy = anisotropy;

  const material = new THREE.MeshStandardMaterial({ map: photo, bumpMap: photo, bumpScale: 0.35, roughness: 0.95 });
  material.onBeforeCompile = shader => {
    shader.uniforms.uStripes = { value: stripes };
    shader.uniforms.uRepeat = { value: photo.repeat };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uStripes;\nuniform vec2 uRepeat;')
      .replace('#include <map_fragment>', `
        vec4 grassNear = texture2D(map, vMapUv);
        vec2 farUv = mat2(0.8, -0.6, 0.6, 0.8) * vMapUv * 0.31 + 0.17;
        vec4 grassFar = texture2D(map, farUv);
        diffuseColor *= mix(grassNear, grassFar, 0.4);
        // Deeper, richer green so the white lines stand out, like a real televised pitch.
        diffuseColor.rgb = pow(diffuseColor.rgb, vec3(1.2)) * vec3(0.72, 0.92, 0.6) * 1.35;
        // vMapUv / uRepeat recovers the plane's 0–1 UVs for the pitch-wide mask.
        diffuseColor.rgb *= texture2D(uStripes, vMapUv / uRepeat).rgb;`);
  };
  return material;
}

function arc(cx, cz, r, from, to, segments = 48) {
  return Array.from({ length: segments + 1 }, (_, i) => {
    const t = from + (to - from) * (i / segments);
    return [cx + r * Math.cos(t), cz + r * Math.sin(t)];
  });
}

function pitchMarkings() {
  const positions = [];
  const strip = (points, closed = false) => {
    const list = closed ? [...points, points[0]] : points;
    for (let i = 0; i < list.length - 1; i++) {
      const [ax, az] = list[i];
      const [bx, bz] = list[i + 1];
      const length = Math.hypot(bx - ax, bz - az) || 1;
      const dx = (bx - ax) / length;
      const dz = (bz - az) / length;
      const px = -dz * LINE_WIDTH / 2;
      const pz = dx * LINE_WIDTH / 2;
      // Extend each segment by half a line width so corners close cleanly.
      const sx = ax - dx * LINE_WIDTH / 2, sz = az - dz * LINE_WIDTH / 2;
      const ex = bx + dx * LINE_WIDTH / 2, ez = bz + dz * LINE_WIDTH / 2;
      positions.push(sx + px, 0, sz + pz, ex + px, 0, ez + pz, ex - px, 0, ez - pz);
      positions.push(sx + px, 0, sz + pz, ex - px, 0, ez - pz, sx - px, 0, sz - pz);
    }
  };
  const disc = (cx, cz, r) => {
    const ring = arc(cx, cz, r, 0, Math.PI * 2, 20);
    for (let i = 0; i < 20; i++) positions.push(cx, 0, cz, ...[ring[i][0], 0, ring[i][1]], ...[ring[i + 1][0], 0, ring[i + 1][1]]);
  };

  const W = HALF_WIDTH;
  strip([[-W, 0], [W, 0], [W, LENGTH], [-W, LENGTH]], true);
  strip([[-W, LENGTH / 2], [W, LENGTH / 2]]);
  strip(arc(0, LENGTH / 2, 9.15, 0, Math.PI * 2, 72));
  disc(0, LENGTH / 2, 0.15);

  for (const [end, dir] of [[0, 1], [LENGTH, -1]]) {
    strip([[-20.16, end], [-20.16, end + 16.5 * dir], [20.16, end + 16.5 * dir], [20.16, end]]);
    strip([[-9.16, end], [-9.16, end + 5.5 * dir], [9.16, end + 5.5 * dir], [9.16, end]]);
    disc(0, end + 11 * dir, 0.15);
    // Penalty arc: only the part outside the penalty area.
    const edge = Math.asin(5.5 / 9.15);
    strip(dir > 0
      ? arc(0, end + 11, 9.15, edge, Math.PI - edge, 32)
      : arc(0, end - 11, 9.15, Math.PI + edge, Math.PI * 2 - edge, 32));
  }
  strip(arc(-W, 0, 1, 0, Math.PI / 2, 10));
  strip(arc(W, 0, 1, Math.PI / 2, Math.PI, 10));
  strip(arc(W, LENGTH, 1, Math.PI, Math.PI * 1.5, 10));
  strip(arc(-W, LENGTH, 1, Math.PI * 1.5, Math.PI * 2, 10));

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(positions.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.25, roughness: 0.7, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
  }));
  mesh.position.y = 0.006;
  mesh.receiveShadow = true;
  return mesh;
}

function cornerFlags() {
  const group = new THREE.Group();
  const pole = new THREE.CylinderGeometry(0.02, 0.02, 1.5, 8);
  const flag = new THREE.PlaneGeometry(0.4, 0.3);
  const poleMaterial = new THREE.MeshStandardMaterial({ color: 0xf4f4f4, roughness: 0.5 });
  const flagMaterial = new THREE.MeshStandardMaterial({ color: 0xffd21f, roughness: 0.7, side: THREE.DoubleSide });
  for (const [x, z] of [[-HALF_WIDTH, 0], [HALF_WIDTH, 0], [-HALF_WIDTH, LENGTH], [HALF_WIDTH, LENGTH]]) {
    const p = new THREE.Mesh(pole, poleMaterial);
    p.position.set(x, 0.75, z);
    const f = new THREE.Mesh(flag, flagMaterial);
    f.position.set(x - Math.sign(x) * 0.2, 1.35, z);
    f.rotation.y = Math.PI / 2;
    group.add(p, f);
  }
  return group;
}

// ---------- Advertising boards ----------

// WELHAN FREEKICK advertising banner: the square logo.png on the left, the wordmark beside it,
// on a dark gradient. The logo loads async, so we draw the text first and composite the logo in
// once it's ready, flagging the texture for a GPU re-upload.
function boardTexture() {
  const w = 1024, h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  const drawText = () => {
    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, '#0b1d14');
    gradient.addColorStop(1, '#03090b');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = 'middle';
    ctx.font = '900 56px "Chakra Petch", Impact, "Arial Black", sans-serif';
    ctx.fillStyle = '#eafff0';
    ctx.fillText('WELHAN', 150, h / 2 - 2);
    ctx.fillStyle = '#7dff79';
    ctx.fillText('FREEKICK', 440, h / 2 - 2);
  };
  drawText();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;

  const logo = new Image();
  logo.onload = () => {
    const size = 104; // square logo fitted to the banner height
    ctx.drawImage(logo, 24, (h - size) / 2, size, size);
    texture.needsUpdate = true;
  };
  logo.src = '/images/logo.png';
  return texture;
}

function adBoards(anisotropy) {
  const group = new THREE.Group();
  const texture = boardTexture();
  texture.anisotropy = anisotropy;
  const back = new THREE.MeshStandardMaterial({ color: 0x15181b, roughness: 0.8 });
  const place = (length, x, z, yaw) => {
    const face = texture.clone();
    face.repeat.x = length / 7.2;
    face.needsUpdate = true;
    const front = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: face, emissiveIntensity: 1.15, roughness: 0.35 });
    const board = new THREE.Mesh(new THREE.BoxGeometry(length, 0.9, 0.12), [back, back, back, back, front, back]);
    board.position.set(x, 0.47, z);
    board.rotation.set(-0.12, yaw, 0, 'YXZ'); // lean back slightly, like real LED boards
    group.add(board);
    group.userData.boards.push(board);
  };
  group.userData.boards = [];
  place(99, -38, LENGTH / 2, Math.PI / 2);
  place(99, 38, LENGTH / 2, -Math.PI / 2);
  place(64, 0, -5, 0);
  place(64, 0, LENGTH + 5, Math.PI);
  return group;
}

// ---------- Seating bowl ----------

// Base loop at offset 0. Offsetting a rounded rectangle along its normals stays exact,
// so every row is just `point + normal * offset`.
function bowlLoop(segments = 20) {
  const { halfX, halfZ, radius } = BOWL;
  const cx = halfX - radius;
  const cz = halfZ - radius;
  const points = [];
  for (const [x, z, start] of [[cx, cz, 0], [-cx, cz, Math.PI / 2], [-cx, -cz, Math.PI], [cx, -cz, Math.PI * 1.5]]) {
    for (let i = 0; i <= segments; i++) {
      const t = start + (i / segments) * Math.PI / 2;
      points.push({ x: x + radius * Math.cos(t), z: z + radius * Math.sin(t), nx: Math.cos(t), nz: Math.sin(t) });
    }
  }
  points.push({ ...points[0] });
  return points;
}

function createStripBuilder() {
  const positions = [];
  const uvs = [];
  const indices = [];
  return {
    // A band running all the way round the bowl between (offset1, y1) and (offset2, y2).
    add(loop, d1, y1, d2, y2, uvScale = 0) {
      const first = positions.length / 3;
      let travelled = 0;
      loop.forEach((p, i) => {
        if (i > 0) travelled += Math.hypot(p.x - loop[i - 1].x, p.z - loop[i - 1].z);
        positions.push(p.x + p.nx * d1, y1, p.z + p.nz * d1, p.x + p.nx * d2, y2, p.z + p.nz * d2);
        uvs.push(travelled * uvScale, 0, travelled * uvScale, 1);
        if (i > 0) {
          const a = first + (i - 1) * 2;
          indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      });
    },
    build() {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      return geometry;
    }
  };
}

// Low-poly seat: a pan and a backrest (4 triangles), drawn once for every seat via instancing.
function seatGeometry() {
  const pan = [-0.22, 0.44, -0.2, 0.22, 0.44, -0.2, 0.22, 0.44, 0.18, -0.22, 0.44, -0.2, 0.22, 0.44, 0.18, -0.22, 0.44, 0.18];
  const rest = [-0.22, 0.44, -0.2, -0.22, 0.9, -0.28, 0.22, 0.9, -0.28, -0.22, 0.44, -0.2, 0.22, 0.9, -0.28, 0.22, 0.44, -0.2];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([...pan, ...rest], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([
    ...Array(6).fill([0, 1, 0]).flat(),
    ...Array(6).fill([0, 0.17, 0.985]).flat()
  ], 3));
  return geometry;
}

function seatsAlongRow(loop, offset, y, spacing, out) {
  const row = loop.map(p => ({ x: p.x + p.nx * offset, z: p.z + p.nz * offset, nx: p.nx, nz: p.nz }));
  const lengths = [0];
  for (let i = 1; i < row.length; i++) lengths.push(lengths[i - 1] + Math.hypot(row[i].x - row[i - 1].x, row[i].z - row[i - 1].z));
  const total = lengths[lengths.length - 1];
  const aisleEvery = 13;
  const aisleWidth = 1.3;
  let segment = 1;
  for (let s = spacing / 2; s < total; s += spacing) {
    if (s % aisleEvery < aisleWidth) continue; // stairways between seat blocks
    while (lengths[segment] < s) segment++;
    const a = row[segment - 1];
    const b = row[segment];
    const t = (s - lengths[segment - 1]) / (lengths[segment] - lengths[segment - 1] || 1);
    const nx = THREE.MathUtils.lerp(a.nx, b.nx, t);
    const nz = THREE.MathUtils.lerp(a.nz, b.nz, t);
    out.push({ x: THREE.MathUtils.lerp(a.x, b.x, t), y, z: THREE.MathUtils.lerp(a.z, b.z, t), yaw: Math.atan2(-nx, -nz), lower: y < UPPER.base });
  }
}

function seatingBowl(anisotropy) {
  const group = new THREE.Group();
  const loop = bowlLoop();
  const concrete = createStripBuilder();
  const seats = [];

  const tier = ({ start, base, rows, depth, riser }, spacing, seatsOut) => {
    for (let i = 0; i < rows; i++) {
      const d = start + i * depth;
      const h = base + i * riser;
      concrete.add(loop, d, h, d + depth, h);                 // tread
      concrete.add(loop, d + depth, h, d + depth, h + riser); // riser up to the next row
      seatsAlongRow(loop, d + depth * 0.45, h, spacing, seatsOut);
    }
    return { top: start + rows * depth, height: base + rows * riser };
  };

  concrete.add(loop, LOWER.start, 0, LOWER.start, LOWER.base); // pitch-side wall
  const lower = tier(LOWER, 0.6, seats);
  concrete.add(loop, lower.top, lower.height, UPPER.start, lower.height); // concourse
  concrete.add(loop, UPPER.start, lower.height, UPPER.start, UPPER.base); // upper-tier fascia
  const lowerSeatCount = seats.length;
  const upper = tier(UPPER, 0.6, seats);
  concrete.add(loop, upper.top, upper.height, SHELL, upper.height);
  concrete.add(loop, SHELL, upper.height, SHELL, ROOF.outerY);

  const stands = new THREE.Mesh(concrete.build(), new THREE.MeshStandardMaterial({ color: 0x3f4349, roughness: 0.95, envMapIntensity: 0.3, side: THREE.DoubleSide }));
  group.add(stands);

  // LED ribbon wrapping the upper-tier fascia.
  const ribbonTexture = boardTexture();
  ribbonTexture.anisotropy = anisotropy;
  const ribbonStrip = createStripBuilder();
  ribbonStrip.add(loop, UPPER.start - 0.05, lower.height + 1.6, UPPER.start - 0.05, lower.height + 2.8, 1 / 9.5);
  group.add(new THREE.Mesh(ribbonStrip.build(), new THREE.MeshStandardMaterial({
    color: 0x000000, emissive: 0xffffff, emissiveMap: ribbonTexture, emissiveIntensity: 1, side: THREE.DoubleSide
  })));

  // Roof canopy and the floodlight ring on its inner edge.
  const roofStrip = createStripBuilder();
  roofStrip.add(loop, ROOF.outer, ROOF.outerY, ROOF.inner, ROOF.innerY);
  group.add(new THREE.Mesh(roofStrip.build(), new THREE.MeshStandardMaterial({ color: 0x30343a, roughness: 0.55, metalness: 0.35, side: THREE.DoubleSide })));
  const lightStrip = createStripBuilder();
  lightStrip.add(loop, ROOF.inner - 0.02, ROOF.innerY, ROOF.inner - 0.02, ROOF.innerY - 0.55);
  group.add(new THREE.Mesh(lightStrip.build(), new THREE.MeshBasicMaterial({ color: 0xfff6dc, side: THREE.DoubleSide })));

  // One instanced draw call for every seat in the stadium.
  const seatMesh = new THREE.InstancedMesh(seatGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.75, envMapIntensity: 0.3, side: THREE.DoubleSide }), seats.length);
  const matrix = new THREE.Matrix4();
  const rotation = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);
  const color = new THREE.Color();
  // Stands sit under the roof, so keep them darker than the sunlit pitch.
  const lowerBlue = new THREE.Color(0x0c2766);
  const upperBlue = new THREE.Color(0x091d4d);
  seats.forEach((seat, index) => {
    rotation.setFromAxisAngle(up, seat.yaw);
    matrix.compose(new THREE.Vector3(seat.x, seat.y, seat.z), rotation, one);
    seatMesh.setMatrixAt(index, matrix);
    color.copy(index < lowerSeatCount ? lowerBlue : upperBlue).offsetHSL(0, 0, (Math.random() - 0.5) * 0.05);
    seatMesh.setColorAt(index, color);
  });
  group.add(seatMesh);

  // Bowl-local space is centred on the pitch, so the attacked goal line is at z = -LENGTH / 2.
  const crowd = createCrowd(seats, { x: 0, z: -LENGTH / 2 });
  group.add(crowd.mesh);
  group.userData.seatCount = seats.length;
  group.userData.crowd = crowd;
  return group;
}

// ---------- Goal ----------

function netTexture() {
  return canvasTexture(64, 64, (ctx, w, h) => {
    // A faint fill keeps the net readable from distance, where mipmapping averages the strings away.
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(0, 1.5); ctx.lineTo(w, 1.5);
    ctx.moveTo(1.5, 0); ctx.lineTo(1.5, h);
    ctx.stroke();
  }, { repeat: true });
}

function tube(from, to, radius, material) {
  const direction = new THREE.Vector3().subVectors(to, from);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, direction.length(), 10), material);
  mesh.position.copy(from).addScaledVector(direction, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  mesh.castShadow = true;
  return mesh;
}

function buildGoal({ goalWidth: w, goalHeight: h, netDepth: depth, postRadius: r }, net) {
  const group = new THREE.Group();
  const frame = new THREE.MeshStandardMaterial({ color: 0xf7f7f5, roughness: 0.35, metalness: 0.1 });
  const support = new THREE.MeshStandardMaterial({ color: 0xd8dadc, roughness: 0.5, metalness: 0.2 });
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const L = -w / 2, R = w / 2, B = -depth;

  // Posts and crossbar: the same numbers the ball collides with.
  group.add(tube(V(L, 0, 0), V(L, h + r, 0), r, frame));
  group.add(tube(V(R, 0, 0), V(R, h + r, 0), r, frame));
  group.add(tube(V(L - r, h, 0), V(R + r, h, 0), r, frame));

  // Rear supports that hold the net box.
  const s = 0.035;
  for (const x of [L, R]) {
    group.add(tube(V(x, h, 0), V(x, h, B), s, support));
    group.add(tube(V(x, 0, B), V(x, h, B), s, support));
    group.add(tube(V(x, 0.03, 0), V(x, 0.03, B), s, support));
  }
  group.add(tube(V(L, h, B), V(R, h, B), s, support));
  group.add(tube(V(L, 0.03, B), V(R, 0.03, B), s, support));

  // Net panels, matching the physics back wall, side walls, and roof.
  const cell = 0.14;
  const panel = (width, height) => {
    const geometry = new THREE.PlaneGeometry(width, height);
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * width / cell, uv.getY(i) * height / cell);
    return new THREE.Mesh(geometry, net);
  };
  const back = panel(w, h);
  back.position.set(0, h / 2, B);
  const left = panel(depth, h);
  left.position.set(L, h / 2, B / 2);
  left.rotation.y = Math.PI / 2;
  const right = left.clone();
  right.position.x = R;
  const roof = panel(w, depth);
  roof.position.set(0, h, B / 2);
  roof.rotation.x = -Math.PI / 2;
  group.add(back, left, right, roof);
  return group;
}

// ---------- Stadium ----------

export function createStadium({ anisotropy = 8 } = {}) {
  const root = new THREE.Group();

  // Pitch-local space: goal line at z = 0, pitch running toward +z.
  const pitch = new THREE.Group();
  root.add(pitch);

  const grass = new THREE.Mesh(
    new THREE.PlaneGeometry(BOWL.halfX * 2, BOWL.halfZ * 2),
    grassMaterial(anisotropy)
  );
  grass.rotation.x = -Math.PI / 2;
  grass.position.z = LENGTH / 2;
  grass.receiveShadow = true;

  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(BOWL.halfX * 2 + 120, BOWL.halfZ * 2 + 120),
    new THREE.MeshStandardMaterial({ color: 0x4d5257, roughness: 1 })
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.set(0, -0.03, LENGTH / 2);

  const bowl = seatingBowl(anisotropy);
  bowl.position.z = LENGTH / 2;
  const boards = adBoards(anisotropy);
  pitch.add(grass, apron, pitchMarkings(), cornerFlags(), boards, bowl);

  // The goal lives outside the scaled pitch so it uses the calibration numbers exactly.
  const netMaterial = new THREE.MeshStandardMaterial({
    map: netTexture(), transparent: true, depthWrite: false, alphaTest: 0.02,
    side: THREE.DoubleSide, roughness: 0.9
  });
  netMaterial.map.anisotropy = anisotropy;
  let goal = new THREE.Group();
  root.add(goal);
  let goalKey = '';

  function setLayout(settings) {
    const scale = settings.goalWidth / REAL_GOAL_WIDTH;
    pitch.scale.setScalar(scale);
    pitch.position.set(settings.goalX, 0, settings.goalLine);

    const key = [settings.goalWidth, settings.goalHeight, settings.netDepth, settings.postRadius].join();
    if (key !== goalKey) {
      goalKey = key;
      root.remove(goal);
      goal.traverse(child => child.geometry?.dispose());
      goal = buildGoal(settings, netMaterial);
      root.add(goal);
    }
    goal.position.set(settings.goalX, 0, settings.goalLine);
    root.updateMatrixWorld(true);
    shadeTree(goal);
    roofUniforms.uToBowl.value.copy(bowl.matrixWorld).invert();
  }

  /** Where the sun is shining from (world direction), for the roof's shadow. */
  function setSun(direction) {
    roofUniforms.uSunDir.value.copy(direction).normalize();
  }

  // Solid props the ball can hit (world matrices are current after setLayout).
  const solids = boards.userData.boards;
  // Roof inner edge in bowl space: the base loop offset outward by the roof's inner distance.
  roofUniforms.uRoofEdge.value.set(BOWL.halfX + ROOF.inner, BOWL.halfZ + ROOF.inner, BOWL.radius + ROOF.inner);
  roofUniforms.uRoofY.value = ROOF.innerY;
  shadeTree(pitch);
  return { group: root, setLayout, setSun, seatCount: bowl.userData.seatCount, crowd: bowl.userData.crowd, solids };
}

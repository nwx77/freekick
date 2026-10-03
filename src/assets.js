import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';

const ANIMATIONS = {
  idle: 'offensive idle.fbx',
  kick: 'soccer penalty kick.fbx',
  // Kicker's free-kick routine: place the ball, walk back, stand, run in.
  placeBall: 'goalkeeper placing ball.fbx',
  walkBack: 'walking-backwards.fbx',
  walk: 'walking.fbx', // a few steps after a miss, turning toward the ball
  stance: 'idle-standing.fbx',
  sprint: 'sprint.fbx',
  // Strikes, picked by shot power: soft, normal, full-blooded.
  pass: 'soccer-pass.fbx',
  strikeJog: 'strike foward jog.fbx',
  keeperIdle: 'goalkeeper idle.fbx',
  keeperDefeat: 'goalkeeper-defeat.fbx', // keeper, after conceding
  playerDefeat: 'player-defeat.fbx',     // kicker, after missing
  // Keeper saves. Which side each one goes is read from its root motion at load time,
  // so the file names don't have to be right. Clips that run far off the line are left out.
  saveCenter: 'goalkeeper catch (4).fbx',
  saveShortA: 'goalkeeper catch.fbx',
  saveShortB: 'goalkeeper body block (3).fbx',
  diveA: 'goalkeeper diving save (2).fbx',
  diveB: 'goalkeeper diving save.fbx',
  sidestepA: 'goalkeeper sidestep.fbx',
  sidestepB: 'goalkeeper sidestep (2).fbx',
  standUp: 'standing up.fbx'
};

// Strips horizontal root motion so clips play in place (game code owns where characters
// are), but records it first. The keeper replays that recorded motion, stretched to the
// shot, so his body travels exactly when the animation leaps.
function splitRootMotion(source) {
  const clip = source.clone();
  let motion = { times: new Float32Array([0]), x: new Float32Array([0]), z: new Float32Array([0]), lowTime: 0, lowY: Infinity };
  for (const track of clip.tracks) {
    if (!/Hips\.position$/.test(track.name)) continue;
    const [startX, , startZ] = track.values;
    const count = track.times.length;
    motion = { times: Float32Array.from(track.times), x: new Float32Array(count), z: new Float32Array(count), lowTime: 0, lowY: Infinity };
    for (let key = 0; key < count; key++) {
      // Lowest hip point (cm): for dives, the moment he's on the ground.
      if (track.values[key * 3 + 1] < motion.lowY) {
        motion.lowY = track.values[key * 3 + 1];
        motion.lowTime = track.times[key];
      }
      motion.x[key] = track.values[key * 3] - startX; // centimetres, character space
      motion.z[key] = track.values[key * 3 + 2] - startZ;
      track.values[key * 3] = startX;
      track.values[key * 3 + 2] = startZ;
    }
  }

  // Full stretch: the first moment the body has covered 90% of its sideways travel.
  let lateral = 0;
  let peak = 0;
  for (let key = 0; key < motion.x.length; key++) {
    if (Math.abs(motion.x[key]) > Math.abs(lateral)) lateral = motion.x[key];
  }
  for (let key = 0; key < motion.x.length; key++) {
    if (Math.abs(motion.x[key]) >= Math.abs(lateral) * 0.9) { peak = motion.times[key]; break; }
  }
  const moves = Math.abs(lateral) > 20;
  motion.lateral = lateral;
  motion.stretchTime = moves ? peak : Math.min(0.6, clip.duration * 0.3);
  motion.moves = moves;
  return { clip, motion };
}

/** Recorded root motion (centimetres, character space) at a clip time: [x, z]. */
export function sampleRoot(motion, time) {
  const { times, x, z } = motion;
  if (time <= times[0]) return [x[0], z[0]];
  const last = times.length - 1;
  if (time >= times[last]) return [x[last], z[last]];
  let i = 1;
  while (times[i] < time) i++;
  const t = (time - times[i - 1]) / (times[i] - times[i - 1]);
  return [x[i - 1] + (x[i] - x[i - 1]) * t, z[i - 1] + (z[i] - z[i - 1]) * t];
}

export async function loadAssets(onProgress = () => {}) {
  const manager = new THREE.LoadingManager();
  manager.onProgress = (_url, loaded, total) => onProgress(loaded / total);
  const fbx = new FBXLoader(manager);
  // GLB loader with the Draco decoder (served locally from /draco) for the compressed player.
  const draco = new DRACOLoader(manager).setDecoderPath('/draco/gltf/');
  const gltf = new GLTFLoader(manager).setDRACOLoader(draco);
  const animationFiles = Object.values(ANIMATIONS);

  // The footballer model. player-compressed.glb is player.fbx run through fbx2gltf +
  // gltf-transform (Draco + webp): 49.6MB -> ~2MB, same mixamorig rig (names like
  // "mixamorig5:Hips", normalized below), so the shared Mixamo clips still bind. X Bot
  // (FBX) is the fallback if the GLB fails. The GLB is in metres; the auto-scale to 1.8m
  // below handles the unit difference from the FBX clips.
  const loadCharacter = async () => {
    try {
      return (await gltf.loadAsync('/models/player-compressed.glb')).scene;
    } catch (error) {
      console.warn('player-compressed.glb failed to load; using X Bot:', error);
      return fbx.loadAsync('/animations/X%20Bot.fbx');
    }
  };

  const [character, ...animationSources] = await Promise.all([
    loadCharacter(),
    ...animationFiles.map(file => fbx.loadAsync(`/animations/${encodeURIComponent(file)}`))
  ]);

  character.animations.length = 0;
  // Some Mixamo exports prefix bone names (e.g. "PlayerArmature|mixamorigHips" or
  // "mixamorig:Hips"), so the shared clips (plain "mixamorigHips") can't find them and the
  // model stays in its T-pose. Strip anything before "mixamorig" so the names line up.
  // Some Mixamo exports name bones "mixamorig5Hips", "mixamorig:Hips" or "PlayerArmature|mixamorigHips";
  // the shared clips use plain "mixamorigHips". Normalize any of those to the plain form.
  character.traverse(node => {
    const match = node.name?.match(/mixamorig[:0-9]*(.+)$/i);
    if (match) node.name = 'mixamorig' + match[1];
  });
  character.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(character);
  character.scale.multiplyScalar(1.8 / Math.max(0.001, bounds.getSize(new THREE.Vector3()).y));
  const baseScale = character.scale.x; // units-per-model-unit; the game scales relative to this
  character.traverse(child => {
    if (!child.isMesh) return;
    child.castShadow = true;
    child.receiveShadow = true;
    // Skinned meshes cache a bounding sphere from whatever pose they're in the first time
    // they're culled (before any animation has posed the bones it can be a single point),
    // so the shadow pass can wrongly skip them. There are only two characters: never cull.
    if (child.isSkinnedMesh) child.frustumCulled = false;
  });

  // Unit reconciliation. The animation clips are FBX exports in centimetres (hip ~105), but
  // the player model may be in metres (hip ~1.05 — e.g. the GLB build). A clip's bone POSITION
  // tracks overwrite the skeleton's local bone translations, so if the clip is in cm and the
  // skeleton is in m, every bone is flung ~100x too far (the model floats off-screen). Measure
  // the ratio from the Hips rest pose vs the clip's hip height and rescale all position tracks
  // to the skeleton's units. For the FBX character this ratio is ~1 (already matched).
  const restHips = character.getObjectByName('mixamorigHips');
  const clipHipTrack = animationSources[0].animations[0].tracks.find(t => /Hips\.position$/.test(t.name));
  let clipScale = 1;
  if (restHips && clipHipTrack) {
    const restHipY = restHips.position.y;              // skeleton units (bind pose, local)
    const clipHipY = clipHipTrack.values[1];           // clip units (first keyframe Y)
    if (Math.abs(clipHipY) > 1e-4 && Math.abs(restHipY) > 1e-6) clipScale = restHipY / clipHipY;
  }

  const clips = {};
  const rootMotion = {};
  Object.keys(ANIMATIONS).forEach((name, index) => {
    const source = animationSources[index].animations[0];
    // Rescale position tracks into the skeleton's units before stripping root motion.
    if (Math.abs(clipScale - 1) > 0.01) {
      for (const track of source.tracks) {
        if (/\.position$/.test(track.name)) for (let i = 0; i < track.values.length; i++) track.values[i] *= clipScale;
      }
    }
    const { clip, motion } = splitRootMotion(source);
    clips[name] = clip;
    rootMotion[name] = motion;
  });
  return { character, clips, rootMotion, baseScale };
}

// Classic 32-panel ball (truncated icosahedron) with radius 1; scale it to the ball radius.
// Panels are computed per pixel in the shader, so seams stay sharp at any distance.
export function createBall() {
  const phi = (1 + Math.sqrt(5)) / 2;
  const signs = [1, -1];
  const pentagons = [];
  for (const a of signs) for (const b of signs) {
    pentagons.push(new THREE.Vector3(0, a, b * phi), new THREE.Vector3(a, b * phi, 0), new THREE.Vector3(b * phi, 0, a));
  }
  const hexagons = [];
  for (const a of signs) for (const b of signs) {
    for (const c of signs) hexagons.push(new THREE.Vector3(a, b, c));
    hexagons.push(new THREE.Vector3(0, a / phi, b * phi), new THREE.Vector3(a / phi, b * phi, 0), new THREE.Vector3(b * phi, 0, a / phi));
  }
  [...pentagons, ...hexagons].forEach(v => v.normalize());

  const material = new THREE.MeshPhysicalMaterial({ roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.4 });
  material.onBeforeCompile = shader => {
    shader.uniforms.uPent = { value: pentagons };
    shader.uniforms.uHex = { value: hexagons };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBallDir;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBallDir = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBallDir;\nuniform vec3 uPent[12];\nuniform vec3 uHex[20];')
      .replace('#include <color_fragment>', `#include <color_fragment>
        // Central projection onto the polyhedron: the face whose plane the ray hits first
        // wins, i.e. the largest dot(n, faceNormal) / faceDistance.
        vec3 n = normalize(vBallDir);
        float best = -1.0, second = -1.0;
        bool pent = false;
        for (int i = 0; i < 12; i++) {
          float s = dot(n, uPent[i]) / 2.3274;
          if (s > best) { second = best; best = s; pent = true; } else if (s > second) { second = s; }
        }
        for (int i = 0; i < 20; i++) {
          float s = dot(n, uHex[i]) / 2.2673;
          if (s > best) { second = best; best = s; pent = false; } else if (s > second) { second = s; }
        }
        float edge = (best - second) / best;
        float aa = fwidth(edge);
        float seam = 1.0 - smoothstep(0.012 - aa, 0.012 + aa, edge);
        vec3 panel = pent ? vec3(0.025) : vec3(0.92);
        diffuseColor.rgb = mix(panel, vec3(0.28), seam);`);
  };

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), material);
  mesh.castShadow = true;
  return mesh;
}

export function createCharacter(assets, color) {
  const root = new THREE.Group();
  const model = cloneSkeleton(assets.character);
  const tint = new THREE.Color(color);

  model.traverse(child => {
    if (!child.isMesh) return;
    const materials = (Array.isArray(child.material) ? child.material : [child.material]).map(source => {
      // FBX materials are Phong, which look flat and chalky and ignore the scene's
      // environment/roof shading. Rebuild them as physical materials, keeping the texture
      // maps, so the model lights like everything else.
      const material = new THREE.MeshStandardMaterial({
        map: source.map ?? null,
        normalMap: source.normalMap ?? null,
        color: (source.color ?? new THREE.Color(0xffffff)).clone(),
        roughness: 0.75,
        metalness: 0
      });
      // A gentle kit tint only where there's no texture (the textured skin/kit keeps its look).
      if (!material.map) material.color.lerp(tint, 0.5);
      return material;
    });
    child.material = Array.isArray(child.material) ? materials : materials[0];
  });

  root.add(model);
  root.userData.model = model;
  root.userData.mixer = new THREE.AnimationMixer(model);
  root.userData.action = null;
  root.userData.clip = '';
  return root;
}

export function playAnimation(character, assets, name, { loop = true, speed = 1, fade = 0.12, startAt = 0 } = {}) {
  if (character.userData.clip === name && loop) return;
  const next = character.userData.mixer.clipAction(assets.clips[name]);
  const previous = character.userData.action;
  if (previous && previous !== next) previous.fadeOut(fade);
  next.reset().setEffectiveTimeScale(speed).setEffectiveWeight(1);
  next.time = startAt;
  next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
  next.clampWhenFinished = !loop;
  next.fadeIn(fade).play();
  character.userData.action = next;
  character.userData.clip = name;
}

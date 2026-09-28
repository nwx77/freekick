import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';

const ANIMATIONS = {
  idle: 'offensive idle.fbx',
  kick: 'soccer penalty kick.fbx',
  keeperIdle: 'goalkeeper idle.fbx',
  diveLeft: 'goalkeeper diving save (2).fbx',
  diveRight: 'goalkeeper diving save.fbx',
  keeperMiss: 'goalkeeper miss.fbx',
  jog: 'jog forward.fbx',
  standUp: 'standing up.fbx'
};

function withoutHorizontalRootMotion(source) {
  const clip = source.clone();
  for (const track of clip.tracks) {
    if (!/Hips\.position$/.test(track.name)) continue;
    const [startX, , startZ] = track.values;
    for (let index = 0; index < track.values.length; index += 3) {
      track.values[index] = startX;
      track.values[index + 2] = startZ;
    }
  }
  return clip;
}

export async function loadAssets(onProgress = () => {}) {
  const manager = new THREE.LoadingManager();
  manager.onProgress = (_url, loaded, total) => onProgress(loaded / total);
  const gltf = new GLTFLoader(manager);
  const fbx = new FBXLoader(manager);
  const animationFiles = Object.values(ANIMATIONS);

  const [stadium, ball, character, ...animationSources] = await Promise.all([
    gltf.loadAsync('/models/stadium/source/wc1.glb'),
    gltf.loadAsync('/models/ball.glb'),
    fbx.loadAsync('/animations/X%20Bot.fbx'),
    ...animationFiles.map(file => fbx.loadAsync(`/animations/${encodeURIComponent(file)}`))
  ]);

  character.animations.length = 0;
  character.scale.setScalar(0.01); // Mixamo FBX centimeters to game meters.
  character.traverse(child => {
    if (!child.isMesh) return;
    child.castShadow = true;
    child.receiveShadow = true;
  });

  stadium.scene.traverse(child => {
    if (!child.isMesh) return;
    child.castShadow = true;
    child.receiveShadow = true;
  });

  // The source uses a retired glTF material extension. Preserve usable maps when
  // available, but guarantee a visible standard material instead of a black ball.
  ball.scene.traverse(child => {
    if (!child.isMesh) return;
    const source = Array.isArray(child.material) ? child.material[0] : child.material;
    child.material = new THREE.MeshStandardMaterial({
      color: 0xf5f4ed,
      map: source?.map ?? null,
      normalMap: source?.normalMap ?? null,
      roughness: 0.62,
      metalness: 0
    });
    child.castShadow = true;
  });

  return {
    stadium: stadium.scene,
    ball: ball.scene,
    character,
    clips: Object.fromEntries(Object.keys(ANIMATIONS).map((name, index) => [
      name,
      withoutHorizontalRootMotion(animationSources[index].animations[0])
    ]))
  };
}

export function createCharacter(assets, color) {
  const root = new THREE.Group();
  const model = cloneSkeleton(assets.character);
  const tint = new THREE.Color(color);

  model.traverse(child => {
    if (!child.isMesh) return;
    const materials = (Array.isArray(child.material) ? child.material : [child.material]).map(material => {
      const copy = material.clone();
      if (copy.color) copy.color.lerp(tint, 0.42);
      return copy;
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

export function playAnimation(character, assets, name, { loop = true, speed = 1, fade = 0.12 } = {}) {
  if (character.userData.clip === name && loop) return;
  const next = character.userData.mixer.clipAction(assets.clips[name]);
  const previous = character.userData.action;
  if (previous && previous !== next) previous.fadeOut(fade);
  next.reset().setEffectiveTimeScale(speed).setEffectiveWeight(1);
  next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
  next.clampWhenFinished = !loop;
  next.fadeIn(fade).play();
  character.userData.action = next;
  character.userData.clip = name;
}

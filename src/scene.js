import * as THREE from 'three';

export function createScene(container) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x050b08);
  scene.fog = new THREE.FogExp2(0x050b08, 0.006);

  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.05, 600);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  container.append(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xd8edff, 0x183322, 1.75));
  const sun = new THREE.DirectionalLight(0xffffff, 3.1);
  sun.position.set(-24, 38, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -45;
  sun.shadow.camera.right = 45;
  sun.shadow.camera.top = 55;
  sun.shadow.camera.bottom = -55;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 130;
  scene.add(sun);

  const fallbackGround = new THREE.Mesh(
    new THREE.PlaneGeometry(90, 80),
    new THREE.MeshStandardMaterial({ color: 0x226f3b, roughness: 0.95 })
  );
  fallbackGround.rotation.x = -Math.PI / 2;
  fallbackGround.position.y = -0.035;
  fallbackGround.receiveShadow = true;
  scene.add(fallbackGround);

  function resize() {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(innerWidth, innerHeight);
  }
  addEventListener('resize', resize);

  return { scene, camera, renderer, fallbackGround };
}

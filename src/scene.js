import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const MAX_PIXEL_RATIO = 1.5; // full 2x on high-DPI screens costs ~78% more pixels for little gain

// sky-texture.jpg is a flat, tiling cloud image (not a 360° panorama), so it's projected onto
// a cloud layer overhead: clouds shrink and bunch up toward the horizon with real perspective,
// then fade into haze, with no stretching or pinching at the top of the dome.
function skyDome() {
  const clouds = new THREE.TextureLoader().load('/sky-texture.jpg');
  clouds.colorSpace = THREE.SRGBColorSpace;
  clouds.wrapS = clouds.wrapT = THREE.RepeatWrapping;
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      clouds: { value: clouds },
      cloudScale: { value: 0.35 }, // lower = bigger clouds
      horizon: { value: new THREE.Color(0xc3d6e6) },
      ground: { value: new THREE.Color(0x6d7780) }
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D clouds; uniform float cloudScale;
      uniform vec3 horizon; uniform vec3 ground;
      varying vec3 vDir;
      void main() {
        float h = vDir.y;
        vec3 color;
        if (h > 0.0) {
          // Where this view ray meets a flat cloud layer above the stadium.
          vec2 uv = vDir.xz / (h + 0.08) * cloudScale;
          vec3 sky = texture2D(clouds, uv).rgb;
          color = mix(horizon, sky, smoothstep(0.0, 0.22, h)); // hazy near the horizon
        } else {
          color = mix(horizon, ground, min(1.0, -h * 4.0));
        }
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 16), material);
  dome.frustumCulled = false;
  return dome;
}

export function createScene(container) {
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xb8c9d8, 0.0022);
  scene.add(skyDome());

  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.05, 1200);
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  container.append(renderer.domElement);

  // Soft image-based lighting for realistic reflections on the ball, frame, and roof.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  pmrem.dispose();

  scene.add(new THREE.HemisphereLight(0xdbeaff, 0x2a4a2a, 0.9));

  // Only players, ball, and goal cast shadows, so the shadow map just needs to
  // cover the free-kick area. Game code moves the target to follow the goal.
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -30;
  sun.shadow.camera.right = 30;
  sun.shadow.camera.top = 30;
  sun.shadow.camera.bottom = -30;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 140;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);

  function resize() {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(innerWidth, innerHeight);
  }
  addEventListener('resize', resize);

  return { scene, camera, renderer, sun };
}

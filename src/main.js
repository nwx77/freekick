import { Timer } from 'three';
import './style.css';
import { loadAssets } from './assets.js';
import { createScene } from './scene.js';
import { createFreeKick } from './freekick.js';
import { createCalibration } from './calibration.js';

const viewport = document.querySelector('#viewport');
const loading = document.querySelector('#loading');
const loadingLabel = document.querySelector('#loading-label');
const loadingBar = document.querySelector('#loading-bar');
const world = createScene(viewport);
let game;

const calibration = createCalibration(document.querySelector('#calibration-root'), settings => {
  game?.applySettings(settings);
});

try {
  const assets = await loadAssets(progress => {
    const percent = Math.round(progress * 100);
    loadingLabel.textContent = `${percent}%`;
    loadingBar.style.width = `${percent}%`;
  });

  game = createFreeKick({
    ...world,
    canvas: world.renderer.domElement,
    assets,
    initialSettings: calibration.settings,
    ui: {
      goals: document.querySelector('#goals'),
      attempts: document.querySelector('#attempts'),
      contact: document.querySelector('#contact'),
      contactDot: document.querySelector('#contact-dot'),
      shotType: document.querySelector('#shot-type'),
      map: document.querySelector('#pitch-map svg'),
      mapMarker: document.querySelector('#map-marker'),
      styles: document.querySelector('#styles'),
      power: document.querySelector('#power-bar'),
      shoot: document.querySelector('#shoot'),
      reset: document.querySelector('#reset-shot'),
      message: document.querySelector('#message')
    }
  });
  loading.classList.add('hidden');
} catch (error) {
  console.error(error);
  loading.querySelector('strong').textContent = 'ASSET LOAD FAILED';
  loading.querySelector('small').textContent = 'Check the browser console and public asset paths.';
}

const timer = new Timer();
function animate(timestamp) {
  requestAnimationFrame(animate);
  timer.update(timestamp);
  const dt = Math.min(timer.getDelta(), 0.033);
  game?.update(dt);
  world.renderer.render(world.scene, world.camera);
}
animate();

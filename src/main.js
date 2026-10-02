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

// Dev calibration panel only mounts with ?calibration in the URL; otherwise it still loads
// saved settings but renders nothing (public build).
const devMode = new URLSearchParams(location.search).has('calibration');
const calibrationRoot = devMode ? document.querySelector('#calibration-root') : null;
// In the public build, force dev-only overlays off no matter what's left in saved calibration.
const forPublic = settings => devMode ? settings : { ...settings, showGoalBox: 0, guideLength: 0 };
const calibration = createCalibration(calibrationRoot, settings => {
  game?.applySettings(forPublic(settings));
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
    initialSettings: forPublic(calibration.settings),
    ui: {
      goals: document.querySelector('#goals'),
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
  setupPlayerSettings(game, forPublic(calibration.settings));
} catch (error) {
  console.error(error);
  loading.querySelector('strong').textContent = 'ASSET LOAD FAILED';
  loading.querySelector('small').textContent = 'Check the browser console and public asset paths.';
}

// Player-facing settings: friendly options that write into the live game settings. These sit
// on top of the dev calibration values, so a public build can hide the calibration panel and
// still let players pick difficulty, toggle the guide/camera/sound, and hide the interface.
function setupPlayerSettings(game, settings) {
  const app = document.querySelector('#app');
  const dialog = document.querySelector('#settings');
  const keeper = document.querySelector('#set-keeper');
  const guide = document.querySelector('#set-guide');
  const cinematic = document.querySelector('#set-cinematic');
  const sound = document.querySelector('#set-sound');
  const hideUi = document.querySelector('#set-hideui');
  const SAVE_KEY = 'freekick-lab-player-settings';

  // Reflect the current defaults in the controls.
  keeper.value = String(settings.keeperSkill);
  guide.checked = settings.guideLength > 0;
  cinematic.checked = Boolean(settings.cinematic);

  const apply = () => {
    const skill = Number(keeper.value);
    game.applySettings({
      ...settings,
      keeperSkill: skill,
      // "No keeper" just makes him unbeatably weak so he never reaches a shot.
      keeperReaction: skill === 0 ? 2 : settings.keeperReaction,
      guideLength: guide.checked ? (settings.guideLength || 1) : 0,
      cinematic: cinematic.checked ? 1 : 0
    });
    game.setMute(!sound.checked);
    app.classList.toggle('ui-hidden', hideUi.checked);
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        keeper: keeper.value, guide: guide.checked, cinematic: cinematic.checked, sound: sound.checked
      }));
    } catch { /* storage may be unavailable */ }
  };

  // Restore saved player choices.
  try {
    const saved = JSON.parse(localStorage.getItem(SAVE_KEY));
    if (saved) {
      if (saved.keeper != null) keeper.value = saved.keeper;
      guide.checked = saved.guide ?? guide.checked;
      cinematic.checked = saved.cinematic ?? cinematic.checked;
      sound.checked = saved.sound ?? true;
      apply();
    }
  } catch { /* ignore */ }

  for (const control of [keeper, guide, cinematic, sound]) control.addEventListener('change', apply);
  hideUi.addEventListener('change', () => app.classList.toggle('ui-hidden', hideUi.checked));

  const open = on => dialog.classList.toggle('hidden', !on);
  document.querySelector('#settings-btn').addEventListener('click', () => open(true));
  document.querySelector('#settings-close').addEventListener('click', () => open(false));
  dialog.addEventListener('click', event => { if (event.target === dialog) open(false); });
  addEventListener('keydown', event => {
    if (event.target.matches?.('input, select, textarea')) return;
    if (event.code === 'KeyH') { hideUi.checked = !hideUi.checked; app.classList.toggle('ui-hidden', hideUi.checked); }
    if (event.code === 'Escape') open(false);
  });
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

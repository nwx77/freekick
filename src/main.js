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

// Calibration panel: automatic in dev, hidden in production (unless ?calibration is in the URL).
// Either way it still loads saved settings; production just renders no panel and forces dev
// overlays off.
const devMode = import.meta.env.DEV || new URLSearchParams(location.search).has('calibration');
const calibrationRoot = devMode ? document.querySelector('#calibration-root') : null;
// In the public build, force the dev-only goal-box overlay off no matter what's left in saved
// calibration. (The aim guide is a real player option, defaulted on and toggleable in settings.)
const forPublic = settings => devMode ? settings : { ...settings, showGoalBox: 0 };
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
      message: document.querySelector('#message'),
      replayTag: document.querySelector('#replay-tag'),
      replayBar: document.querySelector('#replay-bar')
    }
  });
  loading.classList.add('hidden');
  setupPlayerSettings(game, forPublic(calibration.settings));
  setupAimPad(game);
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
  const replays = document.querySelector('#set-replays');
  const hideUi = document.querySelector('#set-hideui');
  const SAVE_KEY = 'freekick-lab-player-settings';

  // Reflect the current defaults in the controls.
  keeper.value = String(settings.keeperSkill);
  guide.checked = settings.guideLength > 0;
  cinematic.checked = Boolean(settings.cinematic);
  replays.checked = settings.replays !== 0;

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
    game.setReplays(replays.checked);
    app.classList.toggle('ui-hidden', hideUi.checked);
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        keeper: keeper.value, guide: guide.checked, cinematic: cinematic.checked, sound: sound.checked, replays: replays.checked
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
      replays.checked = saved.replays ?? true;
      apply();
    }
  } catch { /* ignore */ }

  for (const control of [keeper, guide, cinematic, sound, replays]) control.addEventListener('change', apply);
  hideUi.addEventListener('change', () => app.classList.toggle('ui-hidden', hideUi.checked));
  setupDropdowns(); // custom glass dropdowns drive their paired hidden <select>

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

// Custom glass dropdowns: a visible trigger + list that drive a hidden <select> (the data model),
// so the rest of the app keeps reading select.value and listening for its change event.
function setupDropdowns() {
  for (const dropdown of document.querySelectorAll('.dropdown')) {
    const select = document.getElementById(dropdown.dataset.for);
    const trigger = dropdown.querySelector('.dropdown-trigger');
    const valueLabel = dropdown.querySelector('.dropdown-value');
    const options = [...dropdown.querySelectorAll('[role="option"]')];
    if (!select || !trigger || !valueLabel) continue;

    // Reflect the select's current value in the trigger + list (handles restored settings).
    const syncFromSelect = () => {
      for (const option of options) {
        const on = option.dataset.value === select.value;
        option.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) valueLabel.textContent = option.textContent;
      }
    };
    syncFromSelect();
    select.addEventListener('change', syncFromSelect);

    const close = () => {
      dropdown.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
    };
    trigger.addEventListener('click', event => {
      event.stopPropagation();
      const willOpen = !dropdown.classList.contains('open');
      // Close any other open dropdown first.
      for (const other of document.querySelectorAll('.dropdown.open')) if (other !== dropdown) other.classList.remove('open');
      dropdown.classList.toggle('open', willOpen);
      trigger.setAttribute('aria-expanded', String(willOpen));
    });
    for (const option of options) {
      option.addEventListener('click', () => {
        if (select.value !== option.dataset.value) {
          select.value = option.dataset.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
        syncFromSelect();
        close();
      });
    }
    // Click-away and Escape close the list.
    document.addEventListener('click', event => { if (!dropdown.contains(event.target)) close(); });
    dropdown.addEventListener('keydown', event => { if (event.key === 'Escape') { close(); trigger.focus(); } });
  }
}

// Touch slingshot pad: drag from the pad centre to aim (angle) and set power (distance),
// release to shoot. Drives the game's exposed aim/charge API. Pure pointer events, so it
// works for touch and mouse; shown only on touch/small screens via CSS.
function setupAimPad(game) {
  const app = document.querySelector('#app');
  const pad = document.querySelector('#aim-pad');
  const base = pad?.querySelector('.aim-pad-base');
  const knob = pad?.querySelector('.aim-pad-knob');
  if (!pad || !base) return;

  // Tag touch devices so the pad is shown (CSS also shows it under 800px as a fallback).
  if (matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window) app.classList.add('touch');

  const MAX = 54; // px: drag radius that maps to full aim/power (just inside the 128px base)
  let dragging = false;

  const setKnob = (dx, dy) => {
    knob.style.setProperty('--dx', `${dx}px`);
    knob.style.setProperty('--dy', `${dy}px`);
  };

  const move = event => {
    if (!dragging) return;
    const rect = base.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = event.clientX - cx;
    let dy = event.clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > MAX) { dx *= MAX / dist; dy *= MAX / dist; } // clamp knob inside the base
    const power = Math.min(1, dist / MAX);
    setKnob(dx, dy);
    // Aim: left/right from dx, height from upward drag (dragging up = aim higher).
    game.aimNormalized(dx / MAX, -dy / MAX);
    game.setCharge(power);
  };

  const end = event => {
    if (!dragging) return;
    dragging = false;
    app.classList.remove('pad-knob-active');
    if (base.hasPointerCapture?.(event.pointerId)) base.releasePointerCapture(event.pointerId);
    setKnob(0, 0);
    game.padRelease();
  };

  base.addEventListener('pointerdown', event => {
    if (!game.canShoot()) return;
    event.preventDefault();
    dragging = true;
    app.classList.add('pad-knob-active');
    base.setPointerCapture?.(event.pointerId);
    game.startCharge();
    move(event);
  });
  base.addEventListener('pointermove', move);
  base.addEventListener('pointerup', end);
  base.addEventListener('pointercancel', end);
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

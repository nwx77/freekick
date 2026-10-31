const STORAGE_KEY = 'freekick-lab-clean-calibration';

export const DEFAULTS = Object.freeze({
  goalLine: -38.15,
  // The built stadium and goal are generated from these; the pitch scales with goalWidth.
  goalX: 0.24,
  goalWidth: 9.42,
  goalHeight: 3.18,
  netDepth: 3.7,
  postRadius: 0.19,
  showGoalBox: 0, // dev goal/net outline, off by default
  kickX: -4.2,
  kickZ: -15.35,
  ballScale: 1.6,
  playerScale: 1.16,
  playerX: -0.32,
  playerY: -0.04,
  playerZ: 0.9,
  playerYaw: 180,
  kickDistance: 4.35,
  // Kicker vs ball: body distance when placing, and at foot contact (plus sideways offset,
  // + = his body further to the ball's left, since he strikes with his right foot).
  placeDistance: -0.27,
  strikeDistance: -0.92,
  strikeSide: -0.27,
  runupAngle: 39,
  animationSpeed: 1.45,
  keeperScale: 1.27,
  keeperDepth: 3.35,
  // Difficulty: his save odds come from how much ground he can cover (skill; 1 = elite pro,
  // ~4.6 m/s in a dive) in the time he has after reacting.
  keeperReaction: 0.05,
  keeperSkill: 0.9,
  showKeeperBody: 0, // dev overlay of the capsules saves actually use
  // Scene timing (seconds) after the result. The reset waits at least min, then for any
  // defeat animation to finish, capped at max. Set max = min for a fixed length.
  goalMinTime: 0.5,
  goalMaxTime: 1.1,
  missMinTime: 0.6,
  missMaxTime: 1.8,
  keeperLieTime: 0.4,
  keeperCatchTime: 0.45, // seconds the catch animation plays before he freezes holding the ball
  // Ball flight: multipliers on real aerodynamics (1 = physically realistic), and how much
  // of the flight path the aim guide draws (1 = all the way to the goal line).
  magnus: 1,
  drag: 1,
  replays: 1, // goal replays on by default; toggle "Goal replays" in settings
  guideLength: 1, // aim trajectory line on by default; toggle "Aim guide" in settings to hide it
  cameraX: 0.6,
  cameraHeight: 3.6,
  cameraDistance: 11.2,
  cameraLookY: 1.45,
  // Cinematic camera: broadcast-style shots through the kick (off = fixed set-up view).
  cinematic: 1,
  camShake: 1, // strike/goal shake strength
  // 1. Run-up: slow push-in toward the goal.
  camZoom: 0.55,
  camRunupEase: 3,
  // 2. Flight follow-cam: behind the ball, offset to the side and up (metres); ease = smoothing.
  camFollow: 5.5,
  camFollowSide: 2.5,
  camFollowHeight: 1,
  camFollowEase: 4.5,
  // 3. Goal cut: camera position relative to the goal centre (metres) and where it looks.
  camGoalX: 8,
  camGoalHeight: 1.4,
  camGoalZ: -6,
  camGoalLookY: 1.2,
  camGoalEase: 6,
  // 4. Miss: wide view position (metres from goal centre / kick spot) and look height.
  camMissX: -9.5,
  camMissHeight: 4.5,
  camMissZ: 18,
  camMissLookY: 2,
  camMissEase: 2.5
});

const SECTIONS = [
  ['GOAL AREA', [
    ['showGoalBox', 'Show goal box', 'toggle'],
    ['goalLine', 'Goal line Z', -50, -10, .05], ['goalX', 'Goal center X', -5, 5, .02],
    ['goalWidth', 'Goal width', 5, 14, .02], ['goalHeight', 'Goal height', 1.5, 5, .02],
    ['netDepth', 'Net depth', .5, 5, .05], ['postRadius', 'Post thickness', .02, .3, .01]
  ]],
  ['BALL & KICK SPOT', [
    ['kickX', 'Ball X', -12, 12, .05], ['kickZ', 'Ball Z', -25, 10, .05],
    ['ballScale', 'Ball scale', .5, 3, .01], ['kickDistance', 'Run-up distance', 1.2, 6, .05],
    ['runupAngle', 'Run-up angle', -80, 80, 1]
  ]],
  ['PLAYER & ANIMATION', [
    ['playerScale', 'Player scale', .5, 2, .01], ['playerX', 'Model X', -2, 2, .02],
    ['playerY', 'Model Y', -2, 2, .02], ['playerZ', 'Model Z', -2, 2, .02],
    ['playerYaw', 'Model facing', 0, 360, 1],
    ['placeDistance', 'Place: distance to ball', -2, 1.5, .01],
    ['strikeDistance', 'Strike: distance to ball', -2, 1.5, .01],
    ['strikeSide', 'Strike: sideways offset', -1, 1, .01],
    ['animationSpeed', 'Kick animation speed', .4, 3, .05]
  ]],
  ['BALL PHYSICS', [
    ['magnus', 'Spin strength (Magnus)', 0, 2, .05], ['drag', 'Air drag', 0, 2, .05],
    ['guideLength', 'Aim guide length', 0, 1, .05]
  ]],
  ['SCENE TIMING', [
    ['goalMinTime', 'Goal: min time (s)', .3, 6, .1], ['goalMaxTime', 'Goal: max time (s)', .3, 8, .1],
    ['missMinTime', 'Miss: min time (s)', .3, 6, .1], ['missMaxTime', 'Miss: max time (s)', .3, 8, .1],
    ['keeperLieTime', 'Keeper stays down (s)', 0, 3, .1], ['keeperCatchTime', 'Keeper catch hold (s)', 0, 2, .05]
  ]],
  ['KEEPER & CAMERA', [
    ['keeperScale', 'Keeper scale', .5, 2, .01], ['keeperDepth', 'Keeper depth', .2, 4, .05],
    ['showKeeperBody', 'Show keeper save area', 'toggle'],
    ['keeperReaction', 'Keeper reaction (s)', .05, .6, .01], ['keeperSkill', 'Keeper skill', .3, 1.3, .05],
    ['cameraX', 'Camera X', -10, 10, .1], ['cameraHeight', 'Camera height', 1, 15, .1],
    ['cameraDistance', 'Camera distance', 2, 25, .1], ['cameraLookY', 'Camera look height', 0, 6, .05]
  ]],
  ['CINEMATIC CAMERA', [
    ['cinematic', 'Cinematic camera', 'toggle'], ['camShake', 'Shake strength', 0, 3, .05],
    ['camZoom', 'Run-up zoom', 0, 4, .05], ['camRunupEase', 'Run-up ease', 1, 10, .5]
  ]],
  ['CAM · BALL FOLLOW', [
    ['camFollow', 'Follow: behind', 0, 20, .5], ['camFollowSide', 'Follow: side', -12, 12, .5],
    ['camFollowHeight', 'Follow: height', 0, 12, .5], ['camFollowEase', 'Follow: ease', 1, 10, .5]
  ]],
  ['CAM · GOAL CUT', [
    ['camGoalX', 'Goal cam X', -20, 20, .5], ['camGoalHeight', 'Goal cam height', 0, 15, .5],
    ['camGoalZ', 'Goal cam Z', -20, 20, .5], ['camGoalLookY', 'Goal look height', 0, 6, .25],
    ['camGoalEase', 'Goal ease', 1, 12, .5]
  ]],
  ['CAM · MISS VIEW', [
    ['camMissX', 'Miss cam X', -30, 30, .5], ['camMissHeight', 'Miss cam height', 0, 25, .5],
    ['camMissZ', 'Miss cam Z', -20, 30, .5], ['camMissLookY', 'Miss look height', 0, 8, .25],
    ['camMissEase', 'Miss ease', 1, 8, .5]
  ]]
];

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!saved) return { ...DEFAULTS };
    return Object.fromEntries(Object.entries(DEFAULTS).map(([key, fallback]) => [
      key,
      Number.isFinite(Number(saved[key])) ? Number(saved[key]) : fallback
    ]));
  } catch {
    return { ...DEFAULTS };
  }
}

export function createCalibration(container, onChange) {
  let settings = loadSettings();
  const details = document.createElement('details');
  details.id = 'calibration';
  details.innerHTML = '<summary>CALIBRATION <span>DEV</span></summary><div class="calibration-body"></div>';
  const body = details.querySelector('.calibration-body');

  for (const [title, controls] of SECTIONS) {
    const fieldset = document.createElement('fieldset');
    fieldset.innerHTML = `<legend>${title}</legend>`;
    for (const [key, label, min, max, step] of controls) {
      const row = document.createElement('label');
      if (min === 'toggle') {
        row.className = 'toggle';
        row.innerHTML = `<span>${label}</span><input type="checkbox" ${settings[key] ? 'checked' : ''} />`;
        const box = row.querySelector('input');
        box.addEventListener('change', () => {
          settings[key] = box.checked ? 1 : 0;
          localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
          onChange({ ...settings });
        });
        fieldset.append(row);
        continue;
      }
      row.innerHTML = `<span>${label}</span><input class="value" type="number" step="${step}" value="${settings[key]}" aria-label="${label} value" /><input type="range" min="${min}" max="${max}" step="${step}" value="${settings[key]}" aria-label="${label}" />`;
      const [number, slider] = row.querySelectorAll('input');
      const commit = value => {
        settings[key] = value;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        onChange({ ...settings });
      };
      slider.addEventListener('input', () => {
        number.value = slider.value;
        commit(Number(slider.value));
      });
      // Typed values may go past the slider range; the slider just pins at its end.
      number.addEventListener('change', () => {
        const value = Number(number.value);
        if (number.value.trim() === '' || !Number.isFinite(value)) {
          number.value = settings[key];
          return;
        }
        slider.value = value;
        commit(value);
      });
      number.addEventListener('keydown', event => { if (event.key === 'Enter') number.blur(); });
      fieldset.append(row);
    }
    body.append(fieldset);
  }

  const actions = document.createElement('div');
  actions.className = 'calibration-actions';
  actions.innerHTML = '<button type="button" data-reset>RESET</button><button type="button" data-copy>COPY VALUES</button>';
  actions.querySelector('[data-reset]').addEventListener('click', () => {
    settings = { ...DEFAULTS };
    localStorage.removeItem(STORAGE_KEY);
    details.remove();
    createCalibration(container, onChange);
    onChange({ ...settings });
  });
  actions.querySelector('[data-copy]').addEventListener('click', async () => {
    const text = JSON.stringify(settings, null, 2);
    try { await navigator.clipboard.writeText(text); } catch { prompt('Copy calibration values:', text); }
  });
  body.append(actions);
  container?.replaceChildren(details); // no container (public build) = settings load but panel stays hidden
  return { settings: { ...settings } };
}

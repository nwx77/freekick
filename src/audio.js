// Game sound, via the Web Audio API so short sounds can overlap and be pitched/levelled.
// Browsers block audio until the player interacts, so everything starts on the first
// click or key press.
const FILES = {
  crowd: 'static-crowd-noise.mp3', // background, loops forever
  goal: 'goal-sound.mp3',
  goalCrowd: 'goal-crowd-noise.mp3',
  missCrowd: 'miss-crowd-noise.mp3',
  crossbar: 'hitting-crossbar.mp3', // posts and crossbar
  kick: 'soccer-kick.mp3', // the strike, and the keeper's touch
  bounce: 'bounce-football.mp3' // the ball bouncing on the grass
};
// Per-sound volume multipliers, so quiet source files can be lifted to match the others.
const GAIN = { goal: 2.2, crossbar: 2, bounce: 1.6 };
const CROWD_VOLUME = 0.45;
const CROWD_FADE_IN = 3; // seconds for the background crowd to come up at the start
const REACTION_FADE_IN = 0.5; // seconds for a cheer or groan to swell in
const REACTION_FADE_OUT = 2; // seconds for it to die away at the end
const REACTION_MAX = 7; // cap on how long a cheer or groan lasts, including the fade
const GOAL_FADE_OUT = 1; // the goal sound effect eases out rather than stopping dead

export function createAudio() {
  const context = new AudioContext();
  const master = context.createGain();
  master.connect(context.destination);
  const buffers = {};
  const lastPlayed = {};
  let reactions = []; // crowd reactions, faded out when the next one starts or on a new kick
  let background = null;

  const loaded = Promise.all(Object.entries(FILES).map(async ([name, file]) => {
    try {
      const response = await fetch(`/audio/${file}`);
      buffers[name] = await context.decodeAudioData(await response.arrayBuffer());
    } catch (error) {
      console.warn(`Could not load sound ${file}:`, error);
    }
  }));

  // fadeIn: seconds to ramp up from silence, so crowd sounds swell in instead of snapping on.
  // fadeOut: seconds to ease down to silence before the sound ends, instead of cutting off.
  // maxLength: stop long recordings early (with the fade), e.g. a cheer that runs on too long.
  function source(name, volume, { loop = false, rate = 1, fadeIn = 0, fadeOut = 0, maxLength = Infinity } = {}) {
    const node = context.createBufferSource();
    node.buffer = buffers[name];
    node.loop = loop;
    node.playbackRate.value = rate;
    const gain = context.createGain();
    const now = context.currentTime;
    gain.gain.setValueAtTime(fadeIn > 0 ? 0 : volume, now);
    if (fadeIn > 0) gain.gain.linearRampToValueAtTime(volume, now + fadeIn);
    let end = Infinity;
    if (!loop) {
      end = Math.min(node.buffer.duration / rate, maxLength);
      const fadeStart = Math.max(fadeIn, end - Math.min(fadeOut, end));
      gain.gain.setValueAtTime(volume, now + fadeStart);
      gain.gain.linearRampToValueAtTime(0, now + end);
    }
    node.connect(gain).connect(master);
    node.start();
    if (end !== Infinity) node.stop(now + end + 0.02);
    return { node, gain, end: now + end };
  }

  /**
   * One-shot sound. cooldown stops a sound retriggering every physics step on a rolling contact;
   * rate adds a little pitch variety so repeats don't sound identical.
   */
  // Every one-shot gets at least a tiny fade-out so it never ends with a click.
  function play(name, { volume = 1, cooldown = 0.12, vary = 0.06, fadeIn = 0, fadeOut = 0.08, maxLength = Infinity } = {}) {
    if (!buffers[name] || context.state !== 'running') return;
    const now = context.currentTime;
    if (now - (lastPlayed[name] ?? -Infinity) < cooldown) return;
    lastPlayed[name] = now;
    return source(name, volume * (GAIN[name] ?? 1), { rate: 1 + (Math.random() * 2 - 1) * vary, fadeIn, fadeOut, maxLength });
  }

  // While a reaction plays, the background crowd dips a little so the two don't stack up
  // into a sudden jump in loudness, then eases back.
  function duckBackground(level, seconds) {
    if (!background) return;
    const now = context.currentTime;
    background.gain.gain.cancelScheduledValues(now);
    background.gain.gain.setValueAtTime(background.gain.gain.value, now);
    background.gain.gain.linearRampToValueAtTime(CROWD_VOLUME * level, now + seconds);
  }

  function fadeOutReactions(seconds) {
    const now = context.currentTime;
    for (const { node, gain } of reactions) {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0, now + seconds);
      node.stop(now + seconds + 0.05);
    }
    reactions = [];
    duckBackground(1, seconds + 0.5);
  }

  /** Crowd reaction: swells in over a moment and replaces any reaction still playing. */
  function react(name, volume = 1) {
    fadeOutReactions(0.6);
    const sound = play(name, { volume, cooldown: 0, vary: 0, fadeIn: REACTION_FADE_IN, fadeOut: REACTION_FADE_OUT, maxLength: REACTION_MAX });
    if (sound) {
      reactions.push(sound);
      duckBackground(0.55, REACTION_FADE_IN);
      // Bring the background crowd back up as the reaction fades away on its own.
      const now = context.currentTime;
      const g = background?.gain.gain;
      if (g) {
        g.setValueAtTime(CROWD_VOLUME * 0.55, Math.max(now + REACTION_FADE_IN, sound.end - REACTION_FADE_OUT));
        g.linearRampToValueAtTime(CROWD_VOLUME, sound.end);
      }
    }
  }

  const unlock = async () => {
    await context.resume();
    await loaded;
    if (!background && buffers.crowd) background = source('crowd', CROWD_VOLUME, { loop: true, fadeIn: CROWD_FADE_IN });
    if (background) {
      removeEventListener('pointerdown', unlock);
      removeEventListener('keydown', unlock);
    }
  };
  addEventListener('pointerdown', unlock);
  addEventListener('keydown', unlock);

  let muted = false;
  function setMute(on) {
    muted = on;
    master.gain.setTargetAtTime(muted ? 0 : 1, context.currentTime, 0.05);
    return muted;
  }
  function toggleMute() {
    muted = !muted;
    master.gain.setTargetAtTime(muted ? 0 : 1, context.currentTime, 0.05);
    return muted;
  }

  return { play, react, fadeOutReactions, toggleMute, setMute, GOAL_FADE_OUT };
}

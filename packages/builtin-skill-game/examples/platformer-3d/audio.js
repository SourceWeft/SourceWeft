// Synthesized sound effects: no audio files, only oscillators and noise.
// The AudioContext is created inside the first user gesture (unlock) and stays
// silent before that, as browsers require.

let ctx = null;
let master = null;
let noise = null;
let wind = null;

export function unlockAudio() {
  if (ctx) {
    ctx.resume?.();
    return;
  }
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return;
  ctx = new Context();
  master = ctx.createGain();
  master.gain.value = 0.55;
  master.connect(ctx.destination);
  // One second of white noise, reused by every noisy sound.
  noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  startWind();
  ctx.resume?.();
}

/** Suspend while paused so nothing keeps playing behind the pause screen. */
export function setAudioRunning(running) {
  if (!ctx) return;
  if (running) ctx.resume?.();
  else ctx.suspend?.();
}

function envelope(gain, at, volume, attack, duration) {
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
}

/** A pitched blip that can glide from one frequency to another. */
function tone(from, to, duration, type = "triangle", volume = 0.12, delay = 0) {
  if (!ctx) return;
  const at = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, at);
  osc.frequency.exponentialRampToValueAtTime(to, at + duration);
  envelope(gain, at, volume, 0.008, duration);
  osc.connect(gain).connect(master);
  osc.start(at);
  osc.stop(at + duration + 0.02);
}

/** Filtered noise: thuds, crackles and whooshes. */
function hiss(frequency, duration, volume = 0.1, type = "lowpass", q = 0.8) {
  if (!ctx) return;
  const at = ctx.currentTime;
  const source = ctx.createBufferSource();
  source.buffer = noise;
  source.playbackRate.value = 0.6 + Math.random() * 0.8;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = frequency;
  filter.Q.value = q;
  const gain = ctx.createGain();
  envelope(gain, at, volume, 0.005, duration);
  source.connect(filter).connect(gain).connect(master);
  source.start(at, Math.random() * 0.5);
  source.stop(at + duration + 0.02);
}

// A gentle, endless wind bed that gives the sky some air.
function startWind() {
  const source = ctx.createBufferSource();
  source.buffer = noise;
  source.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 420;
  filter.Q.value = 0.6;
  const gain = ctx.createGain();
  gain.gain.value = 0.035;
  // A slow LFO sways the filter so the wind breathes.
  const lfo = ctx.createOscillator();
  const depth = ctx.createGain();
  lfo.frequency.value = 0.13;
  depth.gain.value = 180;
  lfo.connect(depth).connect(filter.frequency);
  source.connect(filter).connect(gain).connect(master);
  source.start();
  lfo.start();
  wind = gain;
}

const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24]; // major pentatonic steps

export const sfx = {
  jump() {
    tone(330, 720, 0.16, "square", 0.05);
    tone(660, 1100, 0.1, "sine", 0.04);
  },
  land(strength) {
    hiss(260, 0.12 + strength * 0.08, 0.06 + strength * 0.14);
  },
  step() {
    hiss(1400, 0.035, 0.018, "bandpass", 2);
  },
  gem(index) {
    const base = 740 * Math.pow(2, SCALE[index % SCALE.length] / 12);
    tone(base, base, 0.12, "triangle", 0.11);
    tone(base * 1.5, base * 1.5, 0.22, "sine", 0.08, 0.07);
  },
  crumble() {
    hiss(900, 0.25, 0.07, "bandpass", 3);
  },
  fall() {
    tone(520, 90, 0.7, "sawtooth", 0.05);
    hiss(500, 0.6, 0.06);
  },
  hurt() {
    tone(220, 70, 0.35, "square", 0.07);
  },
  portal() {
    [0, 4, 7, 12].forEach((step, i) =>
      tone(
        523 * Math.pow(2, step / 12),
        523 * Math.pow(2, step / 12),
        0.35,
        "sine",
        0.08,
        i * 0.09,
      ),
    );
  },
  win() {
    [0, 4, 7, 12, 16, 19, 24].forEach((step, i) =>
      tone(
        392 * Math.pow(2, step / 12),
        392 * Math.pow(2, step / 12) * 1.01,
        0.45,
        "triangle",
        0.09,
        i * 0.08,
      ),
    );
    hiss(3000, 1.2, 0.04, "highpass");
  },
  lose() {
    [0, -3, -7, -12].forEach((step, i) =>
      tone(
        330 * Math.pow(2, step / 12),
        320 * Math.pow(2, step / 12),
        0.4,
        "triangle",
        0.09,
        i * 0.16,
      ),
    );
  },
  setWind(level) {
    if (wind)
      wind.gain.setTargetAtTime(0.02 + level * 0.06, ctx.currentTime, 0.4);
  },
};

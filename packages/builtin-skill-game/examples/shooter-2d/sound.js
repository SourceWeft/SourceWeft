// Sound effects synthesized with WebAudio: no files. The AudioContext is
// created inside the first user gesture, as browsers require; until then
// every effect is silent.

let audio = null;
let master = null;
let noiseBuffer = null;
let muted = false;
const VOLUME = 0.32;

export function unlockAudio() {
  if (audio) {
    if (audio.state === "suspended") audio.resume?.();
    return;
  }
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return;
  audio = new Context();
  master = audio.createGain();
  master.gain.value = muted ? 0 : VOLUME;
  master.connect(audio.destination);
  // Half a second of white noise, reused by every explosion and impact.
  noiseBuffer = audio.createBuffer(
    1,
    Math.floor(audio.sampleRate / 2),
    audio.sampleRate,
  );
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  audio.resume?.();
}

export function toggleMute() {
  muted = !muted;
  if (master) master.gain.value = muted ? 0 : VOLUME;
  return muted;
}

/** One oscillator sweeping from `from` to `to` Hz with a fast decay. */
function tone(type, from, to, duration, volume, delay = 0) {
  if (!audio) return;
  const t = audio.currentTime + delay;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, t);
  oscillator.frequency.exponentialRampToValueAtTime(
    Math.max(20, to),
    t + duration,
  );
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  oscillator.connect(gain).connect(master);
  oscillator.start(t);
  oscillator.stop(t + duration + 0.02);
}

/** Filtered noise: the filter sweep decides whether it is a hiss or a boom. */
function noise(duration, volume, from, to, delay = 0) {
  if (!audio) return;
  const t = audio.currentTime + delay;
  const source = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  const gain = audio.createGain();
  source.buffer = noiseBuffer;
  source.loop = true;
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(from, t);
  filter.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + duration);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  source.connect(filter).connect(gain).connect(master);
  source.start(t);
  source.stop(t + duration + 0.02);
}

const notes = (list, type, length, volume, gap = length) =>
  list.forEach((f, i) => tone(type, f, f * 0.995, length, volume, i * gap));

export const sfx = {
  start: () => notes([392, 523, 784], "square", 0.09, 0.05, 0.07),
  shoot: () => {
    tone("square", 1250, 380, 0.07, 0.035);
    noise(0.04, 0.04, 7000, 1500);
  },
  jump: () => tone("triangle", 240, 640, 0.13, 0.09),
  land: () => noise(0.06, 0.06, 900, 200),
  hit: () => {
    tone("square", 320, 140, 0.05, 0.04);
    noise(0.05, 0.06, 3200, 700);
  },
  explode: (big = false) => {
    noise(big ? 0.9 : 0.35, big ? 0.4 : 0.22, big ? 2600 : 3800, 60);
    tone("sine", big ? 130 : 170, 28, big ? 0.7 : 0.28, big ? 0.4 : 0.2);
  },
  pickup: () => notes([988, 1319], "square", 0.08, 0.035, 0.06),
  heart: () => notes([659, 880, 1175], "triangle", 0.1, 0.07, 0.07),
  hurt: () => {
    tone("sawtooth", 360, 60, 0.32, 0.1);
    noise(0.22, 0.14, 2400, 200);
  },
  enemyShot: () => tone("sawtooth", 620, 240, 0.12, 0.03),
  stomp: () => {
    tone("sine", 95, 28, 0.55, 0.45);
    noise(0.4, 0.3, 900, 50);
  },
  warning: () =>
    [0, 0.36, 0.72].forEach((d) => tone("square", 700, 420, 0.28, 0.045, d)),
  wave: () => notes([523, 659], "square", 0.08, 0.04, 0.08),
  clear: () => notes([523, 659, 784, 1047], "square", 0.09, 0.04, 0.07),
  win: () =>
    notes([523, 659, 784, 1047, 784, 1047], "square", 0.16, 0.05, 0.13),
  lose: () => notes([392, 330, 262, 196], "triangle", 0.26, 0.09, 0.2),
};

// Synthesized sound: an engine pitched by speed and gear, tyre squeal from
// filtered noise, and short blips for events. Silent until the first input.
export class Sound {
  constructor() {
    this.context = null;
  }

  /** Call inside a user gesture: browsers only start audio after one. */
  unlock() {
    if (this.context) {
      this.context.resume?.();
      return;
    }
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    const ctx = (this.context = new Context());
    ctx.resume?.();
    this.master = ctx.createGain();
    this.master.gain.value = 0.7;
    this.master.connect(ctx.destination);

    // Engine: a sawtooth and a square an octave down through a low-pass filter.
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = "lowpass";
    this.engineFilter.frequency.value = 600;
    this.engineFilter.Q.value = 4;
    this.engineFilter.connect(this.engineGain).connect(this.master);
    this.engine = [
      ["sawtooth", 1, 0.5],
      ["square", 0.5, 0.35],
    ].map(([type, ratio, level]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      gain.gain.value = level;
      osc.connect(gain).connect(this.engineFilter);
      osc.start();
      return { osc, ratio };
    });

    // Tyre squeal: looping noise through a band-pass filter.
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let k = 0; k < data.length; k++) data[k] = Math.random() * 2 - 1;
    const squeal = ctx.createBufferSource();
    squeal.buffer = this.noise;
    squeal.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 1400;
    band.Q.value = 3;
    this.skidGain = ctx.createGain();
    this.skidGain.gain.value = 0;
    squeal.connect(band).connect(this.skidGain).connect(this.master);
    squeal.start();
  }

  /** speed in m/s, throttle 0..1, skid 0..1; on = engine audible. */
  update(speed, throttle, skid, on) {
    if (!this.context) return;
    const t = this.context.currentTime;
    // Five gears: rpm climbs within each band and drops at a shift.
    const s = Math.abs(speed);
    const gear = Math.min(4, Math.floor(s / 10));
    const rpm = (s - gear * 10) / 10;
    const pitch = 55 + gear * 6 + rpm * 70 + throttle * 8;
    for (const { osc, ratio } of this.engine)
      osc.frequency.setTargetAtTime(pitch * ratio, t, 0.05);
    this.engineFilter.frequency.setTargetAtTime(
      400 + throttle * 900 + s * 12,
      t,
      0.08,
    );
    this.engineGain.gain.setTargetAtTime(
      on ? 0.07 + throttle * 0.05 : 0,
      t,
      0.1,
    );
    this.skidGain.gain.setTargetAtTime(on ? skid * 0.08 : 0, t, 0.05);
  }

  /** A short tone with an exponential fade. */
  blip(
    frequency,
    duration = 0.12,
    type = "sine",
    volume = 0.12,
    delay = 0,
    slide = 0,
  ) {
    if (!this.context) return;
    const ctx = this.context;
    const start = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);
    if (slide)
      osc.frequency.exponentialRampToValueAtTime(
        frequency * slide,
        start + duration,
      );
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain).connect(this.master);
    osc.start(start);
    osc.stop(start + duration + 0.02);
  }

  /** A low thump with a burst of noise, scaled by impact strength 0..1. */
  crash(strength) {
    if (!this.context) return;
    const ctx = this.context;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 900;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0.25 * strength, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    source.connect(filter).connect(gain).connect(this.master);
    source.start(t, Math.random() * 0.5, 0.4);
    this.blip(90, 0.25, "sine", 0.3 * strength, 0, 0.5);
  }

  checkpoint() {
    this.blip(880, 0.12, "triangle", 0.12);
    this.blip(1320, 0.22, "triangle", 0.12, 0.08);
  }

  lap() {
    [660, 880, 1100, 1320].forEach((f, k) =>
      this.blip(f, 0.16, "square", 0.05, k * 0.07),
    );
  }

  win() {
    [523, 659, 784, 1046, 784, 1046].forEach((f, k) =>
      this.blip(f, 0.3, "triangle", 0.12, k * 0.12),
    );
  }

  lose() {
    this.blip(330, 0.9, "sawtooth", 0.08, 0, 0.35);
  }
}

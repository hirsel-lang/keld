// Web Audio synthesis and a look-ahead scheduler. Voices work on any BaseAudioContext,
// so the live engine and the offline WAV render use the same sounds.
import {OCTAVE, STEPS, TRACK_IDS, semitones, stepSeconds, stepOffset} from "./model.js";

const hz = midi => 440 * 2 ** ((midi - 69) / 12);
const midiOf = (p, degree, octave) => 12 * (octave + 1) + p.root + semitones(p.scale, degree);

function noise(ctx) {
  if (ctx.__loopsNoise) return ctx.__loopsNoise;
  const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let seed = 22222;
  for (let i = 0; i < d.length; i++) { seed = (seed * 16807) % 2147483647; d[i] = seed / 1073741823.5 - 1; }
  ctx.__loopsNoise = buf;
  return buf;
}

function env(ctx, out, t, peak, attack, decay) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(out);
  return g;
}

function osc(ctx, type, freq, t, stop, dest) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.connect(dest);
  o.start(t);
  o.stop(stop);
  return o;
}

function burst(ctx, t, dur, dest) {
  const s = ctx.createBufferSource();
  s.buffer = noise(ctx);
  s.connect(dest);
  s.start(t, Math.random() * 0.5, dur + 0.05);
  return s;
}

const VOICES = {
  kick(ctx, bus, t, cell) {
    const g = env(ctx, bus.dry, t, cell.accent ? 1 : 0.78, 0.004, 0.42);
    const o = osc(ctx, "sine", 160, t, t + 0.5, g);
    o.frequency.exponentialRampToValueAtTime(44, t + 0.12);
    const click = env(ctx, bus.dry, t, 0.25, 0.001, 0.02);
    osc(ctx, "triangle", 1200, t, t + 0.03, click);
  },
  snare(ctx, bus, t, cell) {
    const level = cell.accent ? 0.62 : 0.42;
    const body = env(ctx, bus.dry, t, level * 0.7, 0.002, 0.11);
    osc(ctx, "triangle", 196, t, t + 0.16, body).frequency.exponentialRampToValueAtTime(150, t + 0.1);
    const bp = ctx.createBiquadFilter();
    bp.type = "highpass"; bp.frequency.value = 1400;
    const g = env(ctx, bus.dry, t, level, 0.002, 0.2);
    bp.connect(g);
    const send = ctx.createGain(); send.gain.value = 0.18; g.connect(send); send.connect(bus.space);
    burst(ctx, t, 0.25, bp);
  },
  hat(ctx, bus, t, cell) {
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass"; hp.frequency.value = 7500;
    const g = env(ctx, bus.dry, t, cell.accent ? 0.3 : 0.14, 0.001, cell.accent ? 0.09 : 0.04);
    hp.connect(g);
    burst(ctx, t, 0.12, hp);
  },
  perc(ctx, bus, t, cell) {
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass"; bp.frequency.value = 1700; bp.Q.value = 6;
    const g = env(ctx, bus.dry, t, cell.accent ? 0.55 : 0.36, 0.001, 0.07);
    bp.connect(g);
    const send = ctx.createGain(); send.gain.value = 0.45; g.connect(send); send.connect(bus.space);
    osc(ctx, "square", 820, t, t + 0.1, bp);
    osc(ctx, "sine", 1240, t, t + 0.1, bp);
  },
  bass(ctx, bus, t, cell, p, len) {
    const f = hz(midiOf(p, cell.note, OCTAVE.bass));
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.Q.value = 9;
    lp.frequency.setValueAtTime(cell.accent ? 2400 : 1300, t);
    lp.frequency.exponentialRampToValueAtTime(140, t + len * 1.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(cell.accent ? 0.42 : 0.32, t + 0.006);
    g.gain.setTargetAtTime(0.0001, t + len * 1.5, 0.04);
    lp.connect(g); g.connect(bus.dry);
    const end = t + len * 1.5 + 0.3;
    osc(ctx, "sawtooth", f, t, end, lp);
    osc(ctx, "square", f / 2, t, end, lp).detune.value = 4;
  },
  keys(ctx, bus, t, cell, p, len) {
    const chord = [0, 2, 4, 6].map(d => hz(midiOf(p, cell.note + d, OCTAVE.keys)));
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.setValueAtTime(cell.accent ? 3600 : 2200, t);
    lp.frequency.exponentialRampToValueAtTime(600, t + len * 3);
    const g = env(ctx, lp, t, cell.accent ? 0.11 : 0.075, 0.008, len * 3.2);
    lp.connect(bus.dry);
    const send = ctx.createGain(); send.gain.value = 0.55; lp.connect(send); send.connect(bus.space);
    const end = t + len * 3.4;
    for (const f of chord) {
      osc(ctx, "triangle", f, t, end, g).detune.value = -6;
      osc(ctx, "sine", f * 2, t, end, g).detune.value = 5;
    }
  },
};

let curve;
function softClip() {
  if (curve) return curve;
  curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((i / 1024 - 1) * 1.2) / Math.tanh(1.2) * 0.97;
  return curve;
}

// A shared output bus: dry path plus a dotted-eighth feedback delay "space" send.
export function bus(ctx, tempo) {
  // mix -> compressor -> master level -> tanh soft clip, so a dense accent stack never hard-clips.
  const mix = ctx.createGain(); mix.gain.value = 0.6;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18; comp.knee.value = 6; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.14;
  const master = ctx.createGain(); master.gain.value = 1.1;
  const clip = ctx.createWaveShaper();
  clip.curve = softClip(); clip.oversample = "2x";
  mix.connect(comp); comp.connect(master); master.connect(clip); clip.connect(ctx.destination);
  const dry = ctx.createGain(); dry.connect(mix);
  const space = ctx.createGain(); space.gain.value = 0.5;
  const delay = ctx.createDelay(2); delay.delayTime.value = stepSeconds(tempo) * 3;
  const fb = ctx.createGain(); fb.gain.value = 0.36;
  const tone = ctx.createBiquadFilter(); tone.type = "lowpass"; tone.frequency.value = 3200;
  const wet = ctx.createGain(); wet.gain.value = 0.32;
  space.connect(delay); delay.connect(tone); tone.connect(fb); fb.connect(delay); tone.connect(wet); wet.connect(mix);
  return {dry, space, delay, master, setTempo(bpm, t) { delay.delayTime.setTargetAtTime(stepSeconds(bpm) * 3, t, 0.05); }};
}

export function playStep(ctx, out, p, step, t, muted = new Set()) {
  const len = stepSeconds(p.tempo);
  for (const id of TRACK_IDS) {
    const cell = p.tracks[id][step];
    if (cell && !muted.has(id)) VOICES[id](ctx, out, t, cell, p, len);
  }
}

export class Engine {
  constructor(getPattern, {lookahead = 0.12, interval = 25, makeContext} = {}) {
    this.getPattern = getPattern;
    this.lookahead = lookahead;
    this.interval = interval;
    this.makeContext = makeContext ?? (() => new (globalThis.AudioContext || globalThis.webkitAudioContext)({latencyHint: "interactive"}));
    this.ctx = null;
    this.out = null;
    this.playing = false;
    this.muted = new Set();
    this.queue = [];     // {step, time} scheduled but not yet shown
    this.timer = null;
    this.nextStep = 0;
    this.nextTime = 0;   // unswung time of nextStep
  }
  async start() {
    if (this.playing) return;
    if (!this.ctx) { this.ctx = this.makeContext(); this.out = bus(this.ctx, this.getPattern().tempo); }
    if (this.ctx.state !== "running") await this.ctx.resume();
    this.playing = true;
    this.nextStep = 0;
    this.nextTime = this.ctx.currentTime + 0.06;
    this.queue = [];
    this.tick();
  }
  stop() {
    if (!this.playing) return;
    this.playing = false;
    clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    // Fade the tails instead of cutting them, then rebuild a clean bus for the next start.
    const {ctx, out} = this;
    out.master.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
    setTimeout(() => out.master.disconnect(), 400);
    this.out = bus(ctx, this.getPattern().tempo);
  }
  tick() {
    const ctx = this.ctx;
    const until = ctx.currentTime + this.lookahead;
    // A long stall (background tab) skips ahead instead of firing a burst of late notes.
    if (this.nextTime < ctx.currentTime - 0.25) this.nextTime = ctx.currentTime + 0.02;
    while (this.nextTime < until) {
      const p = this.getPattern();
      const t = this.nextTime + stepOffset(p, this.nextStep);
      playStep(ctx, this.out, p, this.nextStep, t, this.muted);
      this.queue.push({step: this.nextStep, time: t});
      this.out.setTempo(p.tempo, ctx.currentTime);
      this.nextTime += stepSeconds(p.tempo);
      this.nextStep = (this.nextStep + 1) % STEPS;
    }
    this.timer = setTimeout(() => this.tick(), this.interval);
  }
  // The step currently sounding, or null. Drains shown entries.
  now() {
    if (!this.playing) return null;
    const t = this.ctx.currentTime;
    let shown = null;
    while (this.queue.length && this.queue[0].time <= t) shown = this.queue.shift();
    return shown;
  }
}

// Renders `loops` passes of the pattern to a 16-bit stereo WAV Blob.
export async function renderWav(p, loops = 4, sampleRate = 44100, muted = new Set()) {
  const len = stepSeconds(p.tempo);
  const seconds = len * STEPS * loops + 2.5;
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
  const out = bus(ctx, p.tempo);
  for (let i = 0; i < STEPS * loops; i++) {
    const step = i % STEPS;
    playStep(ctx, out, p, step, 0.02 + i * len + stepOffset(p, step), muted);
  }
  return wav(await ctx.startRendering());
}

export function wav(buffer) {
  const ch = buffer.numberOfChannels, n = buffer.length, rate = buffer.sampleRate;
  const data = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const text = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  text(0, "RIFF"); data.setUint32(4, 36 + n * ch * 2, true); text(8, "WAVE");
  text(12, "fmt "); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
  data.setUint32(24, rate, true); data.setUint32(28, rate * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true);
  text(36, "data"); data.setUint32(40, n * ch * 2, true);
  const chans = Array.from({length: ch}, (_, c) => buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const s = Math.max(-1, Math.min(1, chans[c][i]));
    data.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return new Blob([data.buffer], {type: "audio/wav"});
}

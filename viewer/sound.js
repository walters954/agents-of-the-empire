// Sound effects, made in the browser with the Web Audio API. No audio files, so nothing to license.
// Off until the person turns sound on (browsers block audio before a click anyway).

let ctx = null;
let on = false;

export function setSound(enabled) {
  on = enabled;
  if (on && !ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (on && ctx.state === "suspended") ctx.resume();
}
export const soundOn = () => on;

function tone({ freq = 440, to = freq, type = "sine", dur = 0.12, vol = 0.12, delay = 0 }) {
  if (!on || !ctx) return;
  const t = ctx.currentTime + delay;
  const osc = ctx.createOscillator(), gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

function noise({ dur = 0.15, vol = 0.15, delay = 0, cutoff = 1800 }) {
  if (!on || !ctx) return;
  const t = ctx.currentTime + delay;
  const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  const src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
  src.buffer = buf;
  filter.type = "lowpass";
  filter.frequency.value = cutoff;
  gain.gain.value = vol;
  src.connect(filter).connect(gain).connect(ctx.destination);
  src.start(t);
}

export const sfx = {
  gather: () => { tone({ freq: 784, type: "sine", dur: .11, vol: .06 }); tone({ freq: 1175, type: "sine", dur: .17, vol: .04, delay: .06 }); },
  turn: () => { tone({ freq: 392, type: "triangle", dur: .15, vol: .045 }); tone({ freq: 587, type: "triangle", dur: .18, vol: .045, delay: .09 }); },
  defeat: () => [392, 330, 262, 196].forEach((freq, i) => tone({ freq, type: "triangle", dur: i === 3 ? .85 : .35, vol: .07, delay: i*.19 })),
  move: () => tone({ freq: 520, to: 600, type: "triangle", dur: 0.06, vol: 0.04 }),
  train: () => { tone({ freq: 392, type: "triangle", dur: 0.08, vol: 0.06 }); tone({ freq: 523, type: "triangle", dur: 0.1, vol: 0.06, delay: 0.07 }); },
  build: () => { noise({ dur: 0.08, vol: 0.12, cutoff: 900 }); noise({ dur: 0.08, vol: 0.12, cutoff: 900, delay: 0.12 }); },
  hit: () => { noise({ dur: 0.09, vol: 0.18, cutoff: 2400 }); tone({ freq: 220, to: 110, type: "square", dur: 0.08, vol: 0.05 }); },
  death: () => { tone({ freq: 300, to: 60, type: "sawtooth", dur: 0.35, vol: 0.08 }); noise({ dur: 0.3, vol: 0.12, cutoff: 700 }); },
  crumble: () => { noise({ dur: 0.7, vol: 0.22, cutoff: 500 }); tone({ freq: 110, to: 40, type: "sawtooth", dur: 0.7, vol: 0.08 }); },
  alarm: () => { for (let k = 0; k < 3; k++) tone({ freq: 880, to: 660, type: "square", dur: 0.12, vol: 0.05, delay: k * 0.18 }); },
  horn: () => { tone({ freq: 196, type: "sawtooth", dur: 0.5, vol: 0.06 }); tone({ freq: 294, type: "sawtooth", dur: 0.6, vol: 0.05, delay: 0.25 }); },
  victory: () => [523, 659, 784, 1047].forEach((f, k) => tone({ freq: f, type: "triangle", dur: k === 3 ? 0.6 : 0.16, vol: 0.08, delay: k * 0.15 })),
};

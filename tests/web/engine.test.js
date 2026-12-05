import { test, eq, near, ok } from "./runner.js";
import * as E from "../../src/audio/engine.js";

const fill = (n, v) => new Float32Array(n).fill(v);
const sine = (f, amp, secs, rate) =>
  Float32Array.from({ length: Math.round(secs * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / rate));
const rms = (x, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / (b - a));
};
const db = (r) => 20 * Math.log10(r);

function item(data, rate, fx = {}, segments = null) {
  const chs = Array.isArray(data) ? data : [data];
  return {
    rate,
    channels: chs.length,
    sources: [chs],
    segments: segments ?? [{ src: 0, start: 0, end: chs[0].length, gain: 1 }],
    fx: { ...E.defaultFx(), ...fx },
  };
}

test("defaultFx", () => {
  eq(E.defaultFx(), { volume: 0, eq: { bass: 0, mid: 0, treble: 0 }, fadeIn: 0, fadeOut: 0 });
});

test("render bez efektów oddaje próbki", async () => {
  const buf = await E.renderDoc(item(fill(8000, 0.5), 8000));
  eq(buf.length, 8000);
  near(buf.getChannelData(0)[4000], 0.5, 1e-6);
});

test("fade in – krzywa równej mocy", async () => {
  const buf = await E.renderDoc(item(fill(16000, 1), 8000, { eq: { bass: 0, mid: 0, treble: 0 }, fadeIn: 1 }));
  const d = buf.getChannelData(0);
  near(d[0], 0, 0.01);
  near(d[4000], Math.SQRT1_2, 0.02);
  near(d[12000], 1, 0.01);
});

test("fade out – krzywa równej mocy", async () => {
  const buf = await E.renderDoc(item(fill(16000, 1), 8000, { fadeOut: 1 }));
  const d = buf.getChannelData(0);
  near(d[4000], 1, 0.01);
  near(d[12000], Math.SQRT1_2, 0.02);
  near(d[15999], 0, 0.01);
});

test("głośność −6 dB", async () => {
  const buf = await E.renderDoc(item(fill(8000, 1), 8000, { volume: -6 }));
  near(buf.getChannelData(0)[4000], 0.501, 0.01);
});

test("korektor: basy +12 dB podbijają 60 Hz, nie ruszają 10 kHz", async () => {
  const fx = { eq: { bass: 12, mid: 0, treble: 0 } };
  const lo = (await E.renderDoc(item(sine(60, 0.1, 1, 48000), 48000, fx))).getChannelData(0);
  const hi = (await E.renderDoc(item(sine(10000, 0.1, 1, 48000), 48000, fx))).getChannelData(0);
  const gLo = db(rms(lo, 9600) / rms(sine(60, 0.1, 1, 48000), 9600));
  const gHi = db(rms(hi, 9600) / rms(sine(10000, 0.1, 1, 48000), 9600));
  ok(gLo >= 9 && gLo <= 12.5, `60 Hz: ${gLo.toFixed(2)} dB`);
  ok(Math.abs(gHi) < 0.5, `10 kHz: ${gHi.toFixed(2)} dB`);
});

test("korektor: soprany +12 dB podbijają 12 kHz", async () => {
  const x = sine(12000, 0.1, 1, 48000);
  const y = (await E.renderDoc(item(x, 48000, { eq: { bass: 0, mid: 0, treble: 12 } }))).getChannelData(0);
  const g = db(rms(y, 9600) / rms(x, 9600));
  ok(g >= 9 && g <= 12.5, `12 kHz: ${g.toFixed(2)} dB`);
});

test("korektor: średnie −12 dB tłumią 1 kHz", async () => {
  const x = sine(1000, 0.1, 1, 48000);
  const y = (await E.renderDoc(item(x, 48000, { eq: { bass: 0, mid: -12, treble: 0 } }))).getChannelData(0);
  const g = db(rms(y, 9600) / rms(x, 9600));
  near(g, -12, 1);
});

test("gain segmentu", async () => {
  const segs = [
    { src: 0, start: 0, end: 100, gain: 1 },
    { src: 0, start: 100, end: 200, gain: 0.5 },
    { src: 0, start: 200, end: 300, gain: 1 },
  ];
  const d = (await E.renderDoc(item(fill(300, 1), 8000, {}, segs))).getChannelData(0);
  near(d[50], 1, 1e-4);
  near(d[150], 0.5, 1e-4);
  near(d[250], 1, 1e-4);
});

test("fx:false pomija efekty", async () => {
  const it = item(fill(8000, 1), 8000, { volume: -12, fadeIn: 0.5, eq: { bass: 12, mid: 0, treble: 0 } });
  const d = (await E.renderDoc(it, { fx: false })).getChannelData(0);
  near(d[100], 1, 1e-4);
});

test("render stereo i po cięciu", async () => {
  const l = Float32Array.from({ length: 1000 }, (_, i) => i / 1000);
  const r = fill(1000, -0.25);
  const segs = [{ src: 0, start: 0, end: 100, gain: 1 }, { src: 0, start: 500, end: 600, gain: 1 }];
  const buf = await E.renderDoc(item([l, r], 8000, {}, segs));
  eq(buf.numberOfChannels, 2);
  eq(buf.length, 200);
  near(buf.getChannelData(0)[150], 0.55, 1e-4);
  near(buf.getChannelData(1)[150], -0.25, 1e-4);
});

test("render pustej osi → null", async () => {
  eq(await E.renderDoc(item(fill(10, 1), 8000, {}, [])), null);
});

test("conform 48 kHz mono → 44,1 kHz stereo", async () => {
  const x = sine(440, 0.5, 0.5, 48000);
  const out = await E.conform([x], 48000, 44100, 2);
  eq(out.length, 2);
  near(out[0].length, 22050, 1);
  eq(Array.from(out[0].subarray(0, 50)), Array.from(out[1].subarray(0, 50)));
  near(rms(out[0], 1000, 20000), 0.5 / Math.SQRT2, 0.01);
});

test("conform stereo → mono (średnia), ta sama częstotliwość", async () => {
  const out = await E.conform([fill(100, 1), fill(100, 0)], 8000, 8000, 1);
  eq(out.length, 1);
  near(out[0][50], 0.5, 1e-6);
});

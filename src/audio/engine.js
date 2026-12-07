// Silnik dźwięku (Web Audio): odtwarzanie z efektami na żywo i render offline.
// Podgląd i eksport używają tego samego łańcucha: segmenty → fade in → fade out → korektor → głośność.

import { tr } from "../i18n.js";
import { docLength } from "./timeline.js";

export const EQ_BANDS = [
  { key: "bass", label: tr("Basy"), type: "lowshelf", freq: 120 },
  { key: "mid", label: tr("Średnie"), type: "peaking", freq: 1000, q: 0.7 },
  { key: "treble", label: tr("Soprany"), type: "highshelf", freq: 6000 },
];

export const defaultFx = () => ({ volume: 0, eq: { bass: 0, mid: 0, treble: 0 }, fadeIn: 0, fadeOut: 0 });

export const dbToGain = (db) => Math.pow(10, db / 20);

/* ---------------- Bufory ---------------- */

const buffers = new WeakMap(); // tablica kanałów źródła → AudioBuffer

/** AudioBuffer dla źródła (tablica kanałów). Tworzony raz i zapamiętywany. */
export function sourceBuffer(chs, rate) {
  let b = buffers.get(chs);
  if (!b || b.sampleRate !== rate) {
    b = new AudioBuffer({ numberOfChannels: chs.length, length: Math.max(1, chs[0].length), sampleRate: rate });
    chs.forEach((c, i) => c.length && b.copyToChannel(c, i));
    buffers.set(chs, b);
  }
  return b;
}

/** Kanały AudioBuffera jako źródło – bez kopiowania próbek. */
export function adoptBuffer(buf) {
  const chs = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  buffers.set(chs, buf);
  return chs;
}

/* ---------------- Łańcuch efektów ---------------- */

function buildChain(ctx, dest) {
  const fadeIn = ctx.createGain();
  const fadeOut = ctx.createGain();
  const filters = EQ_BANDS.map((b) => {
    const f = ctx.createBiquadFilter();
    f.type = b.type;
    f.frequency.value = b.freq;
    if (b.q) f.Q.value = b.q;
    f.gain.value = 0;
    return f;
  });
  const volume = ctx.createGain();
  [fadeIn, fadeOut, ...filters, volume].reduce((a, b) => (a.connect(b), b));
  volume.connect(dest);
  return { input: fadeIn, fadeIn, fadeOut, filters, volume };
}

function applyStatic(chain, fx, ctx, smooth) {
  const set = (param, v) => (smooth ? param.setTargetAtTime(v, ctx.currentTime, 0.015) : (param.value = v));
  EQ_BANDS.forEach((b, i) => set(chain.filters[i].gain, fx.eq[b.key] ?? 0));
  set(chain.volume.gain, dbToGain(fx.volume));
}

const CURVE_RATE = 400; // punktów krzywej na sekundę

/** Krzywa równej mocy od `t0` do `t1` (sekundy osi czasu). */
function curve(fn, t0, t1) {
  const n = Math.max(2, Math.ceil((t1 - t0) * CURVE_RATE));
  return Float32Array.from({ length: n }, (_, i) => fn(t0 + ((t1 - t0) * i) / (n - 1)));
}

/** Planuje fade in/out dla odtwarzania od `from` (s osi czasu), które zaczyna się w chwili `when` kontekstu. */
function scheduleFades(chain, fx, total, from, when) {
  const fi = Math.min(fx.fadeIn, total), fo = Math.min(fx.fadeOut, total);
  const pIn = chain.fadeIn.gain, pOut = chain.fadeOut.gain;
  pIn.cancelScheduledValues(0);
  pOut.cancelScheduledValues(0);

  if (fi > 0 && from < fi) {
    pIn.setValueCurveAtTime(curve((t) => Math.sin((Math.PI / 2) * (t / fi)), from, fi), when, fi - from);
  } else {
    pIn.setValueAtTime(1, when);
  }

  const start = total - fo;
  const outFn = (t) => Math.cos((Math.PI / 2) * Math.min(1, Math.max(0, (t - start) / fo)));
  if (fo > 0 && from < start) {
    pOut.setValueAtTime(1, when);
    pOut.setValueCurveAtTime(curve(outFn, start, total), when + (start - from), fo);
  } else if (fo > 0 && from < total) {
    pOut.setValueCurveAtTime(curve(outFn, from, total), when, total - from);
  } else {
    pOut.setValueAtTime(1, when);
  }
}

/** Planuje segmenty z zakresu [from, to) (s osi czasu) od chwili `when`. Zwraca węzły źródeł. */
function scheduleSegments(ctx, item, dest, from, to, when) {
  const nodes = [];
  let pos = 0;
  for (const s of item.segments) {
    const segStart = pos / item.rate;
    pos += s.end - s.start;
    const segEnd = pos / item.rate;
    const a = Math.max(from, segStart), b = Math.min(to, segEnd);
    if (b <= a) continue;
    const src = ctx.createBufferSource();
    src.buffer = sourceBuffer(item.sources[s.src], item.rate);
    let out = src;
    if (s.gain !== 1) {
      out = ctx.createGain();
      out.gain.value = s.gain;
      src.connect(out);
    }
    out.connect(dest);
    src.start(when + (a - from), s.start / item.rate + (a - segStart), b - a);
    nodes.push(src);
  }
  return nodes;
}

/* ---------------- Render offline (eksport, normalizacja) ---------------- */

/** Renderuje oś czasu z efektami (albo bez: `{ fx: false }`). Pusta oś → null. */
export async function renderDoc(item, { fx = true } = {}) {
  const n = docLength(item.segments);
  if (!n) return null;
  const ctx = new OfflineAudioContext(item.channels, n, item.rate);
  const chain = buildChain(ctx, ctx.destination);
  const eff = fx ? item.fx : defaultFx();
  applyStatic(chain, eff, ctx, false);
  scheduleFades(chain, eff, n / item.rate, 0, 0);
  scheduleSegments(ctx, item, chain.input, 0, n / item.rate, 0);
  return ctx.startRendering();
}

/** Przelicza próbki na inną częstotliwość i liczbę kanałów (mono → oba kanały, stereo → średnia). */
export async function conform(chs, fromRate, toRate, toChannels) {
  const n = chs[0]?.length ?? 0;
  if (fromRate === toRate && chs.length === toChannels) return chs;
  const len = Math.max(0, Math.round((n * toRate) / fromRate));
  if (!n || !len) return Array.from({ length: toChannels }, () => new Float32Array(0));
  const ctx = new OfflineAudioContext(toChannels, len, toRate);
  const src = ctx.createBufferSource();
  src.buffer = sourceBuffer(chs, fromRate);
  src.connect(ctx.destination);
  src.start(0);
  const out = await ctx.startRendering();
  return Array.from({ length: toChannels }, (_, i) => out.getChannelData(i));
}

/* ---------------- Odtwarzacz ---------------- */

const LEAD = 0.04; // s zapasu na zaplanowanie startu

export class Player {
  constructor() {
    this.ctx = null;
    this.chain = null;
    this.item = null;
    this.nodes = [];
    this.playing = false;
    this.pos = 0;
    this.bypass = false;
    this.run = 0;
    this.listener = () => {};
  }

  /** cb(stan): "play" | "pause" | "stop" | "ended". */
  onstate(cb) {
    this.listener = cb;
  }

  ensureContext(rate) {
    if (this.ctx && this.ctx.sampleRate === rate) return;
    this.ctx?.close();
    this.ctx = new AudioContext({ sampleRate: rate, latencyHint: "interactive" });
    this.chain = buildChain(this.ctx, this.ctx.destination);
  }

  /** Ustawia element biblioteki do odtwarzania (zatrzymuje bieżące odtwarzanie). */
  load(item) {
    this.halt();
    this.item = item;
    this.pos = 0;
    if (item) {
      this.ensureContext(item.rate);
      applyStatic(this.chain, this.fx(), this.ctx, false);
    }
  }

  get duration() {
    return this.item ? docLength(this.item.segments) / this.item.rate : 0;
  }

  fx() {
    return this.bypass || !this.item ? defaultFx() : this.item.fx;
  }

  /** Bieżąca pozycja (s osi czasu). */
  get time() {
    if (!this.playing) return this.pos;
    const t = this.from + Math.max(0, this.ctx.currentTime - this.t0);
    return Math.min(t, this.to);
  }

  /** Odtwarza [from, to) – bez `to` do końca. */
  play(from = this.pos, to = null) {
    if (!this.item) return;
    this.halt();
    const total = this.duration;
    to = Math.min(to ?? total, total);
    from = Math.max(0, Math.min(from, to));
    if (to - from <= 0) return;
    this.ctx.resume();
    const when = this.ctx.currentTime + LEAD;
    applyStatic(this.chain, this.fx(), this.ctx, false);
    scheduleFades(this.chain, this.fx(), total, from, when);
    this.nodes = scheduleSegments(this.ctx, this.item, this.chain.input, from, to, when);
    Object.assign(this, { from, to, t0: when, playing: true });
    this.watchEnd(to);
    this.listener("play");
  }

  /** Odtwarza gotowe próbki (podgląd odszumiania) przez ten sam łańcuch efektów. */
  playBuffer(chs, offset = 0) {
    if (!this.item) return;
    this.halt();
    this.ctx.resume();
    const when = this.ctx.currentTime + LEAD;
    const buf = sourceBuffer(chs, this.item.rate);
    const total = buf.duration;
    applyStatic(this.chain, this.fx(), this.ctx, false);
    scheduleFades(this.chain, defaultFx(), total, 0, when);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.chain.input);
    src.start(when, offset);
    this.nodes = [src];
    Object.assign(this, { from: offset, to: total, t0: when, playing: true });
    this.watchEnd(total);
    this.listener("play");
  }

  watchEnd(to) {
    const run = ++this.run;
    const last = this.nodes[this.nodes.length - 1];
    if (!last) return;
    last.onended = () => {
      if (run !== this.run || !this.playing) return;
      this.playing = false;
      this.pos = to;
      this.nodes = [];
      this.listener("ended");
    };
  }

  halt() {
    this.run++;
    for (const n of this.nodes) {
      try { n.stop(); } catch { /* już zatrzymany */ }
      n.disconnect();
    }
    this.nodes = [];
    this.playing = false;
  }

  pause() {
    if (!this.playing) return;
    this.pos = this.time;
    this.halt();
    this.listener("pause");
  }

  stop(pos = this.pos) {
    const was = this.playing;
    this.halt();
    this.pos = pos;
    if (was) this.listener("stop");
  }

  /** Efekty elementu zmieniły się – zastosuj bez przerywania odtwarzania. */
  refreshFx() {
    if (!this.item) return;
    applyStatic(this.chain, this.fx(), this.ctx, this.playing);
    if (this.playing && this.nodes.length) {
      scheduleFades(this.chain, this.fx(), this.duration, this.time, this.ctx.currentTime);
    }
  }

  setBypass(on) {
    if (this.bypass === on) return;
    this.bypass = on;
    this.refreshFx();
  }
}

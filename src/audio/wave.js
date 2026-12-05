// Widok osi czasu: linijka, fala (kanały), zaznaczenie, przejścia, kursor, mapa całości.

import { docLength, peakAt } from "./timeline.js";

const RULER = 24;
const OVERVIEW = 20;
const HANDLE = 6; // promień uchwytu przejścia (px)
const MIN_SPP = 1 / 16; // największe powiększenie: 16 px na próbkę
const STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Czas jako m:ss.mmm (albo h:mm:ss.mmm). */
export function fmtTime(sec, ms = true) {
  sec = Math.max(0, sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const ss = ms ? s.toFixed(3).padStart(6, "0") : String(Math.floor(s + 1e-6)).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${String(m).padStart(2, "0")}:${ss}`;
}

function cssVar(name, fallback) {
  return getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;
}

/**
 * Wywołuje fn(x, min, max) dla kolejnych kolumn: kolumna x obejmuje próbki osi czasu
 * [start + x·spp, start + (x+1)·spp). Uwzględnia gain segmentów. Kolumny bez dźwięku są pomijane.
 */
function scanColumns(item, ch, start, spp, count, fn) {
  const segs = item.segments;
  let si = 0, segPos = 0;
  for (let x = 0; x < count; x++) {
    const t0 = start + x * spp, t1 = t0 + spp;
    while (si < segs.length && segPos + (segs[si].end - segs[si].start) <= t0) {
      segPos += segs[si].end - segs[si].start;
      si++;
    }
    if (si >= segs.length) break;
    let lo = Infinity, hi = -Infinity, j = si, p = segPos;
    while (j < segs.length && p < t1) {
      const s = segs[j], l = s.end - s.start;
      const a = Math.max(t0, p) - p, b = Math.min(t1, p + l) - p;
      if (b > a) {
        const pk = item.peaks[s.src][ch % item.peaks[s.src].length];
        let [mn, mx] = peakAt(pk, s.start + a, s.start + Math.max(b, a + 1));
        if (s.gain !== 1) { mn *= s.gain; mx *= s.gain; }
        if (mn < lo) lo = mn;
        if (mx > hi) hi = mx;
      }
      p += l;
      j++;
    }
    if (hi >= lo) fn(x, lo, hi);
  }
}

/** Miniatura fali do biblioteki. */
export function renderThumb(item, canvas) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = "#14161b";
  ctx.fillRect(0, 0, w, h);
  const len = docLength(item.segments);
  if (!len) return;
  ctx.fillStyle = cssVar("--c-audio", "#ff8a4c");
  const mid = h / 2, amp = h * 0.42;
  scanColumns(item, 0, 0, len / w, w, (x, lo, hi) => {
    const top = mid - Math.min(1, hi) * amp, bot = mid - Math.max(-1, lo) * amp;
    ctx.fillRect(x, top, 1, Math.max(1, bot - top));
  });
}

export class WaveView {
  /**
   * handlers: seek(sample), select(sel|null), fade(which, seconds, done), view()
   */
  constructor(canvas, handlers) {
    this.cv = canvas;
    this.ctx = canvas.getContext("2d");
    this.h = handlers;
    this.item = null;
    this.playhead = null; // próbka albo null
    this.live = null; // { at, block, peaks: number[] } – ujęcie nagrywane na żywo
    this.drag = null;
    this.w = 0;
    this.hgt = 0;
    this.raf = 0;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener("pointerdown", (e) => this.down(e));
    canvas.addEventListener("pointermove", (e) => this.move(e));
    canvas.addEventListener("pointerup", (e) => this.up(e));
    canvas.addEventListener("pointercancel", () => (this.drag = null));
    canvas.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
  }

  /* ---------- Widok ---------- */

  get len() {
    return this.item ? docLength(this.item.segments) : 0;
  }

  get view() {
    return this.item.view;
  }

  resize() {
    const r = this.cv.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.w = Math.max(1, Math.floor(r.width));
    this.hgt = Math.max(1, Math.floor(r.height));
    this.cv.width = Math.round(this.w * dpr);
    this.cv.height = Math.round(this.hgt * dpr);
    this.cv.style.width = `${this.w}px`;
    this.cv.style.height = `${this.hgt}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.item?.view.fitted) this.fit(false);
    this.draw();
  }

  show(item) {
    this.item = item;
    this.drag = null;
    if (item?.view.fitted) this.fit(false);
    this.draw();
  }

  /** Długość z ujęciem nagrywanym na żywo (próbki osi czasu). */
  get fullLen() {
    const live = this.live;
    return this.len + (live ? live.peaks.length * live.block : 0);
  }

  maxSpp() {
    return Math.max(this.fullLen * (this.live ? 1.1 : 1), this.item.rate) / this.w;
  }

  clampView() {
    const v = this.view;
    v.spp = clamp(v.spp, MIN_SPP, this.maxSpp());
    v.start = clamp(v.start, 0, Math.max(0, this.fullLen - v.spp * this.w));
  }

  /** Dopasowuje całe nagranie do szerokości. */
  fit(notify = true) {
    if (!this.item) return;
    Object.assign(this.view, { start: 0, spp: this.maxSpp(), fitted: true });
    if (notify) this.changed();
  }

  zoomAt(factor, x = this.w / 2) {
    if (!this.item) return;
    const s = this.xToSample(x);
    this.view.spp *= factor;
    this.view.start = s - x * this.view.spp;
    this.view.fitted = false;
    this.clampView();
    if (this.view.spp >= this.maxSpp() * 0.999) this.view.fitted = true;
    this.changed();
  }

  scrollBy(px) {
    this.view.start += px * this.view.spp;
    this.view.fitted = false;
    this.clampView();
    this.changed();
  }

  /** Przewija tak, by próbka była widoczna (podążanie za odtwarzaniem). */
  follow(sample) {
    if (!this.item || this.view.fitted) return;
    const v = this.view, x = this.sampleToX(sample);
    if (x < 0 || x > this.w - 20) {
      v.start = sample - this.w * 0.05 * v.spp;
      this.clampView();
      this.changed();
    }
  }

  changed() {
    this.draw();
    this.h.view?.();
  }

  xToSample(x) {
    return this.view.start + x * this.view.spp;
  }

  sampleToX(s) {
    return (s - this.view.start) / this.view.spp;
  }

  /** Granice obszaru fali (px). */
  waveBox() {
    return { top: RULER, bottom: this.hgt - OVERVIEW };
  }

  /* ---------- Rysowanie ---------- */

  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.paint();
    });
  }

  paint() {
    const { ctx, w, hgt } = this;
    ctx.clearRect(0, 0, w, hgt);
    ctx.fillStyle = "#0b0c0f";
    ctx.fillRect(0, 0, w, hgt);
    const item = this.item;
    if (!item) return;
    this.clampView();

    const accent = cssVar("--c-audio", "#ff8a4c");
    const { top, bottom } = this.waveBox();
    const len = this.len;
    const v = this.view;
    const endX = this.sampleToX(len);

    this.paintRuler(accent);

    // Tło obszaru z dźwiękiem i kanały.
    const lanes = item.channels;
    const laneH = (bottom - top) / lanes;
    ctx.fillStyle = "#101217";
    ctx.fillRect(0, top, Math.min(w, Math.max(0, endX)), bottom - top);
    for (let c = 0; c < lanes; c++) {
      const mid = top + laneH * (c + 0.5);
      ctx.fillStyle = "#ffffff10";
      ctx.fillRect(0, Math.round(mid), Math.min(w, endX), 1);
      if (c > 0) {
        ctx.fillStyle = "#ffffff0c";
        ctx.fillRect(0, Math.round(top + laneH * c), w, 1);
      }
    }

    // Zaznaczenie.
    if (item.sel) {
      const x0 = this.sampleToX(item.sel[0]), x1 = this.sampleToX(item.sel[1]);
      ctx.fillStyle = `color-mix(in srgb, ${accent} 20%, transparent)`;
      ctx.fillRect(x0, top, Math.max(1, x1 - x0), bottom - top);
      ctx.fillStyle = `color-mix(in srgb, ${accent} 70%, transparent)`;
      ctx.fillRect(Math.round(x0), top, 1, bottom - top);
      ctx.fillRect(Math.round(x1), top, 1, bottom - top);
    }

    // Fala.
    for (let c = 0; c < lanes; c++) {
      const mid = top + laneH * (c + 0.5), amp = laneH * 0.46;
      ctx.fillStyle = accent;
      if (v.spp >= 1) {
        scanColumns(item, c, v.start, v.spp, w, (x, lo, hi) => {
          const y0 = mid - Math.min(1, hi) * amp, y1 = mid - Math.max(-1, lo) * amp;
          ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
        });
      } else {
        this.paintSamples(c, mid, amp, accent);
      }
    }

    // Granice segmentów (miejsca cięć i wstawień).
    ctx.fillStyle = "#ffffff26";
    let pos = 0;
    for (let i = 0; i < item.segments.length - 1; i++) {
      pos += item.segments[i].end - item.segments[i].start;
      const x = Math.round(this.sampleToX(pos));
      if (x >= 0 && x <= w) for (let y = top; y < bottom; y += 6) ctx.fillRect(x, y, 1, 3);
    }

    this.paintLive(accent, top, bottom);
    this.paintFades(accent, top, bottom);

    // Kursor i głowica odtwarzania.
    const cx = Math.round(this.sampleToX(item.cursor));
    ctx.fillStyle = "#e7eaf0";
    ctx.fillRect(cx, top - 6, 1, bottom - top + 6);
    ctx.beginPath();
    ctx.moveTo(cx - 5, top - 7);
    ctx.lineTo(cx + 6, top - 7);
    ctx.lineTo(cx + 0.5, top - 1);
    ctx.fill();
    if (this.playhead != null) {
      const px = Math.round(this.sampleToX(this.playhead));
      ctx.fillStyle = accent;
      ctx.fillRect(px, top, 2, bottom - top);
    }

    this.paintOverview(accent);
  }

  paintSamples(c, mid, amp, accent) {
    const { ctx, w } = this;
    const item = this.item, v = this.view;
    const first = Math.floor(v.start), last = Math.min(this.len, Math.ceil(v.start + w * v.spp) + 1);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let pos = 0, started = false;
    for (const s of item.segments) {
      const l = s.end - s.start;
      const a = Math.max(first, pos), b = Math.min(last, pos + l);
      const data = item.sources[s.src][c % item.sources[s.src].length];
      for (let t = a; t < b; t++) {
        const x = this.sampleToX(t + 0.5), y = mid - clamp(data[s.start + t - pos] * s.gain, -1, 1) * amp;
        if (started) ctx.lineTo(x, y);
        else { ctx.moveTo(x, y); started = true; }
      }
      pos += l;
      if (pos >= last) break;
    }
    ctx.stroke();
  }

  paintRuler(accent) {
    const { ctx, w } = this;
    const rate = this.item.rate, v = this.view;
    ctx.fillStyle = "#14161b";
    ctx.fillRect(0, 0, w, RULER);
    ctx.fillStyle = "#ffffff14";
    ctx.fillRect(0, RULER - 1, w, 1);
    const pxPerSec = rate / v.spp;
    const step = STEPS.find((s) => s * pxPerSec >= 90) ?? STEPS[STEPS.length - 1];
    const t0 = v.start / rate, t1 = (v.start + w * v.spp) / rate;
    ctx.font = '10.5px "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = "top";
    const minor = step / 5;
    // Liczymy od indeksu kreski (nie sumując kroków), żeby nie gubić dokładności.
    for (let k = Math.floor(t0 / minor); k * minor <= t1; k++) {
      const t = k * minor;
      const x = Math.round(this.sampleToX(t * rate));
      const major = k % 5 === 0;
      ctx.fillStyle = major ? "#ffffff40" : "#ffffff1c";
      ctx.fillRect(x, major ? RULER - 9 : RULER - 5, 1, major ? 9 : 5);
      if (major) {
        ctx.fillStyle = "#8b93a5";
        ctx.fillText(fmtTime(t, step < 1).replace(/^00:/, step < 60 ? "0:" : "00:"), x + 4, 4);
      }
    }
    // Zaznaczenie na linijce.
    if (this.item.sel) {
      const x0 = this.sampleToX(this.item.sel[0]), x1 = this.sampleToX(this.item.sel[1]);
      ctx.fillStyle = `color-mix(in srgb, ${accent} 35%, transparent)`;
      ctx.fillRect(x0, RULER - 3, x1 - x0, 3);
    }
  }

  fadeHandles() {
    const item = this.item, len = this.len;
    if (!len) return null;
    const total = len / item.rate;
    const fi = Math.min(item.fx.fadeIn, total), fo = Math.min(item.fx.fadeOut, total);
    const y = this.waveBox().top + HANDLE + 3;
    return {
      in: { x: this.sampleToX(fi * item.rate), y },
      out: { x: this.sampleToX(len - fo * item.rate), y },
      fi, fo, total,
    };
  }

  paintFades(accent, top, bottom) {
    const hd = this.fadeHandles();
    if (!hd) return;
    const { ctx } = this;
    const item = this.item, len = this.len;
    const curveY = (g) => bottom - g * (bottom - top);
    const shade = (x0, x1, fn) => {
      if (x1 - x0 < 1) return;
      ctx.beginPath();
      ctx.moveTo(x0, top);
      for (let x = x0; x <= x1; x += 2) ctx.lineTo(x, curveY(fn(x)));
      ctx.lineTo(x1, curveY(fn(x1)));
      ctx.lineTo(x1, top);
      ctx.closePath();
      ctx.fillStyle = "#0b0c0fb0";
      ctx.fill();
      ctx.beginPath();
      for (let x = x0; x <= x1; x += 2) ctx.lineTo(x, curveY(fn(x)));
      ctx.lineTo(x1, curveY(fn(x1)));
      ctx.strokeStyle = "#e7eaf0cc";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };
    const x0 = this.sampleToX(0), xe = this.sampleToX(len);
    if (hd.fi > 0) shade(x0, hd.in.x, (x) => Math.sin((Math.PI / 2) * clamp((x - x0) / (hd.in.x - x0), 0, 1)));
    if (hd.fo > 0) shade(hd.out.x, xe, (x) => Math.cos((Math.PI / 2) * clamp((x - hd.out.x) / (xe - hd.out.x), 0, 1)));

    for (const [which, h] of [["in", hd.in], ["out", hd.out]]) {
      const active = this.hoverHandle === which || this.drag?.fade === which;
      ctx.beginPath();
      ctx.rect(h.x - HANDLE, h.y - HANDLE, HANDLE * 2, HANDLE * 2);
      ctx.fillStyle = active ? accent : "#e7eaf0";
      ctx.fill();
      ctx.strokeStyle = "#0b0c0f";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    void item;
  }

  paintLive(accent, top, bottom) {
    const live = this.live;
    if (!live) return;
    const { ctx } = this;
    const lanes = this.item.channels, laneH = (bottom - top) / lanes;
    const x0 = this.sampleToX(live.at);
    const pxPerBlock = live.block / this.view.spp;
    ctx.fillStyle = "#ff5d5d22";
    ctx.fillRect(x0, top, live.peaks.length * pxPerBlock, bottom - top);
    ctx.fillStyle = "#ff6b5e";
    for (let c = 0; c < lanes; c++) {
      const mid = top + laneH * (c + 0.5), amp = laneH * 0.46;
      for (let i = 0; i < live.peaks.length; i++) {
        const x = x0 + i * pxPerBlock;
        if (x > this.w) break;
        if (x + pxPerBlock < 0) continue;
        const a = Math.min(1, live.peaks[i]) * amp;
        ctx.fillRect(x, mid - a, Math.max(1, pxPerBlock), Math.max(1, a * 2));
      }
    }
    void accent;
  }

  paintOverview(accent) {
    const { ctx, w, hgt } = this;
    const y = hgt - OVERVIEW, len = this.len;
    ctx.fillStyle = "#14161b";
    ctx.fillRect(0, y, w, OVERVIEW);
    ctx.fillStyle = "#ffffff14";
    ctx.fillRect(0, y, w, 1);
    if (!len) return;
    ctx.fillStyle = `color-mix(in srgb, ${accent} 55%, transparent)`;
    const mid = y + OVERVIEW / 2, amp = OVERVIEW * 0.4;
    scanColumns(this.item, 0, 0, len / w, w, (x, lo, hi) => {
      const y0 = mid - Math.min(1, hi) * amp, y1 = mid - Math.max(-1, lo) * amp;
      ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
    });
    const v = this.view;
    const vx = (v.start / len) * w, vw = Math.max(4, ((v.spp * w) / len) * w);
    ctx.strokeStyle = "#e7eaf0aa";
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(vx) + 0.5, y + 1.5, Math.min(w - 1, vw - 1), OVERVIEW - 3);
    const cx = (this.item.cursor / len) * w;
    ctx.fillStyle = "#e7eaf0";
    ctx.fillRect(Math.round(cx), y + 2, 1, OVERVIEW - 4);
  }

  /* ---------- Mysz ---------- */

  local(e) {
    const r = this.cv.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  hitHandle(p) {
    const hd = this.fadeHandles();
    if (!hd) return null;
    for (const which of ["in", "out"]) {
      const h = hd[which];
      if (Math.abs(p.x - h.x) <= HANDLE + 3 && Math.abs(p.y - h.y) <= HANDLE + 3) return which;
    }
    return null;
  }

  clampSample(s) {
    return clamp(Math.round(s), 0, this.len);
  }

  down(e) {
    if (!this.item || e.button !== 0 || this.h.locked?.()) return;
    const p = this.local(e);
    this.cv.setPointerCapture(e.pointerId);
    const { bottom } = this.waveBox();
    if (p.y >= bottom) {
      this.drag = { kind: "overview" };
      this.dragOverview(p);
      return;
    }
    const handle = this.hitHandle(p);
    if (handle) {
      this.drag = { kind: "fade", fade: handle };
      return;
    }
    const s = this.clampSample(this.xToSample(p.x));
    if (p.y < RULER) {
      this.drag = { kind: "seek" };
      this.h.seek(s);
      return;
    }
    if (e.shiftKey) {
      const a = this.item.sel ? (Math.abs(s - this.item.sel[0]) < Math.abs(s - this.item.sel[1]) ? this.item.sel[1] : this.item.sel[0]) : this.item.cursor;
      this.drag = { kind: "select", anchor: a, moved: true };
      this.h.select(a === s ? null : [Math.min(a, s), Math.max(a, s)]);
      return;
    }
    this.drag = { kind: "select", anchor: s, x0: p.x, moved: false };
  }

  dragOverview(p) {
    const len = this.len, v = this.view;
    v.start = (p.x / this.w) * len - (v.spp * this.w) / 2;
    v.fitted = false;
    this.clampView();
    this.changed();
  }

  move(e) {
    if (!this.item) return;
    const p = this.local(e);
    const d = this.drag;
    if (!d) {
      const h = this.hitHandle(p);
      if (h !== this.hoverHandle) {
        this.hoverHandle = h;
        this.draw();
      }
      this.cv.style.cursor = h ? "ew-resize" : p.y >= this.waveBox().bottom ? "grab" : p.y < RULER ? "pointer" : "text";
      return;
    }
    if (d.kind === "overview") return this.dragOverview(p);
    const s = this.clampSample(this.xToSample(p.x));
    if (d.kind === "seek") return this.h.seek(s);
    if (d.kind === "fade") {
      const rate = this.item.rate, total = this.len / rate;
      const sec = d.fade === "in" ? s / rate : total - s / rate;
      this.h.fade(d.fade, clamp(Math.round(sec * 100) / 100, 0, Math.min(10, total)), false);
      return;
    }
    if (d.kind === "select") {
      if (!d.moved && Math.abs(p.x - d.x0) < 3) return;
      d.moved = true;
      this.h.select(s === d.anchor ? null : [Math.min(s, d.anchor), Math.max(s, d.anchor)]);
    }
  }

  up(e) {
    const d = this.drag;
    this.drag = null;
    if (!d || !this.item) return;
    if (d.kind === "fade") {
      this.h.fade(d.fade, d.fade === "in" ? this.item.fx.fadeIn : this.item.fx.fadeOut, true);
    } else if (d.kind === "select" && !d.moved) {
      this.h.select(null);
      this.h.seek(d.anchor);
    }
    this.move(e);
  }

  wheel(e) {
    if (!this.item) return;
    e.preventDefault();
    const p = this.local(e);
    if (e.ctrlKey) this.zoomAt(Math.exp(e.deltaY * 0.0025), p.x);
    else this.scrollBy(e.deltaX || e.deltaY);
  }
}

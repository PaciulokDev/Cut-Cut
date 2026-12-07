// Oś czasu: linijka, ścieżki V1 / T1 / A1 / A2, głowica, przeciąganie i przyciąganie.
//
// Zmiany w trakcie przeciągania trafiają od razu do projektu (onLive), a historia dostaje
// jeden krok: onBegin() przed pierwszą zmianą, onCommit() po puszczeniu przycisku.

import { tr } from "../i18n.js";
import * as M from "./model.js";
import * as IO from "./io.js";
import { kindDef } from "../photo/inkedit.js";

const ZOOM_MIN = 10, ZOOM_MAX = 400;
const LANE_H = 24;
const SNAP_PX = 8;
const STEPS = [1, 2, 5, 10, 30, 60, 120, 300];
const THUMB_H = 48;
const MIN_LEN = 0.1;

const itemLen = (it, track) => (track === "t1" ? it.duration : (it.out - it.in) / it.speed);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function createTimeline(root, { getProject, getTime, onSeek, onSelect, onBegin, onCommit, onLive, onDropMedia, getSelected }) {
  root.innerHTML = `
    <div class="tl">
      <div class="tl-labels">
        <div class="tl-lab tl-lab-ruler"></div>
        <div class="tl-lab v1">V1</div>
        <div class="tl-lab t1">T1</div>
        <div class="tl-lab a1">A1</div>
        <div class="tl-lab a2">A2</div>
      </div>
      <div class="tl-scroll">
        <div class="tl-content">
          <div class="tl-ruler"></div>
          <div class="tl-row v1" data-track="v1"></div>
          <div class="tl-row t1" data-track="t1"></div>
          <div class="tl-row a1" data-track="a1"></div>
          <div class="tl-row a2" data-track="a2"></div>
          <div class="tl-insert" hidden></div>
          <div class="tl-playhead"><i></i></div>
        </div>
      </div>
    </div>`;
  const $ = (s) => root.querySelector(s);
  const scroll = $(".tl-scroll"), content = $(".tl-content"), ruler = $(".tl-ruler");
  const rows = { v1: $(".tl-row.v1"), t1: $(".tl-row.t1"), a1: $(".tl-row.a1"), a2: $(".tl-row.a2") };
  const labT1 = $(".tl-lab.t1"), playhead = $(".tl-playhead"), insert = $(".tl-insert");

  let zoom = 50;
  const toX = (t) => t * zoom;
  /** Czas pod kursorem (clientX). */
  const timeAt = (clientX) => Math.max(0, (clientX - content.getBoundingClientRect().left) / zoom);

  /* ------------------------------ Miniatury i fala ------------------------------ */

  const thumbCache = new Map(); // `${mediaId}|${t}` → url | "pending" | "fail"
  const waveCache = new Map(); // mediaId → Float32Array | "pending" | "fail"
  let thumbQueue = new Map(); // mediaId → Set(t)
  const pendingWaves = []; // [element, medium, początek w źródle, tempo, szerokość] – po wstawieniu do DOM
  let redrawQueued = false;

  function queueRender() {
    if (redrawQueued) return;
    redrawQueued = true;
    requestAnimationFrame(() => {
      redrawQueued = false;
      render();
    });
  }

  function thumbUrl(m, t) {
    const k = `${m.id}|${t}`;
    const v = thumbCache.get(k);
    if (v === undefined) {
      thumbCache.set(k, "pending");
      if (!thumbQueue.has(m.id)) thumbQueue.set(m.id, new Set());
      thumbQueue.get(m.id).add(t);
    }
    return v && v !== "pending" && v !== "fail" ? v : null;
  }

  function flushThumbs(p) {
    const q = thumbQueue;
    thumbQueue = new Map();
    for (const [id, set] of q) {
      const m = M.mediaOf(p, id);
      const times = [...set];
      if (!m) continue;
      IO.thumbs(m.path, times, THUMB_H).then((files) => {
        times.forEach((t, i) => thumbCache.set(`${id}|${t}`, files?.[i] ? IO.assetUrl(files[i]) : "fail"));
        queueRender();
      }, () => times.forEach((t) => thumbCache.set(`${id}|${t}`, "fail")));
    }
  }

  function wave(m) {
    const v = waveCache.get(m.id);
    if (v === undefined) {
      waveCache.set(m.id, "pending");
      const points = clamp(Math.round(m.duration * 60), 100, 200000);
      IO.waveform(m.path, points).then((peaks) => {
        waveCache.set(m.id, Float32Array.from(peaks ?? []));
        queueRender();
      }, () => waveCache.set(m.id, "fail"));
    }
    return v instanceof Float32Array ? v : null;
  }

  function drawWave(el, m, src0, speed, width) {
    const peaks = wave(m);
    if (!peaks?.length) return;
    const cv = document.createElement("canvas");
    const h = el.clientHeight || 36;
    cv.width = Math.max(1, Math.min(Math.round(width), 4096));
    cv.height = h;
    const g = cv.getContext("2d");
    g.fillStyle = "currentColor";
    g.fillStyle = getComputedStyle(el).color;
    const k = width / cv.width;
    for (let x = 0; x < cv.width; x++) {
      const t = src0 + ((x + 0.5) * k / zoom) * speed;
      const v = peaks[Math.floor((t / m.duration) * peaks.length)] ?? 0;
      const bh = Math.max(1, v * (h - 4));
      g.fillRect(x, (h - bh) / 2, 1, bh);
    }
    cv.className = "tl-wave";
    el.prepend(cv);
  }

  /* ------------------------------ Rysowanie ------------------------------ */

  function contentEnd(p) {
    let end = M.duration(p);
    for (const t of ["t1", "a1", "a2"]) for (const it of p[t]) end = Math.max(end, it.start + itemLen(it, t));
    return end;
  }

  function renderRuler(width) {
    const step = STEPS.find((s) => s * zoom >= 70) ?? STEPS[STEPS.length - 1];
    const frag = document.createDocumentFragment();
    for (let t = 0; t * zoom < width; t += step) {
      const tick = document.createElement("span");
      tick.className = "tl-tick";
      tick.style.left = `${toX(t)}px`;
      tick.textContent = IO.fmtDur(t);
      frag.appendChild(tick);
    }
    ruler.replaceChildren(frag);
    ruler.style.setProperty("--minor", `${(step * zoom) / 5}px`);
  }

  function itemEl(cls, id, start, len, label) {
    const el = document.createElement("div");
    el.className = `tl-item ${cls}`;
    el.dataset.id = id;
    el.style.left = `${toX(start)}px`;
    el.style.width = `${Math.max(2, len * zoom)}px`;
    if (label != null) {
      const s = document.createElement("span");
      s.className = "tl-name";
      s.textContent = label;
      el.appendChild(s);
    }
    return el;
  }

  function render() {
    const p = getProject(), sel = getSelected?.();
    const width = Math.max((contentEnd(p) + 20) * zoom, scroll.clientWidth);
    content.style.width = `${width}px`;
    renderRuler(width);

    // V1
    const L = M.layout(p);
    const v1 = document.createDocumentFragment(), a1 = document.createDocumentFragment();
    L.forEach((e, i) => {
      const c = e.clip, m = M.mediaOf(p, c.media), len = e.end - e.start;
      const name = (m ? IO.fileName(m.path) : "?") + (c.speed !== 1 ? `  ${c.speed}×` : "");
      const el = itemEl("clip", c.id, e.start, len, name);
      if (!m || m.missing) el.classList.add("missing");
      if (sel === c.id) el.classList.add("sel");
      if (m && !m.missing && m.w && m.h) {
        const tw = Math.round(THUMB_H * (m.w / m.h));
        const strip = document.createElement("div");
        strip.className = "tl-thumbs";
        const n = Math.min(200, Math.ceil((len * zoom) / tw));
        for (let k = 0; k < n; k++) {
          const src = c.in + (((k + 0.5) * tw) / zoom) * c.speed;
          const q = clamp(Math.round(src * 2) / 2, 0, Math.max(0, m.duration - 0.05));
          const url = thumbUrl(m, q);
          const img = document.createElement(url ? "img" : "span");
          if (url) {
            img.src = url;
            img.draggable = false;
          }
          img.style.width = `${tw}px`;
          strip.appendChild(img);
        }
        el.prepend(strip);
      }
      v1.appendChild(el);
      // Romb przejścia na styku z poprzednim klipem.
      if (i > 0) {
        const d = document.createElement("button");
        const on = c.transition.type !== "none" && e.trans > 0;
        d.className = "tl-trans" + (on ? " on" : "") + (sel === `transition:${c.id}` ? " sel" : "");
        d.dataset.clip = c.id;
        d.title = on ? tr`Przejście: ${M.TRANSITIONS.find((t) => t.id === c.transition.type)?.label}` : tr("Dodaj przejście");
        d.style.left = `${toX(e.start + e.trans / 2)}px`;
        v1.appendChild(d);
      }
      // Dźwięk klipu (nieodłączony) – na A1 jako część klipu.
      if (m?.hasAudio && !c.audioDetached && !m.missing) {
        const g = itemEl("audio ghost", c.id, e.start, len, null);
        g.dataset.ghost = "1";
        if (sel === c.id) g.classList.add("sel");
        a1.appendChild(g);
        pendingWaves.push([g, m, c.in, c.speed, len * zoom]);
      }
    });

    // T1
    const lanes = M.overlayLanes(p);
    const nLanes = Math.max(1, ...[...lanes.values()].map((k) => k + 1));
    rows.t1.style.height = labT1.style.height = `${nLanes * LANE_H}px`;
    const t1 = document.createDocumentFragment();
    for (const o of p.t1) {
      const mk = o.mark, label = mk.t === "text" ? (mk.text || tr("Tekst")).split("\n")[0] : kindDef(mk.t)?.label ?? mk.t;
      const el = itemEl("overlay", o.id, o.start, o.duration, label);
      el.style.top = `${lanes.get(o.id) * LANE_H + 2}px`;
      if (sel === o.id) el.classList.add("sel");
      t1.appendChild(el);
    }

    // A1 / A2
    const a2 = document.createDocumentFragment();
    for (const [track, frag] of [["a1", a1], ["a2", a2]]) {
      for (const it of p[track]) {
        const m = M.mediaOf(p, it.media), len = itemLen(it, track);
        const el = itemEl("audio", it.id, it.start, len, (m ? IO.fileName(m.path) : "?") + (it.speed !== 1 ? `  ${it.speed}×` : ""));
        if (!m || m.missing) el.classList.add("missing");
        if (sel === it.id) el.classList.add("sel");
        frag.appendChild(el);
        if (m && !m.missing) pendingWaves.push([el, m, it.in, it.speed, len * zoom]);
      }
    }

    rows.v1.replaceChildren(v1);
    rows.t1.replaceChildren(t1);
    rows.a1.replaceChildren(a1);
    rows.a2.replaceChildren(a2);
    for (const [el, m, src0, speed, w] of pendingWaves.splice(0)) drawWave(el, m, src0, speed, w);
    flushThumbs(p);
    updatePlayhead();
  }

  function updatePlayhead() {
    playhead.style.transform = `translateX(${toX(getTime())}px)`;
  }

  function setZoom(z, anchorClientX = null) {
    const nz = clamp(z, ZOOM_MIN, ZOOM_MAX);
    const r = scroll.getBoundingClientRect();
    const ax = anchorClientX == null ? r.width / 2 : anchorClientX - r.left;
    const t = (scroll.scrollLeft + ax) / zoom;
    zoom = nz;
    render();
    scroll.scrollLeft = t * zoom - ax;
  }

  function scrollToTime(t) {
    const x = toX(t), w = scroll.clientWidth;
    if (x < scroll.scrollLeft || x > scroll.scrollLeft + w - 40) scroll.scrollLeft = Math.max(0, x - w * 0.25);
  }

  /* ------------------------------ Przyciąganie ------------------------------ */

  /** Punkty przyciągania: 0, głowica, krawędzie innych elementów. */
  function snapPoints(p, exclude) {
    const pts = [0, getTime()];
    const L = M.layout(p);
    for (const e of L) if (e.clip.id !== exclude) pts.push(e.start, e.end);
    for (const t of ["t1", "a1", "a2"]) for (const it of p[t]) if (it.id !== exclude) pts.push(it.start, it.start + itemLen(it, t));
    return pts;
  }

  /** Najbliższe przyciągnięcie dla kandydatów [t…]: przesunięcie albo 0. */
  function snapDelta(values, pts, off) {
    if (off) return 0;
    let best = null;
    for (const v of values) for (const s of pts) {
      const d = s - v;
      if (Math.abs(d) * zoom <= SNAP_PX && (best == null || Math.abs(d) < Math.abs(best))) best = d;
    }
    return best ?? 0;
  }

  /* ------------------------------ Przeciąganie ------------------------------ */

  let drag = null;

  const insertIndex = (p, t, excludeId) => {
    const others = M.layout(p).filter((e) => e.clip.id !== excludeId);
    const idx = others.filter((e) => (e.start + e.end) / 2 < t).length;
    const x = idx === 0 ? 0 : others[idx - 1].end;
    return { idx, x };
  };
  const showInsert = (row, t) => {
    insert.hidden = false;
    insert.style.left = `${toX(t)}px`;
    insert.style.top = `${row.offsetTop}px`;
    insert.style.height = `${row.offsetHeight}px`;
  };

  function beginItemDrag(e, el) {
    const p = getProject();
    const id = el.dataset.id;
    const f = M.findItem(p, id);
    if (!f) return;
    const r = el.getBoundingClientRect();
    const edge = Math.min(6, r.width / 3);
    const lx = e.clientX - r.left;
    let zone = lx < edge ? "in" : lx > r.width - edge ? "out" : "move";
    if (el.dataset.ghost) zone = "select";
    let start0, end0;
    if (f.track === "v1") {
      const le = M.layout(p)[f.index];
      start0 = le.start;
      end0 = le.end;
    } else {
      start0 = f.item.start;
      end0 = start0 + itemLen(f.item, f.track);
    }
    drag = {
      kind: "item", id, el, zone, track: f.track, x0: e.clientX, y0: e.clientY, moved: false,
      orig: structuredClone(f.item), start0, end0, pts: snapPoints(p, id),
    };
  }

  function moveItemDrag(e) {
    const p = getProject(), d = drag;
    const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
    if (!d.moved) {
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      if (d.zone === "select") return;
      d.moved = true;
      onBegin?.();
    }
    const dt = dx / zoom, off = e.shiftKey;
    const f = M.findItem(p, d.id);
    if (!f) return;
    const it = f.item, o = d.orig;

    if (d.track === "v1" && d.zone === "move") {
      const t = timeAt(e.clientX);
      const { x } = insertIndex(p, t, d.id);
      d.el.style.transform = `translateX(${dx}px)`;
      d.el.classList.add("dragging");
      showInsert(rows.v1, x);
      d.dropT = t;
      return;
    }
    if (d.zone === "in" || d.zone === "out") {
      const pos0 = d.zone === "in" ? d.start0 : d.end0;
      let pos = pos0 + dt;
      pos += snapDelta([pos], d.pts, off);
      if (d.track === "v1") {
        M.setClipEdge(p, d.id, d.zone, (d.zone === "in" ? o.in : o.out) + (pos - pos0) * o.speed);
      } else if (d.track === "t1") {
        if (d.zone === "in") {
          const s = clamp(pos, 0, d.end0 - MIN_LEN);
          it.start = s;
          it.duration = d.end0 - s;
        } else it.duration = Math.max(MIN_LEN, pos - d.start0);
      } else {
        const dur = M.mediaOf(p, it.media)?.duration ?? o.out;
        if (d.zone === "in") {
          const inT = clamp(o.in + (pos - d.start0) * o.speed, 0, o.out - MIN_LEN * o.speed);
          it.in = inT;
          it.start = Math.max(0, d.start0 + (inT - o.in) / o.speed);
        } else it.out = clamp(o.out + (pos - d.end0) * o.speed, o.in + MIN_LEN * o.speed, dur);
      }
    } else {
      // Przesunięcie elementu T1/A1/A2 (A1↔A2 przez zmianę wiersza).
      let s = Math.max(0, d.start0 + dt);
      s += snapDelta([s, s + (d.end0 - d.start0)], d.pts, off);
      M.moveItem(p, d.id, Math.max(0, s));
      if (d.track !== "t1") {
        const row = rowAt(e.clientY);
        const target = row === "a1" || row === "a2" ? row : null;
        const cur = M.findItem(p, d.id);
        if (target && cur.track !== target) {
          p[cur.track].splice(cur.index, 1);
          p[target].push(cur.item);
        }
      }
    }
    render();
    onLive?.();
  }

  function endItemDrag(e) {
    const d = drag, p = getProject();
    insert.hidden = true;
    if (!d.moved) {
      if (d.zone === "select" || d.zone === "move" || d.zone === "in" || d.zone === "out") onSelect?.(d.id);
      return;
    }
    if (d.track === "v1" && d.zone === "move") {
      const { idx } = insertIndex(p, d.dropT ?? timeAt(e.clientX), d.id);
      M.moveClip(p, d.id, idx);
    }
    onSelect?.(d.id);
    onCommit?.();
  }

  const rowAt = (clientY) => {
    for (const [k, r] of Object.entries(rows)) {
      const b = r.getBoundingClientRect();
      if (clientY >= b.top && clientY < b.bottom) return k;
    }
    return null;
  };

  content.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const tr = e.target.closest(".tl-trans");
    const it = e.target.closest(".tl-item");
    try {
      content.setPointerCapture(e.pointerId);
    } catch {
      // syntetyczne zdarzenia (testy) nie mają aktywnego wskaźnika
    }
    if (tr) {
      onSelect?.(`transition:${tr.dataset.clip}`);
      return;
    }
    if (it) {
      beginItemDrag(e, it);
      return;
    }
    // Linijka, głowica albo puste miejsce – przewijanie.
    if (!e.target.closest(".tl-ruler, .tl-playhead")) onSelect?.(null);
    drag = { kind: "seek" };
    onSeek?.(timeAt(e.clientX));
    e.preventDefault();
  });

  window.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (drag.kind === "seek") onSeek?.(timeAt(e.clientX));
    else moveItemDrag(e);
  });
  const end = (e) => {
    if (!drag) return;
    if (drag.kind === "item") endItemDrag(e);
    drag = null;
  };
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);

  scroll.addEventListener("wheel", (e) => {
    if (e.ctrlKey) {
      e.preventDefault();
      setZoom(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX);
    } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      scroll.scrollLeft += e.deltaY;
    }
  }, { passive: false });

  /* ------------------------------ Upuszczanie z galerii ------------------------------ */

  // Galeria przeciąga kafelek zdarzeniami wskaźnika (HTML5 drag & drop nie działa w Tauri
  // na Windows) i woła mediaDrag(phase, id, x, y) – phase: "move" | "drop" | "cancel".
  function trackAt(x, y) {
    for (const [track, row] of Object.entries(rows)) {
      const r = row.getBoundingClientRect();
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return track;
    }
    return null;
  }
  function mediaDrag(phase, id, x, y) {
    const track = phase === "cancel" ? null : trackAt(x, y);
    if (!track) {
      insert.hidden = true;
      return false;
    }
    const t = timeAt(x);
    if (phase === "move") {
      if (track === "v1") showInsert(rows.v1, insertIndex(getProject(), t).x);
      else showInsert(rows[track], t);
      return true;
    }
    insert.hidden = true;
    onDropMedia?.(id, track, t, insertIndex(getProject(), t).idx);
    return true;
  }

  new ResizeObserver(() => render()).observe(scroll);

  return {
    render,
    updatePlayhead,
    mediaDrag,
    setZoom,
    get zoom() {
      return zoom;
    },
    scrollToTime,
    get selected() {
      return getSelected?.() ?? null;
    },
  };
}

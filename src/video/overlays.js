// Tekst i obiekty (ścieżka T1): rysowanie nad podglądem, zaznaczanie, przesuwanie,
// skalowanie, obracanie i edycja tekstu – tylko elementów widocznych w bieżącej chwili.
//
// Współrzędne obiektów: piksele płótna projektu (np. 1920×1080). `view.toScreen` mapuje
// płótno → piksele CSS płótna edycji (które leży na całym podglądzie). Geometria uchwytów
// z photo/inkedit.js z B = macierz jednostkowa.

import { tr } from "../i18n.js";
import * as M from "./model.js";
import * as G from "../photo/geometry.js";
import * as Ink from "../photo/ink.js";
import * as IE from "../photo/inkedit.js";

export const TOOLS = ["arrow", "line", "rect", "ellipse", "text", "pen"];
const I = [1, 0, 0, 1, 0, 0];
const ROTATE_STEP = 15;

/** Grubość / wielkość domyślna w pikselach płótna (wygląda tak samo przy każdej rozdzielczości). */
function defaults(kind, canvas) {
  const k = canvas.h / 1080, def = IE.kindDef(kind);
  return kind === "text" ? { size: Math.round(64 * k), c: def.c } : { w: Math.max(1, Math.round(def.def * 1.4 * k)), c: def.c };
}

/** PNG obiektu w rozdzielczości wyjściowej (base64 bez prefiksu) – do eksportu. */
// Inne proporcje wyjścia niż projektu: płótno projektu wpisane w środek (bez rozciągania).
// `alpha` – przezroczystość wpieczona w obrazek (klatka w trakcie pojawiania się).
export async function renderOverlayPng(mark, canvasW, canvasH, outW, outH, alpha = 1) {
  const cv = new OffscreenCanvas(outW, outH);
  const g = cv.getContext("2d");
  const k = Math.min(outW / canvasW, outH / canvasH);
  g.setTransform(k, 0, 0, k, (outW - canvasW * k) / 2, (outH - canvasH * k) / 2);
  g.globalAlpha = alpha;
  Ink.drawMarks(g, [mark]);
  const blob = await cv.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function createOverlayEditor({ canvas, textarea, getProject, getTime, view, edit, onSelect, getSelected }) {
  const V = () => (typeof view === "function" ? view() : view);
  const toScreen = () => V().toScreen;
  const scale = () => V().scale;
  const ctx = canvas.getContext("2d");
  let tool = null, drag = null, textEdit = null, hover = null;
  const styles = {}; // rodzaj → ostatnio użyty kolor

  const visible = (t = getTime()) => M.overlaysAt(getProject(), t);
  const overlay = (id) => getProject().t1.find((o) => o.id === id) ?? null;
  const selectedId = () => {
    const id = getSelected?.();
    return id && overlay(id) ? id : null;
  };
  const isVisible = (id) => visible().some((v) => v.overlay.id === id);

  const localPt = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const toCanvas = (pt) => G.apply(G.inv(toScreen()), ...pt);

  /** Obiekt pod kursorem – od wierzchu (późniejsze leżą wyżej). */
  function objectAt(pt) {
    const [x, y] = toCanvas(pt), tol = 6 / scale();
    const list = visible();
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i].overlay.mark;
      if (IE.OBJ_TYPES.has(m.t) ? hitObject(m, x, y, tol) : Ink.hitMark(m, x, y, tol)) return list[i].overlay;
    }
    return null;
  }
  function hitObject(m, x, y, tol) {
    if (m.t === "text") {
      const b = IE.objBox(m), [lx, ly] = G.apply(G.inv(m.m), x, y);
      return lx >= b.x0 - tol && lx <= b.x1 + tol && ly >= b.y0 - tol && ly <= b.y1 + tol;
    }
    return Ink.hitMark(m, x, y, tol);
  }

  /* ------------------------------ Rysowanie ------------------------------ */

  function fitCanvas() {
    const dpr = devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return dpr;
  }

  function outline(m) {
    const T = toScreen();
    if (m.t === "line" || m.t === "arrow") return [m.a, m.b].map((p) => G.apply(T, ...p));
    if (m.t === "pen" || m.t === "marker") {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < m.pts.length; i += 2) {
        x0 = Math.min(x0, m.pts[i]); x1 = Math.max(x1, m.pts[i]);
        y0 = Math.min(y0, m.pts[i + 1]); y1 = Math.max(y1, m.pts[i + 1]);
      }
      const r = m.w / 2;
      return [[x0 - r, y0 - r], [x1 + r, y0 - r], [x1 + r, y1 + r], [x0 - r, y1 + r]].map(([x, y]) => G.apply(T, x, y));
    }
    const Mx = G.mul(T, m.m), b = IE.objBox(m), pad = 4 / scale();
    return [[b.x0 - pad, b.y0 - pad], [b.x1 + pad, b.y0 - pad], [b.x1 + pad, b.y1 + pad], [b.x0 - pad, b.y1 + pad]]
      .map(([x, y]) => G.apply(Mx, x, y));
  }

  function poly(pts, closed, dashed, alpha) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (closed) ctx.closePath();
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.strokeStyle = "rgba(0,0,0,.5)";
    ctx.stroke();
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function handles(m) {
    const T = toScreen();
    const r = IE.rotHandle(m, T);
    if (r) {
      ctx.beginPath();
      ctx.moveTo(r.fx, r.fy);
      ctx.lineTo(r.x, r.y);
      ctx.strokeStyle = "rgba(255,255,255,.8)";
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(r.x, r.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,.6)";
      ctx.stroke();
    }
    if (!IE.OBJ_TYPES.has(m.t)) return;
    for (const h of IE.objHandles(m, T)) {
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = "rgba(0,0,0,.6)";
      ctx.fillRect(h.x - 4, h.y - 4, 8, 8);
      ctx.strokeRect(h.x - 4.5, h.y - 4.5, 9, 9);
    }
  }

  /** Rysuje widoczne obiekty i ramkę zaznaczenia w chwili t. */
  function draw(t = getTime()) {
    const dpr = fitCanvas();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const T = toScreen();
    ctx.setTransform(dpr * T[0], dpr * T[1], dpr * T[2], dpr * T[3], dpr * T[4], dpr * T[5]);
    const shown = M.overlaysAt(getProject(), t);
    for (const { overlay: o, alpha } of shown) {
      ctx.globalAlpha = alpha;
      Ink.drawMarks(ctx, [o.mark]);
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (textEdit) {
      const o = overlay(textEdit.id);
      if (o) poly(outline(o.mark), true, true, 0.95);
      return;
    }
    const sid = selectedId();
    if (hover && hover !== sid && !drag && shown.some((v) => v.overlay.id === hover)) {
      const o = overlay(hover), pts = outline(o.mark);
      poly(pts, pts.length > 2, false, 0.55);
    }
    if (sid && shown.some((v) => v.overlay.id === sid)) {
      const m = overlay(sid).mark, pts = outline(m);
      poly(pts, pts.length > 2, false, 0.95);
      handles(m);
    }
  }

  /* ------------------------------ Tekst ------------------------------ */

  function placeText() {
    const o = textEdit && overlay(textEdit.id);
    if (!o) return;
    const m = o.mark, Mx = G.mul(toScreen(), m.m);
    const k = Math.sqrt(Math.abs(Mx[0] * Mx[3] - Mx[1] * Mx[2]));
    const lay = Ink.textLayout(m), f = Ink.fontCss(m);
    Object.assign(textarea.style, {
      fontFamily: f.fontFamily,
      fontWeight: f.fontWeight,
      fontSize: `${m.size * k}px`,
      lineHeight: String(Ink.LINE_H),
      width: `${(lay.width + m.size * 0.6) * k}px`,
      height: `${lay.height * k}px`,
      caretColor: m.bg ? Ink.contrastOn(m.c) : m.c,
      transform: `matrix(${Mx[0] / k}, ${Mx[1] / k}, ${Mx[2] / k}, ${Mx[3] / k}, ${Mx[4]}, ${Mx[5]})`,
    });
  }

  function startText(id) {
    textEdit = { id };
    const o = overlay(id);
    textarea.value = o.mark.text;
    textarea.hidden = false;
    placeText();
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    onSelect?.(id);
    draw();
  }

  function finishText() {
    const te = textEdit;
    if (!te) return;
    textEdit = null;
    textarea.hidden = true;
    textarea.blur();
    edit((p) => {
      const o = p.t1.find((x) => x.id === te.id);
      if (!o) return;
      o.mark.text = o.mark.text.replace(/\s+$/, "");
      if (!o.mark.text.trim()) M.removeItem(p, o.id);
    });
    onSelect?.(overlay(te.id) ? te.id : null);
    draw();
  }

  textarea.addEventListener("input", () => {
    if (!textEdit) return;
    const id = textEdit.id;
    edit((p) => {
      const o = p.t1.find((x) => x.id === id);
      if (o) o.mark.text = textarea.value;
    }, true);
    placeText();
    draw();
  });
  textarea.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Escape") {
      e.preventDefault();
      finishText();
    }
    e.stopPropagation();
  });
  textarea.addEventListener("blur", () => setTimeout(() => textEdit && document.activeElement !== textarea && finishText(), 0));

  /* ------------------------------ Wskaźnik ------------------------------ */

  function newMark(kind, [x, y]) {
    const p = getProject(), d = defaults(kind, p.canvas);
    const c = styles[kind] ?? d.c;
    if (kind === "line" || kind === "arrow") return { t: kind, c, w: d.w, a: [x, y], b: [x, y] };
    if (kind === "rect" || kind === "ellipse") return { t: kind, c, w: d.w, m: IE.localFrame(x, y, I), sw: 0, sh: 0 };
    if (kind === "pen") return { t: "pen", c, w: d.w, pts: [IE.r2(x), IE.r2(y)] };
    // Tekst: kursor w miejscu kliknięcia – środek pierwszej linii.
    return { t: "text", c, m: IE.localFrame(x, y - (d.size * Ink.LINE_H) / 2, I), size: d.size, bold: true, bg: false, text: "" };
  }

  /** Zmiana obiektu `id` na żywo (bez historii; krok historii przy puszczeniu). */
  const live = (id, fn) => edit((p) => {
    const o = p.t1.find((x) => x.id === id);
    if (o) fn(o.mark, o);
  }, true);

  function pointerDown(e) {
    if (e.button !== 0) return;
    const pt = localPt(e);
    if (textEdit) {
      finishText();
      return;
    }
    const sid = selectedId();
    if (sid && isVisible(sid)) {
      const m = overlay(sid).mark, h = IE.handleAt(m, pt, toScreen());
      if (h?.id === "rot") {
        const [cx, cy] = G.apply(toScreen(), ...IE.objCenter(m, I));
        drag = { kind: "rotate", id: sid, m0: structuredClone(m), c: [cx, cy], a0: Math.atan2(pt[1] - cy, pt[0] - cx) };
        return;
      }
      if (h) {
        drag = { kind: "resize", id: sid, handle: h.id, m0: structuredClone(m) };
        return;
      }
    }
    const hit = objectAt(pt);
    if (hit) {
      const wasSel = sid === hit.id;
      onSelect?.(hit.id);
      drag = { kind: "move", id: hit.id, m0: structuredClone(hit.mark), start: toCanvas(pt), startPt: pt, moved: false, wasSel };
      draw();
      return;
    }
    if (!tool) {
      onSelect?.(null);
      draw();
      return;
    }
    // Nowy obiekt w bieżącej chwili.
    const t = getTime(), mark = newMark(tool, toCanvas(pt));
    let id = null;
    edit((p) => (id = M.addOverlay(p, mark, t, M.OVERLAY_DEFAULT).id), true);
    if (tool === "text") return startText(id);
    onSelect?.(id);
    drag = { kind: "create", id, start: toCanvas(pt) };
  }

  function pointerMove(e) {
    const pt = localPt(e);
    if (!drag) {
      updateHover(pt);
      return;
    }
    const [x, y] = toCanvas(pt), d = drag;
    if (d.kind === "create") {
      live(d.id, (m) => {
        if (m.t === "line" || m.t === "arrow") m.b = IE.snapEnd(m.a, [x, y], e.shiftKey).map(IE.r2);
        else if (m.t === "pen") m.pts.push(IE.r2(x), IE.r2(y));
        else {
          let sw = x - d.start[0], sh = y - d.start[1];
          if (e.shiftKey) {
            const s = Math.max(Math.abs(sw), Math.abs(sh));
            sw = Math.sign(sw || 1) * s;
            sh = Math.sign(sh || 1) * s;
          }
          m.sw = IE.r2(sw);
          m.sh = IE.r2(sh);
        }
      });
    } else if (d.kind === "move") {
      if (!d.moved && Math.hypot(pt[0] - d.startPt[0], pt[1] - d.startPt[1]) <= 3) return;
      d.moved = true;
      const dx = x - d.start[0], dy = y - d.start[1];
      live(d.id, (m) => {
        if (m.pts) m.pts = d.m0.pts.map((v, i) => IE.r2(v + (i % 2 ? dy : dx)));
        else IE.moveMark(m, d.m0, dx, dy);
      });
    } else if (d.kind === "resize") {
      live(d.id, (m) => IE.resizeMark(m, d.m0, d.handle, [x, y], e.shiftKey, I, scale()));
    } else if (d.kind === "rotate") {
      let deg = ((Math.atan2(pt[1] - d.c[1], pt[0] - d.c[0]) - d.a0) * 180) / Math.PI;
      if (e.shiftKey) deg = Math.round(deg / ROTATE_STEP) * ROTATE_STEP;
      live(d.id, (m) => IE.rotateMark(m, d.m0, deg, I));
    }
    draw();
  }

  function pointerUp() {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.kind === "create") {
      const o = overlay(d.id);
      if (o && o.mark.t !== "pen" && IE.isDegenerate(o.mark, 4 / scale())) {
        edit((p) => M.removeItem(p, d.id));
        onSelect?.(null);
      } else edit(() => {});
    } else if (d.kind === "move" && !d.moved) {
      // Kliknięcie w zaznaczony tekst – edycja treści.
      if (d.wasSel && overlay(d.id)?.mark.t === "text") startText(d.id);
    } else edit(() => {});
    draw();
  }

  function updateHover(pt) {
    const sid = selectedId();
    let cursor = tool ? (tool === "text" ? "text" : "crosshair") : "default";
    const sel = sid && isVisible(sid) ? overlay(sid).mark : null;
    const h = sel && IE.handleAt(sel, pt, toScreen());
    if (h) cursor = h.id === "rot" ? "grab" : IE.handleCursor(sel, h, toScreen());
    const o = h ? null : objectAt(pt);
    if (o) cursor = "move";
    const id = o?.id ?? null;
    if (id !== hover) {
      hover = id;
      draw();
    }
    canvas.style.cursor = cursor;
  }

  canvas.addEventListener("pointerdown", (e) => {
    // Bez domyślnej akcji: przeglądarka przeniosłaby fokus na kliknięte płótno, a pole tekstu
    // otwarte tym samym kliknięciem straciłoby go i od razu się zamknęło (pusty tekst znika).
    e.preventDefault();
    if (document.activeElement !== textarea) document.activeElement?.blur?.();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // syntetyczne zdarzenia (testy)
    }
    pointerDown(e);
  });
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointerup", pointerUp);
  canvas.addEventListener("pointercancel", pointerUp);
  canvas.addEventListener("dblclick", (e) => {
    const o = objectAt(localPt(e));
    if (o?.mark.t === "text") startText(o.id);
  });

  return {
    setTool(kind) {
      tool = TOOLS.includes(kind) ? kind : null;
      if (textEdit) finishText();
      canvas.style.cursor = tool ? (tool === "text" ? "text" : "crosshair") : "default";
    },
    get tool() {
      return tool;
    },
    draw,
    pointerDown,
    pointerMove,
    pointerUp,
    /** Klawisze obsługiwane przez edytor (true = obsłużone). */
    keyDown(e) {
      if (e.key === "Escape" && (tool || selectedId())) {
        this.setTool(null);
        onSelect?.(null);
        draw();
        return true;
      }
      return false;
    },
    get selected() {
      return selectedId();
    },
    get editing() {
      return !!textEdit;
    },
    startText,
    finishText,
    rememberColor: (kind, c) => (styles[kind] = c),
  };
}

/* ------------------------------ Panel „Element” ------------------------------ */

const KIND_LABEL = { arrow: tr("Strzałka"), line: tr("Linia"), rect: tr("Prostokąt"), ellipse: tr("Elipsa"), text: tr("Tekst"), pen: tr("Pisak"), marker: tr("Zakreślacz") };

/** Panel właściwości obiektu T1 (budowany przez inspector.extra.t1). */
export function overlayPanel(ui, id, { getProject, edit, onAction, editor }) {
  const { slider, chips, button, section, hint } = ui;
  const o = () => getProject().t1.find((x) => x.id === id);
  const mark = () => o()?.mark;
  const setMark = (fn) => (p, v) => {
    const it = p.t1.find((x) => x.id === id);
    if (it) fn(it.mark, v, it);
  };
  const D = () => Math.max(M.duration(getProject()), (o()?.start ?? 0) + (o()?.duration ?? 0), 1);
  const m0 = mark();
  const isText = m0.t === "text";

  // Kolor: próbki + własny.
  const sw = document.createElement("div");
  sw.className = "swatches";
  for (const c of IE.SWATCHES) {
    const b = document.createElement("button");
    b.className = "swatch";
    b.style.setProperty("--c", c);
    b.dataset.c = c;
    b.title = c;
    b.addEventListener("click", () => {
      edit(setMark((m) => (m.c = c)));
      editor?.rememberColor(m0.t, c);
    });
    sw.appendChild(b);
  }
  const own = document.createElement("label");
  own.className = "swatch custom";
  own.title = tr("Własny kolor");
  const custom = document.createElement("input");
  custom.type = "color";
  own.appendChild(custom);
  custom.addEventListener("input", () => edit(setMark((m) => (m.c = custom.value)), true));
  custom.addEventListener("change", () => {
    edit(setMark((m) => (m.c = custom.value)));
    editor?.rememberColor(m0.t, custom.value);
  });
  sw.appendChild(own);
  ui.syncs().push(() => {
    const c = mark()?.c;
    const known = IE.SWATCHES.includes(c);
    for (const b of sw.querySelectorAll(".swatch[data-c]")) b.classList.toggle("active", b.dataset.c === c);
    own.classList.toggle("active", !known);
    own.style.setProperty("--c", known ? "transparent" : c);
    if (c && /^#[0-9a-f]{6}$/i.test(c)) custom.value = c;
  });

  const size = isText
    ? slider({ label: tr("Wielkość"), min: 10, max: 400, def: 64, get: () => mark()?.size, set: setMark((m, v) => (m.size = v)) })
    : slider({ label: tr("Grubość"), min: 1, max: 60, def: 8, get: () => mark()?.w, set: setMark((m, v) => (m.w = v)) });
  const textOpts = isText && chips([{ label: tr("Pogrubienie"), value: "bold" }, { label: tr("Tło"), value: "bg" }], {
    get: () => "",
    set: (p, k) => setMark((m) => (m[k] = !m[k]))(p),
    cls: "small vi-toggles",
  });
  if (textOpts) ui.syncs().push(() => {
    for (const c of textOpts.children) c.classList.toggle("active", !!mark()?.[c.dataset.value]);
  });
  const angle = IE.ROTATABLE.has(m0.t) && slider({
    label: tr("Kąt"), min: -180, max: 180, def: 0, fmt: (v) => `${Math.round(v)}°`,
    get: () => (mark() ? IE.objAngle(mark(), [1, 0, 0, 1, 0, 0]) : null),
    set: setMark((m, v) => IE.rotateMark(m, structuredClone(m), v - IE.objAngle(m, [1, 0, 0, 1, 0, 0]), [1, 0, 0, 1, 0, 0])),
  });

  const box = document.createElement("div");
  box.id = "vi-overlay";
  box.append(
    section(null, hint(() => `${KIND_LABEL[mark()?.t] ?? tr("Obiekt")} · ${(o()?.start ?? 0).toFixed(1)}–${((o()?.start ?? 0) + (o()?.duration ?? 0)).toFixed(1)} s`)),
    section(tr("Wygląd"), sw, size, textOpts, angle,
      isText && button(tr("Edytuj tekst"), "i-text", () => editor?.startText(id), "pbtn wide")),
    section(tr("Czas"),
      slider({ label: tr("Początek"), min: 0, max: Math.ceil(D() * 10) / 10, step: 0.1, def: 0, fmt: (v) => `${v.toFixed(1)} s`,
        get: () => o()?.start, set: setMark((m, v, it) => (it.start = Math.max(0, v))) }),
      slider({ label: tr("Czas trwania"), min: 0.2, max: 30, step: 0.1, def: M.OVERLAY_DEFAULT, fmt: (v) => `${v.toFixed(1)} s`,
        get: () => o()?.duration, set: setMark((m, v, it) => (it.duration = v)) }),
      slider({ label: tr("Pojawianie i znikanie"), min: 0, max: 1, step: 0.05, def: 0, fmt: (v) => `${v.toFixed(2)} s`,
        get: () => o()?.fade, set: setMark((m, v, it) => (it.fade = v)) }),
    ),
    section(null, button(tr("Usuń"), "i-trash", () => onAction("remove", id), "pbtn ghost wide")),
  );
  return { title: tr("Element"), el: box };
}

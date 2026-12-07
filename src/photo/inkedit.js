// Geometria edycji obiektów (linie, strzałki, kształty, tekst) – wspólna dla Zdjęć i Wideo.
//
// Czyste funkcje bez stanu. Układy współrzędnych:
//   base     – współrzędne elementu (oryginał zdjęcia / płótno filmu),
//   straight – „prosto względem ekranu” (zdjęcie po obrocie i odbiciu); `B` = base → straight,
//   ekran    – piksele widoku; `toScreen` = base → ekran.
// W Wideo base = straight, więc `B` to macierz jednostkowa.

import { tr } from "../i18n.js";
import * as G from "./geometry.js";
import { textBox } from "./ink.js";

export const INK_KINDS = [
  { id: "pen", label: tr("Pisak"), icon: "i-pen", min: 1, max: 40, def: 6, c: "#ff3b30",
    hint: tr("Rysuj, przytrzymując lewy przycisk myszy.") },
  { id: "marker", label: tr("Zakreślacz"), icon: "i-marker", min: 6, max: 120, def: 28, c: "#ffd60a",
    hint: tr("Półprzezroczysty – do podkreślania i wyróżniania.") },
  { id: "line", label: tr("Linia"), icon: "i-line", min: 1, max: 40, def: 5, c: "#ff3b30",
    hint: tr("Przeciągnij od początku do końca. Shift – kąt co 45°.") },
  { id: "arrow", label: tr("Strzałka"), icon: "i-arrow", min: 1, max: 40, def: 6, c: "#ff3b30",
    hint: tr("Przeciągnij w stronę, którą ma wskazywać grot. Shift – kąt co 45°.") },
  { id: "rect", label: tr("Prostokąt"), icon: "i-rect", min: 1, max: 40, def: 5, c: "#ff3b30",
    hint: tr("Przeciągnij po przekątnej. Shift – kwadrat.") },
  { id: "ellipse", label: tr("Elipsa"), icon: "i-ellipse", min: 1, max: 40, def: 5, c: "#ff3b30",
    hint: tr("Przeciągnij po przekątnej. Shift – koło.") },
  { id: "text", label: tr("Tekst"), icon: "i-text", min: 10, max: 160, def: 40, c: "#ffffff",
    hint: tr("Kliknij zdjęcie i pisz. Enter – gotowe, Shift+Enter – nowa linia. Przeciągnij tekst, aby go przesunąć; kliknij, aby poprawić.") },
  { id: "eraser", label: tr("Gumka"), icon: "i-eraser", min: 8, max: 120, def: 30,
    hint: tr("Usuwa w całości pociągnięcia, kształty i teksty, których dotknie.") },
];
export const SWATCHES = ["#ffffff", "#111111", "#ff3b30", "#ff9500", "#ffd60a", "#34c759", "#0a84ff", "#bf5af2"];
export const kindDef = (id) => INK_KINDS.find((k) => k.id === id);
export const r2 = (v) => Math.round(v * 100) / 100;

/** Obiekty – można je zaznaczać, przesuwać i skalować w dowolnym momencie. */
export const OBJ_TYPES = new Set(["line", "arrow", "rect", "ellipse", "text"]);
export const ROTATABLE = new Set(["rect", "ellipse", "text"]);
export const normDeg = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

/** Lokalny układ „prosto względem ekranu” zaczepiony w punkcie base (bx, by). */
export function localFrame(bx, by, B) {
  const m = G.inv(B);
  return [m[0], m[1], m[2], m[3], r2(bx), r2(by)];
}

/** Punkt końcowy w przestrzeni straight z przyciąganiem do 45° (Shift). */
export function snapEnd(s0, s1, shift) {
  if (!shift) return s1;
  const dx = s1[0] - s0[0], dy = s1[1] - s0[1];
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy);
  return [s0[0] + Math.cos(a) * len, s0[1] + Math.sin(a) * len];
}

/** Czy świeżo narysowany element jest za mały, żeby go zachować (`tiny` w base). */
export function isDegenerate(m, tiny) {
  if (m.t === "line" || m.t === "arrow") return Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]) < tiny;
  if (m.t === "rect" || m.t === "ellipse") return Math.abs(m.sw) < tiny || Math.abs(m.sh) < tiny;
  return false;
}

/** Lokalny prostokąt obiektu (kształt lub tekst). */
export function objBox(m) {
  if (m.t === "text") {
    const b = textBox(m);
    return { x0: b.x, y0: b.y, x1: b.x + Math.max(b.w, m.size * 0.6), y1: b.y + b.h };
  }
  return { x0: Math.min(0, m.sw), y0: Math.min(0, m.sh), x1: Math.max(0, m.sw), y1: Math.max(0, m.sh) };
}

/** Uchwyty obiektu w pikselach ekranu: [{ id, x, y }]. */
export function objHandles(m, toScreen) {
  if (m.t === "line" || m.t === "arrow") {
    return [["a", m.a], ["b", m.b]].map(([id, p]) => {
      const [x, y] = G.apply(toScreen, ...p);
      return { id, x, y };
    });
  }
  const M = G.mul(toScreen, m.m);
  const b = objBox(m), mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2;
  const pts = { nw: [b.x0, b.y0], ne: [b.x1, b.y0], se: [b.x1, b.y1], sw: [b.x0, b.y1] };
  if (m.t !== "text") Object.assign(pts, { n: [mx, b.y0], e: [b.x1, my], s: [mx, b.y1], w: [b.x0, my] });
  return Object.entries(pts).map(([id, [x, y]]) => {
    const [sx, sy] = G.apply(M, x, y);
    return { id, x: sx, y: sy };
  });
}

/** Środek obiektu w przestrzeni straight. */
export function objCenter(m, B) {
  const b = objBox(m);
  return G.apply(G.mul(B, m.m), (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
}

/** Kąt obiektu względem ekranu (stopnie). */
export function objAngle(m, B) {
  const ms = G.mul(B, m.m);
  return (Math.atan2(ms[1], ms[0]) * 180) / Math.PI;
}

/** Obraca m0 o `deg` wokół jego środka; wynik zapisuje w m.m. */
export function rotateMark(m, m0, deg, B) {
  const [cx, cy] = objCenter(m0, B);
  const R = G.mul(G.translate(cx, cy), G.mul(G.rotate((deg * Math.PI) / 180), G.translate(-cx, -cy)));
  const n = G.mul(G.inv(B), G.mul(R, G.mul(B, m0.m)));
  m.m = n.map((v, i) => (i < 4 ? Math.round(v * 1e6) / 1e6 : r2(v)));
}

/** Uchwyt obrotu: nad środkiem górnej krawędzi (w kierunku „góry” obiektu). */
export function rotHandle(m, toScreen) {
  if (!ROTATABLE.has(m.t)) return null;
  const M = G.mul(toScreen, m.m);
  const b = objBox(m), mx = (b.x0 + b.x1) / 2;
  const [tx, ty] = G.apply(M, mx, b.y0);
  const [bx, by] = G.apply(M, mx, b.y1);
  const len = Math.hypot(tx - bx, ty - by) || 1;
  const ux = (tx - bx) / len, uy = (ty - by) / len;
  return { id: "rot", x: tx + ux * 26, y: ty + uy * 26, fx: tx, fy: ty };
}

export function handleAt(m, pt, toScreen) {
  const r = rotHandle(m, toScreen);
  if (r && Math.hypot(r.x - pt[0], r.y - pt[1]) <= 9) return r;
  for (const h of objHandles(m, toScreen)) if (Math.hypot(h.x - pt[0], h.y - pt[1]) <= 8) return h;
  return null;
}

/** Kursor zmiany rozmiaru zgodny z kierunkiem uchwytu na ekranie. */
export function handleCursor(m, h, toScreen) {
  if (m.t === "line" || m.t === "arrow") return "move";
  const hs = objHandles(m, toScreen);
  const cx = hs.reduce((a, p) => a + p.x, 0) / hs.length, cy = hs.reduce((a, p) => a + p.y, 0) / hs.length;
  const a = ((Math.atan2(h.y - cy, h.x - cx) * 180) / Math.PI + 180) % 180;
  return a < 22.5 || a >= 157.5 ? "ew-resize" : a < 67.5 ? "nwse-resize" : a < 112.5 ? "ns-resize" : "nesw-resize";
}

/** Przesuwa obiekt m0 o (dx, dy) w base; wynik w m. */
export function moveMark(m, m0, dx, dy) {
  if (m.a) {
    m.a = [r2(m0.a[0] + dx), r2(m0.a[1] + dy)];
    m.b = [r2(m0.b[0] + dx), r2(m0.b[1] + dy)];
  } else {
    m.m[4] = r2(m0.m[4] + dx);
    m.m[5] = r2(m0.m[5] + dy);
  }
}

/**
 * Zmiana rozmiaru uchwytem `handle` do punktu `ptBase` (base); wynik w m.
 * `viewScale` – piksele ekranu na jednostkę base (minimalna wielkość tekstu: 4 px na ekranie).
 */
export function resizeMark(m, m0, handle, ptBase, shift, B, viewScale) {
  const h = handle;
  if (m.t === "line" || m.t === "arrow") {
    const other = h === "a" ? m0.b : m0.a;
    const s1 = snapEnd(G.apply(B, ...other), G.apply(B, ...ptBase), shift);
    m[h] = G.apply(G.inv(B), ...s1).map(r2);
    return;
  }
  const [lx, ly] = G.apply(G.inv(m0.m), ...ptBase);
  const b = objBox(m0);
  if (m.t === "text") {
    // Skalowanie tekstu względem przeciwległego narożnika.
    const ax = h.includes("w") ? b.x1 : b.x0, ay = h.includes("n") ? b.y1 : b.y0;
    const cx = h.includes("w") ? b.x0 : b.x1, cy = h.includes("n") ? b.y0 : b.y1;
    const vx = cx - ax, vy = cy - ay;
    let k = ((lx - ax) * vx + (ly - ay) * vy) / (vx * vx + vy * vy);
    k = Math.max(k, 4 / (m0.size * viewScale));
    m.size = r2(m0.size * k);
    const [ox, oy] = G.apply(m0.m, ax - k * ax, ay - k * ay);
    m.m = [m0.m[0], m0.m[1], m0.m[2], m0.m[3], r2(ox), r2(oy)];
    return;
  }
  let { x0, y0, x1, y1 } = b;
  if (h.includes("w")) x0 = lx;
  if (h.includes("e")) x1 = lx;
  if (h.includes("n")) y0 = ly;
  if (h.includes("s")) y1 = ly;
  if (shift && h.length === 2) {
    // Narożnik z Shift – zachowanie proporcji.
    const r = (b.x1 - b.x0) / (b.y1 - b.y0 || 1);
    const w = x1 - x0, hh = y1 - y0;
    if (Math.abs(w) / r > Math.abs(hh)) {
      const nh = (Math.sign(hh) || 1) * Math.abs(w) / r;
      if (h.includes("n")) y0 = y1 - nh; else y1 = y0 + nh;
    } else {
      const nw = (Math.sign(w) || 1) * Math.abs(hh) * r;
      if (h.includes("w")) x0 = x1 - nw; else x1 = x0 + nw;
    }
  }
  const nx0 = Math.min(x0, x1), ny0 = Math.min(y0, y1);
  const [ox, oy] = G.apply(m0.m, nx0, ny0);
  m.m = [m0.m[0], m0.m[1], m0.m[2], m0.m[3], r2(ox), r2(oy)];
  m.sw = r2(Math.abs(x1 - x0));
  m.sh = r2(Math.abs(y1 - y0));
}

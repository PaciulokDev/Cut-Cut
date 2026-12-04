// Rysunki i tekst na zdjęciu (adnotacje).
//
// Każdy element jest zapisany we współrzędnych oryginalnego obrazu (base), więc
// podąża za kadrem, obrotem i odbiciem. Elementy prostokątne (kształty, tekst)
// mają macierz `m` (lokalne → base) zapamiętaną przy tworzeniu – dzięki temu
// w chwili rysowania są ustawione „prosto” względem ekranu.
//
// Rodzaje:
//   pen / marker      { t, c, w, pts: [x0, y0, x1, y1, …] }
//   line / arrow      { t, c, w, a: [x, y], b: [x, y] }
//   rect / ellipse    { t, c, w, m, sw, sh }        (lokalnie: 0,0 → sw,sh)
//   text              { t, c, m, size, bold, bg, text }

import * as G from "./geometry.js";

export const MARKER_ALPHA = 0.42;
export const LINE_H = 1.25;
const FONT_FAMILY = '"Segoe UI", system-ui, sans-serif';

export const fontOf = (m) => `${m.bold ? 700 : 500} ${m.size}px ${FONT_FAMILY}`;
export const fontCss = (m) => ({ fontFamily: FONT_FAMILY, fontWeight: m.bold ? 700 : 500, fontSize: `${m.size}px` });

/** Czarny lub biały – czytelny na danym kolorze. */
export function contrastOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 150 ? "#111111" : "#ffffff";
}

/* ---------------- Tekst ---------------- */

const mctx = new OffscreenCanvas(1, 1).getContext("2d");

/** Układ tekstu w lokalnych współrzędnych: linie, szerokość, wysokość linii, linia bazowa. */
export function textLayout(m) {
  mctx.font = fontOf(m);
  const lines = m.text.split("\n");
  let width = 0;
  for (const l of lines) width = Math.max(width, mctx.measureText(l).width);
  const met = mctx.measureText("Hg");
  const asc = met.fontBoundingBoxAscent ?? m.size * 0.92;
  const desc = met.fontBoundingBoxDescent ?? m.size * 0.24;
  const lineH = m.size * LINE_H;
  // Tak jak w CSS: zawartość linii wyśrodkowana w jej wysokości.
  const baseline = (lineH - (asc + desc)) / 2 + asc;
  return { lines, width, lineH, baseline, height: lines.length * lineH };
}

/** Prostokąt tekstu (z tłem, jeśli włączone) w lokalnych współrzędnych. */
export function textBox(m, lay = textLayout(m)) {
  const px = m.bg ? m.size * 0.32 : m.size * 0.08, py = m.bg ? m.size * 0.14 : 0;
  return { x: -px, y: -py, w: lay.width + 2 * px, h: lay.height + 2 * py };
}

/* ---------------- Rysowanie ---------------- */

function strokePath(ctx, pts) {
  const n = pts.length / 2;
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  if (n === 1) {
    ctx.lineTo(pts[0] + 0.01, pts[1]);
    return;
  }
  // Wygładzanie: krzywe kwadratowe przez środki odcinków.
  for (let i = 1; i < n - 1; i++) {
    const x = pts[i * 2], y = pts[i * 2 + 1];
    ctx.quadraticCurveTo(x, y, (x + pts[i * 2 + 2]) / 2, (y + pts[i * 2 + 3]) / 2);
  }
  ctx.lineTo(pts[n * 2 - 2], pts[n * 2 - 1]);
}

export function arrowHead(m) {
  return Math.max(m.w * 3.2, m.w + 6);
}

function drawMark(ctx, m) {
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = m.c;
  ctx.fillStyle = m.c;
  ctx.lineWidth = m.w;
  switch (m.t) {
    case "pen":
      strokePath(ctx, m.pts);
      ctx.stroke();
      break;
    case "marker":
      // Cała ścieżka naraz – nakładające się fragmenty jednego pociągnięcia nie ciemnieją.
      ctx.globalAlpha = MARKER_ALPHA;
      ctx.lineCap = "square";
      strokePath(ctx, m.pts);
      ctx.stroke();
      break;
    case "line":
      ctx.beginPath();
      ctx.moveTo(...m.a);
      ctx.lineTo(...m.b);
      ctx.stroke();
      break;
    case "arrow": {
      const [x0, y0] = m.a, [x1, y1] = m.b;
      const len = Math.hypot(x1 - x0, y1 - y0);
      if (len < 0.5) break;
      const ux = (x1 - x0) / len, uy = (y1 - y0) / len;
      const H = Math.min(arrowHead(m), len), W = H * 0.62;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1 - ux * H * 0.7, y1 - uy * H * 0.7);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - ux * H - uy * W, y1 - uy * H + ux * W);
      ctx.lineTo(x1 - ux * H * 0.78, y1 - uy * H * 0.78);
      ctx.lineTo(x1 - ux * H + uy * W, y1 - uy * H - ux * W);
      ctx.closePath();
      ctx.lineWidth = Math.max(1, m.w * 0.5);
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "rect":
      ctx.transform(...m.m);
      ctx.strokeRect(Math.min(0, m.sw), Math.min(0, m.sh), Math.abs(m.sw), Math.abs(m.sh));
      break;
    case "ellipse":
      ctx.transform(...m.m);
      ctx.beginPath();
      ctx.ellipse(m.sw / 2, m.sh / 2, Math.abs(m.sw / 2), Math.abs(m.sh / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case "text": {
      if (!m.text) break;
      ctx.transform(...m.m);
      const lay = textLayout(m);
      if (m.bg) {
        const b = textBox(m, lay);
        ctx.beginPath();
        ctx.roundRect(b.x, b.y, b.w, b.h, m.size * 0.22);
        ctx.fill();
        ctx.fillStyle = contrastOn(m.c);
      }
      ctx.font = fontOf(m);
      ctx.textBaseline = "alphabetic";
      lay.lines.forEach((l, i) => ctx.fillText(l, 0, i * lay.lineH + lay.baseline));
      break;
    }
  }
  ctx.restore();
}

/** Rysuje elementy; kontekst musi mieć ustawioną transformację base → piksele docelowe. */
export function drawMarks(ctx, marks, skip = null) {
  for (const m of marks) if (m !== skip) drawMark(ctx, m);
}

/* ---------------- Trafienia (gumka, przesuwanie tekstu) ---------------- */

function distSeg(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / l2)) : 0;
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

/** Czy punkt (x, y) w base trafia w element (z tolerancją `tol` w base). */
export function hitMark(m, x, y, tol) {
  const r = (m.w ?? 0) / 2 + tol;
  switch (m.t) {
    case "pen":
    case "marker": {
      const p = m.pts;
      if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= r;
      for (let i = 0; i + 3 < p.length; i += 2) if (distSeg(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= r) return true;
      return false;
    }
    case "line":
    case "arrow":
      return distSeg(x, y, ...m.a, ...m.b) <= Math.max(r, m.t === "arrow" ? arrowHead(m) / 2 : 0);
    case "rect": {
      const [lx, ly] = G.apply(G.inv(m.m), x, y);
      const x0 = Math.min(0, m.sw), x1 = Math.max(0, m.sw), y0 = Math.min(0, m.sh), y1 = Math.max(0, m.sh);
      const inOuter = lx >= x0 - r && lx <= x1 + r && ly >= y0 - r && ly <= y1 + r;
      const inInner = lx > x0 + r && lx < x1 - r && ly > y0 + r && ly < y1 - r;
      return inOuter && !inInner;
    }
    case "ellipse": {
      const [lx, ly] = G.apply(G.inv(m.m), x, y);
      const rx = Math.abs(m.sw / 2), ry = Math.abs(m.sh / 2);
      if (rx < 1e-6 || ry < 1e-6) return false;
      const dx = lx - m.sw / 2, dy = ly - m.sh / 2;
      const k = Math.hypot(dx / rx, dy / ry);
      return Math.abs(k - 1) * Math.min(rx, ry) <= r;
    }
    case "text": {
      const [lx, ly] = G.apply(G.inv(m.m), x, y);
      const b = textBox(m);
      return lx >= b.x - tol && lx <= b.x + b.w + tol && ly >= b.y - tol && ly <= b.y + b.h + tol;
    }
  }
  return false;
}

/* ---------------- Kompozycja (eksport, miniatury) ---------------- */

/**
 * Nakłada rysunki na piksele RGBA (alfa nieprzemnożona, wiersze od góry).
 * `toPx` – macierz base → piksele bufora.
 */
export function compositeMarks(px, w, h, marks, toPx) {
  if (!marks?.length) return px;
  const cv = new OffscreenCanvas(w, h);
  const ctx = cv.getContext("2d");
  ctx.setTransform(...toPx);
  drawMarks(ctx, marks);
  const ink = ctx.getImageData(0, 0, w, h).data;
  for (let i = 0; i < ink.length; i += 4) {
    const sa = ink[i + 3];
    if (!sa) continue;
    const as = sa / 255, ad = px[i + 3] / 255;
    const ao = as + ad * (1 - as);
    const kd = (ad * (1 - as)) / ao, ks = as / ao;
    px[i] = ink[i] * ks + px[i] * kd;
    px[i + 1] = ink[i + 1] * ks + px[i + 1] * kd;
    px[i + 2] = ink[i + 2] * ks + px[i + 2] * kd;
    px[i + 3] = Math.round(ao * 255);
  }
  return px;
}

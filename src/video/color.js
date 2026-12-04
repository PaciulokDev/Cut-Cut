// Korekcja kolorów klipu jako funkcja na pikselu.
//
// Ta sama funkcja daje tabelę LUT 3D dla podglądu (tekstura WebGL) i plik .cube dla
// FFmpeg (`lut3d`), więc wyeksportowany film ma dokładnie te kolory, co podgląd.
// Kroki i wzory jak w shaderze zdjęć (photo/renderer.js), plus temperatura i odcień.

import { getFilter } from "../photo/filters.js";

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const KEYS = ["bright", "contrast", "gamma", "sat", "temp", "tint", "filter", "filterStrength"];

export function isIdentity(c) {
  return !c.bright && !c.contrast && c.gamma === 100 && !c.sat && !c.temp && !c.tint &&
    (c.filter === "none" || !c.filterStrength);
}

export const colorKey = (c) => JSON.stringify(KEYS.map((k) => c[k]));

/** (r, g, b) w 0..1 → [r, g, b] po korekcji. */
export function colorFn(c) {
  const bright = c.bright / 100, con = c.contrast / 100, gamma = c.gamma / 100, sat = c.sat / 100;
  const k = con >= 0 ? 1 + con * 1.5 : 1 + con * 0.9;
  const kt = (c.temp / 100) * 0.15, kn = (c.tint / 100) * 0.15;
  const gain = [(1 + kt) * (1 + kn / 2), 1 - kn, (1 - kt) * (1 + kn / 2)];
  const f = getFilter(c.filter), fs = c.filter === "none" ? 0 : c.filterStrength / 100;
  const m = f.m, o = f.o;

  return (r, g, b) => {
    let v = [r, g, b];
    // Jasność: krzywa potęgowa – rozjaśnia/przyciemnia bez przepalania.
    if (bright > 0) v = v.map((x) => 1 - Math.pow(1 - x, 1 + bright));
    else if (bright < 0) v = v.map((x) => Math.pow(x, 1 - bright));
    // Kontrast wokół szarości 50%.
    v = v.map((x) => clamp01((x - 0.5) * k + 0.5));
    // Gamma.
    if (gamma !== 1) v = v.map((x) => Math.pow(x, 1 / gamma));
    // Nasycenie.
    const l = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    v = v.map((x) => clamp01(l + (x - l) * (1 + sat)));
    // Temperatura (czerwień ↔ błękit) i odcień (zieleń ↔ magenta).
    if (kt || kn) v = v.map((x, i) => clamp01(x * gain[i]));
    // Filtr (macierz koloru, wierszowo) z siłą.
    if (fs > 0) {
      const fr = clamp01(m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + o[0]);
      const fg = clamp01(m[3] * v[0] + m[4] * v[1] + m[5] * v[2] + o[1]);
      const fb = clamp01(m[6] * v[0] + m[7] * v[1] + m[8] * v[2] + o[2]);
      v = [v[0] + (fr - v[0]) * fs, v[1] + (fg - v[1]) * fs, v[2] + (fb - v[2]) * fs];
    }
    return v;
  };
}

/** Wywołuje fn(i, r, g, b) dla węzłów siatki n³ w kolejności .cube (r najszybciej). */
function grid(n, fn) {
  const d = n - 1;
  let i = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) fn(i++, r / d, g / d, b / d);
}

/** Tabela RGBA8 n³ – do tekstury 3D WebGL. */
export function lutData(c, n = 33) {
  const f = colorFn(c), out = new Uint8Array(n * n * n * 4);
  grid(n, (i, r, g, b) => {
    const v = f(r, g, b);
    out[i * 4] = Math.round(v[0] * 255);
    out[i * 4 + 1] = Math.round(v[1] * 255);
    out[i * 4 + 2] = Math.round(v[2] * 255);
    out[i * 4 + 3] = 255;
  });
  return out;
}

/** Plik .cube dla FFmpeg (`lut3d`). */
export function cubeText(c, n = 33) {
  const f = colorFn(c), lines = [`LUT_3D_SIZE ${n}`];
  grid(n, (_, r, g, b) => lines.push(f(r, g, b).map((x) => x.toFixed(6)).join(" ")));
  return lines.join("\n") + "\n";
}

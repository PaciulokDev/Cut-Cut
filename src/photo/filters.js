// Filtry jako liniowe przekształcenia koloru: out = M·rgb + o (M w układzie wierszowym)
// plus opcjonalna winieta. Liniowość pozwala złożyć cały filtr w jedną macierz.
import { tr } from "../i18n.js";


const identity = () => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: [0, 0, 0] });

/** Złożenie: najpierw a, potem b. */
function then(a, b) {
  const m = new Array(9).fill(0);
  const o = [0, 0, 0];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      for (let k = 0; k < 3; k++) m[r * 3 + c] += b.m[r * 3 + k] * a.m[k * 3 + c];
    }
    o[r] = b.o[r] + b.m[r * 3] * a.o[0] + b.m[r * 3 + 1] * a.o[1] + b.m[r * 3 + 2] * a.o[2];
  }
  return { m, o };
}
const chain = (...ops) => ops.reduce(then, identity());

const LR = 0.2126, LG = 0.7152, LB = 0.0722;
const saturation = (s) => ({
  m: [
    LR * (1 - s) + s, LG * (1 - s), LB * (1 - s),
    LR * (1 - s), LG * (1 - s) + s, LB * (1 - s),
    LR * (1 - s), LG * (1 - s), LB * (1 - s) + s,
  ],
  o: [0, 0, 0],
});
const contrast = (k) => ({ m: [k, 0, 0, 0, k, 0, 0, 0, k], o: [0.5 * (1 - k), 0.5 * (1 - k), 0.5 * (1 - k)] });
const gain = (r, g, b) => ({ m: [r, 0, 0, 0, g, 0, 0, 0, b], o: [0, 0, 0] });
const offset = (r, g, b) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: [r, g, b] });
const lift = (l) => ({ m: [1 - l, 0, 0, 0, 1 - l, 0, 0, 0, 1 - l], o: [l, l, l] });
const sepia = () => ({ m: [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131], o: [0, 0, 0] });

export const FILTERS = [
  { id: "none", label: tr("Oryginał"), ...identity(), vignette: 0 },
  { id: "bw", label: tr("Czarno-biały"), ...saturation(0), vignette: 0 },
  { id: "noir", label: "Noir", ...chain(saturation(0), contrast(1.35), offset(-0.03, -0.03, -0.03)), vignette: 0.35 },
  { id: "sepia", label: "Sepia", ...chain(sepia(), contrast(0.95)), vignette: 0.15 },
  { id: "vintage", label: "Vintage", ...chain(saturation(0.75), gain(1.06, 1.0, 0.86), lift(0.08), contrast(0.92)), vignette: 0.3 },
  { id: "warm", label: tr("Ciepły"), ...gain(1.08, 1.02, 0.9), vignette: 0 },
  { id: "cool", label: tr("Chłodny"), ...gain(0.92, 1.0, 1.1), vignette: 0 },
  { id: "vivid", label: tr("Żywy"), ...chain(saturation(1.45), contrast(1.12)), vignette: 0 },
  { id: "fade", label: tr("Wyblakły"), ...chain(lift(0.12), saturation(0.8), contrast(0.9)), vignette: 0 },
  { id: "cinema", label: tr("Kino"), ...chain(gain(1.05, 1.0, 0.92), offset(-0.02, 0.01, 0.04), contrast(1.1), saturation(1.1)), vignette: 0.25 },
  { id: "drama", label: tr("Dramatyczny"), ...chain(contrast(1.35), saturation(0.85)), vignette: 0.45 },
  { id: "pastel", label: tr("Pastelowy"), ...chain(lift(0.1), saturation(0.7), gain(1.02, 1.0, 1.04)), vignette: 0 },
];

export const getFilter = (id) => FILTERS.find((f) => f.id === id) ?? FILTERS[0];

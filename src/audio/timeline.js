// Oś czasu nagrania jako lista segmentów wskazujących na niezmienne bufory źródłowe.
// Segment: { src, start, end, gain } – pozycje w próbkach źródła, gain liniowy.
// Wszystkie funkcje są czyste: zwracają nowe tablice, wejścia zostają nietknięte.

const len = (s) => s.end - s.start;

/** Długość osi czasu w próbkach. */
export const docLength = (segs) => segs.reduce((n, s) => n + len(s), 0);

/** Segment zawierający pozycję `t` (próbki osi czasu): { index, offset }. Za końcem: index = segs.length. */
export function locate(segs, t) {
  let pos = 0;
  for (let i = 0; i < segs.length; i++) {
    const l = len(segs[i]);
    if (t < pos + l) return { index: i, offset: Math.max(0, t - pos) };
    pos += l;
  }
  return { index: segs.length, offset: 0 };
}

/** Dzieli oś tak, by `t` wypadało na granicy segmentów. Zwraca [nowe segmenty, indeks granicy]. */
function splitAt(segs, t) {
  const out = [];
  let pos = 0, at = -1;
  for (const s of segs) {
    const l = len(s);
    if (at < 0 && t <= pos) at = out.length;
    if (at < 0 && t > pos && t < pos + l) {
      const cut = s.start + (t - pos);
      out.push({ ...s, end: cut });
      at = out.length;
      out.push({ ...s, start: cut });
    } else {
      out.push({ ...s });
    }
    pos += l;
  }
  return [out, at < 0 ? out.length : at];
}

/** Dzieli oś na trzy części: przed `a`, [a, b) i od `b`. */
function split3(segs, a, b) {
  const [s1, i] = splitAt(segs, a);
  const [s2, j] = splitAt(s1, b);
  // Podział w `b` mógł dodać segment przed `i` tylko wtedy, gdy b < a – wykluczone niżej.
  return [s2.slice(0, i), s2.slice(i, j), s2.slice(j)];
}

const order = (a, b) => (a <= b ? [a, b] : [b, a]);

/** Usuwa zakres [a, b) osi czasu. */
export function cutRange(segs, a, b) {
  [a, b] = order(a, b);
  const [pre, , post] = split3(segs, a, b);
  return [...pre, ...post];
}

/** Zostawia tylko zakres [a, b). */
export function trimTo(segs, a, b) {
  [a, b] = order(a, b);
  return split3(segs, a, b)[1];
}

/** Zmienia głośność zakresu [a, b) o `db` decybeli. */
export function scaleRange(segs, a, b, db) {
  [a, b] = order(a, b);
  const k = Math.pow(10, db / 20);
  const [pre, mid, post] = split3(segs, a, b);
  return [...pre, ...mid.map((s) => ({ ...s, gain: s.gain * k })), ...post];
}

/** Wstawia segment w pozycji `pos` osi czasu. */
export function insertAt(segs, pos, seg) {
  const [out, i] = splitAt(segs, pos);
  out.splice(i, 0, { ...seg });
  return out;
}

/** Skleja oś czasu w bufory kanałów (z gain segmentów). sources[src][kanał] = Float32Array. */
export function flatten(sources, segs, channels) {
  const n = docLength(segs);
  const out = Array.from({ length: channels }, () => new Float32Array(n));
  let pos = 0;
  for (const s of segs) {
    const src = sources[s.src];
    for (let c = 0; c < channels; c++) {
      const data = src[c % src.length].subarray(s.start, s.end);
      const dst = out[c];
      if (s.gain === 1) dst.set(data, pos);
      else for (let i = 0; i < data.length; i++) dst[pos + i] = data[i] * s.gain;
    }
    pos += len(s);
  }
  return out;
}

/* ---------------- Szczyty fali ---------------- */

const B1 = 256, B2 = 4096;

function level(data, block) {
  const n = Math.ceil(data.length / block);
  const min = new Float32Array(n), max = new Float32Array(n);
  for (let b = 0; b < n; b++) {
    let lo = Infinity, hi = -Infinity;
    const end = Math.min(data.length, (b + 1) * block);
    for (let i = b * block; i < end; i++) {
      const v = data[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    min[b] = lo;
    max[b] = hi;
  }
  return { min, max };
}

/** Piramida min/max (bloki 256 i 4096 próbek) dla szybkiego rysowania fali. */
export function buildPeaks(data) {
  return { data, l1: level(data, B1), l2: level(data, B2) };
}

/** [min, max] próbek źródła w zakresie [from, to). Pusty zakres → [0, 0]. */
export function peakAt(peaks, from, to) {
  const { data, l1, l2 } = peaks;
  let i = Math.max(0, Math.floor(from));
  const end = Math.min(data.length, Math.ceil(to));
  if (end <= i) return [0, 0];
  let lo = Infinity, hi = -Infinity;
  while (i < end) {
    if (i % B2 === 0 && i + B2 <= end) {
      const b = i / B2;
      if (l2.min[b] < lo) lo = l2.min[b];
      if (l2.max[b] > hi) hi = l2.max[b];
      i += B2;
    } else if (i % B1 === 0 && i + B1 <= end) {
      const b = i / B1;
      if (l1.min[b] < lo) lo = l1.min[b];
      if (l1.max[b] > hi) hi = l1.max[b];
      i += B1;
    } else {
      const v = data[i++];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  return [lo, hi];
}

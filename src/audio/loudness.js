// Pomiar poziomu: szczyt i głośność zintegrowana (LUFS wg ITU-R BS.1770-4).

const TARGET_PEAK_DB = -1;
const TARGET_LUFS = -16;

/** Największa wartość bezwzględna próbki we wszystkich kanałach (liniowo). */
export function peak(chs) {
  let p = 0;
  for (const c of chs) {
    for (let i = 0; i < c.length; i++) {
      const v = c[i] < 0 ? -c[i] : c[i];
      if (v > p) p = v;
    }
  }
  return p;
}

/** Współczynniki biquada [b0, b1, b2, a1, a2] (znormalizowane przez a0). */
function norm(b0, b1, b2, a0, a1, a2) {
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

/** Filtr K: półka wysokich tonów + górnoprzepustowy, przeliczone dla dowolnej częstotliwości
 *  (wzory z libebur128 – dla 48 kHz dają dokładnie współczynniki z BS.1770). */
function kFilter(rate) {
  const shelf = (() => {
    const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    const K = Math.tan((Math.PI * f0) / rate), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    return norm(Vh + (Vb * K) / Q + K * K, 2 * (K * K - Vh), Vh - (Vb * K) / Q + K * K, a0, 2 * (K * K - 1), 1 - K / Q + K * K);
  })();
  const highpass = (() => {
    const f0 = 38.13547087602444, Q = 0.5003270373238773;
    const K = Math.tan((Math.PI * f0) / rate);
    const a0 = 1 + K / Q + K * K;
    return norm(a0, -2 * a0, a0, a0, 2 * (K * K - 1), 1 - K / Q + K * K);
  })();
  return [shelf, highpass];
}

function biquad(x, [b0, b1, b2, a1, a2]) {
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = v; y2 = y1; y1 = o;
    y[i] = o;
  }
  return y;
}

const loudnessOf = (ms) => -0.691 + 10 * Math.log10(ms);

/** Głośność zintegrowana w LUFS. Cisza lub puste nagranie → -Infinity. */
export function lufs(chs, rate) {
  const n = chs[0]?.length ?? 0;
  if (!n) return -Infinity;
  const [shelf, hp] = kFilter(rate);
  const filtered = chs.map((c) => biquad(biquad(c, shelf), hp));

  // Bloki 400 ms co 100 ms (krótsze nagranie = jeden blok).
  const block = Math.min(n, Math.round(0.4 * rate));
  const step = Math.max(1, Math.round(0.1 * rate));
  const powers = [];
  for (let start = 0; start + block <= n; start += step) {
    let sum = 0;
    for (const f of filtered) {
      let s = 0;
      for (let i = start; i < start + block; i++) s += f[i] * f[i];
      sum += s / block; // waga kanałów L/R/C = 1
    }
    powers.push(sum);
  }

  const gated = (threshold) => powers.filter((p) => p > 0 && loudnessOf(p) > threshold);
  const abs = gated(-70);
  if (!abs.length) return -Infinity;
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const rel = loudnessOf(mean(abs)) - 10;
  const final = abs.filter((p) => loudnessOf(p) > rel);
  return loudnessOf(mean(final.length ? final : abs));
}

/**
 * Wzmocnienie (dB) potrzebne do normalizacji. mode: "peak" – szczyt do −1 dBFS,
 * "lufs" – głośność do −16 LUFS, ale bez przekraczania szczytu −1 dBFS.
 * Cisza lub puste nagranie → null.
 */
export function normalizeDb(chs, rate, mode = "peak") {
  const p = peak(chs);
  if (!(p > 0)) return null;
  const peakGain = TARGET_PEAK_DB - 20 * Math.log10(p);
  if (mode === "peak") return peakGain;
  const l = lufs(chs, rate);
  if (!Number.isFinite(l)) return null;
  return Math.min(TARGET_LUFS - l, peakGain);
}

// Korektor punktowy (podobny do „Spot Healing Brush”).
//
// 1. Wokół zamalowanego obszaru wyznaczamy pierścień kontekstu.
// 2. Szukamy w pobliżu przesunięcia, dla którego otoczenie najlepiej pasuje
//    do pierścienia (suma kwadratów różnic) – stamtąd pobierzemy teksturę.
// 3. Wklejamy teksturę z wtapianiem Poissona: rozwiązujemy równanie Laplace'a
//    dla różnicy kolorów na brzegu, więc łatka przejmuje jasność i barwę
//    otoczenia, zachowując własną fakturę.

const clampI = (v, a, b) => (v < a ? a : v > b ? b : v);

function subsample(list, max) {
  if (list.length <= max) return list;
  const step = list.length / max;
  const out = [];
  for (let i = 0; i < list.length; i += step) out.push(list[i | 0]);
  return out;
}

export function copyRegion(img, x, y, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    const start = ((y + row) * img.w + x) * 4;
    out.set(img.data.subarray(start, start + w * 4), row * w * 4);
  }
  return out;
}

export function pasteRegion(img, x, y, w, h, pixels) {
  for (let row = 0; row < h; row++) {
    img.data.set(pixels.subarray(row * w * 4, (row + 1) * w * 4), ((y + row) * img.w + x) * 4);
  }
}

/**
 * @param img  { w, h, data } – modyfikowany w miejscu
 * @param dabs [{ x, y, r }] – ślady pędzla we współrzędnych obrazu
 * @returns { x, y, w, h, before, after } do historii albo null
 */
export function healStroke(img, dabs) {
  const { w: W, h: H, data } = img;
  if (!dabs.length) return null;

  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity, maxR = 0;
  for (const d of dabs) {
    bx0 = Math.min(bx0, d.x - d.r);
    by0 = Math.min(by0, d.y - d.r);
    bx1 = Math.max(bx1, d.x + d.r);
    by1 = Math.max(by1, d.y + d.r);
    maxR = Math.max(maxR, d.r);
  }
  const ring = Math.max(3, Math.round(maxR * 0.5));
  const pad = ring + 2;
  const rx0 = clampI(Math.floor(bx0) - pad, 0, W), ry0 = clampI(Math.floor(by0) - pad, 0, H);
  const rx1 = clampI(Math.ceil(bx1) + pad, 0, W), ry1 = clampI(Math.ceil(by1) + pad, 0, H);
  const rw = rx1 - rx0, rh = ry1 - ry0;
  if (rw < 3 || rh < 3) return null;

  // Maska obszaru do wypełnienia i pierścień kontekstu.
  const mask = new Uint8Array(rw * rh);
  const near = new Uint8Array(rw * rh);
  for (const d of dabs) {
    const R = d.r + ring, rIn2 = (d.r + 0.5) ** 2, rOut2 = R * R;
    const xa = Math.max(rx0, Math.floor(d.x - R)), xb = Math.min(rx1 - 1, Math.ceil(d.x + R));
    const ya = Math.max(ry0, Math.floor(d.y - R)), yb = Math.min(ry1 - 1, Math.ceil(d.y + R));
    for (let y = ya; y <= yb; y++) {
      for (let x = xa; x <= xb; x++) {
        const dx = x + 0.5 - d.x, dy = y + 0.5 - d.y, d2 = dx * dx + dy * dy;
        const i = (y - ry0) * rw + (x - rx0);
        if (d2 <= rIn2) mask[i] = 1;
        else if (d2 <= rOut2) near[i] = 1;
      }
    }
  }
  const maskIdx = [], ringIdx = [];
  let mx0 = rw, my0 = rh, mx1 = 0, my1 = 0;
  for (let i = 0; i < rw * rh; i++) {
    if (mask[i]) {
      maskIdx.push(i);
      const x = i % rw, y = (i / rw) | 0;
      if (x < mx0) mx0 = x;
      if (x > mx1) mx1 = x;
      if (y < my0) my0 = y;
      if (y > my1) my1 = y;
    } else if (near[i]) ringIdx.push(i);
  }
  if (!maskIdx.length) return null;

  const before = copyRegion(img, rx0, ry0, rw, rh);
  const gi = (lx, ly) => ((ry0 + ly) * W + (rx0 + lx)) * 4;

  // ---- Szukanie źródła ----
  const D = Math.max(mx1 - mx0 + 1, my1 - my0 + 1) + ring;
  const ringSample = subsample(ringIdx, 1500);
  const maskSample = subsample(maskIdx, 400);

  function cost(ox, oy, limit) {
    if (rx0 + ox < 0 || ry0 + oy < 0 || rx1 + ox > W || ry1 + oy > H) return Infinity;
    for (const i of maskSample) {
      const lx = (i % rw) + ox, ly = ((i / rw) | 0) + oy;
      if (lx >= 0 && ly >= 0 && lx < rw && ly < rh && mask[ly * rw + lx]) return Infinity;
    }
    let sum = 0;
    for (const i of ringSample) {
      const lx = i % rw, ly = (i / rw) | 0;
      const a = gi(lx, ly), b = gi(lx + ox, ly + oy);
      const dr = data[a] - data[b], dg = data[a + 1] - data[b + 1], db = data[a + 2] - data[b + 2];
      sum += dr * dr + dg * dg + db * db;
      if (sum >= limit) return Infinity;
    }
    return sum;
  }

  let best = null, bestCost = Infinity;
  for (const k of [1, 1.5, 2.2, 3.2]) {
    for (let a = 0; a < 24; a++) {
      const ang = (a / 24) * Math.PI * 2;
      const ox = Math.round(Math.cos(ang) * D * k), oy = Math.round(Math.sin(ang) * D * k);
      const c = cost(ox, oy, bestCost);
      if (c < bestCost) { bestCost = c; best = [ox, oy]; }
    }
  }
  if (best) {
    // Doprecyzowanie lokalne.
    let step = Math.max(1, Math.round(D / 6));
    while (step >= 1) {
      let improved = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const ox = best[0] + dx * step, oy = best[1] + dy * step;
        const c = cost(ox, oy, bestCost);
        if (c < bestCost) { bestCost = c; best = [ox, oy]; improved = true; }
      }
      if (!improved) step = step >> 1;
    }
  }
  const [ox, oy] = best ?? [0, 0];
  const useSrc = !!best;

  // ---- Wtapianie Poissona ----
  const n = maskIdx.length;
  const map = new Int32Array(rw * rh).fill(-1);
  for (let k = 0; k < n; k++) map[maskIdx[k]] = k;

  const src = new Float32Array(n * 3);
  const nbs = new Int32Array(n * 4).fill(-1);
  const cnt = new Uint8Array(n);
  const bc = new Float32Array(n * 3);
  const bound = []; // [x, y, dr, dg, db]

  for (let k = 0; k < n; k++) {
    const i = maskIdx[k], lx = i % rw, ly = (i / rw) | 0;
    if (useSrc) {
      const s = gi(lx + ox, ly + oy);
      src[k * 3] = data[s]; src[k * 3 + 1] = data[s + 1]; src[k * 3 + 2] = data[s + 2];
    }
    let u = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = lx + dx, ny = ly + dy;
      if (nx < 0 || ny < 0 || nx >= rw || ny >= rh) continue;
      cnt[k]++;
      const j = ny * rw + nx;
      if (map[j] >= 0) {
        nbs[k * 4 + u++] = map[j];
      } else {
        const t = gi(nx, ny), s = useSrc ? gi(nx + ox, ny + oy) : -1;
        const d0 = data[t] - (useSrc ? data[s] : 0);
        const d1 = data[t + 1] - (useSrc ? data[s + 1] : 0);
        const d2 = data[t + 2] - (useSrc ? data[s + 2] : 0);
        bc[k * 3] += d0; bc[k * 3 + 1] += d1; bc[k * 3 + 2] += d2;
        bound.push(nx, ny, d0, d1, d2);
      }
    }
  }

  // Start: interpolacja Sheparda z próbek brzegu – szybka zbieżność.
  const h = new Float32Array(n * 3);
  const bs = [];
  const bcount = bound.length / 5;
  const bstep = Math.max(1, bcount / 64);
  for (let i = 0; i < bcount; i += bstep) bs.push((i | 0) * 5);
  for (let k = 0; k < n; k++) {
    const i = maskIdx[k], lx = i % rw, ly = (i / rw) | 0;
    let ws = 0, r = 0, g = 0, b = 0;
    for (const o of bs) {
      const dx = lx - bound[o], dy = ly - bound[o + 1];
      const wgt = 1 / (dx * dx + dy * dy + 0.5);
      ws += wgt; r += wgt * bound[o + 2]; g += wgt * bound[o + 3]; b += wgt * bound[o + 4];
    }
    if (ws > 0) { h[k * 3] = r / ws; h[k * 3 + 1] = g / ws; h[k * 3 + 2] = b / ws; }
  }

  // Nadrelaksacja (SOR).
  const omega = 1.85;
  const iters = Math.min(800, 30 + 2 * Math.max(mx1 - mx0, my1 - my0));
  for (let it = 0; it < iters; it++) {
    let maxd = 0;
    for (let k = 0; k < n; k++) {
      let r = bc[k * 3], g = bc[k * 3 + 1], b = bc[k * 3 + 2];
      for (let j = 0; j < 4; j++) {
        const m = nbs[k * 4 + j];
        if (m < 0) break;
        r += h[m * 3]; g += h[m * 3 + 1]; b += h[m * 3 + 2];
      }
      const inv = 1 / cnt[k];
      const d0 = r * inv - h[k * 3], d1 = g * inv - h[k * 3 + 1], d2 = b * inv - h[k * 3 + 2];
      h[k * 3] += omega * d0; h[k * 3 + 1] += omega * d1; h[k * 3 + 2] += omega * d2;
      const ad = Math.max(Math.abs(d0), Math.abs(d1), Math.abs(d2));
      if (ad > maxd) maxd = ad;
    }
    if (maxd < 0.05) break;
  }

  for (let k = 0; k < n; k++) {
    const i = maskIdx[k], g = gi(i % rw, (i / rw) | 0);
    data[g] = src[k * 3] + h[k * 3];
    data[g + 1] = src[k * 3 + 1] + h[k * 3 + 1];
    data[g + 2] = src[k * 3 + 2] + h[k * 3 + 2];
  }

  return { x: rx0, y: ry0, w: rw, h: rh, before, after: copyRegion(img, rx0, ry0, rw, rh) };
}

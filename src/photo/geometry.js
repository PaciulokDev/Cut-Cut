// Geometria 2D. Macierz afiniczna [a, b, c, d, e, f]:
//   x' = a·x + c·y + e
//   y' = b·x + d·y + f
//
// Przestrzenie współrzędnych (wszystkie w pikselach):
//   base     – oryginalny obraz (bw × bh)
//   oriented – po obrotach o 90° i odbiciach (ow × oh)
//   straight – oriented obrócony o dowolny kąt wokół środka (te same wymiary);
//              w tej przestrzeni definiujemy prostokąt kadru
//   screen   – piksele CSS widoku

export const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

export function inv(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const translate = (x, y) => [1, 0, 0, 1, x, y];
export const rotate = (t) => {
  const c = Math.cos(t), s = Math.sin(t);
  return [c, s, -s, c, 0, 0];
};

/** Macierz 3×3 (column-major) dla WebGL. */
export const toMat3 = (m) => new Float32Array([m[0], m[1], 0, m[2], m[3], 0, m[4], m[5], 1]);

export const orientedSize = (bw, bh, rot) => (rot % 2 ? [bh, bw] : [bw, bh]);

/** base → oriented: obrót o rot·90° zgodnie z ruchem wskazówek, potem odbicia. */
export function baseToOriented(bw, bh, p) {
  const [ow, oh] = orientedSize(bw, bh, p.rot);
  let m = [
    [1, 0, 0, 1, 0, 0],
    [0, 1, -1, 0, bh, 0],
    [-1, 0, 0, -1, bw, bh],
    [0, -1, 1, 0, 0, bw],
  ][p.rot];
  if (p.flipH) m = mul([-1, 0, 0, 1, ow, 0], m);
  if (p.flipV) m = mul([1, 0, 0, -1, 0, oh], m);
  return m;
}

/** base → straight (pełna transformacja geometrii zdjęcia). */
export function baseToStraight(bw, bh, p) {
  const [ow, oh] = orientedSize(bw, bh, p.rot);
  const t = (p.angle * Math.PI) / 180;
  const straighten = mul(translate(ow / 2, oh / 2), mul(rotate(t), translate(-ow / 2, -oh / 2)));
  return mul(straighten, baseToOriented(bw, bh, p));
}

/** Największy wyśrodkowany prostokąt o proporcji `ratio` mieszczący się w W × H. */
export function fitRatio(W, H, ratio) {
  let w = W, h = W / ratio;
  if (h > H) { h = H; w = H * ratio; }
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

/**
 * Największy wyśrodkowany prostokąt o proporcji `ratio`, który mieści się
 * w obrazie W × H obróconym o `angleDeg` (bez pustych narożników).
 */
export function inscribedRect(W, H, angleDeg, ratio) {
  const t = Math.abs((angleDeg * Math.PI) / 180);
  const c = Math.cos(t), s = Math.sin(t);
  const h = Math.min(W / (ratio * c + s), H / (ratio * s + c));
  const w = h * ratio;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

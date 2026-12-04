import { test, eq, near, ok } from "./runner.js";
import * as T from "../../src/audio/timeline.js";

const seg = (src, start, end, gain = 1) => ({ src, start, end, gain });
const base = () => [seg(0, 0, 100)];
const strip = (segs) => segs.map(({ src, start, end }) => [src, start, end]);

test("cutRange usuwa fragment", () => {
  const r = T.cutRange(base(), 20, 30);
  eq(strip(r), [[0, 0, 20], [0, 30, 100]]);
  eq(T.docLength(r), 90);
});

test("cutRange całości daje pustą oś", () => {
  const r = T.cutRange(base(), 0, 100);
  eq(r, []);
  eq(T.docLength([]), 0);
});

test("cutRange przez granicę segmentów", () => {
  const r = T.cutRange([seg(0, 0, 50), seg(1, 0, 50)], 40, 60);
  eq(strip(r), [[0, 0, 40], [1, 10, 50]]);
});

test("trimTo zostawia zaznaczenie", () => {
  eq(strip(T.trimTo(base(), 10, 40)), [[0, 10, 40]]);
});

test("scaleRange zmienia gain tylko w zakresie", () => {
  const r = T.scaleRange(base(), 50, 60, 6);
  eq(strip(r), [[0, 0, 50], [0, 50, 60], [0, 60, 100]]);
  near(r[1].gain, 1.9953, 1e-3);
  eq(r[0].gain, 1);
  eq(r[2].gain, 1);
});

test("insertAt w środku i do pustej osi", () => {
  const x = seg(1, 0, 10);
  eq(strip(T.insertAt(base(), 50, x)), [[0, 0, 50], [1, 0, 10], [0, 50, 100]]);
  eq(strip(T.insertAt(base(), 100, x)), [[0, 0, 100], [1, 0, 10]]);
  eq(strip(T.insertAt(base(), 0, x)), [[1, 0, 10], [0, 0, 100]]);
  eq(strip(T.insertAt([], 0, x)), [[1, 0, 10]]);
});

test("flatten skleja segmenty z gain", () => {
  const ramp = Float32Array.from({ length: 100 }, (_, i) => i);
  const out = T.flatten([[ramp]], T.cutRange(base(), 20, 30), 1);
  eq(out.length, 1);
  eq(out[0].length, 90);
  eq(out[0][20], 30);
  const loud = T.flatten([[ramp]], [seg(0, 10, 12, 0.5)], 1);
  eq(Array.from(loud[0]), [5, 5.5]);
});

test("flatten pustej osi", () => {
  const out = T.flatten([[new Float32Array(10), new Float32Array(10)]], [], 2);
  eq(out.map((c) => c.length), [0, 0]);
});

test("peakAt na sinusie i pojedynczej próbce", () => {
  const x = Float32Array.from({ length: 8000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 100 * i) / 8000));
  const p = T.buildPeaks(x);
  const [lo, hi] = T.peakAt(p, 0, 8000);
  near(lo, -0.5, 0.01);
  near(hi, 0.5, 0.01);
  const [a, b] = T.peakAt(p, 20, 21);
  eq([a, b], [x[20], x[20]]);
  const [c, d] = T.peakAt(p, 1000, 1300);
  let mn = Infinity, mx = -Infinity;
  for (let i = 1000; i < 1300; i++) { mn = Math.min(mn, x[i]); mx = Math.max(mx, x[i]); }
  eq([c, d], [mn, mx]);
});

test("operacje nie zmieniają wejścia", () => {
  const segs = [seg(0, 0, 50), seg(1, 0, 50)];
  const before = JSON.stringify(segs);
  T.cutRange(segs, 10, 70);
  T.trimTo(segs, 10, 70);
  T.scaleRange(segs, 10, 70, 3);
  T.insertAt(segs, 25, seg(2, 0, 5));
  eq(JSON.stringify(segs), before);
});

test("locate znajduje segment i przesunięcie", () => {
  const segs = [seg(0, 0, 50), seg(1, 10, 30)];
  eq(T.locate(segs, 0), { index: 0, offset: 0 });
  eq(T.locate(segs, 55), { index: 1, offset: 5 });
  eq(T.locate(segs, 70), { index: 2, offset: 0 });
  ok(true);
});

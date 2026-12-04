// Kompozytor WebGL2: dopasowanie, LUT, przejścia (uruchamiać z -Gpu).
import { test, eq, near, ok } from "./runner.js";
import { createCompositor } from "../../src/video/gl.js";
import { lutData, colorFn } from "../../src/video/color.js";
import { DEFAULT_COLOR, TRANSITIONS } from "../../src/video/model.js";

function solid(w, h, css) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d");
  g.fillStyle = css;
  g.fillRect(0, 0, w, h);
  return c;
}

function comp(w, h) {
  const canvas = document.createElement("canvas");
  const C = createCompositor(canvas);
  C.resize(w, h);
  return C;
}

const layer = (src, fit = "fit", lutKey = null) => ({ src, w: src.width, h: src.height, fit, lutKey });
const nearPx = (got, exp, tol, msg) => exp.forEach((v, i) => near(got[i], v, tol, `${msg} kanał ${i} (${got})`));

const RED = solid(160, 90, "rgb(255,0,0)");
const BLUE = solid(160, 90, "rgb(0,0,255)");

test("fit 16:9 na kanwie 9:16 daje czarne pasy", () => {
  const C = comp(90, 160);
  C.draw({ a: layer(RED, "fit") });
  nearPx(C.readPixel(45, 5), [0, 0, 0, 255], 1, "pas");
  nearPx(C.readPixel(45, 80), [255, 0, 0, 255], 1, "środek");
});

test("fill wypełnia całą kanwę", () => {
  const C = comp(90, 160);
  C.draw({ a: layer(RED, "fill") });
  nearPx(C.readPixel(45, 5), [255, 0, 0], 1, "góra");
  nearPx(C.readPixel(1, 158), [255, 0, 0], 1, "dół");
});

test("blur: tło rozmyte zamiast pasów", () => {
  const C = comp(90, 160);
  C.draw({ a: layer(RED, "blur") });
  nearPx(C.readPixel(45, 5), [255, 0, 0], 2, "tło");
  nearPx(C.readPixel(45, 80), [255, 0, 0], 1, "obraz");
});

test("orientacja: góra źródła na górze kanwy", () => {
  const src = new OffscreenCanvas(64, 64);
  const g = src.getContext("2d");
  g.fillStyle = "#00ff00";
  g.fillRect(0, 0, 64, 32);
  g.fillStyle = "#0000ff";
  g.fillRect(0, 32, 64, 32);
  const C = comp(64, 64);
  C.draw({ a: layer(src, "fill") });
  nearPx(C.readPixel(32, 4), [0, 255, 0], 1, "góra");
  nearPx(C.readPixel(32, 60), [0, 0, 255], 1, "dół");
});

test("LUT tożsamość nie zmienia koloru", () => {
  const C = comp(32, 32);
  C.lut("id", lutData(DEFAULT_COLOR), 33);
  C.draw({ a: layer(solid(32, 32, "rgb(51,128,230)"), "fill", "id") });
  nearPx(C.readPixel(16, 16), [51, 128, 230], 1, "kolor");
});

test("LUT jasności zgodny z colorFn", () => {
  const col = { ...DEFAULT_COLOR, bright: 40 };
  const C = comp(32, 32);
  C.lut("b40", lutData(col), 33);
  C.draw({ a: layer(solid(32, 32, "rgb(51,128,230)"), "fill", "b40") });
  const exp = colorFn(col)(51 / 255, 128 / 255, 230 / 255).map((v) => Math.round(v * 255));
  nearPx(C.readPixel(16, 16), exp, 2, "kolor");
});

test("przejście fade w połowie", () => {
  const C = comp(64, 36);
  C.draw({ a: layer(RED, "fill"), b: layer(BLUE, "fill"), transition: { type: "fade", progress: 0.5 } });
  nearPx(C.readPixel(32, 18), [128, 0, 128], 3, "środek");
});

test("progress 0 i 1", () => {
  const C = comp(64, 36);
  for (const t of TRANSITIONS.filter((t) => t.id !== "none")) {
    C.draw({ a: layer(RED, "fill"), b: layer(BLUE, "fill"), transition: { type: t.id, progress: 0 } });
    nearPx(C.readPixel(32, 18), [255, 0, 0], 2, `${t.id} 0`);
    C.draw({ a: layer(RED, "fill"), b: layer(BLUE, "fill"), transition: { type: t.id, progress: 1 } });
    nearPx(C.readPixel(32, 18), [0, 0, 255], 2, `${t.id} 1`);
  }
});

test("przejścia geometryczne jak w xfade", () => {
  const C = comp(40, 24);
  const f = (type, progress) => C.draw({ a: layer(RED, "fill"), b: layer(BLUE, "fill"), transition: { type, progress } });
  // P = 1 - progress = 0.7 → wipeleft: z = floor(40·0.7) = 28, x > 28 → B.
  f("wipeleft", 0.3);
  nearPx(C.readPixel(28, 5), [255, 0, 0], 1, "wipeleft x=28");
  nearPx(C.readPixel(29, 5), [0, 0, 255], 1, "wipeleft x=29");
  f("wiperight", 0.3);
  nearPx(C.readPixel(12, 5), [0, 0, 255], 1, "wiperight x=12");
  nearPx(C.readPixel(13, 5), [255, 0, 0], 1, "wiperight x=13");
  f("slideleft", 0.3);
  nearPx(C.readPixel(27, 5), [255, 0, 0], 1, "slideleft x=27");
  nearPx(C.readPixel(28, 5), [0, 0, 255], 1, "slideleft x=28");
  // circleopen: środek P=0.5 → B, róg → A.
  f("circleopen", 0.5);
  nearPx(C.readPixel(20, 12), [0, 0, 255], 2, "circle środek");
  nearPx(C.readPixel(0, 0), [255, 0, 0], 3, "circle róg");
  // fadeblack w połowie: czerń poniżej zakresu TV → obcięte do zera w czerwieni.
  f("fadeblack", 0.5);
  const px = C.readPixel(20, 12);
  eq(px[0], 0, "fadeblack R");
  near(px[2], 75, 4, "fadeblack B");
});

test("edge do czerni", () => {
  const C = comp(32, 32);
  C.draw({ a: layer(RED, "fill"), edge: { color: [0, 0, 0], amount: 1 } });
  nearPx(C.readPixel(16, 16), [0, 0, 0], 1, "czerń");
  C.draw({ a: layer(RED, "fill"), edge: { color: [1, 1, 1], amount: 0.5 } });
  nearPx(C.readPixel(16, 16), [255, 128, 128], 2, "pół do bieli");
});

test("pusta klatka – czarne płótno", () => {
  const C = comp(16, 16);
  C.draw({ a: null });
  nearPx(C.readPixel(8, 8), [0, 0, 0, 255], 0, "czerń");
  ok(!C.lost);
});

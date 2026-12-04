// Korekcja kolorów wideo: funkcja koloru, tabela LUT i plik .cube.
import { test, eq, near, ok } from "./runner.js";
import * as C from "../../src/video/color.js";
import { DEFAULT_COLOR } from "../../src/video/model.js";
import { getFilter } from "../../src/photo/filters.js";

const col = (o) => ({ ...DEFAULT_COLOR, ...o });

/** Wzory przepisane z shadera zdjęć (renderer.js, adjust()) – niezależnie od color.js. */
function photoShader(rgb, { bright, contrast, gamma, sat }) {
  let c = rgb.map((v) => {
    if (bright > 0) return 1 - Math.pow(1 - v, 1 + bright);
    if (bright < 0) return Math.pow(v, 1 - bright);
    return v;
  });
  const k = contrast >= 0 ? 1 + contrast * 1.5 : 1 + contrast * 0.9;
  c = c.map((v) => Math.min(1, Math.max(0, (v - 0.5) * k + 0.5)));
  c = c.map((v) => Math.pow(v, 1 / gamma));
  const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return c.map((v) => Math.min(1, Math.max(0, l + (v - l) * (1 + sat))));
}

test("tożsamość", () => {
  ok(C.isIdentity(col({})));
  ok(C.isIdentity(col({ filter: "bw", filterStrength: 0 })), "filtr z siłą 0");
  ok(!C.isIdentity(col({ temp: 1 })));
  const f = C.colorFn(col({}));
  const out = f(0.2, 0.5, 0.9);
  [0.2, 0.5, 0.9].forEach((v, i) => near(out[i], v, 1e-12));
});

test("zgodność z shaderem zdjęć", () => {
  const f = C.colorFn(col({ bright: 30, contrast: -20, gamma: 140, sat: 25 }));
  for (const p of [[0.1, 0.2, 0.3], [0.5, 0.5, 0.5], [0.9, 0.4, 0.05]]) {
    const exp = photoShader(p, { bright: 0.3, contrast: -0.2, gamma: 1.4, sat: 0.25 });
    const got = f(...p);
    exp.forEach((v, i) => near(got[i], v, 1e-6, `kanał ${i} dla ${p}`));
  }
  const g = C.colorFn(col({ bright: -40, contrast: 50 }));
  const exp = photoShader([0.3, 0.6, 0.8], { bright: -0.4, contrast: 0.5, gamma: 1, sat: 0 });
  g(0.3, 0.6, 0.8).forEach((v, i) => near(v, exp[i], 1e-6));
});

test("filtr z siłą jak w zdjęciach", () => {
  const bw = getFilter("bw");
  const f = C.colorFn(col({ filter: "bw", filterStrength: 50 }));
  const [r, g, b] = [0.8, 0.2, 0.4];
  const fr = Math.min(1, Math.max(0, bw.m[0] * r + bw.m[1] * g + bw.m[2] * b + bw.o[0]));
  near(f(r, g, b)[0], r + (fr - r) * 0.5, 1e-9);
});

test("temperatura ociepla, odcień zieleni", () => {
  const [r, , b] = C.colorFn(col({ temp: 100 }))(0.5, 0.5, 0.5);
  ok(r > 0.5 && b < 0.5, `r=${r} b=${b}`);
  near(r, 0.575, 1e-9);
  const [r2, g2] = C.colorFn(col({ tint: -100 }))(0.5, 0.5, 0.5);
  ok(g2 > 0.5 && r2 < 0.5, `tint: r=${r2} g=${g2}`);
});

test("cube nagłówek i rozmiar", () => {
  const lines = C.cubeText(col({}), 2).trim().split("\n");
  eq(lines[0], "LUT_3D_SIZE 2");
  eq(lines.length, 9);
  eq(lines[1], "0.000000 0.000000 0.000000");
  eq(lines[2], "1.000000 0.000000 0.000000");
  eq(lines[3], "0.000000 1.000000 0.000000");
  eq(lines[8], "1.000000 1.000000 1.000000");
});

test("lutData kolejność r-najszybciej", () => {
  const d = C.lutData(col({}), 2);
  eq(d.length, 2 * 2 * 2 * 4);
  eq([...d.slice(4, 8)], [255, 0, 0, 255]);
  eq([...d.slice(8, 12)], [0, 255, 0, 255]);
  eq([...d.slice(16, 20)], [0, 0, 255, 255]);
  eq(C.lutData(col({}), 33).length, 33 * 33 * 33 * 4);
});

test("colorKey rozróżnia ustawienia", () => {
  eq(C.colorKey(col({})), C.colorKey({ ...DEFAULT_COLOR }));
  ok(C.colorKey(col({ sat: 1 })) !== C.colorKey(col({})));
});

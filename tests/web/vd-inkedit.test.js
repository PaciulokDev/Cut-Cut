// Geometria edycji obiektów (strzałki, kształty, tekst) – wspólna dla Zdjęć i Wideo.
import { test, eq, near, ok } from "./runner.js";
import * as IE from "../../src/photo/inkedit.js";

const I = [1, 0, 0, 1, 0, 0];
const rect = (sw, sh) => ({ t: "rect", c: "#ff0000", w: 4, m: [...I], sw, sh });

test("objBox prostokąta z ujemnym rozmiarem", () => {
  eq(IE.objBox({ t: "rect", sw: -10, sh: 20 }), { x0: -10, y0: 0, x1: 0, y1: 20 });
});

test("moveMark przesuwa linię", () => {
  const m0 = { t: "line", a: [0, 0], b: [10, 0] }, m = structuredClone(m0);
  IE.moveMark(m, m0, 5, 2);
  eq([m.a, m.b], [[5, 2], [15, 2]]);
});

test("moveMark przesuwa prostokąt", () => {
  const m0 = rect(10, 10), m = structuredClone(m0);
  IE.moveMark(m, m0, 3, 4);
  eq([m.m[4], m.m[5]], [3, 4]);
});

test("resizeMark róg se z Shift zachowuje proporcje", () => {
  const m0 = rect(100, 50), m = structuredClone(m0);
  IE.resizeMark(m, m0, "se", [300, 60], true, I, 1);
  eq([m.sw, m.sh], [300, 150]);
});

test("resizeMark róg se bez Shift", () => {
  const m0 = rect(100, 50), m = structuredClone(m0);
  IE.resizeMark(m, m0, "se", [300, 60], false, I, 1);
  eq([m.sw, m.sh], [300, 60]);
});

test("resizeMark przesuwa koniec strzałki", () => {
  const m0 = { t: "arrow", a: [0, 0], b: [10, 0], w: 4 }, m = structuredClone(m0);
  IE.resizeMark(m, m0, "b", [20, 5], false, I, 1);
  eq(m.b, [20, 5]);
  eq(m.a, [0, 0]);
});

test("rotateMark o 90° wokół środka", () => {
  const m0 = rect(100, 50), m = structuredClone(m0);
  IE.rotateMark(m, m0, 90, I);
  near(m.m[0], 0, 1e-6);
  near(m.m[1], 1, 1e-6);
  const c = IE.objCenter(m, I);
  near(c[0], 50, 1e-6);
  near(c[1], 25, 1e-6);
  near(IE.objAngle(m, I), 90, 1e-6);
});

test("snapEnd z Shift do 45°", () => {
  const p = IE.snapEnd([0, 0], [10, 9], true);
  near(p[0], p[1], 1e-9);
  eq(IE.snapEnd([0, 0], [10, 9], false), [10, 9]);
});

test("handleAt trafia uchwyt obrotu i narożnik", () => {
  const m = rect(100, 50);
  eq(IE.handleAt(m, [50, -26], I)?.id, "rot");
  eq(IE.handleAt(m, [101, 51], I)?.id, "se");
  eq(IE.handleAt(m, [50, 25], I), null);
});

test("objHandles w skali ekranu", () => {
  const hs = IE.objHandles(rect(100, 50), [2, 0, 0, 2, 10, 10]);
  const se = hs.find((h) => h.id === "se");
  eq([se.x, se.y], [210, 110]);
  eq(hs.length, 8);
});

test("isDegenerate", () => {
  ok(IE.isDegenerate({ t: "line", a: [0, 0], b: [0.5, 0] }, 2));
  ok(!IE.isDegenerate({ t: "line", a: [0, 0], b: [5, 0] }, 2));
  ok(IE.isDegenerate(rect(10, 1), 2));
  ok(!IE.isDegenerate({ t: "pen", pts: [0, 0] }, 2));
});

test("INK_KINDS i SWATCHES", () => {
  eq(IE.kindDef("arrow").label, "Strzałka");
  eq(IE.SWATCHES.length, 8);
  ok(IE.OBJ_TYPES.has("text") && !IE.OBJ_TYPES.has("pen"));
});

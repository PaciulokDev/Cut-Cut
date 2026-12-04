import { test, eq, near, ok } from "./runner.js";
import * as L from "../../src/audio/loudness.js";

const sine = (f, amp, secs, rate = 48000) =>
  Float32Array.from({ length: Math.round(secs * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / rate));

test("peak – największa wartość bezwzględna", () => {
  eq(L.peak([Float32Array.of(0.1, -0.7), Float32Array.of(0.5)]), Float32Array.of(0.7)[0]);
});

test("lufs sinusa 997 Hz 0 dBFS = −3,01 (BS.1770)", () => {
  near(L.lufs([sine(997, 1, 5)], 48000), -3.01, 0.1);
});

test("lufs ciszy i pustego nagrania = −Infinity", () => {
  eq(L.lufs([new Float32Array(48000)], 48000), -Infinity);
  eq(L.lufs([new Float32Array(0)], 48000), -Infinity);
});

test("lufs stereo sumuje kanały", () => {
  const s = sine(997, 1, 5);
  near(L.lufs([s, s], 48000), 0, 0.1);
});

test("normalizeDb peak – do −1 dBFS", () => {
  near(L.normalizeDb([sine(440, 0.25, 1)], 48000, "peak"), 11.04, 0.05);
});

test("normalizeDb lufs – do −16 LUFS", () => {
  near(L.normalizeDb([sine(997, 0.1, 5)], 48000, "lufs"), 7.01, 0.15);
});

test("normalizeDb lufs ograniczone szczytem −1 dBFS", () => {
  const x = sine(997, 0.1, 5);
  x[1000] = 0.9;
  const db = L.normalizeDb([x], 48000, "lufs");
  near(db, 20 * Math.log10(Math.pow(10, -1 / 20) / 0.9), 0.02);
});

test("normalizeDb ciszy i pustego → null", () => {
  eq(L.normalizeDb([new Float32Array(100)], 48000, "peak"), null);
  eq(L.normalizeDb([new Float32Array(0)], 48000, "lufs"), null);
  ok(true);
});

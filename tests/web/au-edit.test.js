// Edycja w obszarze Dźwięk: normalizacja, suwaki z historią, uchwyty przejść, głośność fragmentu.
import { test, eq, ok, near } from "./runner.js";
import { loadApp, waitFor, click, key, frames } from "./app-frame.js";

const $ = (win, s) => win.document.querySelector(s);
const ranges = (win) => [...win.document.querySelectorAll("#au-fx input[type=range]")];
const rowVal = (input) => input.closest(".srow").querySelector(".srow-val").textContent;

async function openOne(win, path = "C:\\mowa-4s.wav") {
  win.CutCut.activate("audio");
  win.__mock.open = [path];
  click(win, "#au-open");
  await waitFor(() => win.document.querySelector("#au-strip-items .strip-item") && $(win, "#au-busy").hidden, 8000, "otwarcie");
  await frames();
}

function slide(win, input, v) {
  input.value = v;
  input.dispatchEvent(new win.Event("input"));
  input.dispatchEvent(new win.Event("change"));
}

test("normalizacja szczytu ustawia suwak głośności", async () => {
  const win = await loadApp();
  await openOne(win);
  click(win, "#au-fx .pbtn.wide"); // Normalizuj
  await waitFor(() => $(win, "#au-busy").hidden && ranges(win)[0].value !== "0", 8000, "normalizacja");
  // Atrapa: szczyt ok. 0,51 → do −1 dBFS potrzeba ok. +4,8 dB (zaokrąglone do 0,5 przez krok suwaka).
  near(+ranges(win)[0].value, 4.8, 0.3);
  key(win, "z", { ctrlKey: true });
  await frames();
  eq(ranges(win)[0].value, "0");
});

test("suwak korektora: jeden krok historii, dwuklik przywraca 0", async () => {
  const win = await loadApp();
  await openOne(win);
  const bass = ranges(win)[1];
  slide(win, bass, 6);
  await frames();
  eq(rowVal(bass), "+6.0 dB");
  ok(!$(win, "#au-undo").disabled, "Cofnij aktywne");
  bass.closest(".srow").dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true }));
  await frames();
  eq(bass.value, "0");
  key(win, "z", { ctrlKey: true });
  await frames();
  eq(bass.value, "6");
  key(win, "z", { ctrlKey: true });
  await frames();
  eq(bass.value, "0");
  ok($(win, "#au-undo").disabled, "historia pusta");
});

test("przeciągnięcie uchwytu fade in zmienia suwak", async () => {
  const win = await loadApp();
  await openOne(win);
  const cv = $(win, "#au-wave");
  const r = cv.getBoundingClientRect();
  const pe = (type, x, y) =>
    cv.dispatchEvent(new win.PointerEvent(type, { clientX: r.left + x, clientY: r.top + y, button: 0, pointerId: 1, bubbles: true }));
  // Uchwyt fade in przy zerowym przejściu stoi w lewym górnym rogu fali (x = 0, y = linijka + 9).
  pe("pointerdown", 1, 24 + 9);
  pe("pointermove", r.width / 4, 40); // 1/4 z 4 s = 1 s
  pe("pointerup", r.width / 4, 40);
  await frames();
  const fadeIn = ranges(win)[4];
  near(+fadeIn.value, 1, 0.05);
  key(win, "z", { ctrlKey: true });
  await frames();
  eq(fadeIn.value, "0");
});

test("głośniej +3 dB na zaznaczeniu dzieli oś na fragmenty", async () => {
  const win = await loadApp();
  await openOne(win);
  const cv = $(win, "#au-wave");
  const r = cv.getBoundingClientRect();
  const pe = (type, x) =>
    cv.dispatchEvent(new win.PointerEvent(type, { clientX: r.left + x, clientY: r.top + 200, button: 0, pointerId: 1, bubbles: true }));
  pe("pointerdown", r.width * 0.25);
  pe("pointermove", r.width * 0.4);
  pe("pointermove", r.width * 0.5);
  pe("pointerup", r.width * 0.5);
  await frames();
  ok(/Zaznaczenie: 00:01\.0/.test($(win, "#au-sel").textContent), $(win, "#au-sel").textContent);
  const louder = [...win.document.querySelectorAll("#au-fx .pbtn")].find((b) => /Głośniej/.test(b.textContent));
  louder.click();
  await frames();
  eq(ranges(win)[0].value, "0", "suwak całości bez zmian");
  ok(!$(win, "#au-undo").disabled);
  // Bez zaznaczenia ten sam przycisk zmienia głośność całości.
  key(win, "Escape");
  await frames();
  louder.click();
  await frames();
  eq(ranges(win)[0].value, "3");
});

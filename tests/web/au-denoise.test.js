// Usuwanie szumu: odsłuch fragmentu, nauka z zaznaczenia, zastosowanie z cofaniem.
import { test, eq, ok, near } from "./runner.js";
import { loadApp, waitFor, click, key, frames } from "./app-frame.js";

const $ = (win, s) => win.document.querySelector(s);
const calls = (win, cmd) => win.__mock.calls.filter((c) => c.cmd === cmd);

async function openOne(win, path = "C:\\szum-10s.wav") {
  win.CutCut.activate("audio");
  win.__mock.open = [path];
  click(win, "#au-open");
  await waitFor(() => win.document.querySelector("#au-strip-items .strip-item") && $(win, "#au-busy").hidden, 8000, "otwarcie");
  await frames();
}

function dragSelect(win, f0, f1) {
  const cv = $(win, "#au-wave");
  const r = cv.getBoundingClientRect();
  const pe = (type, f) =>
    cv.dispatchEvent(new win.PointerEvent(type, { clientX: r.left + r.width * f, clientY: r.top + 200, button: 0, pointerId: 1, bubbles: true }));
  pe("pointerdown", f0);
  pe("pointermove", (f0 + f1) / 2);
  pe("pointermove", f1);
  pe("pointerup", f1);
}

test("odszumianie: sekcja i domyślna siła 12 dB", async () => {
  const win = await loadApp();
  await openOne(win);
  ok($(win, "#au-dn-strength"), "suwak siły");
  eq($(win, "#au-dn-strength").value, "12");
  ok($(win, "#au-dn-learn").disabled, "nauka z zaznaczenia nieaktywna bez zaznaczenia");
  ok($(win, "#au-dn-before").disabled && $(win, "#au-dn-after").disabled, "przed/po nieaktywne przed odsłuchem");
});

test("odsłuch: ok. 8 s wokół kursora, automatyczny poziom szumu", async () => {
  const win = await loadApp();
  await openOne(win);
  click(win, "#au-dn-preview");
  await waitFor(() => calls(win, "audio_denoise").length === 1 && $(win, "#au-busy").hidden, 5000, "odsłuch");
  const c = calls(win, "audio_denoise")[0];
  eq(c.headers["x-strength"], "12");
  ok(!("x-noise-start" in c.headers), "bez nauki z zaznaczenia");
  eq(c.args.byteLength, 8 * 48000 * 4, "8 s mono f32");
  ok(!$(win, "#au-dn-after").disabled && $(win, "#au-dn-after").classList.contains("active"), "słychać wersję po");
});

test("nauka z zaznaczenia: zaznaczenie idzie przed fragmentem odsłuchu", async () => {
  const win = await loadApp();
  await openOne(win);
  dragSelect(win, 0.8, 0.9); // 8–9 s
  await frames();
  ok(!$(win, "#au-dn-learn").disabled, "nauka aktywna przy zaznaczeniu");
  $(win, "#au-dn-learn").click();
  click(win, "#au-dn-preview");
  await waitFor(() => calls(win, "audio_denoise").length === 1 && $(win, "#au-busy").hidden, 5000, "odsłuch");
  const c = calls(win, "audio_denoise")[0];
  eq(c.headers["x-noise-start"], "0");
  near(+c.headers["x-noise-end"], 1, 0.01);
  // 1 s zaznaczenia + okno odsłuchu (8 s) – fragment przed kursorem przy zaznaczeniu 8–9 s.
  near(c.args.byteLength / 4 / 48000, 9, 0.01);
});

test("zastosuj: całe nagranie przez filtr, Ctrl+Z cofa", async () => {
  const win = await loadApp();
  await openOne(win, "C:\\szum stereo-3s.wav");
  click(win, "#au-dn-apply");
  await waitFor(() => calls(win, "audio_denoise").length === 1 && $(win, "#au-busy").hidden, 5000, "zastosowanie");
  const c = calls(win, "audio_denoise")[0];
  eq(c.headers["x-channels"], "2");
  eq(c.args.byteLength, 3 * 48000 * 2 * 4);
  await frames();
  eq($(win, "#au-total").textContent, "00:03.000");
  ok(win.document.querySelector("#au-strip-items .au-strip-dirty"), "zmiana zapisana w historii");
  key(win, "z", { ctrlKey: true });
  await frames();
  ok(!win.document.querySelector("#au-strip-items .au-strip-dirty"), "cofnięte");
});

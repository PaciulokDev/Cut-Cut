// Cała aplikacja ładuje się bez błędów modułów (Zdjęcia i Wideo budują swoje panele).
import { test, eq, ok } from "./runner.js";

async function loadApp() {
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:1280px;height:800px;border:0";
  const errors = [];
  frame.src = "/src/index.html";
  document.body.appendChild(frame);
  frame.contentWindow.addEventListener("error", (e) => errors.push(e.message));
  await new Promise((r) => frame.addEventListener("load", r, { once: true }));
  frame.contentWindow.addEventListener("error", (e) => errors.push(e.message));
  await new Promise((r) => setTimeout(r, 300));
  return { win: frame.contentWindow, doc: frame.contentDocument, errors };
}

test("Zdjęcia: panel rysowania zbudowany z inkedit", async () => {
  const { doc, errors } = await loadApp();
  eq(errors, []);
  const kinds = doc.querySelectorAll('.ph-pane[data-pane="draw"] .ink-kinds button');
  eq(kinds.length, 8);
  ok(doc.querySelector('.ph-pane[data-pane="draw"]').textContent.includes("Strzałka"), "brak etykiety Strzałka");
});

// Wczytuje całą aplikację (src/index.html) do ramki z atrapą Tauri – do testów interfejsu.

export async function waitFor(fn, timeout = 8000, what = "warunek") {
  const t0 = performance.now();
  for (;;) {
    let v;
    try { v = fn(); } catch { v = null; }
    if (v) return v;
    if (performance.now() - t0 > timeout) throw new Error(`Przekroczono czas oczekiwania: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

/** Zwraca okno aplikacji (contentWindow) gotowe do użycia. lang – język interfejsu (testy sprawdzają polskie napisy). */
export async function loadApp({ width = "1400px", height = "860px", lang = "pl" } = {}) {
  document.querySelectorAll("iframe.app").forEach((f) => f.remove());
  localStorage.setItem("cutcut.lang", lang);
  const html = await (await fetch("/src/index.html", { cache: "no-store" })).text();
  const inject = '<base href="/src/"><script src="/tests/web/au-mock-tauri.js"></script>';
  const frame = document.createElement("iframe");
  frame.className = "app";
  frame.style.cssText = `width:${width};height:${height};border:0;position:fixed;left:0;top:0`;
  document.body.append(frame);
  const loaded = new Promise((r) => (frame.onload = r));
  frame.srcdoc = html.replace("<head>", "<head>" + inject);
  await loaded;
  const win = frame.contentWindow;
  await waitFor(() => win.CutCut?.audio, 8000, "CutCut.audio");
  return win;
}

/** Klika element (selektor) w aplikacji. */
export function click(win, sel) {
  const b = win.document.querySelector(sel);
  if (!b) throw new Error(`Brak elementu ${sel}`);
  b.click();
}

/** Naciska klawisz w aplikacji. */
export function key(win, k, opts = {}) {
  win.document.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true, ...opts }));
  win.document.dispatchEvent(new win.KeyboardEvent("keyup", { key: k, bubbles: true, ...opts }));
}

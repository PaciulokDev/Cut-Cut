// Atrapa window.__TAURI__ dla testów interfejsu i ładowanie całej aplikacji z tą atrapą.
//
// loadApp(handlers) wczytuje /src/index.html do ramki srcdoc (to samo pochodzenie, więc
// moduły i localStorage działają), a przed skryptami aplikacji wstawia atrapę.
// handlers: { nazwa_komendy: (args) => wynik | Promise | throw }.

export class MockChannel {
  constructor() {
    this.onmessage = null;
  }
  send(v) {
    this.onmessage?.(v);
  }
}

/** Buduje obiekt __TAURI__; `calls` zbiera wywołania [{ cmd, args }]. */
export function installMockTauri(win, handlers = {}) {
  const calls = [];
  const dropListeners = [];
  const tauri = {
    core: {
      Channel: MockChannel,
      async invoke(cmd, args = {}) {
        calls.push({ cmd, args });
        const h = handlers[cmd];
        if (!h) throw `mock: brak komendy ${cmd}`;
        return h(args);
      },
      convertFileSrc: (p) => (/^[a-z]:[\\/]/i.test(p) ? "/__missing__/" + encodeURIComponent(p) : "/tests/web/" + p),
    },
    dialog: {
      open: async () => handlers.__open?.() ?? null,
      save: async (o) => handlers.__save?.(o) ?? null,
      ask: async () => handlers.__ask?.() ?? true,
      message: async () => {},
    },
    path: {
      desktopDir: async () => "C:\\Users\\Test\\Desktop",
      appLocalDataDir: async () => "C:\\Users\\Test\\AppData\\Local\\app.cutcut.editor",
    },
    webview: { getCurrentWebview: () => ({ onDragDropEvent: (fn) => dropListeners.push(fn) }) },
  };
  win.__TAURI__ = tauri;
  return { calls, drop: (payload) => dropListeners.forEach((fn) => fn({ payload })) };
}

/** Opis pliku jak z `media_probe`. */
export function mediaInfo(path, { duration = 4, w = 1280, h = 720, fps = 30, audio = true, video = true } = {}) {
  return {
    path, duration, container: "mov,mp4,m4a,3gp,3g2,mj2",
    video: video ? { w, h, fps, codec: "h264", pix_fmt: "yuv420p", rotation: 0 } : null,
    audio: audio ? { codec: "aac", channels: 2, rate: 48000 } : null,
  };
}

/** Domyślne komendy: każdy plik to film 4 s 1280×720 (pliki .mp3/.wav – sam dźwięk). */
export function defaultHandlers() {
  return {
    ffmpeg_status: () => "ffmpeg version 9.1",
    media_probe: ({ path }) => mediaInfo(path, { video: !/\.(mp3|wav|m4a|flac|ogg|opus)$/i.test(path) }),
    media_thumbs: () => ["vd-fixtures/red.jpg"],
    media_proxy: ({ path }) => path,
    media_waveform: ({ points }) => new Array(points).fill(0.5),
    video_encoders: () => [],
  };
}

/** Ładuje aplikację z atrapą; `ws` – obszar aktywowany po starcie. */
export async function loadApp(handlers = defaultHandlers(), { ws = "video", width = 1280, height = 800, lang = "pl" } = {}) {
  localStorage.setItem("cutcut.lang", lang);
  const html = await (await fetch("/src/index.html")).text();
  const frame = document.createElement("iframe");
  frame.style.cssText = `width:${width}px;height:${height}px;border:0`;
  const errors = [];
  let mock;
  window.__vdInstall = (w) => {
    mock = installMockTauri(w, handlers);
    w.addEventListener("error", (e) => errors.push(e.message));
    w.addEventListener("unhandledrejection", (e) => {
      const msg = String(e.reason?.message ?? e.reason);
      if (!msg.startsWith("mock: brak komendy")) errors.push(msg);
    });
  };
  frame.srcdoc = html.replace("<head>", '<head><base href="/src/"><script>parent.__vdInstall(window)</script>');
  document.body.appendChild(frame);
  await new Promise((r) => frame.addEventListener("load", r, { once: true }));
  const win = frame.contentWindow;
  const video = await win.eval("import('/src/video/video.js')");
  await video.ready;
  if (ws) win.CutCut.activate(ws);
  return { win, doc: frame.contentDocument, errors, calls: mock.calls, drop: mock.drop, video, frame };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

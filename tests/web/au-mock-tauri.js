// Atrapa window.__TAURI__ dla testów obszaru Dźwięk (ładowana przed skryptami aplikacji).
// Stan i wywołania: window.__mock = { calls: [], open: [...ścieżki], save: "ścieżka", ask: true }.
(function () {
  const mock = (window.__mock = { calls: [], open: null, save: null, ask: true, asked: [], closeRequested: null });

  /** Syntetyczne „nagranie mowy”: wybuchy tonu z przerwami + lekki szum. */
  function speech(path) {
    const rate = /44k/.test(path) ? 44100 : 48000;
    const ch = /stereo/.test(path) ? 2 : 1;
    const secs = Number(path.match(/-(\d+(?:\.\d+)?)s\b/)?.[1] ?? 6);
    const n = Math.round(rate * secs);
    const out = new Float32Array(8 / 4 + n * ch);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, rate, true);
    dv.setUint32(4, ch, true);
    let seed = 7;
    for (let i = 0; i < n; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = ((seed >>> 8) / 16777216 - 0.5) * 0.02;
      const t = i / rate;
      const word = Math.sin(Math.PI * ((t * 1.7) % 1)) ** 2 * (Math.floor(t * 1.7) % 3 === 2 ? 0 : 1);
      const v = word * 0.5 * Math.sin(2 * Math.PI * (180 + 60 * Math.sin(t * 9)) * t) + noise;
      for (let c = 0; c < ch; c++) out[2 + i * ch + c] = v * (c ? 0.8 : 1);
    }
    return out.buffer;
  }

  const handlers = {
    audio_load({ path }) {
      if (/fail|\.png$/.test(path)) throw "Plik nie zawiera dźwięku (lub jest uszkodzony)";
      return speech(path);
    },
    ffmpeg_status: () => "ffmpeg version 9.1-essentials_build-www.gyan.dev",
    audio_save: () => null,
    audio_temp_path: ({ name }) => `C:\\Temp\\cutcut\\${name}`,
    audio_denoise(body) {
      // Atrapa: zwraca próbki ściszone o połowę (żeby dało się odróżnić wynik).
      const f = new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
      for (let i = 0; i < f.length; i++) f[i] *= 0.5;
      return f.buffer;
    },
  };

  window.__TAURI__ = {
    core: {
      async invoke(cmd, args, options) {
        mock.calls.push({ cmd, args, headers: options?.headers ?? null });
        const h = handlers[cmd];
        if (!h) throw `Brak atrapy dla ${cmd}`;
        await new Promise((r) => setTimeout(r, 5));
        return h(args, options);
      },
      Channel: class { constructor() { this.onmessage = null; } },
    },
    dialog: {
      open: async () => mock.open,
      save: async () => mock.save,
      ask: async (message) => (mock.asked.push(message), mock.ask),
    },
    window: {
      getCurrentWindow: () => ({
        minimize: async () => {},
        toggleMaximize: async () => {},
        close: async () => {},
        isMaximized: async () => false,
        onResized: async () => () => {},
        onCloseRequested: async (cb) => ((mock.closeRequested = cb), () => {}),
      }),
    },
    webview: { getCurrentWebview: () => ({ onDragDropEvent: (cb) => (mock.drop = cb) }) },
  };
})();

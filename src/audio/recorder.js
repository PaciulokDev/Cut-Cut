// Nagrywanie z mikrofonu: surowe PCM (bez kompresji i bez „poprawiania” głosu przez system).

/** Lista wejść audio. Nazwy są dostępne dopiero po udzieleniu zgody na mikrofon. */
import { tr } from "../i18n.js";

export async function listInputs() {
  const all = await navigator.mediaDevices?.enumerateDevices?.() ?? [];
  return all
    .filter((d) => d.kind === "audioinput")
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || tr`Mikrofon ${i + 1}` }));
}

/** Czytelny komunikat dla błędu getUserMedia. */
export function micError(err) {
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return tr("Brak dostępu do mikrofonu. Zezwól aplikacjom na używanie mikrofonu w Ustawieniach Windows (Prywatność → Mikrofon).");
    case "NotFoundError":
    case "OverconstrainedError":
      return tr("Nie znaleziono mikrofonu. Podłącz mikrofon i spróbuj ponownie.");
    case "NotReadableError":
      return tr("Mikrofon jest zajęty przez inny program albo niedostępny.");
    default:
      return tr`Nie udało się uruchomić mikrofonu: ${err?.message ?? err}`;
  }
}

export class Recorder {
  constructor() {
    this.state = "idle"; // "idle" | "recording" | "paused"
    this.rate = 0;
    this.chunks = [];
    this.frames = 0;
    this.onchunk = () => {}; // (blok Float32Array) – tylko bloki zapisane do nagrania
    this.onlevel = () => {}; // (szczyt 0..1) – także w pauzie, do miernika
  }

  async start(deviceId = "") {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw Object.assign(new Error(tr("Ten system nie udostępnia mikrofonu.")), { name: "NotFoundError" });
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    try {
      this.ctx = new AudioContext({ latencyHint: "interactive" });
      await this.ctx.audioWorklet.addModule(new URL("./recorder-worklet.js", import.meta.url));
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.node = new AudioWorkletNode(this.ctx, "cutcut-recorder", {
        numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit",
      });
      // Węzeł musi być podłączony do wyjścia, żeby był przetwarzany – przez wyciszone wzmocnienie.
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      src.connect(this.node).connect(mute).connect(this.ctx.destination);
      this.node.port.onmessage = (e) => this.block(e.data);
      await this.ctx.resume();
    } catch (err) {
      this.cleanup();
      throw err;
    }
    this.rate = this.ctx.sampleRate;
    this.state = "recording";
  }

  block(data) {
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const v = data[i] < 0 ? -data[i] : data[i];
      if (v > peak) peak = v;
    }
    this.onlevel(peak);
    if (this.state !== "recording") return;
    this.chunks.push(data);
    this.frames += data.length;
    this.onchunk(data, peak);
  }

  get seconds() {
    return this.rate ? this.frames / this.rate : 0;
  }

  pause() {
    if (this.state === "recording") this.state = "paused";
  }

  resume() {
    if (this.state === "paused") this.state = "recording";
  }

  /** Kończy nagrywanie → { rate, data: Float32Array }. */
  stop() {
    const data = new Float32Array(this.frames);
    let pos = 0;
    for (const c of this.chunks) {
      data.set(c, pos);
      pos += c.length;
    }
    const rate = this.rate;
    this.cleanup();
    return { rate, data };
  }

  cancel() {
    this.cleanup();
  }

  cleanup() {
    this.state = "idle";
    this.chunks = [];
    this.frames = 0;
    if (this.node) this.node.port.onmessage = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.stream = this.ctx = this.node = null;
  }
}

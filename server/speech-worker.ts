import { parentPort, workerData } from "node:worker_threads";

// Kokoro runs here, on its own thread: making speech keeps a processor busy for seconds, and on the server's
// own thread every chat and phone request would wait for it.

type Job = { id: number; text: string; voice: string; speed: number };
type Tts = { generate(text: string, o: { voice: string; speed: number }): Promise<{ audio: Float32Array; sampling_rate: number }> };

let model: Promise<Tts> | null = null;
function load(): Promise<Tts> {
  model ??= (async () => {
    const { env } = await import("@huggingface/transformers");
    env.cacheDir = workerData.cacheDir;
    const { KokoroTTS } = await import("kokoro-js");
    return (await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8", device: "cpu" })) as unknown as Tts;
  })();
  model.catch(() => { model = null; });   // try again next time, say once the Mac is online
  return model;
}

/** 16-bit mono WAV: half the size of the model's own 32-bit output, and every phone plays it. */
function wav(samples: Float32Array, rate: number): ArrayBuffer {
  const out = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(out);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  text(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return out;
}

// One at a time, in the order asked: two at once would only make both slower.
let queue: Promise<void> = Promise.resolve();

parentPort!.on("message", (job: Job | { warm: true }) => {
  if ("warm" in job) { load().catch(() => {}); return; }
  queue = queue.then(async () => {
    try {
      const audio = await (await load()).generate(job.text, { voice: job.voice, speed: job.speed });
      const bytes = wav(audio.audio, audio.sampling_rate);
      parentPort!.postMessage({ id: job.id, bytes }, [bytes]);
    } catch (e) {
      parentPort!.postMessage({ id: job.id, error: e instanceof Error ? e.message : String(e) });
    }
  });
});

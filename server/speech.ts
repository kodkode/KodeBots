import path from "node:path";
import { Worker } from "node:worker_threads";
import { DATA_DIR } from "./db.ts";

// Natural voices for voice chat: Kokoro, a small open text-to-speech model (Apache 2.0) that runs on this Mac.
// Nothing is sent anywhere to make the speech. The model (about 100 MB) is fetched from Hugging Face the first
// time it is needed and kept in data/models. Kokoro speaks English only, so the
// phone reads other languages with its own voices. The model runs on a thread of its own (speech-worker.ts).

export const VOICES = ["af_heart", "af_bella", "af_nicole", "af_sarah", "am_michael", "am_fenrir", "bf_emma", "bm_george"] as const;
export type Voice = (typeof VOICES)[number];
/** Longest text one request may ask for. The phone sends a sentence or two at a time, so speech starts quickly. */
export const MAX_SPEECH_CHARS = 600;

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (b: Buffer) => void; reject: (e: Error) => void }>();

function thread(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./speech-worker.ts", import.meta.url), { workerData: { cacheDir: path.join(DATA_DIR, "models") } });
  w.on("message", (m: { id: number; bytes?: ArrayBuffer; error?: string }) => {
    const p = waiting.get(m.id);
    if (!p) return;
    waiting.delete(m.id);
    if (m.bytes) p.resolve(Buffer.from(m.bytes)); else p.reject(new Error(m.error ?? "no speech"));
  });
  const fail = (e: unknown) => {
    console.error("The speech thread stopped:", e);
    for (const p of waiting.values()) p.reject(new Error("the speech thread stopped"));
    waiting.clear();
    worker = null;   // the next request starts a new one
  };
  w.on("error", fail);
  w.on("exit", (code) => { if (worker === w) fail(`exit ${code}`); });
  w.unref();   // never keeps the app from quitting
  worker = w;
  return w;
}

/** Start loading the model, so the first answer in voice chat is not kept waiting for it. */
export function warmSpeech() { thread().postMessage({ warm: true }); }

/** The text spoken, as a 16-bit WAV file. The thread does one at a time, in the order asked. */
export function speak(text: string, voice: Voice, speed = 1): Promise<Buffer> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    thread().postMessage({ id, text, voice, speed });
  });
}

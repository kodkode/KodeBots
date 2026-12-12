import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn, type ChildProcess } from "node:child_process";
import { DATA_DIR } from "./db.ts";

// Voice chat's Hebrew and English hearing, and its Hebrew voice, made on this Mac by voice.py (see there). It runs as
// a long-lived Python process started with uv, because the Hebrew pronunciation step (Phonikud) exists only in
// Python. The models are about 3.5 GB, fetched once into data/models/hf. While they are not ready, or without uv,
// the apps hear you and speak Hebrew the way they did before, so voice chat always works.

const SCRIPT = new URL("./voice.py", import.meta.url).pathname;
const HF_HOME = path.join(DATA_DIR, "models", "hf");
/** Written once every model has been fetched and loaded. From then on the helper never goes online. */
const READY = path.join(DATA_DIR, "models", "voice-ready");
/** The models take about 5 GB of memory, so the helper stops when voice chat has not been used for a while. Starting
 *  it again takes about 20 seconds, which a call then begins with, so it is kept for an hour. */
const IDLE_MS = 60 * 60_000;
/** Longest wait for one answer. The very first load fetches 3.5 GB, so it is waited for separately. */
const ANSWER_MS = 60_000;

type Answer = { id: number; error?: string; [k: string]: unknown };
let helper: ChildProcess | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (a: Answer) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }>();
let idle: NodeJS.Timeout | null = null;
let preparing: Promise<void> | null = null;
let failed = "";
/** The helper whose models are loaded, once they are. */
let loaded: ChildProcess | null = null;

/** uv, wherever it was installed. The server starts at login with a short PATH, so the usual places are tried. */
function uv(): string | null {
  const home = os.homedir();
  const found = [process.env.UV, "/opt/homebrew/bin/uv", "/usr/local/bin/uv", path.join(home, ".local/bin/uv"), path.join(home, ".cargo/bin/uv")]
    .find((p) => p && fs.existsSync(p));
  return found ?? null;
}

export type VoiceState = "ready" | "preparing" | "unavailable";
/** "ready": the apps may send speech here and ask for Hebrew. Otherwise they use their own way this time. */
export function voiceState(): VoiceState {
  if (!uv()) return "unavailable";
  if (fs.existsSync(READY)) return "ready";
  return preparing ? "preparing" : "unavailable";
}
/** True while the helper is running with its models loaded: what is said now is written down without a wait. The
 *  apps show "Getting ready" until then, so nobody talks to models that are still loading. */
export const voiceLoaded = () => helper !== null && loaded === helper;
export const voiceProblem = () => (uv() ? failed : "uv is not installed on this Mac (https://docs.astral.sh/uv/).");

function start(): ChildProcess {
  if (helper) return helper;
  const command = uv();
  if (!command) throw new Error("uv is not installed on this Mac");
  const env: NodeJS.ProcessEnv = { ...process.env, HF_HOME, HF_HUB_DISABLE_TELEMETRY: "1", PYTHONUNBUFFERED: "1" };
  if (fs.existsSync(READY)) env.HF_HUB_OFFLINE = "1";
  const child = spawn(command, ["run", "--quiet", "--script", SCRIPT], { env, stdio: ["pipe", "pipe", "pipe"] });
  readline.createInterface({ input: child.stdout! }).on("line", (line) => {
    let answer: Answer;
    try { answer = JSON.parse(line); } catch { return; }
    const p = waiting.get(answer.id);
    if (!p) return;
    waiting.delete(answer.id);
    clearTimeout(p.timer);
    if (answer.error) p.reject(new Error(answer.error)); else p.resolve(answer);
  });
  // Its own messages (downloads, warnings) go to the server's log, a line at a time and never more than a little.
  let logged = 0;
  readline.createInterface({ input: child.stderr! }).on("line", (line) => {
    if (logged++ < 200 && line.trim() && !line.includes("it/s]")) console.error("[voice]", line.slice(0, 300));
  });
  const gone = (why: string) => {
    if (helper !== child) return;
    helper = null;
    for (const p of waiting.values()) { clearTimeout(p.timer); p.reject(new Error(why)); }
    waiting.clear();
  };
  child.on("exit", (code) => gone(`the voice helper stopped (${code})`));
  child.on("error", (e) => gone(e.message));
  child.unref();
  (child.stdout as unknown as { unref?: () => void }).unref?.();
  (child.stderr as unknown as { unref?: () => void }).unref?.();
  (child.stdin as unknown as { unref?: () => void }).unref?.();
  helper = child;
  return child;
}

function ask(request: Record<string, unknown>, limit: number | null = ANSWER_MS): Promise<Answer> {
  const child = start();
  if (idle) clearTimeout(idle);
  idle = setTimeout(stopVoice, IDLE_MS);
  idle.unref();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = limit ? setTimeout(() => { waiting.delete(id); reject(new Error("the voice helper took too long")); }, limit) : undefined;
    timer?.unref();
    waiting.set(id, { resolve, reject, timer });
    child.stdin!.write(JSON.stringify({ id, ...request }) + "\n");
  });
}

/** Stops the helper and frees its memory. The next request starts it again. */
export function stopVoice() {
  const child = helper;
  if (!child) return;
  helper = null;
  child.kill();
}

/** Starts the helper and loads the models, fetching them the first time. Safe to call often. */
export function prepareVoice(): Promise<void> {
  if (!uv()) return Promise.resolve();
  preparing ??= ask({ op: "load" }, fs.existsSync(READY) ? ANSWER_MS * 2 : null)
    .then(() => { loaded = helper; fs.mkdirSync(path.dirname(READY), { recursive: true }); fs.writeFileSync(READY, new Date().toISOString()); failed = ""; })
    .catch((e: Error) => { failed = e.message; console.error("The voice models could not be loaded:", e.message); })
    .finally(() => { preparing = null; });
  return preparing;
}

/** What was said in a WAV recording: the words, and the language they were in ("he", "en", ...). */
/** `hint` is the language of the last thing said in the call, for words too short to tell by their sound. */
export async function transcribe(wav: Buffer, hint: string, only = ""): Promise<{ text: string; language: string }> {
  const a = await ask({ op: "transcribe", wav: wav.toString("base64"), hint, only });
  return { text: String(a.text ?? ""), language: String(a.language ?? "") };
}

/** Hebrew text spoken, as a 16-bit WAV file. */
export async function speakHebrew(text: string, speed = 1): Promise<Buffer> {
  const a = await ask({ op: "speak", text, speed });
  return Buffer.from(String(a.wav ?? ""), "base64");
}

/** True when the text is mostly Hebrew letters, so it should be read by the Hebrew voice. */
export function isHebrew(text: string): boolean {
  const hebrew = (text.match(/[֐-׿]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return hebrew > 0 && hebrew >= latin;
}

/** True for a RIFF/WAVE file, the only kind of recording the apps send. */
export const isWav = (b: Buffer) => b.length > 44 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WAVE";

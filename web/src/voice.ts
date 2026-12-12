// Voice chat's hearing and voices through this Mac's own models (server/voice.ts): the microphone is recorded here,
// one thing said at a time, and the Mac turns it into text; answers come back as audio from the Mac's voices.

let shared: AudioContext | null = null;
/** The sound player for voice chat. Made, or woken, in the click that opens voice chat: a web view lets a page play
 *  sound only from a click, and the answers arrive long after it. */
export function voiceAudio(): AudioContext {
  const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
  shared ??= new Ctx();
  if (shared.state === "suspended") void shared.resume();
  return shared;
}

const RATE = 16000;
/** A pause this long (seconds) ends what you are saying; shorter than SHORTEST is a cough, not speech. */
const PAUSE = 1.3, SHORTEST = 0.2, LONGEST = 25;
/** The room's background is measured once, in the first moment of a call, and followed from then on. */
const MEASURING = 0.4;
/** This much sound from just before speech was noticed is kept, so the first word is never cut. */
const LEAD = 0.5;
/** The room is measured in pieces this long (samples): 20 ms. */
const FRAME = 320;
/** No room is taken to be louder than this. A louder measurement means somebody was already talking. */
const LOUDEST_ROOM = 0.02;

/** Tells speech from quiet by loudness, measured against the room's own background noise, and hands over each thing
 *  said once you pause. Fed 16 kHz samples a piece at a time. The same rules run on the iPhone (SpeechRecorder.swift).
 *
 *  The room is measured only when it is not known yet, and what is heard meanwhile is kept, so you can start talking
 *  the moment listening starts. Speech has gaps between its sounds and a fan has none, so the room is taken from the
 *  quietest tenth of that moment, not its average: a voice that is already talking does not pass for the room. */
export class SpeechDetector {
  private active = false;
  private before: number[] = [];
  private kept: number[] = [];
  private speaking = false;
  private loudRun = 0;
  private voiced = 0;
  private quiet = 0;
  private noise = 0.004;
  private known = false;
  private measured = 0;
  private frames: number[] = [];
  private waiting: ArrayLike<number>[] = [];

  private onSaid: (samples: Float32Array) => void;
  constructor(onSaid: (samples: Float32Array) => void) { this.onSaid = onSaid; }

  /** Starts waiting for the next thing said. While not listening, what is heard is ignored. */
  listen(on: boolean) {
    this.active = on;
    this.before = []; this.kept = []; this.speaking = false; this.loudRun = 0; this.voiced = 0; this.quiet = 0;
    this.measured = 0; this.frames = []; this.waiting = [];
  }

  /** The room is measured afresh in the next turn: for when what was "said" turned out to be no words at all, which
   *  is what a new noise in the room looks like. */
  forgetRoom() { this.known = false; this.noise = 0.004; }

  /** One piece of what the microphone heard, at 16 kHz. */
  feed(chunk: ArrayLike<number>) {
    if (!this.active || !chunk.length) return;
    let sum = 0;
    for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
    const level = Math.sqrt(sum / chunk.length);
    const keepBefore = () => {
      for (let i = 0; i < chunk.length; i++) this.before.push(chunk[i]);
      if (this.before.length > RATE * LEAD) this.before.splice(0, this.before.length - RATE * LEAD);
    };
    if (!this.known) {
      for (let at = 0; at < chunk.length; at += FRAME) {
        const end = Math.min(chunk.length, at + FRAME);
        let s = 0;
        for (let i = at; i < end; i++) s += chunk[i] * chunk[i];
        this.frames.push(Math.sqrt(s / (end - at)));
      }
      this.waiting.push(chunk);
      this.measured += chunk.length;
      if (this.measured < MEASURING * RATE) return;
      this.frames.sort((a, b) => a - b);
      this.noise = Math.min(LOUDEST_ROOM, Math.max(0.004, this.frames[Math.floor(this.frames.length / 10)]));
      this.known = true;
      // Now that the room is known, what was heard meanwhile is gone through as if it had just arrived.
      const heard = this.waiting;
      this.waiting = [];
      for (const piece of heard) this.feed(piece);
      return;
    }
    const loud = level > Math.max(0.012, this.noise * 2.2);
    if (!this.speaking) {
      // The background follows the room while nobody speaks: quickly down, slowly up, so a steady fan becomes
      // background within a few seconds while a voice still stands out.
      this.noise = level < this.noise ? this.noise * 0.7 + level * 0.3 : this.noise + (level - this.noise) * 0.02;
      keepBefore();
      this.loudRun = loud ? this.loudRun + chunk.length : 0;
      if (this.loudRun < RATE * 0.15) return;
      this.speaking = true; this.kept = [...this.before]; this.voiced = this.loudRun; this.quiet = 0;
      return;
    }
    for (let i = 0; i < chunk.length; i++) this.kept.push(chunk[i]);
    if (loud) { this.voiced += chunk.length; this.quiet = 0; } else this.quiet += chunk.length;
    const paused = this.quiet >= PAUSE * RATE;
    if (paused && this.voiced < SHORTEST * RATE) { this.speaking = false; this.kept = []; this.before = []; this.loudRun = 0; return; }
    if (!paused && this.kept.length < LONGEST * RATE) return;
    // Sound that never paused is a noise that started, not a sentence: the room is measured again.
    if (!paused) this.forgetRoom();
    const said = Float32Array.from(this.kept);
    this.listen(false);
    this.onSaid(said);
  }
}

/** Listens to the microphone and hands over each thing said, as 16 kHz samples, once you pause. */
export class MicListener {
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private detector: SpeechDetector;

  constructor(onSaid: (samples: Float32Array) => void) { this.detector = new SpeechDetector(onSaid); }

  async open() {
    const ctx = voiceAudio();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.source = ctx.createMediaStreamSource(this.stream);
    this.node = ctx.createScriptProcessor(4096, 1, 1);
    this.node.onaudioprocess = (e) => this.take(e.inputBuffer.getChannelData(0), ctx.sampleRate);
    this.source.connect(this.node);
    this.node.connect(ctx.destination);   // the node only runs while connected; it outputs silence
  }

  /** Starts waiting for the next thing said. While not listening, what the microphone hears is ignored. */
  listen(on: boolean) { this.detector.listen(on); }
  /** See SpeechDetector.forgetRoom. */
  forgetRoom() { this.detector.forgetRoom(); }

  close() {
    this.detector.listen(false);
    this.node?.disconnect(); this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node = null; this.source = null; this.stream = null;
  }

  private take(input: Float32Array, rate: number) {
    // Down to 16 kHz, the rate Whisper listens at.
    const step = rate / RATE, chunk: number[] = [];
    for (let at = 0; at < input.length - 1; at += step) {
      const i = Math.floor(at), f = at - i;
      chunk.push(input[i] * (1 - f) + input[i + 1] * f);
    }
    this.detector.feed(chunk);
  }
}

/** The samples as a 16-bit mono WAV file. */
export function wav(samples: Float32Array): Blob {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); out.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, RATE, true); out.setUint32(28, RATE * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  text(36, "data"); out.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Blob([out.buffer], { type: "audio/wav" });
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** What was said, written down by the Mac. Null if the Mac could not, after a second try: one request that did not
 *  get through is not a reason to stop using the Mac's hearing for the rest of the call. */
/** `hint` is the language of the last thing said in the call ("he" or "en"), for words too short to tell by sound. */
export async function transcribe(samples: Float32Array, hint: string): Promise<{ text: string; language: string } | null> {
  const body = wav(samples);
  const only = voicePrefs().language;
  for (let tries = 0; tries < 2; tries++) {
    try {
      const res = await fetch(`/api/speech/transcribe?hint=${hint}${only ? `&only=${only}` : ""}`, { method: "POST", headers: { "content-type": "audio/wav" }, body });
      if (res.ok) {
        const a = await res.json();
        return { text: String(a.text ?? ""), language: String(a.language ?? "") };
      }
    } catch { /* tried again below */ }
    if (tries === 0) await sleep(500);
  }
  return null;
}
/** How voice chat sounds and listens on this device: the English voice, how fast replies are read, and the
 *  language you speak ("" lets the Mac tell Hebrew from English by itself). */
export const VOICES: [string, string][] = [["af_heart", "Heart"], ["af_bella", "Bella"], ["af_nicole", "Nicole"], ["af_sarah", "Sarah"], ["am_michael", "Michael"], ["am_fenrir", "Fenrir"], ["bf_emma", "Emma (British)"], ["bm_george", "George (British)"]];
export type VoicePrefs = { voice: string; speed: number; language: "" | "he" | "en" };
export function voicePrefs(): VoicePrefs {
  let p: Partial<VoicePrefs> = {};
  try { p = JSON.parse(localStorage.getItem("botclaw.voice") ?? "{}"); } catch { /* defaults */ }
  return {
    voice: VOICES.some(([id]) => id === p.voice) ? p.voice! : "af_heart",
    speed: typeof p.speed === "number" && p.speed >= 0.7 && p.speed <= 1.5 ? p.speed : 1,
    language: p.language === "he" || p.language === "en" ? p.language : "",
  };
}
export function saveVoicePrefs(p: VoicePrefs) { try { localStorage.setItem("botclaw.voice", JSON.stringify(p)); } catch { /* not kept */ } }

/** "he" for text mostly in Hebrew letters, otherwise "en". */
export const languageOf = (text: string) => ((text.match(/[\u0590-\u05FF]/g) ?? []).length >= (text.match(/[A-Za-z]/g) ?? []).length && /[\u0590-\u05FF]/.test(text) ? "he" : "en");

/** A reply as it should be spoken: no code, no Markdown signs, link text without its address. */
export const plain = (md: string) => md.replace(/```[^]*?```/g, " (code omitted) ").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim();

/** A reply cut into pieces to fetch one at a time: the first sentence alone, so speech starts soon, then sentences
 *  gathered up to a few hundred characters. */
export function parts(text: string): string[] {
  // A sentence ends where its full stop is followed by a space: "3.5" and "x.y" are not two sentences.
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/).flatMap((s) => {
    const out: string[] = [];
    let rest = s.trim();
    while (rest.length > 400) { const cut = rest.lastIndexOf(" ", 400) > 0 ? rest.lastIndexOf(" ", 400) : 400; out.push(rest.slice(0, cut)); rest = rest.slice(cut).trim(); }
    if (rest) out.push(rest);
    return out;
  });
  const out: string[] = [];
  for (const s of sentences) {
    const last = out[out.length - 1];
    if (last !== undefined && (out.length > 1 || last.length < 60) && last.length + s.length < 300) out[out.length - 1] = last + " " + s;
    else out.push(s);
  }
  return out.length ? out : [text];
}

/** Turns a Bot's reply into pieces to speak while it is still being written, so the first sentence is heard as soon
 *  as it exists instead of after the whole reply. It is told the text of the message being written each time it
 *  grows, and each finished message, in whatever order they are noticed, and never gives the same words twice.
 *  The same rules run on the iPhone (ReplyReader in Voice.swift). */
export class ReplyReader {
  private raw = "";             // the message being written, as far as it has been seen
  private taken = 0;            // how much of it has been given out
  private done: string[] = [];  // messages given out in full from their writing, whose finished form is still to come
  private left = 1500;          // the most that is read aloud of one turn

  /** A new turn starts. */
  reset() { this.raw = ""; this.taken = 0; this.done = []; this.left = 1500; }

  /** The message being written, so far; "" when none is. Returns the pieces that are now ready to be spoken. */
  writing(text: string): string[] {
    const out: string[] = [];
    // It is not a longer form of what was seen: that message is finished, and this is the next one, or nothing.
    if (this.raw && !text.startsWith(this.raw)) { out.push(...this.pieces(this.raw.slice(this.taken))); this.done.push(this.raw); this.raw = ""; this.taken = 0; }
    if (!text) return out;
    this.raw = text;
    const end = ReplyReader.sentencesEnd(text, this.taken);
    if (end > this.taken) { out.push(...this.pieces(text.slice(this.taken, end))); this.taken = end; }
    return out;
  }

  /** A finished message. Returns what of it has not been given out yet. */
  finished(text: string): string[] {
    const same = (a: string, b: string) => a.trim() === b.trim();
    const at = this.done.findIndex((d) => same(d, text));
    if (at >= 0) { this.done.splice(at, 1); return []; }
    if (this.raw && text.startsWith(this.raw)) {   // noticed before the end of its writing was
      const rest = text.slice(this.taken);
      this.raw = ""; this.taken = 0;
      return this.pieces(rest);
    }
    return this.pieces(text);
  }

  /** Where the last whole sentence after `from` ends in a text that may still grow; `from` if there is none yet. A
   *  sentence ends at its full stop only once something follows it ("3." may become "3.5"), and never inside code. */
  static sentencesEnd(text: string, from: number): number {
    let end = from;
    const ends = /[.!?…]+["'”’)\]*_]*\s+|\n+/g;
    ends.lastIndex = from;
    for (let m = ends.exec(text); m; m = ends.exec(text)) end = m.index + m[0].length;
    const fences = text.slice(0, end).split("```").length - 1;
    if (fences % 2) end = Math.max(from, text.lastIndexOf("```", end - 1));
    return end;
  }

  private pieces(text: string): string[] {
    const out: string[] = [];
    for (const piece of parts(plain(text))) {
      if (!/[\p{L}\p{N}]/u.test(piece) || this.left <= 0) continue;
      out.push(piece.slice(0, this.left));
      this.left -= piece.length;
    }
    return out;
  }
}

/** One piece of speech from the Mac's voices (Hebrew or English, chosen by the Mac). Null if the Mac could not make
 *  it, after a second try. */
async function fetchSpeech(text: string): Promise<AudioBuffer | null> {
  const ctx = voiceAudio();
  for (let tries = 0; tries < 2; tries++) {
    try {
      const res = await fetch("/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, voice: voicePrefs().voice, speed: voicePrefs().speed }) });
      if (res.ok) return await ctx.decodeAudioData(await res.arrayBuffer());
    } catch { /* tried again below */ }
    if (tries === 0) await sleep(400);
  }
  return null;
}

/** Speaks pieces in the order they are added, in the Mac's voices; each is fetched as soon as it is added, so the
 *  next is ready when one ends. A piece the Mac cannot make is read by `fallback` (the browser's own voice). */
export class Speaker {
  private queue: { text: string; audio: Promise<AudioBuffer | null> }[] = [];
  private working = false;
  private stopped = false;
  private failures = 0;
  private fallback: (text: string) => Promise<void>;
  private onIdle: () => void;

  /** `onIdle` is called each time everything added so far has been spoken. */
  constructor(fallback: (text: string) => Promise<void>, onIdle: () => void) { this.fallback = fallback; this.onIdle = onIdle; }

  /** True while something is being spoken or waiting to be. */
  get busy() { return this.working; }

  add(text: string) {
    if (this.stopped) return;
    // After two pieces in a row the Mac could not make, it is not asked again in this call.
    this.queue.push({ text, audio: this.failures < 2 ? fetchSpeech(text) : Promise.resolve(null) });
    if (!this.working) { this.working = true; void this.run(); }
  }

  private async run() {
    while (this.queue.length && !this.stopped) {
      const next = this.queue.shift()!;
      const audio = await next.audio;
      if (this.stopped) break;
      if (audio) { this.failures = 0; await play(audio); } else { this.failures++; await this.fallback(next.text); }
    }
    this.working = false;
    if (!this.stopped) this.onIdle();
  }

  /** Stops speaking for good (hanging up). */
  stop() { this.stopped = true; this.queue = []; stopSpeaking(); }
}

function play(audio: AudioBuffer): Promise<void> {
  return new Promise<void>((done) => {
    const source = voiceAudio().createBufferSource();
    source.buffer = audio;
    source.connect(voiceAudio().destination);
    source.onended = () => { if (current === source) current = null; done(); };
    current = source;
    source.start();
  });
}
let current: AudioBufferSourceNode | null = null;
/** Stops whatever the Mac's voice is saying. */
export function stopSpeaking() { try { current?.stop(); } catch { /* already stopped */ } current = null; }

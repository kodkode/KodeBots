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
const PAUSE = 1.3, SHORTEST = 0.35, LONGEST = 25;

/** Listens to the microphone and hands over each thing said, as 16 kHz samples, once you pause. Speech is told apart
 *  from quiet by loudness, measured against the room's own background noise. */
export class MicListener {
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private active = false;
  private before: number[] = [];
  private kept: number[] = [];
  private speaking = false;
  private loudRun = 0;
  private voiced = 0;
  private quiet = 0;
  private noise = 0.004;

  private onSaid: (samples: Float32Array) => void;
  constructor(onSaid: (samples: Float32Array) => void) { this.onSaid = onSaid; }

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
  listen(on: boolean) {
    this.active = on;
    this.before = []; this.kept = []; this.speaking = false; this.loudRun = 0; this.voiced = 0; this.quiet = 0;
  }

  close() {
    this.active = false;
    this.node?.disconnect(); this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node = null; this.source = null; this.stream = null;
  }

  private take(input: Float32Array, rate: number) {
    if (!this.active) return;
    // Down to 16 kHz, the rate Whisper listens at.
    const step = rate / RATE, chunk: number[] = [];
    for (let at = 0; at < input.length - 1; at += step) {
      const i = Math.floor(at), f = at - i;
      chunk.push(input[i] * (1 - f) + input[i + 1] * f);
    }
    if (!chunk.length) return;
    const level = Math.sqrt(chunk.reduce((s, x) => s + x * x, 0) / chunk.length);
    const loud = level > Math.max(0.012, this.noise * 3);
    if (!this.speaking) {
      if (!loud) this.noise = this.noise * 0.95 + level * 0.05;
      this.before.push(...chunk);
      if (this.before.length > RATE * 0.3) this.before.splice(0, this.before.length - RATE * 0.3);
      this.loudRun = loud ? this.loudRun + chunk.length : 0;
      if (this.loudRun < RATE * 0.15) return;
      this.speaking = true; this.kept = [...this.before]; this.voiced = this.loudRun; this.quiet = 0;
      return;
    }
    this.kept.push(...chunk);
    if (loud) { this.voiced += chunk.length; this.quiet = 0; } else this.quiet += chunk.length;
    const paused = this.quiet >= PAUSE * RATE;
    if (paused && this.voiced < SHORTEST * RATE) { this.listen(true); return; }
    if (!paused && this.kept.length < LONGEST * RATE) return;
    const said = Float32Array.from(this.kept);
    this.listen(false);
    this.onSaid(said);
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

/** What was said, written down by the Mac. Null if the Mac could not. */
export async function transcribe(samples: Float32Array): Promise<string | null> {
  try {
    const res = await fetch("/api/speech/transcribe", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav(samples) });
    if (!res.ok) return null;
    return String((await res.json()).text ?? "");
  } catch { return null; }
}

/** A reply cut into pieces to fetch one at a time: the first sentence alone, so speech starts soon, then sentences
 *  gathered up to a few hundred characters. */
export function parts(text: string): string[] {
  const sentences = (text.match(/[^.!?…\n]+[.!?…]*\s*/g) ?? [text]).flatMap((s) => {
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

/** Speaks the text in the Mac's voices (Hebrew or English, chosen by the Mac), fetching the next piece while one
 *  plays. Returns how many pieces were spoken, so the caller can read the rest another way. */
export async function speakOnMac(pieces: string[], stopped: () => boolean): Promise<number> {
  const ctx = voiceAudio();
  const fetchPiece = async (t: string): Promise<AudioBuffer | null> => {
    try {
      const res = await fetch("/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: t }) });
      if (!res.ok) return null;
      return await ctx.decodeAudioData(await res.arrayBuffer());
    } catch { return null; }
  };
  let next: Promise<AudioBuffer | null> | null = fetchPiece(pieces[0]);
  for (let i = 0; i < pieces.length; i++) {
    const audio = await next;
    if (stopped() || !audio) return i;
    next = i + 1 < pieces.length ? fetchPiece(pieces[i + 1]) : null;
    await new Promise<void>((done) => {
      const source = ctx.createBufferSource();
      source.buffer = audio;
      source.connect(ctx.destination);
      source.onended = () => done();
      current = source;
      source.start();
    });
    current = null;
    if (stopped()) return i + 1;
  }
  return pieces.length;
}
let current: AudioBufferSourceNode | null = null;
/** Stops whatever the Mac's voice is saying. */
export function stopSpeaking() { try { current?.stop(); } catch { /* already stopped */ } current = null; }

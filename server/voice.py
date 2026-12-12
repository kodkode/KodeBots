# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = [
#   "mlx-whisper",
#   "numpy",
#   "soundfile",
#   "huggingface_hub",
#   "phonikud",
#   "phonikud-onnx",
#   "kokoro-onnx",
# ]
# ///
"""Voice chat's Hebrew and English models, run on this Mac. Started by voice.ts with `uv run --script`.

Hearing: Whisper large-v3-turbo tells which language was spoken. Hebrew is written down by ivrit.ai's Hebrew
Whisper (large-v3-turbo), anything else by the standard model: ivrit.ai's model turns English into Hebrew.
Speaking Hebrew: Phonikud adds the vowels and stress Hebrew writing leaves out, then Kokoro-Hebrew speaks.
(English speech is made by kokoro-js inside the server, see speech.ts.)

Both run on Apple's chips through MLX and ONNX Runtime. The models are fetched from Hugging Face the first time and
kept in HF_HOME. Nothing is sent anywhere to hear or speak.

Talks over stdin/stdout, one JSON object per line. Requests: {"id", "op": "load" | "transcribe" | "speak", ...}.
Answers: {"id", ...} or {"id", "error"}. One request at a time, in the order asked.
"""
import base64
import io
import json
import os
import sys
import traceback

import numpy as np
import soundfile as sf

STOCK = "mlx-community/whisper-large-v3-turbo"
HEBREW = "mlx-community/ivrit-ai-whisper-large-v3-turbo-mlx"
PHONIKUD = ("Phonikud/phonikud-onnx", "phonikud-1.0.int8.onnx")
KOKORO = "thewh1teagle/kokoro-hebrew-nc"
RATE = 16000

# What Whisper models are known to write when they hear only breath or room noise.
INVENTED = {"תודה", "תודה רבה", "תודה שצפיתם", "תודה רבה שצפיתם", "שלום", "you", "thank you", "thanks for watching",
            "thank you for watching", "bye", ".", "..."}

models = {}


def load():
    if models:
        return
    import mlx.core as mx
    from huggingface_hub import hf_hub_download, snapshot_download
    from mlx_whisper.load_models import load_model
    from phonikud_onnx import Phonikud
    from kokoro_onnx import Kokoro

    models["stock"] = load_model(snapshot_download(STOCK), dtype=mx.float16)
    models["hebrew"] = load_model(snapshot_download(HEBREW), dtype=mx.float16)
    models["phonikud"] = Phonikud(hf_hub_download(*PHONIKUD))
    models["kokoro"] = Kokoro(hf_hub_download(KOKORO, "kokoro.onnx"), hf_hub_download(KOKORO, "voices-hebrew.bin"),
                              vocab_config=hf_hub_download(KOKORO, "config.json"))
    # The first pass through each model is slow while MLX prepares it: do it now, not in the first turn.
    transcribe_samples(np.zeros(RATE, dtype=np.float32))


def read_audio(data: bytes) -> np.ndarray:
    samples, rate = sf.read(io.BytesIO(data), dtype="float32")
    if samples.ndim > 1:
        samples = samples.mean(axis=1)
    if rate != RATE and len(samples):
        at = np.arange(0, len(samples), rate / RATE)
        samples = np.interp(at, np.arange(len(samples)), samples).astype(np.float32)
    return samples


def transcribe_samples(samples: np.ndarray, hint: str = "", only: str = ""):
    import mlx.core as mx
    from mlx_whisper.audio import N_FRAMES, N_SAMPLES, log_mel_spectrogram, pad_or_trim
    from mlx_whisper.decoding import DecodingOptions, decode, detect_language

    stock = models["stock"]
    # One window of Whisper is 30 seconds; the apps cut what you say well before that.
    mel = log_mel_spectrogram(mx.array(samples[: N_SAMPLES]), n_mels=stock.dims.n_mels, padding=N_SAMPLES)
    mel = pad_or_trim(mel[:N_FRAMES], N_FRAMES, axis=-2).astype(mx.float16)
    _, probs = detect_language(stock, mel[None])
    p = probs[0]
    # Voice chat is in Hebrew or English: a short or unclear clip is not to be read as a third language. A word as short
    # as "כן" or "לא" cannot be told apart by sound ("לא" sounds Spanish), so when unsure the language of the last
    # thing said in the call (the hint) decides.
    he, en = p.get("he", 0), p.get("en", 0)
    if only in ("he", "en"):  # the person chose the language of this call in voice settings
        language = only
    elif max(he, en) < 0.8 and hint in ("he", "en"):
        language = hint
    else:
        language = "he" if he >= en else "en"
    model = models["hebrew"] if language == "he" else stock
    result = decode(model, mel, DecodingOptions(language=language, task="transcribe", without_timestamps=True,
                                                fp16=True, temperature=0.0))
    text = result.text.strip()
    if result.no_speech_prob > 0.6 and result.avg_logprob < -1.0:
        text = ""
    # A word or two Whisper likes to invent counts only when it was heard with confidence: "שלום" said is kept.
    if text.lower().strip(" .!?,") in INVENTED and result.avg_logprob < -0.6:
        text = ""
    if not any(c.isalnum() for c in text):  # only punctuation: nothing was said
        text = ""
    return {"text": text, "language": language, "confidence": round(result.avg_logprob, 3)}


def speak(text: str, speed: float = 1.0) -> bytes:
    from phonikud import phonemize

    phonemes = phonemize(models["phonikud"].add_diacritics(text))
    audio, rate = models["kokoro"].create(phonemes, voice="he_shaul", speed=min(1.5, max(0.7, speed)), is_phonemes=True)
    out = io.BytesIO()
    sf.write(out, audio, rate, format="WAV", subtype="PCM_16")
    return out.getvalue()


def handle(request: dict) -> dict:
    op = request.get("op")
    load()
    if op == "load":
        return {"ok": True}
    if op == "transcribe":
        return transcribe_samples(read_audio(base64.b64decode(request["wav"])), request.get("hint", ""), request.get("only", ""))
    if op == "speak":
        return {"wav": base64.b64encode(speak(request["text"], float(request.get("speed", 1.0)))).decode()}
    raise ValueError(f"unknown request {op!r}")


def main():
    out = sys.stdout
    # Libraries print progress to stdout now and then; only answers may go there.
    sys.stdout = sys.stderr
    for line in sys.stdin:
        if not line.strip():
            continue
        request = json.loads(line)
        try:
            answer = handle(request)
        except Exception as e:  # noqa: BLE001 - every failure goes back as an answer
            traceback.print_exc()
            answer = {"error": str(e) or type(e).__name__}
        answer["id"] = request.get("id")
        out.write(json.dumps(answer, ensure_ascii=False) + "\n")
        out.flush()


if __name__ == "__main__":
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    main()

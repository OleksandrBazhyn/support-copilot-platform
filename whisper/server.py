"""POST /transcribe with the audio file as the body -> {"text", "duration"}.

One request at a time (the CPU cannot do more). Neither audio nor text is
logged or written to disk.
"""

import gc
import io
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

from faster_whisper import WhisperModel, download_model

MODEL = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
THREADS = int(os.environ.get("WHISPER_THREADS", "2"))
IDLE_SECONDS = int(os.environ.get("WHISPER_IDLE_SECONDS", "300"))
# FR-7: terms the model would otherwise misspell
PROMPT = os.environ.get(
    "WHISPER_PROMPT", "М.Е.Док, КЕП, ДПС, ПН, РК, AnyDesk, ЄДРПОУ, СОТА"
)
MAX_BYTES = 50 * 1024 * 1024

model = None


def transcribe(audio: bytes) -> dict:
    global model
    if model is None:
        model = WhisperModel(MODEL, device="cpu", compute_type="int8", cpu_threads=THREADS)
    segments, info = model.transcribe(
        # hotwords reach every 30 s window; initial_prompt only the first
        io.BytesIO(audio), language="uk", vad_filter=True, hotwords=PROMPT
    )
    text = " ".join(segment.text.strip() for segment in segments)
    return {"text": text, "duration": info.duration}


class Handler(BaseHTTPRequestHandler):
    # a stalled client must not block the only worker thread
    timeout = 60

    def reply(self, status: int, body: dict) -> None:
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        self.reply(200 if self.path == "/health" else 404, {})

    def do_POST(self) -> None:
        if self.path != "/transcribe":
            return self.reply(404, {})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if not 0 < length <= MAX_BYTES:
            return self.reply(413 if length > 0 else 400, {"error": "bad length"})
        try:
            self.reply(200, transcribe(self.rfile.read(length)))
        except Exception as error:
            print(f"transcription failed: {type(error).__name__}")
            self.reply(500, {"error": type(error).__name__})


class Server(HTTPServer):
    timeout = IDLE_SECONDS

    def handle_timeout(self) -> None:
        global model
        if model is not None:
            model = None
            gc.collect()
            print("model unloaded")


if __name__ == "__main__":
    download_model(MODEL)  # at start, so the first call does not wait for it
    print(f"ready: {MODEL}, threads {THREADS}")
    server = Server(("0.0.0.0", 8000), Handler)
    while True:
        server.handle_request()

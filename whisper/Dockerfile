FROM docker.io/library/python:3.12-slim
WORKDIR /app
# av is pinned: faster-whisper 1.2.1 does not work with the newest releases
RUN pip install --no-cache-dir --only-binary=av faster-whisper==1.2.1 'av>=11,<15' requests
COPY server.py ./
RUN useradd --create-home app && mkdir /models && chown app /models
USER app
ENV HF_HOME=/models HF_HUB_DISABLE_TELEMETRY=1 PYTHONUNBUFFERED=1
CMD ["python", "server.py"]

FROM python:3.10-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
RUN python -c "from app.vendor_assets import ensure_vendor; ensure_vendor()"
# Optional first-party mirror for the isolated wrist lab; /watch does not use it.
RUN python -c "import pathlib, urllib.request; p = pathlib.Path('/srv/app/static/vendor/mediapipe/magic_touch.tflite'); data = urllib.request.urlopen('https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite', timeout=30).read(); assert len(data) == 6227884; p.write_bytes(data)" \
    || echo "Wrist lab model mirror unavailable; lab will use the upstream model."

ENV PORT=8000
EXPOSE 8000
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]

FROM python:3.11-slim

# ffmpeg for merging + libass for the caption burn, Noto Color Emoji so emoji in
# captions render, and the Arabic fonts used by the burned caption.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fonts-noto-core fonts-noto-color-emoji fonts-noto-naskh-arabic \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .
ENV PORT=8000 \
    WORK_ROOT=/tmp/dl-jobs \
    MAX_ACTIVE_JOBS=1
EXPOSE 8000
CMD ["sh", "-c", "uvicorn app:app --host 0.0.0.0 --port ${PORT}"]

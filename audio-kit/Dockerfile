FROM python:3.11-slim
WORKDIR /opt/audio-kit
RUN pip install --no-cache-dir fastapi==0.165.0 uvicorn==0.54.0 httpx==0.28.1 python-multipart==0.0.34 mcp==1.30.0 aiohttp==3.14.5 \
    && useradd --uid 10001 --create-home wrapper
COPY --chown=wrapper:wrapper api ./api
COPY --chown=wrapper:wrapper mcp ./mcp
USER wrapper
ENV AUDIO_HOST=0.0.0.0 AUDIO_PORT=8800 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
EXPOSE 8800
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8800/healthz', timeout=3)"
CMD ["python", "api/server.py"]

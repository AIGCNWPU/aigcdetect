# /// script
# requires-python = ">=3.11"
# dependencies = ["fastapi>=0.115,<1", "uvicorn>=0.30,<1", "httpx>=0.27,<1", "python-multipart>=0.0.20,<1", "mcp>=1.28,<2", "aiohttp>=3.12,<4"]
# ///
"""One process / port for Public API and Streamable HTTP MCP."""
# Synthetic package avoids collision between our mcp/ folder and the installed mcp SDK.
if not __package__:
    import sys, types
    from pathlib import Path
    package = types.ModuleType('audio_kit')
    package.__path__ = [str(Path(__file__).resolve().parents[1])]
    sys.modules['audio_kit'] = package
    __package__ = 'audio_kit.api'

import asyncio
from contextlib import asynccontextmanager
import json
import logging
import os
from pathlib import Path
import httpx
from fastapi import FastAPI, Request
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException
from starlette.formparsers import MultiPartException
from starlette.routing import Mount
from .schema import PublicResponse
from .security import Boundary, Gate, DetectionError, failure
from .upstream import download, infer, validate_file
from ..mcp.remote import create_mcp

DEFAULT_MAX_BYTES = 80 * 1024 * 1024


def create_app(*, upstream=None, concurrency=None, max_waiting=None, wait_seconds=None,
               timeout_seconds=None, max_bytes=DEFAULT_MAX_BYTES, transport=None,
               keys=None, per_minute=None, downloader=None, transfer_concurrency=None, download_timeout=None):
    upstream = (upstream or os.getenv('AUDIO_UPSTREAM_URL', 'http://127.0.0.1:8000')).rstrip('/')
    concurrency = int(concurrency if concurrency is not None else os.getenv('AUDIO_CONCURRENCY', '1'))
    max_waiting = int(max_waiting if max_waiting is not None else os.getenv('AUDIO_MAX_WAITING', '4'))
    wait_seconds = float(wait_seconds if wait_seconds is not None else os.getenv('AUDIO_WAIT_SECONDS', '120'))
    timeout = float(timeout_seconds if timeout_seconds is not None else os.getenv('AUDIO_TIMEOUT_SECONDS', '600'))
    keys = keys if keys is not None else [k.strip() for k in os.getenv('API_KEYS', '').split(',') if k.strip()]
    per_minute = int(per_minute if per_minute is not None else os.getenv('AUDIO_REQUESTS_PER_MINUTE', '60'))
    transfers = int(transfer_concurrency if transfer_concurrency is not None else os.getenv('AUDIO_TRANSFER_CONCURRENCY', '4'))
    download_timeout = float(download_timeout if download_timeout is not None else os.getenv('AUDIO_DOWNLOAD_TIMEOUT_SECONDS', '60'))
    if transfers < 1 or download_timeout <= 0:
        raise ValueError('Invalid transfer configuration')
    if concurrency < 1 or max_waiting < 0 or per_minute < 0 or min(wait_seconds, timeout, max_bytes) <= 0:
        raise ValueError('Invalid concurrency, size or timeout configuration')
    gate = Gate(concurrency, max_waiting, wait_seconds, transfers)
    async def fetch(url, limit):
        if downloader is not None:
            return await downloader(url, limit)
        return await download(url, limit, timeout_seconds=download_timeout)

    async def run_inference(name, raw):
        try:
            async with gate.inference():
                return await infer(app.state.client, upstream, name, raw, timeout)
        finally:
            raw = None

    async def detect_url(url):
        raw = None
        async with gate.enter():
            try:
                async with gate.transfer():
                    name, raw = await fetch(url, max_bytes)
                    validate_file(name, raw, max_bytes)
                return await run_inference(name, raw)
            finally:
                raw = None

    def env_list(name, default):
        return [value.strip() for value in os.getenv(name, default).split(',') if value.strip()]

    hosts = env_list('MCP_ALLOWED_HOSTS', '127.0.0.1:*,localhost:*,test')
    mcp = create_mcp(detect_url,
        hosts,
        env_list('MCP_ALLOWED_ORIGINS', 'http://localhost:*,http://127.0.0.1:*'))
    mcp_app = mcp.streamable_http_app()

    @asynccontextmanager
    async def lifespan(app):
        logging.getLogger('audio-kit.config').info(json.dumps({
            'MCP_ALLOWED_HOSTS': hosts, 'AUDIO_CONCURRENCY': concurrency,
            'AUDIO_TRANSFER_CONCURRENCY': transfers, 'AUDIO_DOWNLOAD_TIMEOUT_SECONDS': download_timeout,
            'authenticationEnabled': bool(keys)}))
        async with httpx.AsyncClient(timeout=timeout, transport=transport, trust_env=False, follow_redirects=False) as client:
            app.state.client = client
            async with mcp.session_manager.run():
                yield

    app = FastAPI(title='Veritas Audio Public API', version='1.0', lifespan=lifespan)
    app.state.mcp = mcp
    app.add_middleware(Boundary, keys=keys, per_minute=per_minute)

    @app.exception_handler(DetectionError)
    async def handle_error(request, exc):
        return failure(exc)

    @app.get('/health', include_in_schema=False)
    @app.get('/healthz')
    async def health():
        return {'status': 'ok', 'scope': 'adapter_only'}

    @app.get('/readyz')
    async def ready():
        try:
            response = await app.state.client.get(upstream + '/api/v1/health', timeout=3)
            payload = response.json()
            data = payload.get('data', payload)
            if response.is_success and data.get('modelLoaded') is True:
                return {'status': 'ready'}
        except (httpx.HTTPError, ValueError, AttributeError):
            pass
        return failure(DetectionError(503, 'NOT_READY', '上游模型尚未就绪。'))

    @app.post('/api/v1/audio/forgery', include_in_schema=False)
    @app.post('/v1/audio/detect', response_model=PublicResponse, response_model_exclude_none=True, openapi_extra={'requestBody': {'required': True, 'content': {
        'application/json': {'schema': {'type': 'object', 'required': ['audio_url'], 'additionalProperties': False,
            'properties': {'audio_url': {'type': 'string', 'maxLength': 8192}}}},
        'multipart/form-data': {'schema': {'type': 'object', 'required': ['file'],
            'properties': {'file': {'type': 'string', 'format': 'binary'}}}}}}})
    async def detect(request: Request):
        raw = None
        async with gate.enter():
            try:
                async with gate.transfer():
                    content_type = request.headers.get('content-type', '').lower()
                    if content_type.startswith('application/json'):
                        raw_json = bytearray()
                        try:
                            async with asyncio.timeout(60):
                                async for chunk in request.stream():
                                    raw_json.extend(chunk)
                                    if len(raw_json) > 16384:
                                        raise DetectionError(413, 'BODY_TOO_LARGE', 'JSON 请求过大。')
                        except TimeoutError:
                            raise DetectionError(408, 'UPLOAD_TIMEOUT', '上传超时。') from None
                        try:
                            body = json.loads(raw_json)
                            if not isinstance(body, dict) or set(body) != {'audio_url'} or not isinstance(body['audio_url'], str) or not 0 < len(body['audio_url']) <= 8192:
                                raise ValueError()
                        except (ValueError, KeyError):
                            raise DetectionError(400, 'INVALID_INPUT', 'JSON 必须仅包含字符串 audio_url。') from None
                        name, raw = await fetch(body['audio_url'], max_bytes)
                    elif content_type.startswith('multipart/form-data'):
                        seen = 0
                        original_receive = request._receive
                        async def limited_receive():
                            nonlocal seen
                            message = await original_receive()
                            seen += len(message.get('body', b''))
                            if seen > max_bytes + 1024 * 1024:
                                raise MultiPartException('AUDIO_TOO_LARGE')
                            return message
                        request._receive = limited_receive
                        try:
                            async with asyncio.timeout(60):
                                async with request.form(max_files=1, max_fields=0) as form:
                                    file = form.get('file')
                                    if not isinstance(file, UploadFile):
                                        raise DetectionError(400, 'FILE_REQUIRED', '缺少 file 文件。')
                                    name = Path((file.filename or '').replace('\\', '/')).name
                                    raw = await file.read(max_bytes + 1)
                        except HTTPException as exc:
                            if exc.detail == 'AUDIO_TOO_LARGE':
                                raise DetectionError(413, 'AUDIO_TOO_LARGE', '文件超过大小限制。') from None
                            raise DetectionError(400, 'INVALID_UPLOAD', '无法读取上传文件。') from None
                        except TimeoutError:
                            raise DetectionError(408, 'UPLOAD_TIMEOUT', '上传超时。') from None
                    else:
                        raise DetectionError(415, 'UNSUPPORTED_CONTENT_TYPE', '请上传 multipart file 或 JSON audio_url。')
                    validate_file(name, raw, max_bytes)
                return await run_inference(name, raw)
            finally:
                raw = None

    # Last route: /mcp exactly, no trailing-slash redirect and no second web server.
    app.router.routes.append(Mount('/', app=mcp_app))
    return app

app = create_app()
if __name__ == '__main__':
    import uvicorn
    logging.basicConfig(level=logging.INFO)
    uvicorn.run(app, host=os.getenv('AUDIO_HOST', '127.0.0.1'), port=int(os.getenv('AUDIO_PORT', '8800')),
                workers=1, access_log=False)

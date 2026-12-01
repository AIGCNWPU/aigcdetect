import asyncio
from collections import deque
from contextlib import asynccontextmanager
from contextvars import ContextVar
import hashlib
import hmac
import json
import logging
import time
import uuid
from starlette.responses import JSONResponse

identity = ContextVar('identity', default='anonymous')
request_id = ContextVar('request_id', default='')
log = logging.getLogger('audio-kit.audit')

class DetectionError(Exception):
    def __init__(self, status, code, message):
        self.status, self.code, self.message = status, code, message

def failure(exc, rid=None):
    return JSONResponse({'error': {'code': exc.code, 'message': exc.message},
                         'requestId': rid or request_id.get() or str(uuid.uuid4())},
                        status_code=exc.status,
                        headers={'Retry-After': '5'} if exc.status == 429 else None)

class Gate:
    """Bound all in-flight media; transfer and inference have separate slots."""
    def __init__(self, active, waiting, wait_seconds, transfers=4):
        self.slots = asyncio.Semaphore(active)
        self.transfer_slots = asyncio.Semaphore(transfers)
        self.capacity, self.admitted, self.wait_seconds = active + waiting, 0, wait_seconds

    @asynccontextmanager
    async def enter(self):
        if self.admitted >= self.capacity:
            raise DetectionError(429, 'BUSY', '检测并发已满，请稍后重试。')
        self.admitted += 1
        try:
            yield
        finally:
            self.admitted -= 1

    @asynccontextmanager
    async def _slot(self, semaphore):
        acquired = False
        try:
            try:
                await asyncio.wait_for(semaphore.acquire(), self.wait_seconds)
                acquired = True
            except TimeoutError:
                raise DetectionError(429, 'WAIT_TIMEOUT', '等待检测超时，请稍后重试。') from None
            yield
        finally:
            if acquired:
                semaphore.release()

    def transfer(self):
        return self._slot(self.transfer_slots)

    def inference(self):
        return self._slot(self.slots)

class Boundary:
    """Shared API/MCP auth, per-key HTTP rate cap, request IDs and metadata-only logs."""
    def __init__(self, app, keys, per_minute):
        self.app, self.keys, self.per_minute = app, keys, per_minute
        self.history = {}

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        rid = str(uuid.uuid4())
        token_rid = request_id.set(rid)
        token_identity = identity.set('anonymous')
        start, status = time.monotonic(), 500
        path = scope['path']
        try:
            if path not in ('/health', '/healthz', '/readyz'):
                headers = dict(scope['headers'])
                value = headers.get(b'authorization', b'').decode('latin1')
                parts = value.split(' ', 1)
                key = parts[1] if len(parts) == 2 and parts[0].lower() == 'bearer' else ''
                if self.keys:
                    if not any(hmac.compare_digest(key.encode(), k.encode()) for k in self.keys):
                        status = 401
                        return await failure(DetectionError(401, 'UNAUTHORIZED', '需要有效的 Bearer API Key。'), rid)(scope, receive, send)
                    identity.set(hashlib.sha256(key.encode()).hexdigest()[:12])
                who = identity.get()
                times = self.history.setdefault(who, deque())
                now = time.monotonic()
                while times and times[0] <= now - 60:
                    times.popleft()
                if self.per_minute and len(times) >= self.per_minute:
                    status = 429
                    return await failure(DetectionError(429, 'RATE_LIMITED', '请求频率超限。'), rid)(scope, receive, send)
                if self.per_minute:
                    times.append(now)
            async def tagged_send(message):
                nonlocal status
                if message['type'] == 'http.response.start':
                    status = message['status']
                    message['headers'] = list(message.get('headers', [])) + [(b'x-request-id', rid.encode())]
                await send(message)
            await self.app(scope, receive, tagged_send)
        finally:
            # No query strings, URLs, filenames, keys, bodies or upstream diagnostics.
            route = path if path in ('/mcp', '/v1/audio/detect', '/api/v1/audio/forgery', '/health', '/healthz', '/readyz') else 'other'
            log.info(json.dumps({'requestId': rid, 'keyId': identity.get(), 'route': route,
                                 'status': status, 'elapsedMs': round((time.monotonic()-start)*1000)}))
            identity.reset(token_identity)
            request_id.reset(token_rid)

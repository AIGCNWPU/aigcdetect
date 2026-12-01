"""Run with: python -m unittest discover -s audio-kit/api -p 'test_*.py' -v"""
import asyncio
import base64
import json
import unittest

import httpx
from server import create_app


class ApiTests(unittest.IsolatedAsyncioTestCase):
    async def setup_client(self, handler, **kwargs):
        app = create_app(transport=httpx.MockTransport(handler), **kwargs)
        started, stop = asyncio.Event(), asyncio.Event()
        async def run_lifespan():
            async with app.router.lifespan_context(app):
                started.set()
                await stop.wait()
        task = asyncio.create_task(run_lifespan())
        await started.wait()
        async def close_lifespan():
            stop.set()
            await task
        self.addAsyncCleanup(close_lifespan)
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(client.aclose)
        return client

    async def upload(self, client, content=b"test-audio", name="test.wav"):
        return await client.post("/v1/audio/detect", files={"file": (name, content)})

    async def test_preserves_result_and_auto_mode(self):
        result = {"data": {"verdict": "fake", "speakers": [{"id": "A", "isFake": True}],
                           "warnings": ["partial"], "fakeRegion": [[1, 2]]}, "requestId": "upstream"}
        def handler(request):
            body = json.loads(request.content)
            self.assertEqual(body["mode"], "auto")
            self.assertEqual(base64.b64decode(body["audioBase64"]), b"test-audio")
            return httpx.Response(200, json=result)
        client = await self.setup_client(handler)
        body = (await self.upload(client)).json()
        self.assertEqual(body['data']['verdict'], 'fake')
        self.assertEqual(body['data']['speakers'], result['data']['speakers'])
        self.assertNotEqual(body['requestId'], 'upstream')

    async def test_validation_never_calls_model(self):
        def handler(request):
            self.fail("invalid input reached model")
        client = await self.setup_client(handler, max_bytes=16)
        for content, name, status in [(b"", "x.wav", 400), (b"x", "x.txt", 415), (b"x" * 17, "x.wav", 413),
                                       (b"x" * (1024 * 1024 + 32), "x.wav", 413)]:
            response = await self.upload(client, content, name)
            self.assertEqual(response.status_code, status, response.text)
        response = await client.post("/v1/audio/detect", json={})
        self.assertEqual(response.status_code, 400)

    async def test_concurrency_capacity_and_health(self):
        entered, release = asyncio.Event(), asyncio.Event()
        active = peak = calls = 0
        async def handler(request):
            nonlocal active, peak, calls
            calls += 1
            active += 1
            peak = max(peak, active)
            entered.set()
            await release.wait()
            active -= 1
            return httpx.Response(200, json={"data": {"verdict": "real"}})
        client = await self.setup_client(handler, concurrency=1, max_waiting=1)
        first = asyncio.create_task(self.upload(client))
        await entered.wait()
        second = asyncio.create_task(self.upload(client))
        await asyncio.sleep(.02)
        try:
            self.assertEqual((await self.upload(client)).status_code, 429)
            self.assertEqual((await client.get("/health")).status_code, 200)
        finally:
            release.set()
            results = await asyncio.gather(first, second)
        self.assertEqual([r.status_code for r in results], [200, 200])
        self.assertEqual((peak, calls), (1, 2))

    async def test_wait_timeout_and_slot_recovery(self):
        entered, release = asyncio.Event(), asyncio.Event()
        async def handler(request):
            entered.set()
            await release.wait()
            return httpx.Response(200, json={"data": {"verdict": "real"}})
        client = await self.setup_client(handler, wait_seconds=.02)
        first = asyncio.create_task(self.upload(client))
        await entered.wait()
        try:
            response = await self.upload(client)
            self.assertEqual(response.status_code, 429)
            self.assertEqual(response.json()["error"]["code"], "WAIT_TIMEOUT")
        finally:
            release.set()
            await first
        self.assertEqual((await self.upload(client)).status_code, 200)

    async def test_upstream_errors_and_no_auto_retry(self):
        outcomes = [httpx.Response(413, json={"error": {"code": "MEDIA_TOO_LONG", "message": "too long"}}),
                    httpx.Response(200, json={"status": "uploaded"}),
                    httpx.Response(200, text="not JSON"),
                    httpx.ReadTimeout("timeout"), httpx.ConnectError("down"),
                    httpx.Response(200, json={"data": {"verdict": "real"}})]
        def handler(request):
            item = outcomes.pop(0)
            if isinstance(item, Exception):
                raise item
            return item
        client = await self.setup_client(handler)
        for status in (413, 502, 502, 504, 502, 200):
            self.assertEqual((await self.upload(client)).status_code, status)
        self.assertEqual(outcomes, [])


if __name__ == "__main__":
    unittest.main()

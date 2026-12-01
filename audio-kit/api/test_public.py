import asyncio
import json
import socket
import unittest
from unittest.mock import patch, AsyncMock
import httpx
import test_api
from server import create_app
from audio_kit.api.upstream import validate_url, PublicResolver, public_ip, download
from audio_kit.api.security import DetectionError

class PublicTests(unittest.IsolatedAsyncioTestCase):
    setup_client = test_api.ApiTests.setup_client
    upload = test_api.ApiTests.upload
    async def test_formal_route_region_normalization(self):
        from audio_kit.api.schema import REGION_WARNING
        for region, expected, warning in [
            ([[2., 3.]], [[2., 3.]], False), ([2, 3], [[2., 3.]], False),
            ('2.0-3.0', [[2., 3.]], False), ('2.0s-3.0s', [[2., 3.]], False),
            (' ALL ', 'all', False), (' NoNe ', None, False), ('', None, False),
            (' NULL ', None, False), (None, None, False), ('bad-region', None, True),
            ([3, 2], None, True), ([-1, 2], None, True), ([True, 2], None, True),
            ([[1, 2, 3]], None, True), ([float('inf'), 3], None, True),
            ([float('nan'), 3], None, True)]:
            with self.subTest(region=region):
                # Raw JSON allows reproducing non-finite values from a noncompliant upstream.
                payload = json.dumps({'data': {'verdict': 'fake', 'pFake': 0, 'durationSec': 10, 'fakeRegion': region}})
                client = await self.setup_client(lambda r: httpx.Response(200, content=payload))
                response = await self.upload(client)
                self.assertEqual(response.status_code, 200, response.text)
                data = response.json()['data']
                self.assertEqual(data['verdict'], 'fake')
                self.assertEqual(data['pFake'], 0)
                self.assertEqual(data['durationSec'], 10)
                self.assertEqual(data.get('fakeRegion'), expected)
                self.assertEqual(REGION_WARNING in data['warnings'], warning)
                if expected is None: self.assertNotIn('fakeRegion', data)

    async def test_formal_route_dialogue_regions(self):
        source = {'verdict': 'A_fake', 'mode': 'dialogue', 'speakers': [
            {'id': 'A', 'pFake': 1, 'segments': [[0, 3]], 'fakeRegions': [[1., 2.5]]},
            {'id': 'B', 'pFake': 0, 'segments': [[3, 5]], 'fakeRegions': 'bad-region'},
            {'id': 'C', 'pFake': 0, 'fakeRegions': [1, 2]}]}
        client = await self.setup_client(lambda r: httpx.Response(200, json={'data': source}))
        response = await self.upload(client)
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()['data']
        self.assertNotIn('pFake', data)
        self.assertEqual(data['speakers'][0]['fakeRegions'], [[1., 2.5]])
        self.assertEqual(data['speakers'][0]['segments'], [[0., 3.]])
        self.assertNotIn('fakeRegions', data['speakers'][1])
        self.assertEqual(data['speakers'][2]['fakeRegions'], [[1., 2.]])
        self.assertEqual(len(data['warnings']), 1)

    async def test_slow_transfer_does_not_hold_inference(self):
        downloading, release = asyncio.Event(), asyncio.Event()
        async def fetch(url, limit):
            downloading.set()
            await release.wait()
            return 'a.wav', b'audio'
        client = await self.setup_client(lambda r: httpx.Response(200, json={'data': {'verdict': 'real'}}),
                                        downloader=fetch, concurrency=1, max_waiting=1, transfer_concurrency=2)
        slow = asyncio.create_task(client.post('/v1/audio/detect', json={'audio_url': 'https://example.com/a.wav'}))
        await downloading.wait()
        try:
            fast = await asyncio.wait_for(self.upload(client), 1)
            self.assertEqual(fast.status_code, 200)
            self.assertFalse(slow.done())
        finally:
            release.set()
            await slow

    async def test_capacity_rejects_without_reading_body(self):
        entered, release = asyncio.Event(), asyncio.Event()
        async def handler(r):
            entered.set(); await release.wait()
            return httpx.Response(200, json={'data': {'verdict': 'real'}})
        client = await self.setup_client(handler, concurrency=1, max_waiting=0)
        first = asyncio.create_task(self.upload(client)); await entered.wait()
        async def forbidden_body():
            self.fail('Over-capacity request body must not be read')
            yield b'not read'
        try:
            response = await client.post('/v1/audio/detect', content=forbidden_body(),
                                        headers={'content-type': 'multipart/form-data; boundary=x'})
            self.assertEqual(response.status_code, 429)
            self.assertEqual(response.json()['error']['code'], 'BUSY')
        finally:
            release.set(); await first

    async def test_transfer_limit_and_cancel_recovery(self):
        entered, release = asyncio.Event(), asyncio.Event()
        calls = 0
        async def fetch(url, limit):
            nonlocal calls
            calls += 1; entered.set()
            await release.wait()
            return 'a.wav', b'audio'
        client = await self.setup_client(lambda r: httpx.Response(200, json={'data': {'verdict': 'real'}}),
            downloader=fetch, concurrency=1, max_waiting=1, transfer_concurrency=1, wait_seconds=.02)
        first = asyncio.create_task(client.post('/v1/audio/detect', json={'audio_url': 'https://example.com/a.wav'}))
        await entered.wait()
        try:
            second = await client.post('/v1/audio/detect', json={'audio_url': 'https://example.com/b.wav'})
            self.assertEqual(second.status_code, 429)
            self.assertEqual(calls, 1)
        finally:
            first.cancel()
            with self.assertRaises(asyncio.CancelledError): await first
        release.set()
        self.assertEqual((await self.upload(client)).status_code, 200)

    async def test_auth_rate_and_probe(self):
        client = await self.setup_client(lambda r: httpx.Response(200, json={'data': {'verdict':'real'}}), keys=['key-a','key-b'], per_minute=1)
        for route in ['/v1/audio/detect','/mcp']:
            self.assertEqual((await client.post(route)).status_code,401)
        self.assertEqual((await client.get('/healthz')).status_code,200)
        client.headers['Authorization']='Bearer key-a'
        self.assertEqual((await self.upload(client)).status_code,200)
        self.assertEqual((await self.upload(client)).status_code,429)
        client.headers['Authorization']='Bearer key-b'
        self.assertEqual((await self.upload(client)).status_code,200)

    async def test_schema_and_error_redaction(self):
        body={'data':{'verdict':'fake','pFake':0.9,'raw':'secret','engine':{'path':'secret'},
              'coverage':{'analyzed':1.,'total':2.,'raw':'secret'},
              'speakers':[{'id':'A','isFake':True,'segments':[[0.,1.]],'raw':'secret'}],
              'warnings':['secret path /internal']}}
        client=await self.setup_client(lambda r: httpx.Response(200,json=body))
        response=await self.upload(client)
        self.assertEqual(response.status_code,200)
        self.assertNotIn('secret',response.text)
        self.assertEqual(response.json()['requestId'],response.headers['x-request-id'])
        client=await self.setup_client(lambda r: httpx.Response(422,json={'error':{'message':'secret stack'}}))
        self.assertNotIn('secret',(await self.upload(client)).text)

    async def test_json_and_ready(self):
        fetch=AsyncMock(return_value=('a.mp4',b'audio'))
        def handler(r):
            if r.url.path.endswith('/health'):
                return httpx.Response(200,json={'modelLoaded':True,'device':'secret'})
            return httpx.Response(200,json={'data':{'verdict':'real'}})
        client=await self.setup_client(handler,downloader=fetch)
        response=await client.post('/v1/audio/detect',json={'audio_url':'https://example.com/a.mp4'})
        self.assertEqual(response.status_code,200)
        self.assertEqual((await client.get('/readyz')).json(),{'status':'ready'})
        self.assertEqual((await client.post('/v1/audio/detect',content=b' '*17000,headers={'content-type':'application/json'})).status_code,413)
        client=await self.setup_client(lambda r:httpx.Response(200,json={'modelLoaded':False}))
        self.assertEqual((await client.get('/readyz')).status_code,503)

    async def test_ssrf(self):
        for url in ['file:///etc/passwd','http://127.0.0.1/a.wav','http://169.254.169.254/a.wav',
                    'http://[::1]/a.wav','http://[::ffff:8.8.8.8]/a.wav','http://10.1.2.3/a.wav',
                    'http://user:pass@example.com/a.wav','https://example.com:22/a.wav']:
            with self.assertRaises(DetectionError,msg=url): validate_url(url)
        self.assertTrue(public_ip('8.8.8.8'))
        resolver=PublicResolver()
        with patch('aiohttp.resolver.ThreadedResolver.resolve',new=AsyncMock(return_value=[{'host':'8.8.8.8'},{'host':'127.0.0.1'}])):
            with self.assertRaises(DetectionError): await resolver.resolve('evil.example',443)
        await resolver.close()

    async def test_mcp_origin_and_auth_before_execution(self):
        fetch = AsyncMock(return_value=('a.wav', b'x'))
        client = await self.setup_client(lambda r: httpx.Response(200, json={'data': {'verdict': 'real'}}),
                                         downloader=fetch, keys=['test-key'])
        call = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {
            'name': 'detect_audio_forgery', 'arguments': {'audio_url': 'https://example.com/a.wav'}}}
        headers = {'accept': 'application/json, text/event-stream'}
        self.assertEqual((await client.post('/mcp', json=call, headers=headers)).status_code, 401)
        headers.update({'Authorization': 'Bearer test-key', 'Origin': 'https://evil.example'})
        self.assertEqual((await client.post('/mcp', json=call, headers=headers)).status_code, 403)
        fetch.assert_not_awaited()

    async def test_shared_mcp_admission_and_contract(self):
        entered, release=asyncio.Event(),asyncio.Event()
        async def handler(r):
            entered.set(); await release.wait()
            return httpx.Response(200,json={'data':{'verdict':'fake','pFake':.8,'raw':'secret'}})
        client=await self.setup_client(handler,max_waiting=0,downloader=AsyncMock(return_value=('a.wav',b'x')))
        first=asyncio.create_task(self.upload(client)); await entered.wait()
        headers={'accept':'application/json, text/event-stream','content-type':'application/json'}
        call={'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'detect_audio_forgery','arguments':{'audio_url':'https://example.com/a.wav'}}}
        try:
            response=await client.post('/mcp',json=call,headers=headers)
            self.assertEqual(response.status_code,200,response.text)
            self.assertTrue(response.json()['result']['isError'])
            self.assertEqual(response.json()['result']['structuredContent']['error']['code'],'BUSY')
        finally:
            release.set(); await first
        result=await client.post('/mcp',json=call,headers=headers)
        self.assertFalse(result.json()['result'].get('isError',False),result.text)
        self.assertNotIn('secret',result.text)
        tool_list=await client.post('/mcp',headers=headers,json={'jsonrpc':'2.0','id':2,'method':'tools/list'})
        self.assertEqual(tool_list.json()['result']['tools'][0]['inputSchema']['required'],['audio_url'])

    async def test_real_http_mcp_sdk(self):
        import uvicorn
        from mcp import ClientSession
        from mcp.client.streamable_http import streamable_http_client
        app=create_app(keys=['test-key'],downloader=AsyncMock(return_value=('a.wav',b'audio')),
            transport=httpx.MockTransport(lambda r:httpx.Response(200,json={'data':{'verdict':'real'}})))
        sock=socket.socket(); sock.bind(('127.0.0.1',0)); sock.listen(); sock.setblocking(False)
        port=sock.getsockname()[1]
        server=uvicorn.Server(uvicorn.Config(app,log_level='error',access_log=False))
        task=asyncio.create_task(server.serve(sockets=[sock]))
        try:
            for _ in range(100):
                if server.started: break
                await asyncio.sleep(.01)
            async with httpx.AsyncClient(headers={'Authorization':'Bearer test-key'}, trust_env=False) as client:
                async with streamable_http_client(f'http://127.0.0.1:{port}/mcp',http_client=client) as (read,write,_):
                    async with ClientSession(read,write) as session:
                        await session.initialize()
                        self.assertEqual((await session.list_tools()).tools[0].name,'detect_audio_forgery')
                        result=await session.call_tool('detect_audio_forgery',{'audio_url':'https://example.com/a.wav'})
                        self.assertEqual(result.structuredContent['data']['verdict'],'real')
        finally:
            server.should_exit=True; await task; sock.close()


class DownloadTests(unittest.IsolatedAsyncioTestCase):
    async def test_download_limits_redirects_and_secrets(self):
        class Content:
            async def iter_chunked(self, size):
                yield b'123'
                yield b'456'
        class Response:
            status=200
            headers={}
            content_length=None
            content=Content()
            async def __aenter__(self): return self
            async def __aexit__(self,*args): pass
        class Client:
            def __init__(self,**kwargs): self.connector=kwargs['connector']
            async def __aenter__(self): return self
            async def __aexit__(self,*args): await self.connector.close()
            def get(self,url,**kwargs):
                assert kwargs['allow_redirects'] is False
                assert 'Authorization' not in kwargs.get('headers',{})
                return response
        response=Response()
        with patch('audio_kit.api.upstream.aiohttp.ClientSession',Client):
            self.assertEqual(await download('https://example.com/a.wav?secret=123',10),('a.wav',b'123456'))
            with self.assertRaises(DetectionError) as error: await download('https://example.com/a.wav',5)
            self.assertEqual(error.exception.status,413)
            response.status=302
            with self.assertRaises(DetectionError): await download('https://example.com/a.wav',10)
            response.status=200; response.content_length=100
            with self.assertRaises(DetectionError) as error: await download('https://example.com/a.wav',10)
            self.assertEqual(error.exception.status,413)
            response.content_length=None; response.headers={'Content-Encoding':'gzip'}
            with self.assertRaises(DetectionError): await download('https://example.com/a.wav',10)

class UrlRouteTests(unittest.IsolatedAsyncioTestCase):
    setup_client = test_api.ApiTests.setup_client

    async def check_download(self, responses, expected_status=200, code=None, expected_name=None, timeout=60):
        seen = []
        class Content:
            async def iter_chunked(self, size): yield b'audio'
        class Response:
            content = Content()
            content_length = None
            def __init__(self, status, headers, delay=0):
                self.status, self.headers, self.delay = status, headers, delay
            async def __aenter__(self):
                await asyncio.sleep(self.delay)
                return self
            async def __aexit__(self, *args): pass
        case = self
        class Client:
            def __init__(self, **kwargs): self.connector = kwargs['connector']
            async def __aenter__(self): return self
            async def __aexit__(self, *args): await self.connector.close()
            def get(self, url, **kwargs):
                case.assertFalse(kwargs['allow_redirects'])
                case.assertNotIn('Authorization', kwargs['headers'])
                seen.append(url)
                return Response(*responses.pop(0))
        def infer(r):
            if expected_name:
                self.assertEqual(json.loads(r.content)['fileName'], expected_name)
            return httpx.Response(200, json={'data': {'verdict': 'real'}})
        client = await self.setup_client(infer, download_timeout=timeout)
        with patch('audio_kit.api.upstream.aiohttp.ClientSession', Client):
            response = await client.post('/v1/audio/detect', json={'audio_url': 'https://example.com/download?id=1'})
        self.assertEqual(response.status_code, expected_status, response.text)
        if code: self.assertEqual(response.json()['error']['code'], code)
        return seen

    async def test_public_redirect_and_relative_location(self):
        seen = await self.check_download([(302, {'Location': '/a.wav'}), (200, {})], expected_name='a.wav')
        self.assertEqual(seen, ['https://example.com/download?id=1', 'https://example.com/a.wav'])

    async def test_redirect_private_targets(self):
        for target in ['http://127.0.0.1/a.wav', 'http://10.0.0.1/a.wav', 'http://169.254.169.254/a.wav', 'http://[::1]/a.wav']:
            with self.subTest(target=target):
                seen = await self.check_download([(302, {'Location': target})], 400, 'UNSAFE_URL')
                self.assertEqual(len(seen), 1)

    async def test_redirect_hop_limit(self):
        seen = await self.check_download([(302, {'Location': '/a.wav'})] * 4, 400, 'DOWNLOAD_FAILED')
        self.assertEqual(len(seen), 4)
        await self.check_download([(302, {'Location': '/a.wav'})] * 3 + [(200, {})])

    async def test_extensionless_response_headers(self):
        for headers, name in [({'Content-Type': 'audio/wav'}, 'media.wav'),
                ({'Content-Disposition': 'attachment; filename="a.mp3"'}, 'a.mp3'),
                ({'Content-Disposition': "attachment; filename*=UTF-8''a%20b.mp3"}, 'a b.mp3'),
                ({'Content-Type': 'video/mp4; charset=binary'}, 'media.mp4')]:
            with self.subTest(headers=headers):
                await self.check_download([(200, headers)], expected_name=name)
        await self.check_download([(200, {'Content-Type': 'text/html'})], 415, 'UNSUPPORTED_MEDIA')

    async def test_chain_shares_one_deadline(self):
        await self.check_download([(302, {'Location': '/a.wav'}, .04), (200, {}, .04)],
                                  400, 'DOWNLOAD_FAILED', timeout=.06)

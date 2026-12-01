import asyncio
import base64
import ipaddress
from pathlib import Path
from urllib.parse import urlsplit, unquote, urljoin
import aiohttp
from aiohttp.resolver import ThreadedResolver
import httpx
from pydantic import ValidationError
from .security import DetectionError, request_id
from .schema import public_result

EXTENSIONS = {'.wav', '.mp3', '.m4a', '.flac', '.ogg', '.opus', '.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.flv', '.ts'}

def public_ip(value):
    ip = ipaddress.ip_address(value)
    return ip.is_global and not ip.is_multicast and not ip.is_reserved and not getattr(ip, 'ipv4_mapped', None)

class PublicResolver(ThreadedResolver):
    async def resolve(self, host, port=0, family=0):
        addresses = await super().resolve(host, port, family)
        if not addresses or any(not public_ip(item['host']) for item in addresses):
            raise DetectionError(400, 'UNSAFE_URL', '音频地址必须解析到公网地址。')
        # These exact validated addresses are used by the connector; no second DNS lookup.
        return addresses

def validate_url(url):
    try:
        parsed = urlsplit(url)
        if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
            raise ValueError()
        if parsed.port not in (None, 80, 443):
            raise ValueError()
        try:
            ipaddress.ip_address(parsed.hostname)
        except ValueError:
            pass
        else:
            if not public_ip(parsed.hostname):
                raise ValueError()
        return parsed
    except ValueError:
        raise DetectionError(400, 'UNSAFE_URL', '仅接受公网 HTTP/HTTPS 音频直链，端口限 80/443。') from None

def validate_file(name, raw, max_bytes):
    if Path(name).suffix.lower() not in EXTENSIONS:
        raise DetectionError(415, 'UNSUPPORTED_MEDIA', '不支持的音视频文件后缀。')
    if not raw:
        raise DetectionError(400, 'EMPTY_AUDIO', '音频文件为空。')
    if len(raw) > max_bytes:
        raise DetectionError(413, 'AUDIO_TOO_LARGE', '文件超过大小限制。')

MEDIA_TYPES = {
    'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav',
    'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/flac': '.flac',
    'audio/x-flac': '.flac', 'audio/ogg': '.ogg', 'audio/opus': '.opus',
    'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm',
    'video/x-matroska': '.mkv', 'video/x-msvideo': '.avi',
    'video/x-flv': '.flv', 'video/mp2t': '.ts',
}


def media_name(url, headers):
    from aiohttp.multipart import parse_content_disposition, content_disposition_filename
    name = Path(unquote(urlsplit(url).path)).name
    if Path(name).suffix.lower() in EXTENSIONS:
        return name
    _, params = parse_content_disposition(headers.get('Content-Disposition', ''))
    name = Path((content_disposition_filename(params) or '').replace('\\', '/')).name
    if Path(name).suffix.lower() in EXTENSIONS:
        return name
    suffix = MEDIA_TYPES.get(headers.get('Content-Type', '').split(';')[0].strip().lower())
    if suffix:
        return 'media' + suffix
    raise DetectionError(415, 'UNSUPPORTED_MEDIA', '无法从文件地址或响应头识别音视频格式。')


async def download(url, max_bytes, timeout_seconds=60):
    validate_url(url)
    try:
        # One deadline includes DNS, all redirect hops and all response bodies.
        async with asyncio.timeout(timeout_seconds):
            async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(resolver=PublicResolver()),
                    timeout=aiohttp.ClientTimeout(total=None), trust_env=False, auto_decompress=False,
                    cookie_jar=aiohttp.DummyCookieJar()) as client:
                for hop in range(4):
                    validate_url(url)
                    async with client.get(url, allow_redirects=False, headers={'Accept-Encoding': 'identity'}) as response:
                        if response.status in (301, 302, 303, 307, 308):
                            location = response.headers.get('Location')
                            if hop == 3 or not location:
                                raise DetectionError(400, 'DOWNLOAD_FAILED', '文件跳转次数超限或缺少目标地址。')
                            url = urljoin(url, location)
                            validate_url(url)
                            continue
                        if response.status != 200:
                            raise DetectionError(400, 'DOWNLOAD_FAILED', '音频链接下载失败。')
                        name = media_name(url, response.headers)
                        if response.headers.get('Content-Encoding', 'identity').lower() != 'identity':
                            raise DetectionError(400, 'DOWNLOAD_FAILED', '不接受压缩传输的文件。')
                        if response.content_length is not None and response.content_length > max_bytes:
                            raise DetectionError(413, 'AUDIO_TOO_LARGE', '文件超过大小限制。')
                        raw = bytearray()
                        try:
                            async for chunk in response.content.iter_chunked(65536):
                                raw.extend(chunk)
                                if len(raw) > max_bytes:
                                    raise DetectionError(413, 'AUDIO_TOO_LARGE', '文件超过大小限制。')
                            validate_file(name, raw, max_bytes)
                            return name, bytes(raw)
                        finally:
                            raw.clear()
    except (aiohttp.ClientError, TimeoutError, OSError):
        raise DetectionError(400, 'DOWNLOAD_FAILED', '无法安全下载音频直链或下载超时。') from None

async def infer(client, upstream, name, raw, timeout):
    payload = None
    try:
        payload = {'fileName': name, 'audioBase64': base64.b64encode(raw).decode('ascii'), 'mode': 'auto'}
        raw = None
        async with asyncio.timeout(timeout):
            response = await client.post(upstream + '/api/v1/audio/forgery', json=payload)
        if response.is_error:
            status = response.status_code
            if status in (400, 413, 415, 422):
                raise DetectionError(status, 'MEDIA_REJECTED', '上游无法处理该媒体，请检查格式、音轨和时长（最多 120 秒）。')
            raise DetectionError(502, 'UPSTREAM_ERROR', '检测服务暂时无法完成请求。')
        return public_result(response.json(), request_id.get())
    except (TimeoutError, httpx.TimeoutException):
        raise DetectionError(504, 'DETECTION_TIMEOUT', '等待结果超时；上游可能仍在计算，请勿自动重试。') from None
    except httpx.RequestError:
        raise DetectionError(502, 'DETECTOR_UNAVAILABLE', '无法连接检测服务。') from None
    except (ValueError, KeyError, TypeError, ValidationError):
        raise DetectionError(502, 'INVALID_RESULT', '检测服务未返回有效检测结果。') from None
    finally:
        raw = None
        payload = None

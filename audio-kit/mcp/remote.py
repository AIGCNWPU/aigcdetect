from typing import Annotated
from pydantic import Field
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import CallToolResult, TextContent, ToolAnnotations
from .presentation import summary, INTERPRETATION_NOTES
from ..api.security import DetectionError, request_id


def create_mcp(detect_url, hosts, origins):
    mcp = FastMCP('veritas-audio', stateless_http=True, json_response=True,
        streamable_http_path='/mcp', transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True, allowed_hosts=hosts, allowed_origins=origins),
        instructions='音频鉴伪 audio deepfake / voice clone detection。传公网音频直链，返回最终结果；不能读取用户本机路径。分数未校准，不是转写、身份识别或测谎。')

    @mcp.tool(title='音频鉴伪 / Audio deepfake detection', annotations=ToolAnnotations(
            readOnlyHint=True, destructiveHint=False, idempotentHint=False, openWorldHint=True))
    async def detect_audio_forgery(audio_url: Annotated[str, Field(min_length=1, max_length=8192,
            description='公网 HTTP/HTTPS 音视频直链或预签名 URL；格式可由文件后缀或响应头识别。最大 80 MiB、120 秒。不是本机路径。')]) -> CallToolResult:
        """检测合成语音、声音克隆和伪造对话，直接返回结论、未校准分数、可疑区间、spoofMethod 和可用的逐人结果。无需轮询；超时不自动重试。"""
        try:
            body = await detect_url(audio_url)
            text = summary(body['data'])
            return CallToolResult(content=[TextContent(type='text', text=text)],
                structuredContent={**body, 'summary': text, 'interpretationNotes': INTERPRETATION_NOTES})
        except DetectionError as exc:
            body = {'error': {'code': exc.code, 'message': exc.message}, 'requestId': request_id.get()}
            return CallToolResult(isError=True, content=[TextContent(type='text', text=exc.message)], structuredContent=body)
    return mcp

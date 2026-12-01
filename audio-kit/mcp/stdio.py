# /// script
# requires-python = ">=3.11"
# dependencies = ["mcp>=1.20,<2", "httpx>=0.27,<1"]
# ///
"""Shared stdio MCP for local coding agents; client-specific setup lives in JSON/TOML."""
import os
from pathlib import Path
from typing import Annotated

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.types import CallToolResult, TextContent, ToolAnnotations
from pydantic import Field

API_BASE = os.getenv("AUDIO_API_URL", "http://127.0.0.1:8800").rstrip("/")
MAX_BYTES = 80 * 1024 * 1024
mcp = FastMCP("veritas-audio", instructions=(
    "音频鉴伪 / audio deepfake detection：用户要求检查本地录音是否含 AI 合成语音、"
    "声音克隆或伪造对话时，使用 detect_audio_forgery。内部自动完成整段或分人检测，"
    "一次调用返回最终结果。不是语音转写、说话人身份认证或测谎工具。"
    "传入运行本工具的电脑上的绝对文件路径，不要把音频转录为 base64。"
    "结果同时提供文本摘要和 structuredContent。回答时保留实际返回的结论、分数、可疑区间、"
    "疑似伪造手法及逐说话人结果，不要遗漏已有手法，也不要从标签猜出不存在的手法。"
    "分数未校准，不得描述为真实概率；没有返回分人结果时不要推断说话人数量。"
    "说话人 segments 是说话区间，不是伪造区间；整体 fake 不证明未标注区间也有伪造。"
    "失败或超时不表示真人，也不要自动重复检测。"))

from presentation import summary, INTERPRETATION_NOTES


@mcp.tool(title="音频鉴伪 / Audio deepfake detection",
          annotations=ToolAnnotations(readOnlyHint=True, destructiveHint=False,
                                    idempotentHint=False, openWorldHint=True))
async def detect_audio_forgery(audio_path: Annotated[str, Field(
    min_length=1,
    description="用户要求检测的本机音频绝对路径 / Absolute local audio file path. wav/mp3/m4a/flac/ogg/opus/mp4/mov/mkv/webm/avi/m4v/flv/ts; ≤80 MiB, ≤120s. Not a URL or base64.",
)]) -> CallToolResult:
    """音频鉴伪 audio deepfake / AI voice clone detection，检查录音、通话、采访中的合成语音。

    audio_path：本机现有音频文件的绝对路径，支持 wav/mp3/m4a/flac/ogg/opus/mp4/mov/mkv/webm/avi/m4v/flv/ts，≤80 MiB、≤120 秒。
    会上传到已配置的音频检测 API，等待内部处理完成，直接返回最终结论、分数、可疑区间、
    实际返回的伪造手法（spoofMethod）及逐说话人结果（speakers）。
    Returns verdict, uncalibrated score, suspicious time intervals, reported spoofing method and speaker results when available.
    无需先上传或轮询。只在用户要求分析该文件时调用。超时/繁忙不自动重试。
    不支持把远程电脑的文件路径当作本机路径，不做转写或身份识别。
    """
    try:
        path = Path(audio_path).expanduser()
        if not path.is_absolute() or not path.is_file():
            raise ValueError("请提供本机存在的音频文件绝对路径。")
        if path.suffix.lower() not in {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".opus", ".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".flv", ".ts"}:
            raise ValueError("不支持的音频格式。")
        if not 0 < path.stat().st_size <= MAX_BYTES:
            raise ValueError("音频不能为空或超过 80 MiB。")
        key = os.getenv("AUDIO_API_KEY", "").strip()
        headers = {"Authorization": "Bearer " + key} if key else {}
        with path.open("rb") as audio:
            async with httpx.AsyncClient(timeout=1020, trust_env=False) as client:
                response = await client.post(API_BASE + "/v1/audio/detect",
                    headers=headers,
                    files={"file": (path.name, audio, "application/octet-stream")})
        body = response.json()
        if not isinstance(body, dict):
            raise ValueError("API 返回的结果格式异常。")
        if response.is_error:
            error = body.get("error", {})
            if not isinstance(error, dict):
                raise ValueError(f"API 调用失败：HTTP {response.status_code}")
            raise ValueError(f"{error.get('code', response.status_code)}：{error.get('message', '检测失败')}")
        if not isinstance(body.get("data"), dict) or not isinstance(body["data"].get("verdict"), str):
            raise ValueError("API 未返回完整检测结果。")
        text = summary(body["data"])
        # Some agents consume only structuredContent. Include the same summary and
        # interpretation limits there, while keeping every upstream field intact.
        structured = {**body, "summary": text, "interpretationNotes": INTERPRETATION_NOTES}
        return CallToolResult(content=[TextContent(type="text", text=text)],
                              structuredContent=structured)
    except (ValueError, OSError, httpx.HTTPError) as exc:
        return CallToolResult(isError=True, content=[TextContent(type="text", text=f"检测失败：{exc}")])


if __name__ == "__main__":
    mcp.run(transport="stdio")

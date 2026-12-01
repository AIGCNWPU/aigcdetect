import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import httpx

spec = importlib.util.spec_from_file_location("audio_mcp", Path(__file__).with_name("stdio.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class McpTests(unittest.IsolatedAsyncioTestCase):
    async def test_missing_path(self):
        result = await module.detect_audio_forgery("relative.wav")
        self.assertTrue(result.isError)

    async def test_final_structured_result_and_errors(self):
        original_client = httpx.AsyncClient
        result = {"data": {"verdict": "fake", "pFake": .9, "spoofMethodLabel": "语音合成",
                           "speakers": [{"id": "A", "isFake": True}, {"id": "B", "isFake": False},
                                        {"id": "C", "isFake": True}]}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "recording.wav"
            path.write_bytes(b"test")
            for body, status, expected_error in [(result, 200, False), ([], 200, True),
                    ({"status": "uploaded"}, 200, True),
                    ({"error": {"code": "BUSY", "message": "try later"}}, 429, True)]:
                def handler(request):
                    self.assertIn(b"recording.wav", request.content)
                    return httpx.Response(status, json=body)
                def client(**kwargs):
                    return original_client(transport=httpx.MockTransport(handler), **kwargs)
                with patch.object(module.httpx, "AsyncClient", client):
                    output = await module.detect_audio_forgery(str(path))
                self.assertEqual(output.isError, expected_error)
                if not expected_error:
                    self.assertEqual(output.structuredContent["data"], result["data"])
                    self.assertEqual(output.structuredContent["summary"], output.content[0].text)
                    self.assertIn("区间以外", output.structuredContent["interpretationNotes"][1])
                    self.assertIn("说话人 C", output.content[0].text)
                    self.assertIn("未校准", output.content[0].text)
                    self.assertIn("语音合成", output.content[0].text)

    async def test_video_and_optional_authorization(self):
        original_client = httpx.AsyncClient
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'clip.mp4'
            path.write_bytes(b'video')
            for key in (None, 'test-key'):
                def handler(request):
                    self.assertIn(b'clip.mp4', request.content)
                    if key:
                        self.assertEqual(request.headers['Authorization'], 'Bearer test-key')
                    else:
                        self.assertNotIn('Authorization', request.headers)
                    return httpx.Response(200, json={'data': {'verdict': 'real'}})
                def client(**kwargs):
                    return original_client(transport=httpx.MockTransport(handler), **kwargs)
                with patch.dict(os.environ), patch.object(module.httpx, 'AsyncClient', client):
                    if key is None:
                        os.environ.pop('AUDIO_API_KEY', None)
                    else:
                        os.environ['AUDIO_API_KEY'] = key
                    result = await module.detect_audio_forgery(str(path))
                    self.assertFalse(result.isError)

    async def test_discovery_metadata(self):
        tools = await module.mcp.list_tools()
        self.assertEqual([tool.name for tool in tools], ["detect_audio_forgery"])
        tool = tools[0]
        self.assertTrue(tool.title)
        self.assertIn("spoofMethod", tool.description)
        self.assertIn("audio_path", tool.inputSchema["required"])
        self.assertIn("Not a URL", tool.inputSchema["properties"]["audio_path"]["description"])

    def test_summary_does_not_invent_missing_values(self):
        text = module.summary({"verdict": "real"})
        self.assertNotIn("模型分数：", text)
        self.assertNotIn("疑似伪造手法：", text)
        self.assertNotIn("说话人 A", text)

    def test_speaker_evidence_is_not_treated_as_fake_regions(self):
        text = module.summary({"verdict": "A_fake", "speakers": [
            {"id": "A", "isFake": True, "pFake": .999, "totalSpeech": 12,
             "segments": [[100, 110]], "fakeRegions": []},
            {"id": "B", "isFake": False, "pFake": 0, "totalSpeech": 0},
        ]})
        self.assertIn("0（未校准）", text)
        self.assertNotIn("100", text)
        self.assertNotIn("可疑区间（秒", text)

    def test_method_translation_preserves_original(self):
        text = module.summary({"verdict": "fake", "spoofMethod": "speech synthesis", "fakeRegion": "all"})
        self.assertIn("语音合成（speech synthesis）", text)
        self.assertIn("整段音频", text)
        self.assertIn("future_method", module.summary({"verdict": "fake", "spoofMethod": "future_method"}))


if __name__ == "__main__":
    unittest.main()

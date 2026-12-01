# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx>=0.27,<1"]
# ///
"""uv run example.py recording.wav [http://127.0.0.1:8800]"""
import json
import os
from pathlib import Path
import sys
import httpx

if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        raise SystemExit("用法：example.py 音频路径 [API根地址]")
    path = Path(sys.argv[1])
    base = sys.argv[2] if len(sys.argv) == 3 else "http://127.0.0.1:8800"
    with path.open("rb") as audio, httpx.Client(timeout=1020, trust_env=False) as client:
        response = client.post(base.rstrip("/") + "/v1/audio/detect",
                               headers={"Authorization": "Bearer " + os.getenv("AUDIO_API_KEY", "")},
                               files={"file": (path.name, audio, "application/octet-stream")})
    print(json.dumps(response.json(), ensure_ascii=False, indent=2))
    response.raise_for_status()

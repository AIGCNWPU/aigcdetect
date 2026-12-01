#!/bin/sh
set -eu
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo '用法：sh example.sh 音频路径 [API根地址]' >&2
  exit 2
fi
curl --silent --show-error --fail-with-body --max-time 1020 \
  "${2:-http://127.0.0.1:8800}/v1/audio/detect" \
  --header "Authorization: Bearer ${AUDIO_API_KEY:-}" \
  --form "file=@\"$1\""

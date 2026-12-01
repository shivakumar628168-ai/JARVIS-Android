#!/data/data/com.termux/files/usr/bin/bash

check() {
  if curl -fsS --max-time 3 "$2" >/dev/null 2>&1; then
    printf "  [ONLINE]  %s\n" "$1"
  else
    printf "  [OFFLINE] %s\n" "$1"
  fi
}

echo "================================"
echo "       JARVIS SYSTEM STATUS"
echo "================================"

check "JARVIS Backend :3000" "http://127.0.0.1:3000/api/health"
check "Qwen Text AI   :8080" "http://127.0.0.1:8080/v1/models"
check "SmolVLM Vision :8081" "http://127.0.0.1:8081/v1/models"

echo "================================"

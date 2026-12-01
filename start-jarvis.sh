#!/data/data/com.termux/files/usr/bin/bash

PROJECT="$HOME/jarvis/JARVIS-Android-Starter"
VISION="$HOME/jarvis/models/vision"
LOGS="$HOME/jarvis/logs"

mkdir -p "$LOGS"
cd "$PROJECT" || exit 1

check_service() {
  curl -fsS --max-time 2 "$1" >/dev/null 2>&1
}

wait_service() {
  local name="$1"
  local url="$2"
  local count=0

  while [ "$count" -lt 30 ]; do
    if check_service "$url"; then
      echo "ONLINE: $name"
      return 0
    fi
    sleep 1
    count=$((count + 1))
  done

  echo "NOT READY: $name"
  return 1
}

echo "===== STARTING JARVIS SYSTEM ====="

# QWEN
if ! check_service "http://127.0.0.1:8080/v1/models"; then
  echo "Starting Qwen..."
  nohup llama-server --host 127.0.0.1 --port 8080 \
    -c 1024 -np 1 -t 4 \
    -m "$HOME/jarvis/models/qwen.gguf" \
    > "$LOGS/qwen.log" 2>&1 < /dev/null &
fi

# VISION
if ! check_service "http://127.0.0.1:8081/v1/models"; then
  echo "Starting SmolVLM..."

  nohup llama-server --host 127.0.0.1 --port 8081 \
    -c 1024 -np 1 -t 4 \
    -m "$VISION/SmolVLM-256M-Instruct-Q8_0.gguf" \
    --mmproj "$VISION/mmproj-SmolVLM-256M-Instruct-Q8_0.gguf" \
    > "$LOGS/vision.log" 2>&1 < /dev/null &
fi

# JARVIS BACKEND
if ! check_service "http://127.0.0.1:3000/api/health"; then
  echo "Starting JARVIS backend..."
  nohup npm start > "$LOGS/jarvis.log" 2>&1 < /dev/null &
fi

echo
echo "===== CHECKING SERVICES ====="

wait_service "Qwen Text AI (8080)" \
  "http://127.0.0.1:8080/v1/models"

wait_service "SmolVLM Vision (8081)" \
  "http://127.0.0.1:8081/v1/models"

wait_service "JARVIS Backend (3000)" \
  "http://127.0.0.1:3000/api/health"

echo
echo "===== STARTUP CHECK COMPLETE ====="

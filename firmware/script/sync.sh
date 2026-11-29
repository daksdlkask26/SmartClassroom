#!/usr/bin/env sh
# Gọi script Node cùng thư mục. Dùng trên Linux và macOS: firmware/script/sync.sh [--force]
command -v node >/dev/null 2>&1 || { echo "Lỗi: cần cài Node.js 22 trở lên (https://nodejs.org)." >&2; exit 1; }
exec node "$(dirname "$0")/sync-sketch.cjs" "$@"

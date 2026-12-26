#!/bin/bash
# Double-click to start Al Anees Procurement on a Mac.
cd "$(dirname "$0")/app" || exit 1
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"
PORT="${PORT:-4600}"; export PORT; URL="http://localhost:$PORT"
V="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
if [ -z "$V" ] || [ "$V" -lt 24 ]; then
  echo "Node.js 24 or newer is needed. The download page opens now."
  echo "Install it (macOS Installer), then double-click this file again."
  open "https://nodejs.org/en/download"; read -r -p "Press Enter to close."; exit 1
fi
if [ ! -x node_modules/.bin/vite ]; then
  echo "Installing the application dependencies..."
  npm ci || { echo "Dependency installation failed."; read -r -p "Press Enter to close."; exit 1; }
fi
if [ ! -f dist/index.html ]; then
  echo "Building the web application..."
  npm run build || { echo "The application build failed."; read -r -p "Press Enter to close."; exit 1; }
fi
if curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT"; then echo "The app is already running."; open "$URL"; exit 0; fi
echo "Starting the app. Keep this window open while you use it."
echo "To stop: press Control + C."
( for i in $(seq 1 60); do if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT"; then open "$URL"; break; fi; sleep 1; done ) &
node --disable-warning=ExperimentalWarning server/index.ts
echo "The app has stopped. If there is an error above, send a picture of it."

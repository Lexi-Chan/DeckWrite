#!/bin/bash
set -e

# Disable screen blanking / DPMS so TV or 7" touchscreen stays awake during 2-hour+ recordings
xset s off 2>/dev/null || true
xset -dpms 2>/dev/null || true
xset s noblank 2>/dev/null || true

# Start lightweight window manager in background and wait briefly for X11 WM ready
openbox-session &
sleep 1

# Wait for local DeckWrite backend service on port 3000
for _ in $(seq 1 60); do
  if curl -sf http://127.0.0.1:3000/api/job/state >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

BROWSER=""
for candidate in chromium chromium-browser google-chrome; do
  if command -v "$candidate" >/dev/null 2>&1; then
    BROWSER="$candidate"
    break
  fi
done

if [ -n "$BROWSER" ]; then
  # Software/ANGLE GL flags prevent black screens on Linux VMs, RPi 1-3, and legacy GPUs under Openbox
  exec "$BROWSER" \
    --kiosk \
    --noerrdialogs \
    --disable-infobars \
    --no-first-run \
    --disable-session-crashed-bubble \
    --disable-gpu-sandbox \
    --use-gl=angle \
    --use-angle=swiftshader \
    --enable-webgl \
    --ignore-gpu-blocklist \
    --touch-events=enabled \
    --enable-pinch \
    --autoplay-policy=no-user-gesture-required \
    --use-fake-ui-for-media-stream \
    http://127.0.0.1:3000
else
  # Used on 32-bit i386 legacy PCs (Debian 12 Bookworm) where Firefox ESR runs natively
  exec firefox-esr --kiosk http://127.0.0.1:3000
fi

#!/bin/bash
set -euo pipefail

# Convert an existing minimal Debian 12/13 (i386/amd64/armel/armhf/arm64) or Raspberry Pi OS install
# into a dedicated boot-to-recorder DeckWrite OS Appliance.
# Automatically configures Raspberry Pi 7" Official DSI Touchscreen drivers when running on a Pi
# (or pass --rpi-touch explicitly).
#
# Run as root: sudo ./convert-debian-to-deckwrite-os.sh [--rpi-touch]

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run as root: sudo $0 [--rpi-touch]"
  exit 1
fi

FORCE_RPI_TOUCH=0
for arg in "$@"; do
  if [ "$arg" = "--rpi-touch" ]; then
    FORCE_RPI_TOUCH=1
  fi
done

IS_RPI=0
if [ "$FORCE_RPI_TOUCH" -eq 1 ] || grep -qi "raspberry pi" /proc/device-tree/model 2>/dev/null; then
  IS_RPI=1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEB_FILE="$(ls "$SCRIPT_DIR"/deckwrite_*_all.deb 2>/dev/null | head -n 1 || true)"

if [ -z "$DEB_FILE" ] || [ ! -f "$DEB_FILE" ]; then
  echo "Error: deckwrite_*_all.deb not found next to convert-debian-to-deckwrite-os.sh"
  exit 1
fi

echo "Installing DeckWrite and kiosk appliance dependencies..."
apt-get update

BROWSER_PKG="chromium"
if [ "$(dpkg --print-architecture)" = "i386" ] || [ "$(dpkg --print-architecture)" = "armel" ]; then
  BROWSER_PKG="firefox-esr"
fi

apt-get install -y \
  xorg xserver-xorg-input-libinput openbox lightdm "$BROWSER_PKG" \
  x11-xserver-utils curl pipewire-audio wireplumber pulseaudio-utils avahi-daemon

if [ "$IS_RPI" -eq 1 ]; then
  apt-get install -y matchbox-keyboard || true
fi

dpkg -i "$DEB_FILE" || apt-get install -f -y

if ! id deckwrite >/dev/null 2>&1; then
  useradd -m -s /bin/bash -G cdrom,video,audio,render,plugdev,input deckwrite
  echo "deckwrite:deckwrite" | chpasswd
else
  usermod -aG cdrom,video,audio,render,plugdev,input deckwrite
fi

install -m 0755 "$SCRIPT_DIR/common/deckwrite-kiosk.sh" /usr/local/bin/deckwrite-kiosk-session
install -m 0644 "$SCRIPT_DIR/common/deckwrite-appliance.service" /etc/systemd/system/deckwrite.service
mkdir -p /etc/firefox-esr
install -m 0644 "$SCRIPT_DIR/common/firefox-deckwrite.js" /etc/firefox-esr/deckwrite.js

if [ "$IS_RPI" -eq 1 ]; then
  echo "Configuring Raspberry Pi 7-inch Official DSI Touchscreen drivers..."
  mkdir -p /etc/modules-load.d
  cat > /etc/modules-load.d/deckwrite-rpi-touch.conf <<'EOF'
rpi_ft5406
edt_ft5406
raspberrypi_ts
uvcvideo
snd_usb_audio
sr_mod
sg
EOF

  RPI_CFG=""
  if [ -f /boot/firmware/config.txt ]; then
    RPI_CFG="/boot/firmware/config.txt"
  elif [ -f /boot/config.txt ]; then
    RPI_CFG="/boot/config.txt"
  fi

  if [ -n "$RPI_CFG" ]; then
    for line in "display_auto_detect=1" "ignore_lcd=0" "dtoverlay=vc4-kms-v3d" "dtoverlay=rpi-ft5406" "dtoverlay=edt-ft5406" "hdmi_drive=2" "max_usb_current=1"; do
      if ! grep -qxF "$line" "$RPI_CFG"; then
        echo "$line" >> "$RPI_CFG"
      fi
    done
  fi
fi

mkdir -p /usr/share/xsessions /etc/lightdm/lightdm.conf.d
cat > /usr/share/xsessions/deckwrite-kiosk.desktop <<'EOF'
[Desktop Entry]
Name=DeckWrite Kiosk
Comment=DeckWrite Real-Time DVD Recorder Appliance
Exec=/usr/local/bin/deckwrite-kiosk-session
Type=Application
EOF

cat > /etc/lightdm/lightdm.conf.d/50-deckwrite-autologin.conf <<'EOF'
[Seat:*]
autologin-user=deckwrite
autologin-user-timeout=0
user-session=deckwrite-kiosk
EOF

systemctl daemon-reload
systemctl enable deckwrite.service
systemctl enable lightdm.service
systemctl enable avahi-daemon.service
systemctl restart deckwrite.service

HOST_NAME="$(hostname)"
echo ""
echo "Conversion complete! Reboot to boot straight into DeckWrite OS Kiosk mode."
echo "Remote browser control on your LAN: http://${HOST_NAME}.local:3000"

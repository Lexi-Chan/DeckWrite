#!/bin/bash
set -euo pipefail

# Build a bootable Universal DeckWrite OS Live + Installable ISO for any old PC (amd64 BIOS + UEFI)
# Run on Debian 13 (Trixie): sudo ./build-pc-iso.sh

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run as root: sudo $0"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEB_FILE="$(ls "$SCRIPT_DIR"/deckwrite_*_all.deb 2>/dev/null | head -n 1 || true)"

if [ -z "$DEB_FILE" ] || [ ! -f "$DEB_FILE" ]; then
  echo "Error: deckwrite_*_all.deb not found next to build-pc-iso.sh"
  exit 1
fi

if ! command -v lb >/dev/null 2>&1; then
  echo "Installing Debian live-build..."
  apt-get update
  apt-get install -y live-build
fi

WORK_DIR="$SCRIPT_DIR/work-pc-amd64"
rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"
cd "$WORK_DIR"

echo "Configuring Debian 13 (Trixie) amd64 DeckWrite OS Live/Install ISO..."
lb config \
  --architecture amd64 \
  --distribution trixie \
  --archive-areas "main contrib non-free-firmware" \
  --debian-installer live \
  --debian-installer-gui false \
  --iso-application "DeckWrite OS" \
  --iso-volume "DECKWRITE_OS" \
  --bootappend-live "boot=live components quiet splash hostname=deckwrite username=deckwrite"

mkdir -p \
  config/packages.chroot \
  config/package-lists \
  config/hooks/live \
  config/includes.chroot/etc/systemd/system \
  config/includes.chroot/usr/local/bin \
  config/includes.chroot/etc/lightdm/lightdm.conf.d \
  config/includes.chroot/usr/share/xsessions

cp "$DEB_FILE" config/packages.chroot/
cp "$SCRIPT_DIR/common/deckwrite-appliance.service" config/includes.chroot/etc/systemd/system/deckwrite.service
cp "$SCRIPT_DIR/common/deckwrite-kiosk.sh" config/includes.chroot/usr/local/bin/deckwrite-kiosk-session
chmod 0755 config/includes.chroot/usr/local/bin/deckwrite-kiosk-session

cat > config/package-lists/deckwrite-os.list.chroot <<'EOF'
nodejs
ffmpeg
dvdauthor
dvd+rw-tools
genisoimage
eject
v4l-utils
alsa-utils
pulseaudio-utils
pipewire-audio
wireplumber
xorg
openbox
lightdm
chromium
x11-xserver-utils
curl
avahi-daemon
network-manager
firmware-linux-free
EOF

cat > config/includes.chroot/usr/share/xsessions/deckwrite-kiosk.desktop <<'EOF'
[Desktop Entry]
Name=DeckWrite Kiosk
Comment=DeckWrite Real-Time DVD Recorder Appliance
Exec=/usr/local/bin/deckwrite-kiosk-session
Type=Application
EOF

cat > config/includes.chroot/etc/lightdm/lightdm.conf.d/50-deckwrite-autologin.conf <<'EOF'
[Seat:*]
autologin-user=deckwrite
autologin-user-timeout=0
user-session=deckwrite-kiosk
EOF

cat > config/hooks/live/0100-deckwrite-appliance.hook.chroot <<'EOF'
#!/bin/sh
set -e
if ! id deckwrite >/dev/null 2>&1; then
  useradd -m -s /bin/bash -G cdrom,video,audio,render,plugdev,sudo deckwrite
  echo "deckwrite:deckwrite" | chpasswd
else
  usermod -aG cdrom,video,audio,render,plugdev deckwrite || true
fi

systemctl enable deckwrite.service
systemctl enable lightdm.service
systemctl enable avahi-daemon.service
systemctl enable NetworkManager.service
EOF
chmod 0755 config/hooks/live/0100-deckwrite-appliance.hook.chroot

echo "Building ISO (this downloads Debian 13 base packages and takes several minutes)..."
lb build

DW_VERSION="${DECKWRITE_VERSION:-$(cat "$SCRIPT_DIR/VERSION" 2>/dev/null || echo 1.1.0)}"
OUT_ISO="$SCRIPT_DIR/deckwrite-os-${DW_VERSION}-amd64.iso"
mv live-image-amd64.hybrid.iso "$OUT_ISO"
echo ""
echo "DeckWrite OS PC ISO ready: $OUT_ISO"
echo "Flash to USB with: sudo dd if=$OUT_ISO of=/dev/sdX bs=4M status=progress oflag=sync"

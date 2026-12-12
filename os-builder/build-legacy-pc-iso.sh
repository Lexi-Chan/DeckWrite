#!/bin/bash
set -euo pipefail

# Build a bootable Legacy PC Live + Installable ISO for Windows XP - Windows 7 era PCs
# Supports:
#   --arch=i386   -> 32-bit x86 (Pentium 4, Pentium M, Athlon XP, Atom; Debian 12 Bookworm 686-pae)
#   --arch=amd64  -> 64-bit Legacy BIOS MBR (Core 2 Duo, Athlon 64 X2, early Core i3/i5; Debian 13 Trixie)
#
# Usage: sudo ./build-legacy-pc-iso.sh --arch=i386   (or --arch=amd64)

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run as root: sudo $0 [--arch=i386|amd64]"
  exit 1
fi

TARGET_ARCH="i386"
for arg in "$@"; do
  case "$arg" in
    --arch=i386)
      TARGET_ARCH="i386"
      ;;
    --arch=amd64)
      TARGET_ARCH="amd64"
      ;;
    --help|-h)
      echo "Usage: sudo $0 [--arch=i386|amd64]"
      exit 0
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEB_FILE="$(ls "$SCRIPT_DIR"/deckwrite_*_all.deb 2>/dev/null | head -n 1 || true)"

if [ -z "$DEB_FILE" ] || [ ! -f "$DEB_FILE" ]; then
  echo "Error: deckwrite_*_all.deb not found next to build-legacy-pc-iso.sh"
  exit 1
fi

if ! command -v lb >/dev/null 2>&1; then
  apt-get update
  apt-get install -y live-build
fi

DW_VERSION="${DECKWRITE_VERSION:-$(cat "$SCRIPT_DIR/VERSION" 2>/dev/null || echo 1.1.0)}"

if [ "$TARGET_ARCH" = "i386" ]; then
  # Debian 12 Bookworm is the last Debian release with a native 32-bit 686/686-pae kernel
  DISTRO="bookworm"
  LINUX_FLAVOUR="686-pae"
  BROWSER_PKG="firefox-esr"
  NODE_LIST="nodejs"
  OUT_ISO="$SCRIPT_DIR/deckwrite-os-${DW_VERSION}-legacy-xp-i386.iso"
else
  DISTRO="trixie"
  LINUX_FLAVOUR="amd64"
  BROWSER_PKG="chromium"
  NODE_LIST="nodejs"
  OUT_ISO="$SCRIPT_DIR/deckwrite-os-${DW_VERSION}-legacy-win7-amd64.iso"
fi

WORK_DIR="$SCRIPT_DIR/work-legacy-pc-$TARGET_ARCH"
rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"
cd "$WORK_DIR"

echo "Configuring Legacy PC ($TARGET_ARCH / $DISTRO / $LINUX_FLAVOUR) DeckWrite OS ISO..."
lb config \
  --architecture "$TARGET_ARCH" \
  --linux-flavours "$LINUX_FLAVOUR" \
  --distribution "$DISTRO" \
  --archive-areas "main contrib non-free-firmware" \
  --debian-installer live \
  --debian-installer-gui false \
  --bootloader grub-pc \
  --iso-application "DeckWrite OS Legacy" \
  --iso-volume "DECKWRITE_LEGACY" \
  --bootappend-live "boot=live components quiet hostname=deckwrite username=deckwrite"

mkdir -p \
  config/packages.chroot \
  config/package-lists \
  config/hooks/live \
  config/includes.chroot/etc/systemd/system \
  config/includes.chroot/usr/local/bin \
  config/includes.chroot/etc/lightdm/lightdm.conf.d \
  config/includes.chroot/usr/share/xsessions \
  config/includes.chroot/etc/firefox-esr

cp "$DEB_FILE" config/packages.chroot/
cp "$SCRIPT_DIR/common/deckwrite-appliance.service" config/includes.chroot/etc/systemd/system/deckwrite.service
cp "$SCRIPT_DIR/common/deckwrite-kiosk.sh" config/includes.chroot/usr/local/bin/deckwrite-kiosk-session
cp "$SCRIPT_DIR/common/firefox-deckwrite.js" config/includes.chroot/etc/firefox-esr/deckwrite.js
chmod 0755 config/includes.chroot/usr/local/bin/deckwrite-kiosk-session

cat > config/package-lists/deckwrite-legacy.list.chroot <<EOF
$NODE_LIST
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
xserver-xorg-video-vesa
xserver-xorg-video-intel
xserver-xorg-video-radeon
xserver-xorg-video-nouveau
xserver-xorg-video-fbdev
openbox
lightdm
$BROWSER_PKG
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

cat > config/hooks/live/0100-deckwrite-legacy.hook.chroot <<'EOF'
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
chmod 0755 config/hooks/live/0100-deckwrite-legacy.hook.chroot

echo "Building Legacy PC ISO ($TARGET_ARCH)..."
lb build

mv "live-image-${TARGET_ARCH}.hybrid.iso" "$OUT_ISO"
echo ""
echo "DeckWrite OS Legacy PC ISO ready: $OUT_ISO"
echo "Burn to a bootable CD/DVD or flash to USB with:"
echo "  sudo dd if=$OUT_ISO of=/dev/sdX bs=4M status=progress oflag=sync"
